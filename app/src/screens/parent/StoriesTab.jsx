import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useParentCall } from './useParentCall.js';
import { MarkNewButton } from '../../news.jsx';
import { Cover, byLine, lengthText } from '../../sleep/StoriesScreen.jsx';

// Kids Setup -> Stories: the bedtime stories kids pick from. Each one comes
// from any audio or video file (only the sound is kept, made about as loud
// as the others), with its name, author, narrator and a picture of the
// book. Getting the sound ready takes a minute or two for a long video.

// A file's name as a story name: no ".mp4", "(site.net)", #tags or emoji.
const nameOf = (f) => f.name.replace(/\.[^.]+$/, '').replace(/\([^)]*\)/g, ' ').replace(/#\w+/g, ' ')
  .replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u200d\uFE0F]/gu, ' ').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

export default function StoriesTab({ onAuthLost }) {
  const { error, setError, call } = useParentCall(onAuthLost);
  const [stories, setStories] = useState(null);
  const [form, setForm] = useState(null); // { id?, file?, name, author, narrator, cover?, coverUrl?, dropCover? }
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState(null);
  const [playing, setPlaying] = useState(null);
  const audio = useRef(null);

  async function load() {
    const r = await call(() => api.get('/api/stories/all'));
    if (r) setStories(r.stories);
  }
  useEffect(() => {
    load();
    return () => stopListening();
  }, []);
  // While one is being got ready, check on it every few seconds.
  const making = stories?.some((s) => s.status === 'making');
  useEffect(() => {
    if (!making) return undefined;
    const t = setInterval(() => api.get('/api/stories/all').then((r) => setStories(r.stories)).catch(() => {}), 3000);
    return () => clearInterval(t);
  }, [making]);

  function stopListening() {
    const a = audio.current;
    if (a) {
      a.pause();
      if (a.src.startsWith('blob:')) URL.revokeObjectURL(a.src);
    }
    audio.current = null;
  }
  async function listen(s) {
    stopListening();
    if (playing === s.id) return setPlaying(null);
    setPlaying(s.id);
    const url = await call(async () => {
      const res = await fetch(api.url(`/api/stories/${s.id}/file?v=${encodeURIComponent(s.version)}`), { headers: api.authHeaders() });
      if (!res.ok) throw new Error(`The server said ${res.status}`);
      return URL.createObjectURL(await res.blob());
    });
    if (!url) return setPlaying(null);
    const a = new Audio(url);
    audio.current = a;
    a.onended = () => setPlaying(null);
    a.play().catch(() => setPlaying(null));
  }

  function pickCover(file) {
    if (form.coverUrl) URL.revokeObjectURL(form.coverUrl);
    setForm({ ...form, cover: file, coverUrl: file ? URL.createObjectURL(file) : null, dropCover: false });
  }
  function close() {
    if (form?.coverUrl) URL.revokeObjectURL(form.coverUrl);
    setForm(null);
  }

  async function save(e) {
    e.preventDefault();
    setError('');
    const fields = { name: form.name.trim(), author: form.author.trim(), narrator: form.narrator.trim() };
    if (!form.id) {
      const body = new FormData();
      body.append('name', fields.name);
      body.append('author', fields.author);
      body.append('narrator', fields.narrator);
      if (form.cover) body.append('cover', form.cover, form.cover.name);
      body.append('story', form.file, form.file.name);
      setBusy('Sending it…');
      setProgress(0);
      const r = await call(() => api.upload('POST', '/api/stories', body, setProgress));
      setProgress(null);
      setBusy('');
      if (r) { close(); load(); }
      return;
    }
    setBusy('Saving…');
    let ok = await call(() => api.put(`/api/stories/${form.id}`, fields));
    if (ok && form.cover) {
      const body = new FormData();
      body.append('cover', form.cover, form.cover.name);
      ok = await call(() => api.upload('POST', `/api/stories/${form.id}/cover`, body));
    } else if (ok && form.dropCover) ok = await call(() => api.del(`/api/stories/${form.id}/cover`));
    setBusy('');
    if (ok) { close(); load(); }
  }

  async function setHidden(s, hidden) {
    if (await call(() => api.put(`/api/stories/${s.id}`, { hidden }))) load();
  }
  async function remove(s) {
    if (!window.confirm(`Delete ${s.name}? Kids won't be able to play it any more.`)) return;
    if (playing === s.id) { stopListening(); setPlaying(null); }
    if (await call(() => api.del(`/api/stories/${s.id}`))) load();
  }

  const editing = form && stories?.find((s) => s.id === form.id);

  return (
    <div className="stack">
      <p className="muted">Kids pick these on <b>📖 Bedtime stories</b> on their home screen. Each has a sleep timer (20 minutes unless they pick another), and on the tablets it keeps playing with the screen locked, next to any sleep sounds.</p>
      {error && <p className="error">{error}</p>}
      {!stories && <div className="spinner" />}
      {stories && !stories.length && !form && <p className="muted">No stories yet.</p>}
      {stories?.length > 0 && (
        <ul className="line-list">
          {stories.map((s) => (
            <li key={s.id} className={`row wrap story-row${s.hidden ? ' muted' : ''}`}>
              <Cover story={s} />
              <span className="line-text">
                {s.name}
                <small className="muted">
                  {byLine(s) && <> · {byLine(s)}</>}
                  {s.status === 'ready' && <> · {lengthText(s.seconds)}</>}
                  {s.status === 'making' && <> · getting it ready… {Math.round((s.progress || 0) * 100)}%</>}
                  {s.hidden && <> · hidden from kids</>}
                </small>
                {s.status === 'failed' && <small className="error"> {s.error}</small>}
              </span>
              {s.status === 'ready' && <button className="btn small" onClick={() => listen(s)} aria-label={playing === s.id ? 'Stop' : 'Listen'}>{playing === s.id ? '■' : '▶'}</button>}
              <button className="btn small" onClick={() => setForm({ id: s.id, name: s.name, author: s.author, narrator: s.narrator })} aria-label="Edit">✏️</button>
              <button className="btn small" onClick={() => setHidden(s, !s.hidden)}>{s.hidden ? '👁️ Show' : '🙈 Hide'}</button>
              {!s.hidden && s.status === 'ready' && <MarkNewButton kind="story" item={s.id} call={call} />}
              <button className="btn small danger" onClick={() => remove(s)} aria-label="Delete">✕</button>
            </li>
          ))}
        </ul>
      )}

      {!form && (
        <label className="btn" style={{ alignSelf: 'flex-start', cursor: 'pointer' }}>
          ＋ Add a story
          <input type="file" accept="audio/*,video/*,.mp3,.m4a,.m4b,.aac,.ogg,.opus,.wav,.flac,.mp4,.mkv,.webm,.mov" hidden
            onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) setForm({ file: f, name: nameOf(f), author: '', narrator: '' }); }} />
        </label>
      )}

      {form && (
        <form className="card stack" onSubmit={save}>
          <h3>{form.id ? 'Change the story' : 'Add a story'}</h3>
          {form.file && <p className="muted small">From <b>{form.file.name}</b> ({Math.round(form.file.size / 1048576)} MB). Only the sound is kept{/^video\//.test(form.file.type) ? ', not the video' : ''}.</p>}
          <label className="stack tight">
            <span className="small">Name (what kids see)</span>
            <input value={form.name} maxLength={80} required onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="stack tight">
            <span className="small">Author</span>
            <input value={form.author} maxLength={80} onChange={(e) => setForm({ ...form, author: e.target.value })} placeholder="Who wrote it" />
          </label>
          <label className="stack tight">
            <span className="small">Narrator</span>
            <input value={form.narrator} maxLength={80} onChange={(e) => setForm({ ...form, narrator: e.target.value })} placeholder="Who reads it" />
          </label>
          <div className="row wrap">
            <span className="story-cover">
              {form.coverUrl ? <img src={form.coverUrl} alt="" />
                : editing?.thumb && !form.dropCover ? <Cover story={editing} /> : <span className="story-cover-none">📖</span>}
            </span>
            <label className="btn" style={{ cursor: 'pointer' }}>
              🖼️ {form.coverUrl || (editing?.thumb && !form.dropCover) ? 'Another picture' : 'Picture of the book'}
              <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) pickCover(f); }} />
            </label>
            {(form.coverUrl || (editing?.thumb && !form.dropCover)) && (
              <button type="button" className="btn" onClick={() => { pickCover(null); setForm((f) => ({ ...f, cover: null, coverUrl: null, dropCover: true })); }}>No picture</button>
            )}
          </div>
          <div className="row">
            <button className="btn primary" disabled={!!busy || !form.name.trim()}>
              {busy || (form.id ? 'Save' : 'Add it')}{progress != null && progress < 1 ? ` ${Math.round(progress * 100)}%` : ''}
            </button>
            <button type="button" className="btn" disabled={!!busy} onClick={close}>Cancel</button>
          </div>
          {!form.id && <p className="muted small">After it's sent, the server gets the sound ready (a minute or two for a long video); it shows up for the kids when that's done.</p>}
        </form>
      )}
    </div>
  );
}
