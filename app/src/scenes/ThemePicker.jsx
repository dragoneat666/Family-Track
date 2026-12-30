import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Sheet } from '../lists/ui.jsx';
import SceneThumb from './SceneThumb.jsx';
import { NewMark, useSeen } from '../news.jsx';

// Picking the songs a kid brushes to ("Transformers"): the groups a grown-up
// put songs in (Kids Setup -> Songs), each with one of its backgrounds when
// it has any. (In the code and database it's still the kid's "theme".)
export default function ThemePicker({ profile, current, news, onPicked, onClose }) {
  const [themes, setThemes] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get(`/api/kids/${profile.id}/themes?songs=1`).then((r) => setThemes(r.themes)).catch((e) => setError(e.message));
  }, [profile.id]);

  // Groups with new songs are marked till they've had this open.
  useSeen(news, 'songgroup', themes && [...news.all('songgroup')]);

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
    <Sheet title="🎵 Brushing songs" onClose={onClose} closeLabel="Close" wide>
      <p>Pick the songs you brush to.</p>
      {error && <p className="error">{error}</p>}
      {!themes && !error && <div className="spinner" />}
      {themes && !themes.length && <p className="muted">No songs yet. Ask a grown-up to add some!</p>}
      <div className="bg-grid">
        {themes?.map((t) => (
          <button key={t.id} className={`bg-tile${current?.id === t.id ? ' active' : ''}`} disabled={saving} onClick={() => pick(t.id)}>
            {t.picture ? <SceneThumb character={t.picture} /> : <span className="char-emoji theme-songs-emoji">🎵</span>}
            <span>{current?.id === t.id ? '✓ ' : ''}{t.name}</span>
            <small className="muted">{t.songs === 1 ? '1 song' : `${t.songs} songs`}</small>
            {news.group(t.id) && <NewMark corner />}
          </button>
        ))}
      </div>
    </Sheet>
  );
}
