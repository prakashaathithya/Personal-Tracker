import { adjustmentFor, netWorthSeries } from './ledger';

describe('netWorthSeries', () => {
  const now = new Date(2026, 11, 15); // Dec 2026

  it('returns the opening balance alone when nothing has happened', () => {
    expect(netWorthSeries(500, [], now)).toEqual([
      { month: '2026-12', net_worth: 500 },
    ]);
  });

  it('carries the running total through months with no activity', () => {
    expect(
      netWorthSeries(
        1000,
        [
          { month: '2026-12', change: 50 },
          { month: '2026-09', change: -200.1 },
        ],
        now,
      ),
    ).toEqual([
      { month: '2026-09', net_worth: 799.9 },
      { month: '2026-10', net_worth: 799.9 },
      { month: '2026-11', net_worth: 799.9 },
      { month: '2026-12', net_worth: 849.9 },
    ]);
  });

  it('crosses a year boundary', () => {
    const months = netWorthSeries(0, [{ month: '2025-11', change: 1 }], now);
    expect(months.map((m) => m.month)).toEqual([
      '2025-11',
      '2025-12',
      ...Array.from(
        { length: 12 },
        (_, i) => `2026-${String(i + 1).padStart(2, '0')}`,
      ),
    ]);
  });
});

describe('adjustmentFor', () => {
  it('is null when the balances match to the paisa', () => {
    expect(adjustmentFor(0.1 + 0.2, 0.3)).toBeNull();
  });

  it('adds income when the bank holds more than the app', () => {
    expect(adjustmentFor(1000, 1250.5)).toEqual({
      direction: 'income',
      amount: 250.5,
    });
  });

  it('adds an expense when the bank holds less', () => {
    expect(adjustmentFor(1000, 990)).toEqual({
      direction: 'expense',
      amount: 10,
    });
  });

  it('works for a card, where owing more is a lower balance', () => {
    expect(adjustmentFor(-4000, -4200)).toEqual({
      direction: 'expense',
      amount: 200,
    });
  });
});
