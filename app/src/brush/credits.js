// Wording for brush credits and streaks (kid home and the brush result).
// streak = kidState.streak: { streakBrushes, run, on, toStreak, toBonus }.

const brushes = (n) => `${n} more ${n === 1 ? 'brush' : 'brushes'}`;

export function streakLine(streak) {
  if (!streak || !(streak.streakBrushes > 0)) return null;
  if (streak.on) return `🔥 You're on a streak! ${brushes(streak.toBonus)} to a bonus credit.`;
  if (!streak.run) return `🔥 Brush ${streak.streakBrushes} times in a row for a streak!`;
  return `🔥 ${brushes(streak.toStreak)} in a row for a streak!`;
}

export const creditWord = (n) => `${n} brush ${n === 1 ? 'credit' : 'credits'}`;
