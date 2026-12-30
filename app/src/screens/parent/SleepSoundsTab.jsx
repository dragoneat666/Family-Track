import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { photoUrl } from '../../recipes/data.js';
import { useParentCall } from './useParentCall.js';
import { makeLoop, MAX_SECONDS } from '../../sleep/makeLoop.js';
import { MarkNewButton } from '../../news.jsx';

// Kids Setup -> Sleep sounds: the sounds kids pick from to fall asleep to.
// The built-in ones (made by the app) can be renamed and hidden; your own
// (any sound file: a recording of waves, rain, a fan…) are made into a
// smooth loop on this device first, then sent to the server.

const EMOJIS = ['🌊', '🌧️', '⛈️', '🔥', '🌲', '🦗', '🐦', '🏞️', '🐳', '🚂', '💤', '🎵'];
const minutes = (s) => (s >= 60 ? `${Math.round(s / 6) / 10} min` : `${s} s`);
const fileName = (f) => f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'My sound';

export default function SleepSoundsTab({ onAuthLost }) {
  const { error, setError, call } = useParentCall(onAuthLost);
  const [sounds, setSounds] = useState(null);
  const [adding, setAdding] = useState(null); // { file, name, emoji }
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState(null);
  const [playing, setPlaying] = useState(null);
  const audio = useRef(null);

  async function load() {
    const r = await call(() => api.get('/api/sleep-sounds/all'));
    if (r) setSounds(r.sounds);
  }
  useEffect(() => {
    load();
    return () => audio.current?.pause();
  }, []);

  async function listen(s) {
    audio.current?.pause();
    if (playing === s.id) return setPlaying(null);
    setPlaying(s.id);
    const url = await call(() => photoUrl(`/api/sleep-sounds/${s.id}/file?v=${encodeURIComponent(s.version)}`));
    if (!url) return setPlaying(null);
    const a = new Audio(url);
    a.loop = true;
    audio.current = a;
    a.play().catch(() => setPlaying(null));
  }

  async function save(s, body) {
    if (await call(() => api.put(`/api/sleep-sounds/${s.id}`, body))) load();
  }
  async function remove(s) {
    if (!window.confirm(`Delete ${s.name}? Kids won't be able to pick it any more.`)) return;
    if (playing === s.id) { audio.current?.pause(); setPlaying(null); }
    if (await call(() => api.del(`/api/sleep-sounds/${s.id}`))) load();
  }

  async function upload(e) {
    e.preventDefault();
    setBusy('Making it into a loop…');
    setError('');
    try {
      const { wav } = await makeLoop(adding.file);
      setBusy('Sending it…');
      const form = new FormData();
      form.append('sound', wav, 'sound.wav');
      form.append('name', adding.name);
      form.append('emoji', adding.emoji);
      setProgress(0);
      const r = await call(() => api.upload('POST', '/api/sleep-sounds', form, setProgress));
      if (r) {
        setAdding(null);
        load();
      }
    } catch (err) {
      setError(err.message);
    }
    setProgress(null);
    setBusy('');
  }

  return (
    <div className="stack">
      <p className="muted">Kids pick up to 3 of these to play together, with a timer or all night (Sleep sounds on their home screen). On the tablets they keep playing with the screen locked.</p>
      {error && <p className="error">{error}</p>}
      {!sounds && <div className="spinner" />}
      {sounds && (
        <ul className="line-list">
          {sounds.map((s) => (
            <SoundRow key={s.id} s={s} call={call} playing={playing === s.id} onListen={() => listen(s)} onSave={(b) => save(s, b)} onDelete={() => remove(s)} />
          ))}
        </ul>
      )}

      {!adding && (
        <label className="btn" style={{ alignSelf: 'flex-start', cursor: 'pointer' }}>
          ＋ Add a sound
          <input type="file" accept="audio/*,video/*,.mp3,.m4a,.aac,.ogg,.opus,.wav,.flac" hidden
            onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) setAdding({ file: f, name: fileName(f), emoji: '🎵' }); }} />
        </label>
      )}
      {adding && (
        <form className="card stack" onSubmit={upload}>
          <h3>Add a sound</h3>
          <p className="muted small">From <b>{adding.file.name}</b>. Quiet bits at the start and end are cut off, it's made into a smooth loop and as loud as the others. Up to {MAX_SECONDS / 60} minutes is kept.</p>
          <input value={adding.name} maxLength={40} onChange={(e) => setAdding({ ...adding, name: e.target.value })} placeholder="Name (what kids see)" />
          <div className="row wrap">
            {EMOJIS.map((em) => (
              <button type="button" key={em} className={`btn${adding.emoji === em ? ' primary' : ''}`} onClick={() => setAdding({ ...adding, emoji: em })}>{em}</button>
            ))}
          </div>
          <div className="row">
            <button className="btn primary" disabled={!!busy || !adding.name.trim()}>{busy || 'Add it'}{progress != null && progress < 1 ? ` ${Math.round(progress * 100)}%` : ''}</button>
            <button type="button" className="btn" disabled={!!busy} onClick={() => setAdding(null)}>Cancel</button>
          </div>
        </form>
      )}
      <p className="muted small">Free recordings you can use: search for "CC0" sounds (no credit needed) on sites like Freesound. A few minutes of steady sound loops best.</p>
    </div>
  );
}

function SoundRow({ s, call, playing, onListen, onSave, onDelete }) {
  const [name, setName] = useState(null); // while renaming
  return (
    <li className={`row wrap${s.hidden ? ' muted' : ''}`}>
      {name !== null ? (
        <input className="line-text" autoFocus maxLength={40} value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => { if (name.trim() && name !== s.name) onSave({ name }); setName(null); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') setName(null);
          }} />
      ) : (
        <span className="line-text">{s.emoji} {s.name}<small className="muted"> · {s.builtin ? 'built-in' : 'yours'} · {minutes(s.seconds)} loop{s.hidden ? ' · hidden from kids' : ''}</small></span>
      )}
      <button className="btn small" onClick={onListen} aria-label={playing ? 'Stop' : 'Listen'}>{playing ? '■' : '▶'}</button>
      <button className="btn small" onMouseDown={(e) => e.preventDefault()} onClick={() => setName(name === null ? s.name : null)} aria-label="Rename">✏️</button>
      <button className="btn small" onClick={() => onSave({ hidden: !s.hidden })}>{s.hidden ? '👁️ Show' : '🙈 Hide'}</button>
      {!s.hidden && <MarkNewButton kind="sleep" item={s.id} call={call} />}
      {!s.builtin && <button className="btn small danger" onClick={onDelete} aria-label="Delete">✕</button>}
    </li>
  );
}
