import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  NotFoundException,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser, Db } from '../auth/decorators';
import { handle } from '../common/handle';
import {
  ADJUSTMENT_DESCRIPTION,
  adjustmentFor,
  netWorthSeries,
} from './ledger';

export const ACCOUNT_TYPES = [
  'cash',
  'bank',
  'credit_card',
  'wallet',
  'investment',
] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export class CreateAccountDto {
  @IsString() @MinLength(1) @MaxLength(60) name!: string;
  @IsOptional() @IsIn(ACCOUNT_TYPES) type?: AccountType;
  @IsOptional() @IsNumber() opening_balance?: number;
}

export class UpdateAccountDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60) name?: string;
  @IsOptional() @IsIn(ACCOUNT_TYPES) type?: AccountType;
  @IsOptional() @IsNumber() opening_balance?: number;
  @IsOptional() @IsBoolean() is_active?: boolean;
}

interface AccountRow {
  id: string;
  name: string;
  type: AccountType;
  opening_balance: number;
  is_active: boolean;
  created_at: string;
}

export class LedgerQuery {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(500)
  limit?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) offset?: number;
}

export class BalanceQuery {
  @IsDateString() as_of!: string;
}

export class ReconcileDto {
  @IsDateString() as_of!: string;
  @IsNumber() bank_balance!: number;
  /** Add a transaction that closes any gap, so the app matches the bank. */
  @IsOptional() @IsBoolean() adjust?: boolean;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

interface LedgerRow {
  id: string;
  txn_date: string;
  created_at: string;
  description: string;
  direction: 'income' | 'expense' | 'transfer';
  amount: number;
  /** Signed effect on this account. */
  delta: number;
  /** Balance right after this transaction. */
  balance: number;
  category_name: string | null;
  /** For a transfer, the account on the other side. */
  other_account_name: string | null;
}

interface ReconciliationRow {
  id: string;
  account_id: string;
  as_of: string;
  bank_balance: number;
  app_balance: number;
  adjustment_id: string | null;
  note: string | null;
  created_at: string;
}

@UseGuards(AuthGuard)
@Controller('accounts')
export class AccountsController {
  @Get()
  list(@Db() db: SupabaseClient) {
    return handle(db.from('accounts').select('*').order('created_at'));
  }

  /**
   * Every account's live balance plus overall net worth. Balance is the
   * opening balance adjusted by income (+), expense (-), and transfers
   * (- from the source account, + to the destination account). The sum runs
   * in the database (account_balances), so it is not limited to the first
   * 1000 transactions the way a plain select is.
   */
  @Get('balances')
  async balances(@Db() db: SupabaseClient) {
    const [accounts, sums] = await Promise.all([
      handle<AccountRow[]>(db.from('accounts').select('*').order('created_at')),
      handle<{ account_id: string; balance: number }[]>(
        db.rpc('account_balances'),
      ),
    ]);
    const balance = new Map(
      (sums ?? []).map((s) => [s.account_id, Number(s.balance)]),
    );
    const withBalances = (accounts ?? []).map((a) => ({
      ...a,
      balance: balance.get(a.id) ?? Number(a.opening_balance),
    }));
    const net_worth =
      withBalances.reduce(
        (paise, a) => paise + Math.round(a.balance * 100),
        0,
      ) / 100;
    return { accounts: withBalances, net_worth };
  }

  /**
   * Net worth at the end of each month, computed retroactively from opening
   * balances plus cumulative income − expense (transfers cancel out in the
   * total). Months with no activity are filled so the series is continuous.
   */
  @Get('net-worth-trend')
  async netWorthTrend(@Db() db: SupabaseClient) {
    const [accounts, changes] = await Promise.all([
      handle<AccountRow[]>(db.from('accounts').select('opening_balance')),
      handle<{ month: string; change: number }[]>(
        db.rpc('net_worth_monthly_change'),
      ),
    ]);
    const opening = (accounts ?? []).reduce(
      (sum, a) => sum + Number(a.opening_balance),
      0,
    );
    return netWorthSeries(opening, changes ?? [], new Date());
  }

  /** One account's balance at the end of a day. */
  @Get(':id/balance')
  async balanceAt(
    @Db() db: SupabaseClient,
    @Param('id') id: string,
    @Query() q: BalanceQuery,
  ) {
    await this.account(db, id);
    return { as_of: q.as_of, balance: await this.balanceOn(db, id, q.as_of) };
  }

  /**
   * One account's passbook: its transactions newest first, each with the
   * balance right after it, plus the period totals and the latest checks
   * against the bank.
   */
  @Get(':id/ledger')
  async ledger(
    @Db() db: SupabaseClient,
    @Param('id') id: string,
    @Query() q: LedgerQuery,
  ) {
    const account = await this.account(db, id);
    const limit = q.limit ?? 50;
    const offset = q.offset ?? 0;

    let rows = db
      .rpc('account_ledger', { p_account_id: id }, { count: 'exact' })
      .order('txn_date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + limit - 1);
    if (q.from) rows = rows.gte('txn_date', q.from);
    if (q.to) rows = rows.lte('txn_date', q.to);

    const [page, summary, current, checks] = await Promise.all([
      rows,
      handle<
        {
          opening: number;
          money_in: number;
          money_out: number;
          closing: number;
        }[]
      >(
        db.rpc('account_period_summary', {
          p_account_id: id,
          p_from: q.from ?? null,
          p_to: q.to ?? null,
        }),
      ),
      this.balanceOn(db, id, null),
      handle<ReconciliationRow[]>(
        db
          .from('account_reconciliations')
          .select('*')
          .eq('account_id', id)
          .order('as_of', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(5),
      ),
    ]);
    // Surface a failed page the same way handle() does for the others.
    if (page.error) await handle(Promise.resolve(page));

    // Transactions can be edited after a check. Recomputing the app's balance
    // for the latest check's date shows whether it still holds.
    const latest = checks?.[0];
    const latestNow = latest
      ? await this.balanceOn(db, id, latest.as_of)
      : null;

    const s = summary?.[0];
    return {
      account,
      current_balance: current,
      summary: {
        opening: Number(s?.opening ?? account.opening_balance),
        money_in: Number(s?.money_in ?? 0),
        money_out: Number(s?.money_out ?? 0),
        closing: Number(s?.closing ?? account.opening_balance),
      },
      data: (page.data ?? []) as LedgerRow[],
      count: page.count ?? 0,
      limit,
      offset,
      reconciliations: (checks ?? []).map((c, i) => ({
        ...c,
        app_balance_now: i === 0 ? latestNow : null,
      })),
    };
  }

  /**
   * Records the balance the bank showed on a date next to the app's. With
   * `adjust`, a gap is closed by a "Balance adjustment" income or expense on
   * that date, so the app matches the bank from then on.
   */
  @Post(':id/reconcile')
  async reconcile(
    @Db() db: SupabaseClient,
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Body() dto: ReconcileDto,
  ) {
    await this.account(db, id);
    const appBalance = await this.balanceOn(db, id, dto.as_of);
    const fix = dto.adjust ? adjustmentFor(appBalance, dto.bank_balance) : null;

    let adjustmentId: string | null = null;
    if (fix) {
      const txn = await handle<{ id: string }>(
        db
          .from('transactions')
          .insert({
            user_id: user.id,
            txn_date: dto.as_of,
            description: ADJUSTMENT_DESCRIPTION,
            amount: fix.amount,
            direction: fix.direction,
            account_id: id,
            planned: false,
          })
          .select('id')
          .single(),
      );
      adjustmentId = txn.id;
    }

    try {
      return await handle<ReconciliationRow>(
        db
          .from('account_reconciliations')
          .insert({
            user_id: user.id,
            account_id: id,
            as_of: dto.as_of,
            bank_balance: dto.bank_balance,
            app_balance: appBalance,
            adjustment_id: adjustmentId,
            note: dto.note?.trim() || null,
          })
          .select()
          .single(),
      );
    } catch (e) {
      // Don't leave an adjustment behind with no record of why it exists.
      if (adjustmentId) {
        await db.from('transactions').delete().eq('id', adjustmentId);
      }
      throw e;
    }
  }

  /** The account, read under RLS: someone else's account is a 404. */
  private async account(db: SupabaseClient, id: string): Promise<AccountRow> {
    const { data } = await db
      .from('accounts')
      .select('*')
      .eq('id', id)
      .maybeSingle<AccountRow>();
    if (!data) throw new NotFoundException('Account not found');
    return data;
  }

  private async balanceOn(
    db: SupabaseClient,
    id: string,
    asOf: string | null,
  ): Promise<number> {
    const rows = await handle<{ account_id: string; balance: number }[]>(
      db.rpc('account_balances', { p_as_of: asOf }).eq('account_id', id),
    );
    return Number(rows?.[0]?.balance ?? 0);
  }

  @Post()
  create(
    @Db() db: SupabaseClient,
    @CurrentUser() user: User,
    @Body() dto: CreateAccountDto,
  ) {
    return handle(
      db
        .from('accounts')
        .insert({ ...dto, user_id: user.id })
        .select()
        .single(),
    );
  }

  @Patch(':id')
  update(
    @Db() db: SupabaseClient,
    @Param('id') id: string,
    @Body() dto: UpdateAccountDto,
  ) {
    return handle(
      db.from('accounts').update(dto).eq('id', id).select().single(),
    );
  }

  /**
   * Deletes an account. Any transactions pointing at it keep their history
   * but have their account link cleared (FK is ON DELETE SET NULL).
   */
  @Delete(':id')
  remove(@Db() db: SupabaseClient, @Param('id') id: string) {
    return handle(db.from('accounts').delete().eq('id', id));
  }
}
