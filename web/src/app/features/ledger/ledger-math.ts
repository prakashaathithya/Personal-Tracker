import { Account, Reconciliation } from '../../core/models';

export function toPaise(amount: number): number {
  return Math.round(Number(amount) * 100);
}

export function isCard(account: Pick<Account, 'type'>): boolean {
  return account.type === 'credit_card';
}

/**
 * The app's balance for a figure read off the bank. Banks show a card as the
 * amount owed, while the app keeps card balances negative when money is owed.
 */
export function fromBankFigure(account: Pick<Account, 'type'>, figure: number): number {
  return isCard(account) ? -figure : figure;
}

export type CheckStatus =
  | { kind: 'none' }
  /** The app matched the bank on that date, and still does. */
  | { kind: 'matched'; check: Reconciliation }
  /** Saved while the two differed, and nothing has closed the gap since. */
  | { kind: 'off'; check: Reconciliation; diff: number }
  /** Transactions on or before the check's date changed after it was saved. */
  | { kind: 'changed'; check: Reconciliation; diff: number };

/** Where the latest check against the bank stands today. */
export function checkStatus(latest: Reconciliation | undefined): CheckStatus {
  if (!latest) return { kind: 'none' };
  const bank = toPaise(latest.bank_balance);
  const now = toPaise(latest.app_balance_now ?? latest.app_balance);
  const diff = (bank - now) / 100;
  if (diff === 0) return { kind: 'matched', check: latest };
  const matchedThen = latest.adjustment_id !== null || toPaise(latest.app_balance) === bank;
  return matchedThen
    ? { kind: 'changed', check: latest, diff }
    : { kind: 'off', check: latest, diff };
}
