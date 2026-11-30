import { EMPTY, Observable, expand, last, map, scan } from 'rxjs';
import type { WorkSheet } from 'xlsx';
import { Paged, Transaction } from '../../core/models';

/** Rows per request. PostgREST caps a response at 1000, so stay below it. */
export const EXPORT_PAGE_SIZE = 500;

/** Reads every page of a filtered list, not only the one on screen. */
export function fetchAll(
  page: (limit: number, offset: number) => Observable<Paged<Transaction>>,
): Observable<Transaction[]> {
  let fetched = 0;
  return page(EXPORT_PAGE_SIZE, 0).pipe(
    expand((res) => {
      fetched += res.data.length;
      return res.data.length && fetched < res.count
        ? page(EXPORT_PAGE_SIZE, fetched)
        : EMPTY;
    }),
    map((res) => res.data),
    scan((all, rows) => all.concat(rows), [] as Transaction[]),
    last(),
  );
}

const HEADER = [
  'Date',
  'Description',
  'Category',
  'Account',
  'Payment type',
  'Type',
  'Planned',
  'Amount',
];
const WIDTHS = [12, 36, 20, 28, 16, 10, 9, 14];
const AMOUNT_COL = HEADER.length - 1;
const DATE_FORMAT = 'dd-mm-yyyy';
const AMOUNT_FORMAT = '#,##0.00';

/** Excel's day number for an ISO date; avoids any time zone shift. */
export function excelDate(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;
}

/**
 * One total per type. They are never added together: a card payment is a
 * transfer, and the spends it settles are already counted as expenses.
 */
export function totals(rows: Transaction[]): [label: string, amount: number][] {
  const sum = (direction: Transaction['direction']) =>
    rows
      .filter((t) => t.direction === direction)
      .reduce((paise, t) => paise + Math.round(Number(t.amount) * 100), 0) / 100;
  const out: [string, number][] = [['Total expenses', sum('expense')]];
  if (rows.some((t) => t.direction === 'income')) {
    out.push(['Total income', sum('income')]);
  }
  if (rows.some((t) => t.direction === 'transfer')) {
    out.push(['Total transfers', sum('transfer')]);
  }
  return out;
}

/** Sheet contents, oldest transaction first. */
export function sheetRows(rows: Transaction[]): (string | number)[][] {
  const body = [...rows].reverse().map((t) => [
    excelDate(t.txn_date),
    t.description,
    t.category?.name ?? '',
    t.direction === 'transfer'
      ? `${t.account?.name ?? ''} → ${t.transfer_account?.name ?? ''}`
      : (t.account?.name ?? ''),
    t.payment_type?.name ?? '',
    t.direction,
    t.planned ? 'Yes' : 'No',
    Number(t.amount),
  ]);
  const footer = totals(rows).map(([label, amount]) => ['', label, '', '', '', '', '', amount]);
  return [HEADER, ...body, [], ...footer];
}

export function exportFileName(from: string, to: string, expensesOnly: boolean): string {
  const kind = expensesOnly ? 'expenses' : 'transactions';
  if (!from && !to) return `${kind}_all.xlsx`;
  return `${kind}_${from || 'start'}_to_${to || 'latest'}.xlsx`;
}

/** Builds the workbook and hands it to the browser as a download. */
export async function downloadXlsx(rows: Transaction[], fileName: string): Promise<void> {
  // Loaded on demand so the transactions page doesn't carry SheetJS.
  const XLSX = await import('xlsx');
  const ws: WorkSheet = XLSX.utils.aoa_to_sheet(sheetRows(rows));
  for (let r = 1; r <= rows.length; r++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c: 0 })];
    if (cell) cell.z = DATE_FORMAT;
  }
  const lastRow = rows.length + 1 + totals(rows).length;
  for (let r = 1; r <= lastRow; r++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c: AMOUNT_COL })];
    if (cell) cell.z = AMOUNT_FORMAT;
  }
  ws['!cols'] = WIDTHS.map((wch) => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Transactions');
  XLSX.writeFile(wb, fileName);
}
