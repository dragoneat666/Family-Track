// Shared bits for the Credits screens (kid and grown-up). The server side
// is server/src/credits.js.

// 1250 -> "1,250"
export const num = (n) => Number(n || 0).toLocaleString('en-US');
export const creditsText = (n) => `${num(n)} ${Math.abs(n) === 1 ? 'credit' : 'credits'}`;

export const isBrush = (i) => i.kind === 'brush_am' || i.kind === 'brush_pm';

// What ticks an item, for the grown-ups' editor.
export const KINDS = [
  { id: 'ask', label: 'The kid asks, a grown-up OKs it' },
  { id: 'chore', label: 'A chore checked off in Chores' },
  { id: 'brush_am', label: 'Brushing (morning)' },
  { id: 'brush_pm', label: 'Brushing (evening)' }
];
export const kindLabel = (k) => KINDS.find((x) => x.id === k)?.label || k;

// The week bonus, in words for a kid. week = { bonus, length, days, toBonus, todayFull }.
export function weekLine(week) {
  if (!week || !(week.bonus > 0)) return null;
  const { days, length, toBonus, bonus } = week;
  if (!days) return `🏆 Brush twice a day for ${length} days in a row: +${num(bonus)}!`;
  if (toBonus === length) return `🏆 ${days} days in a row of brushing twice! Keep going for another +${num(bonus)}.`;
  return `🏆 ${days} of ${length} days brushing twice a day. ${toBonus} more for +${num(bonus)}!`;
}
