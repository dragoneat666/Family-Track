import { useState } from 'react';

// The grown-up's avatar colors (Kids Setup -> Avatars): an eye, a hair and a
// clothing row for every avatar. Each color in a parts set says which row it
// uses, so kids pick from these instead of each piece's own colors (unless
// the parts viewer sets a piece to its own colors, or none). An empty row:
// each piece's own colors.
const ROWS = [
  ['eye', '👁️ Eye colors'],
  ['hair', '💇 Hair colors'],
  ['clothing', '👕 Clothing colors (clothes, shoes, armor, wings…)']
];

export default function AvatarColors({ rows, onSave }) {
  const [adding, setAdding] = useState({ eye: '#3b82f6', hair: '#5b3a29', clothing: '#e53935' });
  const [busy, setBusy] = useState(false);

  async function save(key, list) {
    setBusy(true);
    await onSave({ ...rows, [key]: list });
    setBusy(false);
  }

  return (
    <section className="card stack">
      <b>🎨 Avatar colors</b>
      <p className="muted small">The colors kids pick from in Make it mine, for every avatar. Tap a color to take it out.
        An empty row: each piece shows the colors that came with it.</p>
      {ROWS.map(([key, label]) => {
        const list = rows?.[key] || [];
        return (
          <div key={key} className="stack avatar-color-row">
            <span className="small"><b>{label}</b>{!list.length && <span className="muted"> · none yet: each piece’s own colors</span>}</span>
            <div className="creator-swatches">
              {list.map((hex) => (
                <button key={hex} className="creator-swatch" style={{ background: hex }} title={`${hex}: tap to take it out`} disabled={busy}
                  onClick={() => save(key, list.filter((x) => x !== hex))} />
              ))}
              <input type="color" value={adding[key]} aria-label={`A new ${key} color`}
                onChange={(e) => setAdding({ ...adding, [key]: e.target.value })} />
              <button className="btn small" disabled={busy || list.includes(adding[key]) || list.length >= 30}
                onClick={() => save(key, [...list, adding[key]])}>＋ Add</button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
