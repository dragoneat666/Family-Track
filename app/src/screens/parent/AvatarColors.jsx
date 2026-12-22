import { useState } from 'react';
import { Sheet } from '../../lists/ui.jsx';

// The grown-up's avatar colors (Kids Setup -> Avatars): an eye, a hair and a
// clothing row for every avatar. Each color in a parts set says which row it
// uses, so kids pick from these instead of each piece's own colors (unless
// the parts viewer sets a piece to its own colors, or none). An empty row:
// each piece's own colors.
// Below them, the finish sets (the Minecraft armor's diamond, copper, iron and
// gold): looks that come with the avatar's files, so they can be renamed here
// but not added.
const ROWS = [
  ['eye', '👁️ Eye colors'],
  ['hair', '💇 Hair colors'],
  ['clothing', '👕 Clothing colors (clothes, shoes, armor, wings…)']
];

export default function AvatarColors({ rows, onSave, finishSets = [], onRenameFinish }) {
  const [adding, setAdding] = useState({ eye: '#3b82f6', hair: '#5b3a29', clothing: '#e53935' });
  const [busy, setBusy] = useState(false);
  // The color that was tapped: { key, hex, value } (value = the new color).
  const [picked, setPicked] = useState(null);
  // The finish being renamed: { set, finish, value }.
  const [naming, setNaming] = useState(null);
  async function rename(value) {
    setBusy(true);
    await onRenameFinish(naming.set.id, naming.finish.id, value.trim());
    setBusy(false);
    setNaming(null);
  }

  async function save(key, list) {
    setBusy(true);
    await onSave({ ...rows, [key]: list });
    setBusy(false);
  }

  const pickedList = picked ? rows?.[picked.key] || [] : [];
  const pickedLabel = picked ? ROWS.find(([k]) => k === picked.key)[1].replace(/ \(.*\)$/, '') : '';
  // Changing a color keeps its place in the row.
  async function change() {
    await save(picked.key, pickedList.map((x) => (x === picked.hex ? picked.value : x)));
    setPicked(null);
  }
  async function takeOut() {
    await save(picked.key, pickedList.filter((x) => x !== picked.hex));
    setPicked(null);
  }

  return (
    <section className="card stack">
      <b>🎨 Avatar colors</b>
      <p className="muted small">The colors kids pick from in Make it mine, for every avatar. Tap a color to change it or take it out.
        An empty row: each piece shows the colors that came with it.</p>
      {ROWS.map(([key, label]) => {
        const list = rows?.[key] || [];
        return (
          <div key={key} className="stack avatar-color-row">
            <span className="small"><b>{label}</b>{!list.length && <span className="muted"> · none yet: each piece’s own colors</span>}</span>
            <div className="creator-swatches">
              {list.map((hex) => (
                <button key={hex} className="creator-swatch" style={{ background: hex }} title={`${hex}: tap to change it or take it out`} disabled={busy}
                  onClick={() => setPicked({ key, hex, value: hex })} />
              ))}
              <input type="color" value={adding[key]} aria-label={`A new ${key} color`}
                onChange={(e) => setAdding({ ...adding, [key]: e.target.value })} />
              <button className="btn small" disabled={busy || list.includes(adding[key]) || list.length >= 30}
                onClick={() => save(key, [...list, adding[key]])}>＋ Add</button>
            </div>
          </div>
        );
      })}
      {finishSets.map((set) => (
        <div key={set.id} className="stack avatar-color-row">
          <span className="small"><b>⛏️ {set.label}</b><span className="muted"> · its looks come with the avatar: tap one to rename it</span></span>
          <div className="creator-swatches">
            {set.options.map((f) => (
              <button key={f.id} className="creator-finish" disabled={busy} title={`${f.label}: tap to rename it`}
                onClick={() => setNaming({ set, finish: f, value: f.label })}>
                <span className="creator-swatch" style={{ background: f.swatch }} />
                <span>{f.label}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      {naming && (
        <Sheet title={`⛏️ ${naming.set.label}: ${naming.finish.fileLabel || naming.finish.label}`} closeLabel="Cancel" onClose={() => setNaming(null)}>
          <form className="stack" onSubmit={(e) => { e.preventDefault(); rename(naming.value); }}>
            <label className="stack small">Its name for kids
              <input value={naming.value} maxLength={30} autoFocus onChange={(e) => setNaming({ ...naming, value: e.target.value })} />
            </label>
            <button className="btn primary" disabled={busy || !naming.value.trim() || naming.value.trim() === naming.finish.label}>Save name</button>
            {naming.finish.fileLabel && (
              <button type="button" className="btn" disabled={busy} onClick={() => rename('')}>Back to “{naming.finish.fileLabel}”</button>
            )}
          </form>
        </Sheet>
      )}
      {picked && (
        <Sheet title={pickedLabel} closeLabel="Cancel" onClose={() => setPicked(null)}>
          <div className="avatar-color-edit">
            <span className="creator-swatch" style={{ background: picked.hex }} title="Now" />
            <span className="muted">→</span>
            <input type="color" value={picked.value} aria-label="The new color"
              onChange={(e) => setPicked({ ...picked, value: e.target.value })} />
          </div>
          {picked.value !== picked.hex && pickedList.includes(picked.value) && (
            <p className="muted small">That color is already in this row.</p>
          )}
          <button className="btn primary" disabled={busy || picked.value === picked.hex || pickedList.includes(picked.value)}
            onClick={change}>Change color</button>
          <button className="btn danger" disabled={busy} onClick={takeOut}>🗑️ Take it out</button>
        </Sheet>
      )}
    </section>
  );
}
