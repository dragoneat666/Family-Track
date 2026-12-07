import { useEffect, useState } from 'react';
import { api, clock } from '../../api.js';
import { useParentCall } from './useParentCall.js';

// Each kid at a glance: brushed today?, brush credits, brushes in a row, how
// far along their build is, and a button to give a brush credit when the
// camera didn't count a brush.
export default function OverviewTab({ onAuthLost }) {
  const { error, call } = useParentCall(onAuthLost);
  const [kids, setKids] = useState(null);
  const [msg, setMsg] = useState('');

  async function load() {
    const k = await call(() => api.get('/api/parent/overview'));
    if (k) setKids(k);
  }
  useEffect(() => { load(); }, []);

  async function giveCredit(k) {
    const extra = k.nextCreditAt ? `\n\nThey earned one recently (brushing earns the next after ${clock(k.nextCreditAt)}); this gives one more anyway.` : '';
    if (!window.confirm(`Give ${k.profile.name} a brush credit?\n\nUse this when they brushed but the camera didn't count it. It counts as a brush (and toward brushes in a row), so the wait before the next credit starts now.${extra}`)) return;
    const r = await call(() => api.post(`/api/parent/profiles/${k.profile.id}/give-credit`));
    if (r) {
      setMsg(`${k.profile.name} got a brush credit${r.bonusCredit ? ' and a streak bonus' : ''}: ${r.credits} to spend on the Characters screen.`);
      load();
    }
  }

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      {msg && <p className="muted">{msg}</p>}
      {kids && !kids.length && <p className="muted">No kid accounts yet. Add them on the home screen under ⚙️ → Accounts.</p>}
      <div className="overview-grid">
        {kids?.map((k) => (
          <div key={k.profile.id} className="card overview-card" style={{ '--c': k.profile.color }}>
            <div className="row">
              <span className="settings-avatar">{k.profile.emoji}</span>
              <h3>{k.profile.name}</h3>
            </div>
            <div className={k.brushedToday ? 'overview-status good' : 'overview-status'}>
              {k.brushedToday
                ? `🪥 Brushed today ✓${k.brushesToday > 1 ? ` (${k.brushesToday}×)` : ''}`
                : `🪥 Not brushed yet today${k.lastBrushed ? ` · last ${k.lastBrushed}` : ''}`}
            </div>
            <div className="small">🪙 {k.credits ?? 0} brush {k.credits === 1 ? 'credit' : 'credits'} to spend</div>
            {k.streak?.streakBrushes > 0 && k.streak.run > 0 && (
              <div className="small">🔥 {k.streak.run} {k.streak.run === 1 ? 'brush' : 'brushes'} in a row
                {k.streak.on ? ` · on a streak, bonus credit in ${k.streak.toBonus}` : ` · ${k.streak.toStreak} more for a streak`}</div>
            )}
            {k.nextCreditAt && <div className="muted small">Next credit from brushing after {clock(k.nextCreditAt)}</div>}
            {k.character?.total != null ? (
              <>
                <div className="small">{k.character.name}: {k.character.placed} of {k.character.total} pieces placed
                  {k.character.unlocked > k.character.placed && ` (${k.character.unlocked - k.character.placed} waiting)`}</div>
                <div className="progress"><i style={{ width: `${(k.character.placed / Math.max(1, k.character.total)) * 100}%` }} /></div>
              </>
            ) : (
              <div className="muted small">{k.character ? `${k.character.name} is getting ready…` : 'Not building anything yet'}</div>
            )}
            <button className="btn small" onClick={() => giveCredit(k)}>🎁 Give a brush credit</button>
          </div>
        ))}
      </div>
    </div>
  );
}
