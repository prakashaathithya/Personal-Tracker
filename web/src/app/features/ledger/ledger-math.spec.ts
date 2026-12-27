import { Reconciliation } from '../../core/models';
import { checkStatus, fromBankFigure } from './ledger-math';

const check = (over: Partial<Reconciliation> = {}): Reconciliation => ({
  id: 'r',
  account_id: 'a',
  as_of: '2026-12-20',
  bank_balance: 1000,
  app_balance: 1000,
  adjustment_id: null,
  note: null,
  created_at: '2026-12-20T10:00:00Z',
  app_balance_now: 1000,
  ...over,
});

describe('checkStatus', () => {
  it('is none before the first check', () => {
    expect(checkStatus(undefined)).toEqual({ kind: 'none' });
  });

  it('is matched when the app still agrees with the bank', () => {
    expect(checkStatus(check()).kind).toBe('matched');
  });

  it('is matched after an adjustment closed the gap', () => {
    const c = check({ app_balance: 900, adjustment_id: 't', app_balance_now: 1000 });
    expect(checkStatus(c).kind).toBe('matched');
  });

  it('is off when the gap was saved without a fix', () => {
    expect(checkStatus(check({ app_balance: 900, app_balance_now: 900 }))).toMatchObject({
      kind: 'off',
      diff: 100,
    });
  });

  it('is changed when an edit broke an earlier match', () => {
    expect(checkStatus(check({ app_balance_now: 1050.5 }))).toMatchObject({
      kind: 'changed',
      diff: -50.5,
    });
  });

  it('ignores float noise', () => {
    expect(checkStatus(check({ bank_balance: 0.3, app_balance: 0.3, app_balance_now: 0.1 + 0.2 })).kind).toBe(
      'matched',
    );
  });
});

describe('fromBankFigure', () => {
  it('keeps a bank balance as it is', () => {
    expect(fromBankFigure({ type: 'bank' }, 500)).toBe(500);
  });

  it('turns the amount owed on a card into a negative balance', () => {
    expect(fromBankFigure({ type: 'credit_card' }, 500)).toBe(-500);
  });
});
