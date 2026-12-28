/** Rounds to paise, so float sums like 0.1 + 0.2 compare as money. */
export function toPaise(amount: number): number {
  return Math.round(amount * 100);
}

/**
 * Net worth at the end of each month, from the first month with activity to
 * `now`. Months with no activity carry the previous value, so the series has
 * no gaps.
 */
export function netWorthSeries(
  opening: number,
  changes: { month: string; change: number }[],
  now: Date,
): { month: string; net_worth: number }[] {
  const byMonth = new Map(changes.map((c) => [c.month, Number(c.change)]));
  const months = [...byMonth.keys()].sort();
  const nowKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  if (months.length === 0) return [{ month: nowKey, net_worth: opening }];

  const series: { month: string; net_worth: number }[] = [];
  let paise = toPaise(opening);
  let [y, m] = months[0].split('-').map(Number);
  const endY = now.getFullYear();
  const endM = now.getMonth() + 1;
  while (y < endY || (y === endY && m <= endM)) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    paise += toPaise(byMonth.get(key) ?? 0);
    series.push({ month: key, net_worth: paise / 100 });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return series;
}

export const ADJUSTMENT_DESCRIPTION = 'Balance adjustment';

/**
 * The transaction that moves the app's balance onto the bank's, or null when
 * they already match. Money the bank has that the app doesn't is income.
 */
export function adjustmentFor(
  appBalance: number,
  bankBalance: number,
): { direction: 'income' | 'expense'; amount: number } | null {
  const diff = toPaise(bankBalance) - toPaise(appBalance);
  if (diff === 0) return null;
  return {
    direction: diff > 0 ? 'income' : 'expense',
    amount: Math.abs(diff) / 100,
  };
}
