// Wording for credits and brushing streaks (kid home, the brush result and
// the Credits screen).
// streak = kidState.streak: { streakBrushes, bonus, run, on, toStreak, toBonus }.
import { num } from '../credits/data.js';

const brushes = (n) => `${n} more ${n === 1 ? 'brush' : 'brushes'}`;

export function streakLine(streak) {
  if (!streak || !(streak.streakBrushes > 0)) return null;
  const bonus = streak.bonus > 0 ? `+${num(streak.bonus)} bonus` : 'a bonus';
  if (streak.on) return `🔥 You're on a streak! ${brushes(streak.toBonus)} to ${bonus}.`;
  if (!streak.run) return `🔥 Brush ${streak.streakBrushes} times in a row for ${bonus}!`;
  return `🔥 ${brushes(streak.toStreak)} in a row for ${bonus}!`;
}

export const creditWord = (n) => `${num(n)} ${n === 1 ? 'credit' : 'credits'}`;
