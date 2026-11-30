import { firstValueFrom, of } from 'rxjs';
import { Transaction } from '../../core/models';
import { excelDate, exportFileName, fetchAll, sheetRows, totals } from './export';

const txn = (over: Partial<Transaction> = {}): Transaction => ({
  id: 'x',
  txn_date: '2026-11-30',
  description: 'Lunch',
  amount: 100.1,
  direction: 'expense',
  planned: false,
  category_id: null,
  payment_type_id: null,
  account_id: null,
  transfer_account_id: null,
  ...over,
});

describe('transaction export', () => {
  it('converts dates to Excel day numbers', () => {
    expect(excelDate('1900-03-01')).toBe(61);
    expect(excelDate('2026-01-01')).toBe(46023);
  });

  it('keeps a separate total for each type', () => {
    expect(totals([txn(), txn({ amount: 200.2 })])).toEqual([['Total expenses', 300.3]]);
    expect(
      totals([
        txn(),
        txn({ direction: 'transfer', amount: 50 }),
        txn({ direction: 'income', amount: 9 }),
      ]),
    ).toEqual([
      ['Total expenses', 100.1],
      ['Total income', 9],
      ['Total transfers', 50],
    ]);
  });

  it('writes rows oldest first, then the totals', () => {
    const rows = sheetRows([
      txn({ description: 'new' }),
      txn({ description: 'old', txn_date: '2026-11-01' }),
    ]);
    expect(rows[1][1]).toBe('old');
    expect(rows[2][1]).toBe('new');
    expect(rows[rows.length - 1]).toEqual(['', 'Total expenses', '', '', '', '', '', 200.2]);
  });

  it('names the file after the range', () => {
    expect(exportFileName('2026-11-01', '2026-11-30', true)).toBe(
      'expenses_2026-11-01_to_2026-11-30.xlsx',
    );
    expect(exportFileName('', '', false)).toBe('transactions_all.xlsx');
  });

  it('reads every page', async () => {
    const all = Array.from({ length: 1203 }, (_, i) => txn({ id: String(i) }));
    const offsets: number[] = [];
    const got = await firstValueFrom(
      fetchAll((limit, offset) => {
        offsets.push(offset);
        return of({
          data: all.slice(offset, offset + limit),
          count: all.length,
          limit,
          offset,
        });
      }),
    );
    expect(offsets).toEqual([0, 500, 1000]);
    expect(got.map((t) => t.id)).toEqual(all.map((t) => t.id));
  });

  it('copes with no matches', async () => {
    const got = await firstValueFrom(
      fetchAll((limit, offset) => of({ data: [], count: 0, limit, offset })),
    );
    expect(got).toEqual([]);
  });
});
