import { useEffect, useRef, useState } from 'react';
import { api, isNative } from '../api.js';
import { play, stop, playerState, onPlayerState, soundKey, battery } from './player.js';
import { NewMark, useNews, useSeen } from '../news.jsx';

// A kid's sleep sounds: pick up to MAX sounds (waves, rain, a fan, …), set
// each one's volume, pick when it turns off (it fades out over the last
// minute) or all night, and play. It keeps playing after they leave this
// screen or lock the tablet; "Dim the screen" turns this screen dark.
// Their last mix and timer are kept on the tablet.

const MAX = 3;
const TIMERS = [
  { min: 15, label: '15 min' },
  { min: 30, label: '30 min' },
  { min: 60, label: '1 hour' },
  { min: 120, label: '2 hours' },
  { min: 0, label: 'All night' }
];
const soundsKey = () => `ft.sleep.sounds.${api.serverUrl}`;
const mixKey = (profile) => `ft.sleep.mix.${api.serverUrl}|${profile.id}`;
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const keep = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* fine */ } };
const timeText = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function usePlayer() {
  const [s, setS] = useState(playerState);
  useEffect(() => onPlayerState(setS), []);
  return s;
}

export default function SleepScreen({ profile, onExit }) {
  const [sounds, setSounds] = useState(() => read(soundsKey(), null));
  const [saved, setSaved] = useState(() => read(mixKey(profile), { mix: [], timer: 0 }));
  const [note, setNote] = useState('');
  const [dark, setDark] = useState(false);
  const [unrestricted, setUnrestricted] = useState(true);
  const player = usePlayer();
  const [, tick] = useState(0);

  useEffect(() => {
    api.get('/api/sleep-sounds').then((r) => {
      setSounds(r.sounds);
      keep(soundsKey(), r.sounds);
    }).catch(() => { /* no server: the kept list */ });
    battery.status().then((b) => setUnrestricted(b.unrestricted));
    const t = setInterval(() => tick((n) => n + 1), 30000);
    const back = () => { if (!document.hidden) battery.status().then((b) => setUnrestricted(b.unrestricted)); };
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);

  const news = useNews(profile);
  useSeen(news, 'sleep', sounds?.map((s) => s.id));

  const byId = new Map((sounds || []).map((s) => [s.id, s]));
  // Sounds that are gone (deleted or hidden) drop out of the mix.
  const mix = saved.mix.filter((m) => byId.has(m.id));
  const playingHere = player.playing && mix.length > 0 && mix.every((m) => player.keys.includes(soundKey(byId.get(m.id))));

  // While playing, every change goes straight to the player (volume
  // changes at most every 150 ms).
  const pending = useRef(null);
  function apply(next, { now = false } = {}) {
    setSaved(next);
    keep(mixKey(profile), next);
    if (!player.playing) return;
    clearTimeout(pending.current);
    const go = () => start(next, { keepTimer: true });
    if (now) go();
    else pending.current = setTimeout(go, 150);
  }

  function start(s = saved, { keepTimer = false } = {}) {
    const list = s.mix.filter((m) => byId.has(m.id));
    if (!list.length) return;
    const stopAt = keepTimer && player.playing ? (s.timer ? player.stopAt || Date.now() + s.timer * 60000 : 0) : s.timer ? Date.now() + s.timer * 60000 : 0;
    play(list.map((m) => ({ sound: byId.get(m.id), volume: m.volume })), stopAt).catch((e) => setNote(e.message));
  }

  function toggle(sound) {
    setNote('');
    const on = mix.some((m) => m.id === sound.id);
    if (!on && mix.length >= MAX) {
      setNote(`Up to ${MAX} at once: tap one that's on to take it off.`);
      return;
    }
    const next = { ...saved, mix: on ? mix.filter((m) => m.id !== sound.id) : [...mix, { id: sound.id, volume: 0.7 }] };
    if (player.playing && !next.mix.length) {
      apply(next);
      stop();
      return;
    }
    apply(next, { now: true });
  }

  function setTimer(min) {
    const next = { ...saved, timer: min };
    setSaved(next);
    keep(mixKey(profile), next);
    if (player.playing) start(next);
  }

  const left = player.playing && player.stopAt ? Math.max(0, Math.round((player.stopAt - Date.now()) / 60000)) : null;
  const status = !player.playing ? null
    : player.loading.length ? 'Getting the sounds… (only the first time)'
    : player.stopAt ? `Playing · turns off at ${timeText(player.stopAt)} (${left} min)` : 'Playing all night';
  const errors = Object.values(player.errors || {});

  if (dark) {
    return (
      <div className="sleep-dark" onClick={() => setDark(false)}>
        <span className="sleep-dark-moon">🌙</span>
        {status && <span className="sleep-dark-note">{player.stopAt ? `Turns off at ${timeText(player.stopAt)}` : 'All night'}</span>}
        <span className="sleep-dark-note small">Tap to wake the screen</span>
      </div>
    );
  }

  return (
    <div className="kid-page sleep-page" style={{ '--c': profile.color }}>
      <header className="kid-page-header">
        <button data-back className="btn" onClick={onExit}>← Back</button>
        <h1>🌙 Sleep sounds</h1>
      </header>

      {!sounds && <div className="spinner" />}
      {sounds && !sounds.length && <p className="muted">No sounds yet. Ask a grown-up to add some.</p>}

      {sounds?.length > 0 && (
        <>
          <div className="sleep-grid">
            {sounds.map((s) => {
              const on = mix.some((m) => m.id === s.id);
              return (
                <button key={s.id} className={`sleep-tile${on ? ' on' : ''}`} onClick={() => toggle(s)}>
                  <span className="sleep-emoji">{s.emoji}</span>
                  <span>{s.name}</span>
                  {on && <span className="sleep-check">✓</span>}
                  {news.isNew('sleep', s.id) && <NewMark corner />}
                </button>
              );
            })}
          </div>
          {note && <p className="sleep-note">{note}</p>}

          {mix.length > 0 && (
            <div className="sleep-volumes">
              {mix.map((m) => {
                const s = byId.get(m.id);
                return (
                  <label key={m.id} className="sleep-volume">
                    <span className="sleep-volume-name">{s.emoji} {s.name}</span>
                    <input type="range" min="0.05" max="1" step="0.01" value={m.volume}
                      onChange={(e) => apply({ ...saved, mix: mix.map((x) => (x.id === m.id ? { ...x, volume: Number(e.target.value) } : x)) })} />
                  </label>
                );
              })}
            </div>
          )}

          <div className="sleep-timers">
            <span className="sleep-label">Turn off after</span>
            {TIMERS.map((t) => (
              <button key={t.min} className={`btn${saved.timer === t.min ? ' primary' : ''}`} onClick={() => setTimer(t.min)}>{t.label}</button>
            ))}
          </div>

          <div className="sleep-go">
            {player.playing
              ? <button className="btn sleep-big stop" onClick={() => stop()}>⏹ Stop</button>
              : <button className="btn primary sleep-big" disabled={!mix.length} onClick={() => start()}>▶ Play</button>}
            {player.playing && <button className="btn sleep-big" onClick={() => setDark(true)}>🌙 Dim the screen</button>}
          </div>
          {status && <p className="sleep-status">{status}{!playingHere && mix.length ? ' (another mix)' : ''}</p>}
          {errors.length > 0 && <p className="error">{errors[0]}</p>}
          {!mix.length && <p className="muted">Tap a sound (or two or three) to pick it.</p>}

          {isNative && !unrestricted && (
            <div className="card sleep-battery">
              <span>🔋 So the tablet never stops the sounds in the night, a grown-up can tap here once and pick <b>Allow</b>.</span>
              <button className="btn" onClick={() => battery.ask()}>Keep sounds on all night</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
