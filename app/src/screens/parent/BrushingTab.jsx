import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useParentCall } from './useParentCall.js';
import { SPOTS } from '../../brush/tuning.js';

const HOURS = Array.from({ length: 25 }, (_, h) => h);
const hourName = (h) => (h === 0 || h === 24 ? 'midnight' : h === 12 ? 'noon' : h < 12 ? `${h} AM` : `${h - 12} PM`);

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
          <label className="inline">Flossing after (seconds)
            <input type="number" min="0" max="300" value={settings.flossSeconds ?? 45} onChange={set('flossSeconds')} />
          </label>
          <label className="inline">Floss for a brush started from
            <select value={settings.flossFrom ?? 17} onChange={set('flossFrom')}>
              {HOURS.slice(0, 24).map((h) => <option key={h} value={h}>{hourName(h)}</option>)}
            </select>
            until
            <select value={settings.flossUntil ?? 24} onChange={set('flossUntil')}>
              {HOURS.slice(1).map((h) => <option key={h} value={h}>{hourName(h)}</option>)}
            </select>
          </label>
          <p className="muted small">Once a day, the first brush in those hours ends with flossing: the camera turns off and a flossing
            timer runs (top teeth, then bottom) while the song keeps playing. That brush only counts once flossing is done
            too. Other brushes are just brushing. 0 seconds = no flossing.</p>
          <label className="inline">Brushes must be at least … hours apart
            <input type="number" min="0" max="24" value={settings.hoursBetween} onChange={set('hoursBetween')} />
          </label>
          <p className="muted small">A finished brush ticks the morning or evening brushing on the kid’s daily list (what each is worth,
            and the bonuses, are on the Credits screen). A brush sooner than the hours above after the last one still gets a
            “great job”, but doesn’t count. With 6 hours, morning and bedtime brushing each count.</p>
          <label className="inline">Streak: a bonus every … brushes in a row
            <input type="number" min="0" max="20" value={settings.streakBrushes} onChange={set('streakBrushes')} />
          </label>
          <p className="muted small">That many brushes in a row is a streak 🔥, and every that-many-th brush in a row (4th, 8th, 12th…) earns
            the streak bonus. “In a row” means no morning or bedtime brush missed (each within 17 hours of the last). 0 = no streaks.</p>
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
                <td>{s.secondsFlossed > 0 && <div className="small">🧵 flossed {fmt(Math.round(s.secondsFlossed))}</div>}
                  {s.creditsEarned > 0 ? `🪙 +${s.creditsEarned}${s.bonusCredit ? ' (🔥 bonus)' : ''}` : ''}
                  {s.unlockedPiece ? `🧩 ${s.unlockedPiece}` : ''}{s.bonusPiece ? `${s.unlockedPiece ? ' ' : ''}🔥 ${s.bonusPiece}` : ''}</td>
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
