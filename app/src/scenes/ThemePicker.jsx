import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Sheet } from '../lists/ui.jsx';
import SceneThumb from './SceneThumb.jsx';

// Picking a theme ("Transformers"): the songs a kid brushes to come from it.
// The themes are the groups of backgrounds (puzzles) a grown-up made.
export default function ThemePicker({ profile, current, onPicked, onClose }) {
  const [themes, setThemes] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get(`/api/kids/${profile.id}/themes`).then((r) => setThemes(r.themes)).catch((e) => setError(e.message));
  }, [profile.id]);

  async function pick(id) {
    setSaving(true);
    setError('');
    try {
      onPicked((await api.put(`/api/kids/${profile.id}/theme`, { themeId: id })).theme);
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  }

  return (
    <Sheet title="🎵 Choose a theme" onClose={onClose} closeLabel="Close" wide>
      <p>Your theme picks the songs you brush to.</p>
      {error && <p className="error">{error}</p>}
      {!themes && !error && <div className="spinner" />}
      {themes && !themes.length && <p className="muted">No themes yet. Ask a grown-up to add some!</p>}
      <div className="bg-grid">
        {themes?.map((t) => (
          <button key={t.id} className={`bg-tile${current?.id === t.id ? ' active' : ''}`} disabled={saving} onClick={() => pick(t.id)}>
            <SceneThumb character={t.picture} />
            <span>{current?.id === t.id ? '✓ ' : ''}{t.name}</span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
