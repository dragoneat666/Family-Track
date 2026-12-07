import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useParentCall } from './useParentCall.js';
import { SPOTS } from '../../brush/tuning.js';

export default function BrushingTab({ onAuthLost }) {
  const { error, call } = useParentCall(onAuthLost);
  const [settings, setSettings] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    call(() => api.get('/api/settings')).then((s) => s && setSettings(s));
    call(() => api.get('/api/parent/brush-sessions')).then((s) => s && setSessions(s));
  }, []);

  async function save(e) {
    e.preventDefault();
    const s = await call(() => api.put('/api/parent/settings', settings));
    if (s) {
      setSettings(s);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    }
  }

  const set = (k) => (e) => setSettings({ ...settings, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      {settings && (
        <form className="card stack" onSubmit={save}>
          <h3>Brushing rules</h3>
          <label className="inline">Main brushing (seconds)
            <input type="number" min="30" max="600" value={settings.mainSeconds} onChange={set('mainSeconds')} />
          </label>
          <label className="inline">Front teeth after (seconds)
            <input type="number" min="0" max="120" value={settings.frontSeconds} onChange={set('frontSeconds')} />
          </label>
          <label className="inline">New piece every … brushes
            <input type="number" min="1" max="28" value={settings.brushesPerPiece} onChange={set('brushesPerPiece')} />
          </label>
          <label className="inline">Brushes must be at least … hours apart
            <input type="number" min="0" max="24" value={settings.hoursBetween} onChange={set('hoursBetween')} />
          </label>
          <p className="muted small">A brush sooner than that after the last one still gets a “great job”, but doesn't count toward a piece.
            With 1 brush and 6 hours, morning and bedtime brushing each earn a piece.</p>
          <label className="inline">Streak: extra piece after … days of brushing twice
            <input type="number" min="0" max="14" value={settings.streakDays} onChange={set('streakDays')} />
          </label>
          <p className="muted small">After that many days in a row of brushing twice (the two at least the hours above apart),
            the first brush of each day earns an extra piece, until a day with fewer than 2 brushes ends the streak. 0 = no streaks.</p>
          <label className="inline">How much movement counts as brushing
            <select value={settings.sensitivity} onChange={set('sensitivity')}>
              <option value="low">A lot (strict)</option>
              <option value="normal">Normal</option>
              <option value="high">A little (easy)</option>
            </select>
          </label>
          <label className="inline check">
            <input type="checkbox" checked={settings.showTrackingInfo} onChange={set('showTrackingInfo')} />
            Show tracking numbers on the kids' brushing screen (for tuning)
          </label>
          <button className="btn primary">{saved ? 'Saved ✓' : 'Save'}</button>
        </form>
      )}

      <KidSettings call={call} />

      <div className="card">
        <h3>Recent brushing</h3>
        {!sessions.length && <p className="muted">Nothing yet.</p>}
        <table className="history">
          <tbody>
            {sessions.map((s) => (
              <tr key={s.id}>
                <td>{s.date}</td>
                <td>{s.profileName}</td>
                <td>{s.manual ? '🎁 given by a grown-up' : s.completed ? '✅' : '⏹️ stopped'}</td>
                <td>{s.manual ? '' : `${fmt(s.secondsBrushed)} brushing${s.secondsPaused ? `, ${fmt(s.secondsPaused)} paused` : ''}`}
                  {!s.manual && s.pauseCount > 0 && (
                    <div className="muted small">
                      {s.pauseCount} {s.pauseCount === 1 ? 'stop' : 'stops'}:{' '}
                      {[[s.pausedMotion, '“keep it moving”'], [s.pausedMoving, '“head still”'], [s.pausedFace, '“can’t see you”']]
                        .filter(([v]) => v >= 0.5).map(([v, w]) => `${fmt(Math.round(v))} ${w}`).join(' · ')}
                    </div>
                  )}</td>
                <td>{s.unlockedPiece ? `🧩 ${s.unlockedPiece}` : ''}{s.bonusPiece ? `${s.unlockedPiece ? ' ' : ''}🔥 ${s.bonusPiece}` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Each kid's own setting from a tracking check (Test → Tracking check), per
// place they brush. Brushing uses the one whose face size is closest.
function KidSettings({ call }) {
  const [kids, setKids] = useState([]);
  const load = () => call(() => api.get('/api/parent/profiles')).then((all) => all && setKids(all.filter((p) => !p.isParent)));
  useEffect(() => { load(); }, []);

  async function clear(kid, spot) {
    if (await call(() => api.put(`/api/parent/profiles/${kid.id}/brush-tuning/${spot}`, { threshold: null }))) load();
  }

  if (!kids.length) return null;
  return (
    <div className="card stack">
      <h3>Each kid's own setting</h3>
      <p className="muted small">Made by a tracking check (Test tab) done by that kid where they brush. It's used instead of the
        setting above. With both standing and sitting saved, it picks by how far away their face is. Lower numbers count smaller
        movements; the shared “normal” is 8.</p>
      <table className="history">
        <tbody>
          {kids.map((k) => (
            <tr key={k.id}>
              <td>{k.emoji} {k.name}</td>
              {Object.entries(SPOTS).map(([spot, s]) => {
                const t = k.brushTuning?.[spot];
                return (
                  <td key={spot}>
                    {s.emoji} {s.short}: {t ? <><b>{t.threshold}</b> <button className="btn small" onClick={() => clear(k, spot)}>Clear</button></> : <span className="muted">shared</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const fmt = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
