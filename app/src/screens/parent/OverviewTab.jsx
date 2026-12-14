import { useEffect, useState } from 'react';
import { api, clock } from '../../api.js';
import { useParentCall } from './useParentCall.js';
import { num, creditsText } from '../../credits/data.js';

// Each kid at a glance: brushed today?, credits, today's list, brushes in a
// row, how far along their build is, and a button to tick a brushing when
// the camera didn't count a brush. (The rest is on the Credits screen.)
export default function OverviewTab({ onAuthLost }) {
  const { error, call } = useParentCall(onAuthLost);
  const [kids, setKids] = useState(null);
  const [msg, setMsg] = useState('');

  async function load() {
    const k = await call(() => api.get('/api/parent/overview'));
    if (k) setKids(k);
  }
  useEffect(() => { load(); }, []);

  async function giveBrush(k) {
    if (!window.confirm(`Tick a brushing for ${k.profile.name}?\n\nUse this when they brushed but the camera didn't count it. It ticks this morning's or this evening's brushing on their daily list (by the time now) and counts as a brush toward brushes in a row. For another day, use the Credits screen.`)) return;
    const r = await call(() => api.post(`/api/parent/profiles/${k.profile.id}/give-credit`));
    if (r) {
      const bonus = [r.bonusCredit && 'a streak bonus', r.weekBonus && 'the week bonus', r.dayBonus && 'the day bonus'].filter(Boolean).join(' and ');
      setMsg(`${k.profile.name}'s ${r.item === 'brush_am' ? 'morning' : 'evening'} brushing is ticked: +${num(r.credit)}${bonus ? ` plus ${bonus}` : ''}. ${creditsText(r.credits)} now.`);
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
            <div className="small">🪙 {creditsText(k.credits ?? 0)}
              {k.todayList?.total > 0 && ` · 📋 ${k.todayList.done} of ${k.todayList.total} done today`}
              {k.todayList?.asked > 0 && ` · ⏳ ${k.todayList.asked} asked`}</div>
            {k.streak?.streakBrushes > 0 && k.streak.run > 0 && (
              <div className="small">🔥 {k.streak.run} {k.streak.run === 1 ? 'brush' : 'brushes'} in a row
                {k.streak.on ? ` · on a streak, bonus in ${k.streak.toBonus}` : ` · ${k.streak.toStreak} more for a streak`}</div>
            )}
            {k.nextCreditAt && <div className="muted small">Brushing counts again after {clock(k.nextCreditAt)}</div>}
            {k.character?.total != null ? (
              <>
                <div className="small">{k.character.name}: {k.character.placed} of {k.character.total} pieces placed
                  {k.character.unlocked > k.character.placed && ` (${k.character.unlocked - k.character.placed} waiting)`}</div>
                <div className="progress"><i style={{ width: `${(k.character.placed / Math.max(1, k.character.total)) * 100}%` }} /></div>
              </>
            ) : (
              <div className="muted small">{k.character ? `${k.character.name} is getting ready…` : 'Not building anything yet'}</div>
            )}
            <button className="btn small" onClick={() => giveBrush(k)}>🪥 Tick a brushing</button>
          </div>
        ))}
      </div>
    </div>
  );
}
