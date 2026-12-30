import { useState } from 'react';
import { api } from '../api.js';
import { Sheet } from '../lists/ui.jsx';
import { AuthImg } from './AvatarCreator.jsx';

// A kid's avatar presets: avatars in a look they kept under a name, with a
// picture of each. Tap one to put it on; "Save what I'm wearing" keeps the
// one they have on now. Used from My avatar and before brushing.
// data: what /api/avatars?kid= gave (onData gets the new one after a change);
// takePicture(): a PNG of the avatar as it stands (or null); naming: start by
// asking the name (straight after Make it mine).
export default function Presets({ profile, data, onData, takePicture, naming: startNaming = false, onClose }) {
  const [name, setName] = useState(startNaming ? '' : null); // being typed
  const [editing, setEditing] = useState(false); // rename and delete buttons
  const [renaming, setRenaming] = useState(null); // { id, name }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const presets = data.presets || [];
  const base = `/api/avatars/kid/${profile.id}/presets`;
  const wearing = presets.find((p) => p.id === data.preset);

  async function go(fn) {
    setBusy(true);
    setError('');
    setNote('');
    try {
      return await fn();
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  function save(e) {
    e.preventDefault();
    const called = name.trim();
    if (!called) { setError('Give it a name'); return; }
    const same = presets.find((p) => p.name.toLowerCase() === called.toLowerCase());
    if (same && !window.confirm(`You already have one called ${same.name}. Change it to what you're wearing now?`)) return;
    go(async () => {
      const form = new FormData();
      form.append('name', called);
      if (same) form.append('replace', '1');
      const picture = await Promise.resolve(takePicture?.()).catch(() => null);
      if (picture) form.append('picture', picture, 'preset.png');
      onData(await api.upload('POST', base, form));
      setName(null);
      setNote(`Saved ${called}!`);
    });
  }

  const wear = (p) => go(async () => {
    const r = await api.post(`${base}/${p.id}/wear`);
    onData(r);
    if (r.missing?.length) setNote(`${p.name} is on, without the ${r.missing.join(' and the ')}: ${r.missing.length === 1 ? "it isn't" : "they aren't"} yours right now.`);
    else onClose();
  });

  function remove(p) {
    if (!window.confirm(`Delete ${p.name}? Your pieces stay yours.`)) return;
    go(async () => onData(await api.del(`${base}/${p.id}`)));
  }

  function rename(e) {
    e.preventDefault();
    go(async () => {
      onData(await api.put(`${base}/${renaming.id}`, { name: renaming.name }));
      setRenaming(null);
    });
  }

  return (
    <Sheet title="⭐ My presets" onClose={onClose} closeLabel="Close" wide>
      {error && <p className="error">{error}</p>}
      {note && <p className="preset-note">{note}</p>}
      {name === null ? (
        <div className="row wrap">
          <button className="btn primary big" disabled={busy} onClick={() => { setName(''); setNote(''); }}>⭐ Save what I'm wearing</button>
          {wearing && <span className="muted">You have <b>{wearing.name}</b> on.</span>}
        </div>
      ) : (
        <form className="row wrap preset-name" onSubmit={save}>
          <input autoFocus maxLength={30} placeholder="Name it (e.g. Battle armor)" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="btn" onClick={() => { setName(null); setError(''); }}>Cancel</button>
        </form>
      )}
      {!presets.length && name === null && <p className="muted">No presets yet. Dress your avatar up, then save it here to put it on again any time.</p>}
      <div className="preset-grid">
        {presets.map((p) => (
          <div key={p.id} className={`preset-tile${p.id === data.preset ? ' active' : ''}`}>
            <button className="preset-wear" disabled={busy} onClick={() => wear(p)} title={`Put on ${p.name}`}>
              {p.picture ? <AuthImg src={api.url(p.picture)} alt="" /> : <span className="creator-noimg">🧍</span>}
              <span className="preset-label">{p.id === data.preset ? '✓ ' : ''}{p.name}</span>
            </button>
            {editing && (renaming?.id === p.id ? (
              <form className="row preset-name" onSubmit={rename}>
                <input autoFocus maxLength={30} value={renaming.name} onChange={(e) => setRenaming({ id: p.id, name: e.target.value })} />
                <button className="btn small primary" disabled={busy}>OK</button>
              </form>
            ) : (
              <div className="row preset-buttons">
                <button className="btn small" onClick={() => setRenaming({ id: p.id, name: p.name })}>✏️ Name</button>
                <button className="btn small danger" onClick={() => remove(p)} aria-label={`Delete ${p.name}`}>✕</button>
              </div>
            ))}
          </div>
        ))}
      </div>
      {presets.length > 0 && (
        <button className="btn small preset-edit" onClick={() => { setEditing((x) => !x); setRenaming(null); }}>{editing ? 'Done changing' : '✏️ Change names or delete'}</button>
      )}
    </Sheet>
  );
}

// A picture of the whole avatar on a stage (its AvatarScene in sceneRef), for
// a preset: waits a little for one that's still loading.
export async function presetPicture(sceneRef, ready) {
  for (let i = 0; i < 40 && !(sceneRef.current?.vrm && ready()); i++) await new Promise((r) => setTimeout(r, 200));
  return sceneRef.current?.vrm ? sceneRef.current.snapshot('body', { size: 512, turn: 0.35, margin: 1.08 }) : null;
}
