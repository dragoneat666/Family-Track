import { useEffect, useRef, useState } from 'react';
import { api, canUseCamera, clock } from '../api.js';
import { openCamera, startTracker } from '../brush/tracker.js';
import { drawOverlay } from '../brush/overlay.js';
import { brushSong } from '../brush/song.js';

// The brushing session. The countdown only moves while the camera sees the
// kid actually brushing; otherwise it simply waits. In test mode (from the
// parent area) nothing is saved and the tracking numbers are always shown.

// The main time is split evenly over these, in this order (30 s each with
// the usual 2 minutes), then the fronts.
const ZONES = [
  { key: 'tl', label: 'Top teeth', side: 'left', words: 'the top teeth on the left' },
  { key: 'tr', label: 'Top teeth', side: 'right', words: 'the top teeth on the right' },
  { key: 'bl', label: 'Bottom teeth', side: 'left', words: 'the bottom teeth on the left' },
  { key: 'br', label: 'Bottom teeth', side: 'right', words: 'the bottom teeth on the right' }
];
const SWITCH_MS = 5000; // how long "Switch!" stays up (in brushing time)
const CHEERS = ['You\'re doing great!', 'Little circles!', 'Keep it up!', 'Sparkly teeth coming up!', 'Nice and gentle!', 'Brush brush brush!'];
const GRACE_MS = 900; // a short stop doesn't pause right away

export default function Brush({ profile, testMode = false, onExit }) {
  const videoRef = useRef(null);
  const overlayRef = useRef(null);
  const statusRef = useRef({ faceVisible: false, brushing: false });
  const timesRef = useRef({ brushed: 0, paused: 0, last: 0, notBrushingSince: 0 });
  const stopRef = useRef(() => {});
  const finishedRef = useRef(false);

  const [settings, setSettings] = useState(null);
  const [phase, setPhase] = useState('starting'); // starting | brushing | done | error
  const [error, setError] = useState('');
  const [brushedMs, setBrushedMs] = useState(0);
  const [pause, setPause] = useState('starting'); // null | 'starting' | 'face' | 'motion'
  const [status, setStatus] = useState(null);
  const [cheer, setCheer] = useState(0);
  const [result, setResult] = useState(null);
  const songRef = useRef(null); // { audio, name } once loaded
  const [songName, setSongName] = useState('');

  const mainMs = (settings?.mainSeconds ?? 120) * 1000;
  const frontMs = (settings?.frontSeconds ?? 15) * 1000;
  const totalMs = mainMs + frontMs;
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
    brushSong(profile).then((song) => {
      if (cancelled || !song) return;
      songRef.current = song;
      setSongName(song.name);
    });

    (async () => {
      try {
        if (!canUseCamera) {
          throw new Error('Brushing uses the camera, so it only works in the Family Track app on a phone or tablet.');
        }
        const [s, tuning] = await Promise.all([
          api.get('/api/settings'),
          // The kid's own setting from a tracking check, if a grown-up saved one.
          profile && !testMode && !profile.isTest ? api.get(`/api/kids/${profile.id}/brush-tuning`).catch(() => null) : null
        ]);
        if (cancelled) return;
        setSettings(s);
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

    stopRef.current = () => {
      songRef.current?.stop();
      clearInterval(timer);
      stopTracker?.();
      stream?.getTracks().forEach((t) => t.stop());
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
    const st = statusRef.current;
    let reason = null;
    if (!st.faceVisible) {
      reason = 'face';
    } else if (!st.brushing) {
      t.notBrushingSince ||= now;
      if (now - t.notBrushingSince > GRACE_MS) reason = 'motion';
    } else {
      t.notBrushingSince = 0;
    }
    if (reason) t.paused += dt;
    else t.brushed += dt;
    // The song plays while brushing counts, and waits while it's paused.
    if (reason) songRef.current?.pause();
    else songRef.current?.play();
    setPause(reason);
    setBrushedMs(t.brushed);
    if (t.brushed >= (s.mainSeconds + s.frontSeconds) * 1000) finish(true);
  }

  async function finish(completed) {
    if (finishedRef.current) return;
    finishedRef.current = true;
    stopRef.current();
    const t = timesRef.current;
    if (testMode) {
      setResult({ completed, test: true });
      setPhase('done');
      return;
    }
    if (!completed && t.brushed < 10000) return onExit(false);
    try {
      const r = await api.post(`/api/kids/${profile.id}/brush`, {
        completed,
        secondsBrushed: t.brushed / 1000,
        secondsPaused: t.paused / 1000
      });
      if (!completed) return onExit(false);
      setResult(r);
    } catch (e) {
      setResult({ completed, error: e.message });
    }
    setPhase('done');
  }

  function stopEarly() {
    if (practice || window.confirm('Stop brushing? You need to finish to earn a piece.')) finish(false);
  }

  function skipAhead() {
    timesRef.current.brushed = Math.min(timesRef.current.brushed + 30000, totalMs - 1000);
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
  const remaining = Math.max(0, Math.ceil((totalMs - brushedMs) / 1000));
  const pct = Math.min(1, brushedMs / totalMs);
  const R = 46;

  let message;
  if (phase === 'starting') message = 'Getting the camera ready…';
  else if (pause === 'face') message = "👀 I can't see you! Look at the camera.";
  else if (pause === 'motion') message = '⏸ Keep that brush moving!';
  else if (inFront) message = switching ? '🔄 Switch! Close your teeth, big smile, and brush the fronts!' : 'Close your teeth, big smile, and brush the fronts!';
  else if (switching) message = zoneIndex === 0 ? `Start with ${zone.words}!` : `🔄 Switch! Now brush ${zone.words}!`;
  else message = CHEERS[cheer % CHEERS.length];

  return (
    <div className={`brush-screen ${pause && phase === 'brushing' ? 'is-paused' : ''}`}>
      <div className="brush-camera">
        <div className="mirror">
          <video ref={videoRef} playsInline muted autoPlay />
          <canvas ref={overlayRef} className="overlay" />
        </div>
        <svg className="ring" viewBox="0 0 100 100">
          <circle cx="50" cy="50" r={R} className="ring-track" />
          <circle cx="50" cy="50" r={R} className="ring-fill" strokeDasharray={2 * Math.PI * R}
            strokeDashoffset={2 * Math.PI * R * (1 - pct)} transform="rotate(-90 50 50)" />
        </svg>
      </div>

      <div className="brush-side">
        {testMode && <div className="test-banner">Test mode — nothing is saved</div>}
        {profile?.isTest && <div className="test-banner">Test kid — a new piece every time</div>}
        <div className="time">{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</div>
        <MouthMap zone={zone.key} />
        <div className="zone-label">
          {zone.label}{zone.side && <> on <b>this side</b> {zone.side === 'left' ? '👈' : '👉'}</>}
        </div>
        <div key={pause ? 'pause' : switching ? `switch-${zone.key}` : 'msg'}
          className={`brush-message ${pause ? 'warn' : switching ? 'switch' : ''}`}>{message}</div>
        {songName && <div className="brush-song">🎵 {songName}</div>}
        {showInfo && status && (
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
  const on = (k) => (zone === k ? 'tooth-zone active' : 'tooth-zone');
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
          <p>Nothing was saved and no pieces were unlocked.</p>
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
  const c = result.state?.character;
  const got = result.unlockedPiece || result.bonusPiece;
  const streak = result.state?.streak;
  // Brushed twice today: how the streak stands for tomorrow.
  let streakNote = null;
  if (streak?.streakDays > 0 && streak.fullToday) {
    streakNote = streak.days >= streak.streakDays
      ? `🔥 ${streak.days} days in a row! Tomorrow's first brush earns an extra piece.`
      : `🔥 ${streak.days} of ${streak.streakDays} days! Brush twice tomorrow too for a streak.`;
  }
  let note = 'Great job!';
  if (c?.status === 'ready') {
    if (c.complete || !c.nextPiece) note = `You have all of ${c.name}'s pieces!`;
    else if (c.nextPieceAt) note = `Brush again after ${clock(c.nextPieceAt)} to earn the next piece!`;
    else note = 'Keep brushing morning and night to earn the next piece!';
  }
  return (
    <div className="center-screen">
      <div className="card narrow result celebrate">
        <div className="result-emoji">{got ? '🎉' : '⭐'}</div>
        <h2>Sparkly teeth!</h2>
        {got ? (
          <>
            {result.unlockedPiece && (result.unlockedPiece.reveal
              ? <p>✨ Something is hiding under sparkly clouds: <b>{result.unlockedPiece.name}</b>!</p>
              : <p>You unlocked a new piece: <b>{result.unlockedPiece.name}</b></p>)}
            {result.bonusPiece && (
              <p className="streak-bonus">🔥 Streak bonus! {result.unlockedPiece ? 'And an extra piece' : 'An extra piece'}: <b>{result.bonusPiece.name}</b></p>
            )}
            {streakNote && <p className="small">{streakNote}</p>}
            <button className="btn primary big" onClick={() => onExit(true)}>{got.reveal ? 'Find it now!' : result.state?.character?.kind === 'scene' ? 'Put it in now!' : 'Build it now!'}</button>
            <button data-back className="btn link" onClick={() => onExit(false)}>Later</button>
          </>
        ) : (
          <>
            <p>{note}</p>
            {streakNote && <p className="small">{streakNote}</p>}
            <button data-back className="btn primary big" onClick={() => onExit(false)}>OK</button>
          </>
        )}
      </div>
    </div>
  );
}
