import { useEffect, useRef, useState } from 'react';
import { api, canUseCamera, clock } from '../api.js';
import { streakLine, creditWord } from '../brush/credits.js';
import { num, weekLine } from '../credits/data.js';
import { openCamera, startTracker } from '../brush/tracker.js';
import { drawOverlay } from '../brush/overlay.js';
import { brushSong } from '../brush/song.js';
import AvatarStage from '../avatar/AvatarStage.jsx';

// The brushing session. The countdown only moves while the camera sees the
// kid actually brushing; otherwise it simply waits. Then, once a day in the
// evening (the server says how long: /floss), the camera turns off and a
// plain flossing timer runs, top teeth then bottom, with the song still
// playing. The kid's avatar stands between the camera and the timer (a
// little in front of both), going from one move to the next. In test mode
// (from the parent area) nothing is saved and the tracking numbers are
// always shown. Kids come here from the screen before (BrushStart), with the
// song they start with.

// The main time is split evenly over these, in this order (30 s each with
// the usual 2 minutes), then the fronts.
const ZONES = [
  { key: 'tl', label: 'Top teeth', side: 'left', words: 'the top teeth on the left' },
  { key: 'tr', label: 'Top teeth', side: 'right', words: 'the top teeth on the right' },
  { key: 'bl', label: 'Bottom teeth', side: 'left', words: 'the bottom teeth on the left' },
  { key: 'br', label: 'Bottom teeth', side: 'right', words: 'the bottom teeth on the right' }
];
const SWITCH_MS = 5000; // how long "Switch!" stays up (in brushing time)
const FLOSS_CHEERS = ['Gently up and down!', 'Hug each tooth with the floss!', 'Get in between every tooth!', 'Nice and gentle!', 'Don\'t forget the back teeth!'];
const CHEERS = ['You\'re doing great!', 'Little circles!', 'Keep it up!', 'Sparkly teeth coming up!', 'Nice and gentle!', 'Brush brush brush!'];
const GRACE_MS = 900; // a short stop doesn't pause right away
// The avatar keeps doing things (a short break between moves), stands tall in
// its narrow space, and is drawn at most 30 times a second so the camera's
// brushing check keeps up.
const AVATAR_OPTIONS = { actionGap: [1, 2.5], fitWidth: 0.6, maxFps: 30, maxPixelRatio: 1 };
const MAX_LOG = 8000; // tracker checks kept for the brush's numbers log

export default function Brush({ profile, song: picked, testMode = false, onExit }) {
  const videoRef = useRef(null);
  const overlayRef = useRef(null);
  const statusRef = useRef({ faceVisible: false, brushing: false });
  const timesRef = useRef({ brushed: 0, paused: 0, flossed: 0, flossing: false, last: 0, notBrushingSince: 0, reason: null });
  // Numbers only (never a picture), sent to the server after the brush so
  // stops can be looked into: each pause (why, when, how long) and each check.
  const logRef = useRef({ pauses: [], byReason: { face: 0, motion: 0, moving: 0 }, samples: [], tuning: null, threshold: null });
  const stopRef = useRef(() => {});
  const cameraOffRef = useRef(() => {});
  const finishedRef = useRef(false);

  const [settings, setSettings] = useState(null);
  const [phase, setPhase] = useState('starting'); // starting | brushing | done | error
  const [error, setError] = useState('');
  const [brushedMs, setBrushedMs] = useState(0);
  const [flossedMs, setFlossedMs] = useState(0);
  const [flossing, setFlossing] = useState(false);
  const [pause, setPause] = useState('starting'); // null | 'starting' | 'face' | 'motion'
  const [status, setStatus] = useState(null);
  const [cheer, setCheer] = useState(0);
  const [result, setResult] = useState(null);
  const songRef = useRef(null); // { audio, name } once loaded
  const [songName, setSongName] = useState('');
  const [avatar, setAvatar] = useState(null); // { avatar, moves, look }: the kid's own

  // The kid's avatar in their look, if they have one (brushing goes on without it).
  useEffect(() => {
    if (!profile?.id) return;
    api.get(`/api/avatars?kid=${profile.id}`).then((d) => {
      const a = d.avatars.find((x) => x.id === d.chosen);
      if (a) setAvatar({ avatar: a, moves: d.moves, look: d.looks?.[a.id] || null });
    }).catch(() => { /* no avatar this time */ });
  }, [profile?.id]);

  const mainMs = (settings?.mainSeconds ?? 120) * 1000;
  const frontMs = (settings?.frontSeconds ?? 15) * 1000;
  const brushMs = mainMs + frontMs;
  const flossMs = (settings?.flossSeconds ?? 0) * 1000;
  const totalMs = brushMs + flossMs;
  // Parents trying things out (test mode or the test kid) get the numbers and a skip button.
  const practice = testMode || !!profile?.isTest;
  const showInfo = practice || settings?.showTrackingInfo;

  useEffect(() => {
    let cancelled = false;
    let stream = null;
    let stopTracker = null;
    let wakeLock = null;
    let timer = null;

    // The song loads alongside the camera, and plays while brushing counts.
    brushSong(profile, picked).then((song) => {
      if (cancelled || !song) return;
      songRef.current = song;
      setSongName(song.name);
    });

    (async () => {
      try {
        if (!canUseCamera) {
          throw new Error('Brushing uses the camera, so it only works in the Family Track app on a phone or tablet.');
        }
        const [settingsNow, floss, tuning] = await Promise.all([
          api.get('/api/settings'),
          // Flossing time for this brush (0 when it isn't flossing time or
          // they've flossed today). Test mode always flosses.
          testMode || !profile ? null : api.get(`/api/kids/${profile.id}/floss`).catch(() => ({ seconds: 0 })),
          // The kid's own setting from a tracking check, if a grown-up saved one.
          profile && !testMode && !profile.isTest ? api.get(`/api/kids/${profile.id}/brush-tuning`).catch(() => null) : null
        ]);
        if (cancelled) return;
        const s = floss ? { ...settingsNow, flossSeconds: floss.seconds } : settingsNow;
        setSettings(s);
        logRef.current.tuning = tuning;
        try {
          stream = await openCamera();
        } catch {
          throw new Error('The camera is needed for brushing. Ask a grown-up to allow the camera for this app.');
        }
        if (cancelled) return;
        const video = videoRef.current;
        video.srcObject = stream;
        await video.play().catch(() => {});
        stopTracker = await startTracker(video, {
          sensitivity: s.sensitivity,
          tuning,
          onUpdate: (st) => {
            statusRef.current = st;
            const L = logRef.current;
            L.threshold = st.threshold;
            if (st.sample && L.samples.length < MAX_LOG) {
              const x = st.sample;
              // [t, brushed s, detected, moved, moving, d, mouthRaw, mouthAligned, score, brushing, gated, glitch, pause]
              L.samples.push([x.t, Math.round(timesRef.current.brushed / 100) / 10, +x.detected, x.moved, x.moving, x.d, x.mouthRaw, x.mouthAligned,
                x.score, +x.brushing, +!!x.gated, +!!x.glitch, timesRef.current.reason || '']);
            }
            setStatus(st);
            drawOverlay(overlayRef.current, st, testMode || !!profile?.isTest || s.showTrackingInfo);
          }
        });
        if (cancelled) return;
        wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);
        timesRef.current.last = performance.now();
        setPhase('brushing');
        timer = setInterval(() => tick(s), 200);
      } catch (e) {
        if (!cancelled) {
          setError(e.message || 'Something went wrong starting the camera.');
          setPhase('error');
        }
      }
    })();

    // Flossing doesn't use the camera: it goes off as brushing ends.
    cameraOffRef.current = () => {
      stopTracker?.();
      stopTracker = null;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
    };
    stopRef.current = () => {
      songRef.current?.stop();
      clearInterval(timer);
      cameraOffRef.current();
      wakeLock?.release?.().catch(() => {});
    };
    const cheerTimer = setInterval(() => setCheer((c) => c + 1), 7000);
    return () => {
      cancelled = true;
      clearInterval(cheerTimer);
      stopRef.current();
    };
  }, []);

  function tick(s) {
    const t = timesRef.current;
    const now = performance.now();
    const dt = Math.min(now - t.last, 1000);
    t.last = now;
    if (t.flossing) {
      // Just a timer: nothing to check, and the song plays throughout.
      t.flossed += dt;
      songRef.current?.play();
      setFlossedMs(t.flossed);
      if (t.flossed >= s.flossSeconds * 1000) finish(true);
      return;
    }
    const st = statusRef.current;
    let reason = null;
    if (!st.faceVisible) {
      reason = 'face';
    } else if (!st.brushing) {
      t.notBrushingSince ||= now;
      // 'moving': the face itself was moving (head or tablet); 'motion': not
      // enough brushing showed up around the mouth.
      if (now - t.notBrushingSince > GRACE_MS) reason = st.gated ? 'moving' : 'motion';
    } else {
      t.notBrushingSince = 0;
    }
    if (reason) t.paused += dt;
    else t.brushed += dt;
    const L = logRef.current;
    if (reason) {
      L.byReason[reason] += dt;
      const last = L.pauses[L.pauses.length - 1];
      if (t.reason !== reason || !last) {
        const zi = Math.min(3, Math.floor(t.brushed / ((s.mainSeconds * 1000) / 4)));
        L.pauses.push({ at: Math.round(t.brushed / 100) / 10, reason, ms: 0, zone: t.brushed >= s.mainSeconds * 1000 ? 'front' : ZONES[zi].key });
      }
      L.pauses[L.pauses.length - 1].ms += Math.round(dt);
    }
    t.reason = reason;
    // The song plays while brushing counts, and waits while it's paused.
    if (reason) songRef.current?.pause();
    else songRef.current?.play();
    setPause(reason);
    setBrushedMs(t.brushed);
    if (t.brushed >= (s.mainSeconds + s.frontSeconds) * 1000) {
      if (s.flossSeconds > 0) {
        t.flossing = true;
        cameraOffRef.current();
        setPause(null);
        setFlossing(true);
      } else {
        finish(true);
      }
    }
  }

  async function finish(completed) {
    if (finishedRef.current) return;
    finishedRef.current = true;
    stopRef.current();
    const t = timesRef.current;
    const L = logRef.current;
    const sec = (ms) => Math.round(ms / 100) / 10;
    // The numbers log goes up whether or not the brush is saved (a brush
    // stopped early is the most interesting one); it never holds up the kid.
    const sendLog = (sessionId) => {
      if (!profile?.id || !L.samples.length) return;
      api.post(`/api/kids/${profile.id}/brush-log`, {
        sessionId: sessionId ?? null, completed, test: testMode || !!profile.isTest,
        secondsBrushed: sec(t.brushed), secondsPaused: sec(t.paused),
        threshold: L.threshold, tuning: L.tuning, userAgent: navigator.userAgent,
        pauses: L.pauses, samples: L.samples
      }).catch(() => {});
    };
    if (testMode) {
      sendLog(null);
      setResult({ completed, test: true });
      setPhase('done');
      return;
    }
    if (!completed && t.brushed < 10000) {
      sendLog(null);
      return onExit(false);
    }
    try {
      const r = await api.post(`/api/kids/${profile.id}/brush`, {
        completed,
        secondsBrushed: t.brushed / 1000,
        secondsPaused: t.paused / 1000,
        secondsFlossed: t.flossed / 1000,
        pauses: { face: sec(L.byReason.face), motion: sec(L.byReason.motion), moving: sec(L.byReason.moving), count: L.pauses.length }
      });
      sendLog(r?.sessionId);
      if (!completed) return onExit(false);
      setResult(r);
    } catch (e) {
      setResult({ completed, error: e.message });
    }
    setPhase('done');
  }

  function stopEarly() {
    const ask = timesRef.current.flossing ? 'Stop flossing? You need to finish flossing to earn your credits.' : 'Stop brushing? You need to finish to earn your credits.';
    if (practice || window.confirm(ask)) finish(false);
  }

  function skipAhead() {
    const t = timesRef.current;
    if (t.flossing) t.flossed = Math.min(t.flossed + 30000, flossMs - 1000);
    else t.brushed = Math.min(t.brushed + 30000, brushMs - 1000);
  }

  if (phase === 'error') {
    return (
      <div className="center-screen">
        <div className="card narrow">
          <h2>Uh oh</h2>
          <p>{error}</p>
          <button data-back className="btn primary" onClick={() => onExit(false)}>Back</button>
        </div>
      </div>
    );
  }

  if (phase === 'done') return <BrushResult result={result} testMode={testMode} onExit={onExit} />;

  const inFront = brushedMs >= mainMs;
  const zoneIndex = Math.min(3, Math.floor(brushedMs / (mainMs / 4)));
  const zone = inFront ? { key: 'front', label: 'Front teeth' } : ZONES[zoneIndex];
  // Brushing time since this part started: "Start with…" / "Switch!" shows
  // for the first few seconds of each part.
  const intoZone = inFront ? brushedMs - mainMs : brushedMs - zoneIndex * (mainMs / 4);
  const switching = phase === 'brushing' && intoZone < SWITCH_MS;
  // Flossing: the first half for the top teeth, the second for the bottom.
  const flossTop = flossedMs < flossMs / 2;
  const intoFloss = flossTop ? flossedMs : flossedMs - flossMs / 2;
  const flossSwitching = flossing && intoFloss < SWITCH_MS;
  // The clock counts down brushing and flossing together.
  const elapsed = brushedMs + flossedMs;
  const remaining = Math.max(0, Math.ceil((totalMs - elapsed) / 1000));
  const pct = Math.min(1, elapsed / totalMs);
  const R = 46;

  let message;
  if (phase === 'starting') message = 'Getting the camera ready…';
  else if (flossing) {
    if (flossSwitching) message = flossTop ? '🧵 Brushing done! Time to floss: start with the top teeth.' : '🔄 Switch! Now floss the bottom teeth.';
    else message = FLOSS_CHEERS[cheer % FLOSS_CHEERS.length];
  }
  else if (pause === 'face') message = "👀 I can't see you! Look at the camera.";
  else if (pause === 'motion') message = '⏸ Keep that brush moving!';
  else if (pause === 'moving') message = '⏸ Hold your head still!';
  else if (inFront) message = switching ? '🔄 Switch! Close your teeth, big smile, and brush the fronts!' : 'Close your teeth, big smile, and brush the fronts!';
  else if (switching) message = zoneIndex === 0 ? `Start with ${zone.words}!` : `🔄 Switch! Now brush ${zone.words}!`;
  else message = CHEERS[cheer % CHEERS.length];

  return (
    <div className={`brush-screen${pause && phase === 'brushing' ? ' is-paused' : ''}${avatar ? ' with-avatar' : ''}`}>
      <div className="brush-camera">
        <div className="mirror">
          <video ref={videoRef} playsInline muted autoPlay />
          <canvas ref={overlayRef} className="overlay" />
        </div>
        {flossing && <div className="floss-panel"><span>🧵</span>Flossing time</div>}
        <svg className="ring" viewBox="0 0 100 100">
          <circle cx="50" cy="50" r={R} className="ring-track" />
          <circle cx="50" cy="50" r={R} className="ring-fill" strokeDasharray={2 * Math.PI * R}
            strokeDashoffset={2 * Math.PI * R * (1 - pct)} transform="rotate(-90 50 50)" />
        </svg>
      </div>

      {avatar && (
        <div className="brush-avatar">
          <AvatarStage avatar={avatar.avatar} moves={avatar.moves} look={avatar.look} options={AVATAR_OPTIONS} />
        </div>
      )}

      <div className="brush-side">
        {testMode && <div className="test-banner">Test mode — nothing is saved</div>}
        {profile?.isTest && <div className="test-banner">Test kid — earns every time</div>}
        <div className="time">{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</div>
        <MouthMap zone={flossing ? (flossTop ? 'ftop' : 'fbottom') : zone.key} />
        <div className="zone-label">
          {flossing
            ? <>🧵 Floss the <b>{flossTop ? 'top' : 'bottom'}</b> teeth</>
            : <>{zone.label}{zone.side && <> on <b>this side</b> {zone.side === 'left' ? '👈' : '👉'}</>}</>}
        </div>
        <div key={flossing ? (flossSwitching ? `floss-${flossTop}` : 'floss') : pause ? 'pause' : switching ? `switch-${zone.key}` : 'msg'}
          className={`brush-message ${pause ? 'warn' : (flossing ? flossSwitching : switching) ? 'switch' : ''}`}>{message}</div>
        {songName && <div className="brush-song">🎵 {songName}</div>}
        {showInfo && status && !flossing && (
          <div className="tracking-info">
            face {status.faceVisible ? '✓' : '✗'} · mouth {status.mouth.toFixed(1)} · face moving {status.moving.toFixed(2)}
            · counts {status.score.toFixed(1)} / needs {status.threshold} · {status.stepMs.toFixed(0)} ms
          </div>
        )}
        <div className="brush-buttons">
          {practice && <button className="btn" onClick={skipAhead}>Skip 30 s</button>}
          <button data-back className="btn link" onClick={stopEarly}>Stop</button>
        </div>
      </div>
    </div>
  );
}

// Teeth map, drawn as seen in the mirror: the kid's left is on the left.
function MouthMap({ zone }) {
  // ftop / fbottom: flossing the whole top or bottom row.
  const on = (k) => (zone === k || zone === `f${k[0] === 't' ? 'top' : 'bottom'}` ? 'tooth-zone active' : 'tooth-zone');
  return (
    <svg className="mouth-map" viewBox="0 0 200 120">
      <rect x="10" y="8" width="88" height="46" rx="20" className={on('tl')} />
      <rect x="102" y="8" width="88" height="46" rx="20" className={on('tr')} />
      <rect x="10" y="66" width="88" height="46" rx="20" className={on('bl')} />
      <rect x="102" y="66" width="88" height="46" rx="20" className={on('br')} />
      {zone === 'front' && <rect x="62" y="8" width="76" height="104" rx="24" className="tooth-zone active" />}
    </svg>
  );
}

function BrushResult({ result, testMode, onExit }) {
  if (testMode) {
    return (
      <div className="center-screen">
        <div className="card narrow result">
          <div className="result-emoji">{result.completed ? '✅' : '⏹️'}</div>
          <h2>{result.completed ? 'Test brushing finished' : 'Test stopped'}</h2>
          <p>Nothing was saved and no credits were earned.</p>
          <button data-back className="btn primary" onClick={() => onExit(false)}>Back</button>
        </div>
      </div>
    );
  }
  if (result.error) {
    return (
      <div className="center-screen">
        <div className="card narrow result">
          <div className="result-emoji">⭐</div>
          <h2>Great brushing!</h2>
          <p>But I couldn't tell the server: {result.error}</p>
          <button data-back className="btn primary" onClick={() => onExit(false)}>OK</button>
        </div>
      </div>
    );
  }
  const st = result.state;
  const credits = result.credits ?? st?.credits ?? 0;
  const price = st?.piecePrice ?? 200;
  const canBuy = credits >= price;
  const line = streakLine(st?.streak);
  const when = result.item === 'brush_am' ? 'morning' : 'evening';

  return (
    <div className="center-screen">
      <div className="card narrow result celebrate">
        <div className="result-emoji">{result.credit ? '🪙' : '⭐'}</div>
        <h2>Sparkly teeth!</h2>
        {result.credit > 0
          ? <p>You earned <b>+{num(result.credit)} credits</b> for your {when} brushing!</p>
          : result.already
            ? <p>Great job! Your {when} brushing is already ticked off.</p>
            : <p>{st?.nextCreditAt ? `Great job! Brush again after ${clock(st.nextCreditAt)} to earn more credits.` : 'Great job!'}</p>}
        {result.bonusCredit > 0 && <p className="streak-bonus">🔥 Streak bonus! +{num(result.bonusCredit)} more!</p>}
        {result.weekBonus > 0 && <p className="streak-bonus">🏆 A whole week of brushing twice a day! +{num(result.weekBonus)}!</p>}
        {result.dayBonus > 0 && <p className="streak-bonus">⭐ Everything on today’s list done! +{num(result.dayBonus)}!</p>}
        {line && <p className="small">{line}</p>}
        {!result.weekBonus && result.item === 'brush_pm' && weekLine(st?.week) && <p className="small">{weekLine(st.week)}</p>}
        <p>You have <b>{creditWord(credits)}</b>{canBuy ? ' to spend on pieces.' : `. A piece is ${num(price)}.`}</p>
        {canBuy && (
          <button className="btn primary big" onClick={() => onExit('characters')}>{st?.buildCharacters === false ? '🖼️ Pick a background' : '⭐ Pick a character'}</button>
        )}
        <button data-back className={canBuy ? 'btn link' : 'btn primary big'} onClick={() => onExit(false)}>{canBuy ? 'Later' : 'OK'}</button>
      </div>
    </div>
  );
}
