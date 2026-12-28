import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useParentCall } from './useParentCall.js';
import { Photo, dayText } from '../../kids/PicturesScreen.jsx';

// Kids Setup -> Pictures: photos for the kids' tablets. Every kid sees all of
// them on 📸 Pictures (the tile shows up once there's one, with how many are
// new to them); they can only look. Pick several at once, with a caption for
// the lot if you like. Each one is made tablet-sized on the server.

export default function PicturesTab({ onAuthLost }) {
  const { error, setError, call } = useParentCall(onAuthLost);
  const [pictures, setPictures] = useState(null);
  const [form, setForm] = useState(null); // { files, previews, caption }
  const [progress, setProgress] = useState(null);
  const [editing, setEditing] = useState(null); // { id, caption }

  async function load() {
    const r = await call(() => api.get('/api/pictures'));
    if (r) setPictures(r.pictures);
  }
  useEffect(() => { load(); }, []);

  function pick(list) {
    const files = [...list].slice(0, 30);
    if (!files.length) return;
    if (list.length > 30) setError('Up to 30 at a time: the first 30 are ready to send.');
    else setError('');
    setForm({ files, previews: files.map((f) => URL.createObjectURL(f)), caption: '' });
  }
  function close() {
    form?.previews.forEach((u) => URL.revokeObjectURL(u));
    setForm(null);
  }

  async function send(e) {
    e.preventDefault();
    const body = new FormData();
    body.append('caption', form.caption.trim());
    form.files.forEach((f) => body.append('pictures', f, f.name));
    setProgress(0);
    const r = await call(() => api.upload('POST', '/api/pictures', body, setProgress));
    setProgress(null);
    if (!r) return;
    close();
    if (r.skipped?.length) setError(`${r.skipped.length === 1 ? `${r.skipped[0]} couldn't be read, so it was` : `${r.skipped.length} couldn't be read, so they were`} skipped.`);
    load();
  }

  async function saveCaption(e) {
    e.preventDefault();
    if (await call(() => api.put(`/api/pictures/${editing.id}`, { caption: editing.caption }))) {
      setEditing(null);
      load();
    }
  }
  async function remove(p) {
    if (!window.confirm('Delete this picture? The kids won’t see it any more.')) return;
    if (await call(() => api.del(`/api/pictures/${p.id}`))) load();
  }

  return (
    <div className="stack">
      <p className="muted">The kids see these on <b>📸 Pictures</b> on their home screen, newest first, with a “new” badge until they’ve looked. Every kid sees all of them, and they can only look.</p>
      {error && <p className="error">{error}</p>}

      {!form && (
        <label className="btn primary" style={{ alignSelf: 'flex-start', cursor: 'pointer' }}>
          ＋ Send pictures
          <input type="file" accept="image/*" multiple hidden onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
        </label>
      )}

      {form && (
        <form className="card stack" onSubmit={send}>
          <h3>Send {form.files.length === 1 ? 'this picture' : `these ${form.files.length} pictures`}</h3>
          <div className="picture-picks">
            {form.previews.map((u) => <img key={u} src={u} alt="" />)}
          </div>
          <label className="stack tight">
            <span className="small">Caption (optional{form.files.length > 1 ? ', goes on all of them' : ''})</span>
            <input value={form.caption} maxLength={120} placeholder="Like: Grandma’s birthday" onChange={(e) => setForm({ ...form, caption: e.target.value })} />
          </label>
          <div className="row">
            <button className="btn primary" disabled={progress != null}>
              {progress == null ? 'Send' : progress < 1 ? `Sending… ${Math.round(progress * 100)}%` : 'Getting them ready…'}
            </button>
            <button type="button" className="btn" disabled={progress != null} onClick={close}>Cancel</button>
          </div>
        </form>
      )}

      {!pictures && <div className="spinner" />}
      {pictures && !pictures.length && !form && <p className="muted">No pictures yet. The kids’ Pictures button shows up once you send one.</p>}
      {pictures?.length > 0 && (
        <div className="picture-admin">
          {pictures.map((p) => (
            <div key={p.id} className="picture-admin-item card">
              <Photo path={p.thumb} />
              {editing?.id === p.id ? (
                <form className="stack tight" onSubmit={saveCaption}>
                  <input value={editing.caption} maxLength={120} autoFocus placeholder="Caption" onChange={(e) => setEditing({ ...editing, caption: e.target.value })} />
                  <div className="row">
                    <button className="btn small primary">Save</button>
                    <button type="button" className="btn small" onClick={() => setEditing(null)}>Cancel</button>
                  </div>
                </form>
              ) : (
                <>
                  <span className="picture-admin-text">
                    {p.caption ? <b>{p.caption}</b> : <span className="muted">No caption</span>}
                    <small className="muted">{dayText(p.at)}</small>
                  </span>
                  <div className="row">
                    <button className="btn small" onClick={() => setEditing({ id: p.id, caption: p.caption })} aria-label="Change the caption">✏️</button>
                    <button className="btn small danger" onClick={() => remove(p)} aria-label="Delete">✕</button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
