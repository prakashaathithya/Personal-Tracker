import { Component, computed, inject, signal } from '@angular/core';
import { CurrencyPipe, DatePipe } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatSelectModule } from '@angular/material/select';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ApiService } from '../../core/api.service';
import { dateToIso } from '../../core/date';
import { Account, Ledger, Reconciliation } from '../../core/models';
import { checkStatus, isCard } from './ledger-math';
import { ReconcileDialogComponent, ReconcileDialogData } from './reconcile-dialog.component';

/**
 * One account as a passbook: every transaction with the balance after it,
 * the period's money in and out, and where the account stands against the
 * bank since the last check.
 */
@Component({
  selector: 'app-ledger',
  imports: [
    CurrencyPipe,
    DatePipe,
    MatCardModule,
    MatIconModule,
    MatSelectModule,
    MatDatepickerModule,
    MatPaginatorModule,
    MatProgressBarModule,
    MatTooltipModule,
  ],
  template: `
    <div class="page">
      <div class="page-header">
        <h1>Ledger</h1>
      </div>

      <div class="toolbar">
        <mat-select
          class="account-select"
          aria-label="Account"
          panelWidth=""
          placeholder="Choose an account"
          [value]="accountId()"
          (valueChange)="selectAccount($event)"
        >
          @for (a of accounts(); track a.id) {
            <mat-option [value]="a.id">{{ a.name }}</mat-option>
          }
        </mat-select>

        <div class="date-well" (click)="picker.open()" (keydown.enter)="picker.open()">
          <mat-date-range-input #range="matDateRangeInput" [rangePicker]="picker" separator="–">
            <input matStartDate readonly aria-label="From date" placeholder="All dates" [value]="from()" />
            <input matEndDate readonly aria-label="To date" [value]="to()" />
          </mat-date-range-input>
          @if (from() || to()) {
            <button
              type="button"
              class="clear-dates"
              aria-label="Clear dates"
              (click)="$event.stopPropagation(); setRange(null, null)"
              (keydown.enter)="$event.stopPropagation()"
            >
              <mat-icon>close</mat-icon>
            </button>
          } @else {
            <mat-icon>date_range</mat-icon>
          }
          <mat-date-range-picker
            #picker
            (closed)="setRange(range.value?.start ?? null, range.value?.end ?? null)"
          />
        </div>

        <span class="spacer"></span>

        <button class="match-btn" type="button" [disabled]="!ledger()" (click)="reconcile()">
          <mat-icon>fact_check</mat-icon> Match with bank
        </button>
      </div>

      @if (ledger(); as l) {
        <div class="stats">
          <mat-card class="stat current">
            <span class="k">{{ card() && l.current_balance < 0 ? 'Owed now' : 'Current balance' }}</span>
            <span class="v" [class.neg]="!card() && l.current_balance < 0">{{ shown(l.current_balance) | currency: 'INR' : 'symbol' : '1.2-2' }}</span>
          </mat-card>
          <mat-card class="stat">
            <span class="k">{{ from() ? 'Brought forward' : 'Opening' }}</span>
            <span class="v">{{ shown(l.summary.opening) | currency: 'INR' : 'symbol' : '1.0-0' }}</span>
          </mat-card>
          <mat-card class="stat">
            <span class="k">Money in</span>
            <span class="v in">+{{ l.summary.money_in | currency: 'INR' : 'symbol' : '1.0-0' }}</span>
          </mat-card>
          <mat-card class="stat">
            <span class="k">Money out</span>
            <span class="v out">−{{ l.summary.money_out | currency: 'INR' : 'symbol' : '1.0-0' }}</span>
          </mat-card>
          <mat-card class="stat">
            <span class="k">{{ to() ? 'Closing' : 'Closing (incl. future)' }}</span>
            <span class="v">{{ shown(l.summary.closing) | currency: 'INR' : 'symbol' : '1.0-0' }}</span>
          </mat-card>
        </div>

        @switch (status().kind) {
          @case ('none') {
            <div class="status neutral">
              <mat-icon>info</mat-icon>
              <span>Not checked against the bank yet. Use <b>Match with bank</b> with today's balance from your bank app.</span>
            </div>
          }
          @case ('matched') {
            <div class="status ok">
              <mat-icon>verified</mat-icon>
              <span>
                Matched the bank on {{ lastCheck()!.as_of | date: 'd MMM yyyy' }}
                ({{ shown(lastCheck()!.bank_balance) | currency: 'INR' : 'symbol' : '1.2-2' }}).
                Rows after that date, marked with a dot, aren't checked yet.
              </span>
            </div>
          }
          @case ('off') {
            <div class="status warn">
              <mat-icon>error</mat-icon>
              <span>
                Off by {{ absDiff() | currency: 'INR' : 'symbol' : '1.2-2' }} on
                {{ lastCheck()!.as_of | date: 'd MMM yyyy' }}: bank
                {{ shown(lastCheck()!.bank_balance) | currency: 'INR' : 'symbol' : '1.2-2' }}, app
                {{ shown(lastCheck()!.app_balance_now ?? lastCheck()!.app_balance) | currency: 'INR' : 'symbol' : '1.2-2' }}.
                Look for a missing or duplicate entry on or before that date.
              </span>
            </div>
          }
          @case ('changed') {
            <div class="status warn">
              <mat-icon>history</mat-icon>
              <span>
                Matched the bank on {{ lastCheck()!.as_of | date: 'd MMM yyyy' }}, but a transaction
                on or before that date changed since. The app is now off by
                {{ absDiff() | currency: 'INR' : 'symbol' : '1.2-2' }} for that date.
              </span>
            </div>
          }
        }
      }

      <mat-card class="ledger-card">
        @if (loading()) { <mat-progress-bar mode="indeterminate" /> }

        <table class="ledger-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Description</th>
              <th class="num">Money in</th>
              <th class="num">Money out</th>
              <th class="num">Balance</th>
            </tr>
          </thead>
          <tbody>
            @for (r of ledger()?.data ?? []; track r.id) {
              <tr [class.unchecked]="isUnchecked(r.txn_date)">
                <td class="c-date">
                  @if (isUnchecked(r.txn_date)) {
                    <span class="dot" matTooltip="After the last bank check"></span>
                  }
                  {{ r.txn_date | date: 'dd MMM yyyy' }}
                </td>
                <td class="c-desc">
                  <span class="desc">{{ r.description }}</span>
                  <span class="sub">
                    @if (r.direction === 'transfer') {
                      {{ r.delta < 0 ? 'Transfer to' : 'Transfer from' }} {{ r.other_account_name ?? 'another account' }}
                    } @else {
                      {{ r.category_name ?? (r.direction === 'income' ? 'Income' : 'Uncategorised') }}
                    }
                  </span>
                </td>
                <td class="num in">{{ r.delta > 0 ? (r.delta | currency: 'INR' : 'symbol' : '1.2-2') : '' }}</td>
                <td class="num out">{{ r.delta < 0 ? (-r.delta | currency: 'INR' : 'symbol' : '1.2-2') : '' }}</td>
                <td class="num bal" [class.neg]="!card() && r.balance < 0">{{ shown(r.balance) | currency: 'INR' : 'symbol' : '1.2-2' }}</td>
              </tr>
            }
            @if (ledger() && isLastPage()) {
              <tr class="opening-row">
                <td class="c-date"></td>
                <td class="c-desc"><span class="desc">{{ from() ? 'Balance brought forward' : 'Opening balance' }}</span></td>
                <td class="num in"></td>
                <td class="num out"></td>
                <td class="num bal">{{ shown(ledger()!.summary.opening) | currency: 'INR' : 'symbol' : '1.2-2' }}</td>
              </tr>
            }
          </tbody>
        </table>

        @if (!loading() && ledger() && ledger()!.data.length === 0) {
          <p class="empty">{{ from() || to() ? 'No transactions in these dates.' : 'No transactions on this account yet.' }}</p>
        }
        @if (!loading() && accounts().length === 0) {
          <p class="empty">Add an account on the Accounts page first.</p>
        }

        <mat-paginator
          [length]="ledger()?.count ?? 0"
          [pageSize]="pageSize"
          [pageIndex]="pageIndex()"
          [pageSizeOptions]="[25, 50, 100]"
          (page)="onPage($event)"
        />
      </mat-card>

      @if (history().length > 1) {
        <mat-card class="history-card">
          <div class="card-title">Recent bank checks</div>
          @for (c of history(); track c.id) {
            <div class="history-row">
              <span class="h-date">{{ c.as_of | date: 'd MMM yyyy' }}</span>
              <span class="h-bank">Bank {{ shown(c.bank_balance) | currency: 'INR' : 'symbol' : '1.2-2' }}</span>
              <span class="h-state">
                @if (c.adjustment_id) { Adjusted }
                @else if (same(c.bank_balance, c.app_balance)) { Matched }
                @else { Off by {{ abs(c.bank_balance - c.app_balance) | currency: 'INR' : 'symbol' : '1.2-2' }} }
              </span>
              @if (c.note) { <span class="h-note">{{ c.note }}</span> }
            </div>
          }
        </mat-card>
      }
    </div>
  `,
  styles: [
    `
      .toolbar {
        display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 18px;
      }
      .account-select.mat-mdc-select {
        display: flex; align-items: center; box-sizing: border-box;
        width: 240px; height: 42px; padding: 0 16px; border-radius: 999px;
        background: var(--surface-2); border: 1px solid var(--field-border);
        font-size: 0.9rem; font-weight: 600;
      }
      .date-well {
        display: flex; align-items: center; gap: 6px; padding: 9px 14px; border-radius: 999px;
        background: var(--surface-2); border: 1px solid var(--field-border); cursor: pointer;

        mat-date-range-input { width: 190px; flex: 1; font-size: 0.9rem; }
        input { color: var(--mat-sys-on-surface); cursor: pointer; }
        input::placeholder { color: var(--ink-faint); }
        mat-icon { color: var(--ink-faint); font-size: 18px; width: 18px; height: 18px; }
        .clear-dates { display: flex; padding: 0; border: none; background: transparent; cursor: pointer; }
      }
      .match-btn {
        display: inline-flex; align-items: center; gap: 8px; height: 42px; padding: 0 20px;
        border: none; border-radius: 999px; background: var(--mat-sys-primary);
        color: var(--mat-sys-on-primary); font: inherit; font-weight: 700; font-size: 0.9rem; cursor: pointer;
        mat-icon { font-size: 20px; width: 20px; height: 20px; }
      }
      .match-btn:disabled { opacity: 0.5; cursor: not-allowed; }

      .stats {
        display: grid; grid-template-columns: 1.4fr repeat(4, 1fr); gap: 12px; margin-bottom: 14px;
      }
      .stat.mat-mdc-card {
        display: flex; flex-direction: column; gap: 6px; padding: 14px 16px !important;
      }
      .stat .k {
        font-size: 0.7rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase;
        color: var(--ink-faint);
      }
      .stat .v {
        font-weight: 700; font-size: 1.15rem; font-variant-numeric: tabular-nums; color: var(--ink);
      }
      .stat.current .v { font-size: 1.6rem; color: var(--accent-ink); }
      .stat .v.in { color: var(--accent-ink); }
      .stat .v.out, .v.neg, .bal.neg { color: var(--danger) !important; }

      .status {
        display: flex; align-items: flex-start; gap: 10px; padding: 12px 16px; margin-bottom: 14px;
        border-radius: 14px; font-size: 0.9rem; line-height: 1.45; border: 1px solid;
        mat-icon { flex: none; font-size: 20px; width: 20px; height: 20px; }
      }
      .status.neutral { background: var(--surface-2); border-color: var(--field-border); color: var(--ink-soft); }
      .status.ok {
        background: color-mix(in srgb, var(--accent) 10%, transparent);
        border-color: color-mix(in srgb, var(--accent) 35%, transparent);
        color: var(--ink);
        mat-icon { color: var(--accent-ink); }
      }
      .status.warn {
        background: light-dark(#fef3c7, #3a2f12); border-color: light-dark(#fcd34d, #6b5418);
        color: light-dark(#78350f, #fde68a);
      }

      .ledger-card.mat-mdc-card { padding: 0 !important; overflow: hidden; }
      .ledger-table { width: 100%; border-collapse: collapse; }
      .ledger-table th {
        text-align: left; padding: 14px 16px; background: var(--surface-2);
        font-size: 0.72rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em;
        color: var(--ink-faint);
      }
      .ledger-table td {
        padding: 12px 16px; border-top: 1px solid var(--hairline); font-size: 0.92rem; vertical-align: middle;
      }
      .num { text-align: right !important; font-variant-numeric: tabular-nums; white-space: nowrap; }
      td.in { color: var(--accent-ink); font-weight: 600; }
      td.out { font-weight: 600; }
      td.bal { font-weight: 700; color: var(--ink); }
      .c-date { white-space: nowrap; color: var(--ink-soft); position: relative; }
      .dot {
        display: inline-block; width: 7px; height: 7px; margin-right: 6px; border-radius: 50%;
        background: var(--accent); vertical-align: middle;
      }
      .c-desc { display: flex; flex-direction: column; gap: 2px; }
      .desc { font-weight: 600; color: var(--ink); }
      .sub { font-size: 0.78rem; color: var(--ink-faint); }
      .opening-row td { background: var(--surface-2); }
      .opening-row .desc { color: var(--ink-soft); font-style: italic; font-weight: 600; }
      .empty { text-align: center; opacity: 0.6; padding: 32px; margin: 0; }

      .history-card.mat-mdc-card { margin-top: 16px; padding: 16px 18px !important; }
      .card-title { font-weight: 700; margin-bottom: 10px; }
      .history-row {
        display: flex; flex-wrap: wrap; gap: 6px 16px; padding: 8px 0;
        border-top: 1px solid var(--hairline); font-size: 0.88rem;
      }
      .history-row:first-of-type { border-top: none; }
      .h-date { font-weight: 600; min-width: 100px; }
      .h-bank { color: var(--ink-soft); font-variant-numeric: tabular-nums; }
      .h-state { color: var(--ink-faint); }
      .h-note { color: var(--ink-faint); font-style: italic; }

      @media (max-width: 1000px) {
        .stats { grid-template-columns: repeat(2, 1fr); }
        .stat.current { grid-column: 1 / -1; }
      }

      /* Phone: each row becomes a two-line card with the balance on the right. */
      @media (max-width: 700px) {
        .toolbar { gap: 10px; }
        .account-select.mat-mdc-select, .date-well, .match-btn { flex: 1 1 100%; width: auto; }
        .account-select.mat-mdc-select { height: 44px; }
        .date-well mat-date-range-input { font-size: 16px; }
        .match-btn { justify-content: center; height: 44px; }

        .ledger-table thead { display: none; }
        .ledger-table tr {
          display: grid; grid-template-columns: 1fr auto; grid-template-areas:
            'desc amount'
            'date bal';
          gap: 2px 12px; padding: 12px 14px; border-top: 1px solid var(--hairline);
        }
        .ledger-table td { padding: 0; border: none; }
        .c-desc { grid-area: desc; min-width: 0; }
        .desc { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .c-date { grid-area: date; font-size: 0.78rem; }
        td.in, td.out { grid-area: amount; }
        td.in:empty, td.out:empty { display: none; }
        td.out::before { content: '−'; }
        td.in:not(:empty)::before { content: '+'; }
        td.bal { grid-area: bal; font-size: 0.78rem; font-weight: 600; color: var(--ink-faint); }
        .opening-row td.in, .opening-row td.out { display: none; }
      }
    `,
  ],
})
export class LedgerComponent {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);

  readonly accounts = signal<Account[]>([]);
  readonly accountId = signal<string | null>(null);
  readonly from = signal<Date | null>(null);
  readonly to = signal<Date | null>(null);
  readonly pageIndex = signal(0);
  pageSize = 50;
  readonly ledger = signal<Ledger | null>(null);
  readonly loading = signal(false);

  readonly account = computed(() => this.accounts().find((a) => a.id === this.accountId()) ?? null);
  readonly card = computed(() => !!this.account() && isCard(this.account()!));
  readonly history = computed<Reconciliation[]>(() => this.ledger()?.reconciliations ?? []);
  readonly lastCheck = computed(() => this.history()[0]);
  readonly status = computed(() => checkStatus(this.lastCheck()));
  readonly absDiff = computed(() => {
    const s = this.status();
    return s.kind === 'off' || s.kind === 'changed' ? Math.abs(s.diff) : 0;
  });
  readonly isLastPage = computed(() => {
    const l = this.ledger();
    return !!l && l.offset + l.data.length >= l.count;
  });

  private request = 0;

  constructor() {
    this.api.listAccounts().subscribe((all) => {
      const active = all.filter((a) => a.is_active);
      this.accounts.set(active);
      const wanted = this.route.snapshot.queryParamMap.get('account');
      const pick = active.find((a) => a.id === wanted) ?? active[0];
      if (pick) this.selectAccount(pick.id);
    });
  }

  /** Cards read as the amount owed, the way the bank shows them. */
  shown(balance: number): number {
    return this.card() ? -Number(balance) : Number(balance);
  }

  abs(n: number): number {
    return Math.abs(n);
  }

  same(a: number, b: number): boolean {
    return Math.round(a * 100) === Math.round(b * 100);
  }

  /** Rows after the last check that matched haven't been compared with the bank. */
  isUnchecked(txnDate: string): boolean {
    const s = this.status();
    return s.kind === 'matched' && txnDate > s.check.as_of;
  }

  selectAccount(id: string) {
    if (id === this.accountId()) return;
    this.accountId.set(id);
    this.pageIndex.set(0);
    this.router.navigate([], { queryParams: { account: id }, replaceUrl: true });
    this.load();
  }

  setRange(from: Date | null, to: Date | null) {
    if (dateToIso(from) === dateToIso(this.from()) && dateToIso(to) === dateToIso(this.to())) return;
    this.from.set(from);
    this.to.set(to);
    this.pageIndex.set(0);
    this.load();
  }

  onPage(e: PageEvent) {
    this.pageSize = e.pageSize;
    this.pageIndex.set(e.pageIndex);
    this.load();
  }

  private load() {
    const id = this.accountId();
    if (!id) return;
    const req = ++this.request;
    this.loading.set(true);
    this.api
      .ledger(id, {
        from: dateToIso(this.from()) || undefined,
        to: dateToIso(this.to()) || undefined,
        limit: this.pageSize,
        offset: this.pageIndex() * this.pageSize,
      })
      .subscribe({
        next: (l) => {
          if (req !== this.request) return;
          this.ledger.set(l);
          this.loading.set(false);
        },
        error: (e) => {
          if (req !== this.request) return;
          this.loading.set(false);
          this.snack.open(e?.error?.message ?? 'Could not load the ledger', 'OK', { duration: 4000 });
        },
      });
  }

  reconcile() {
    const account = this.account();
    if (!account) return;
    const data: ReconcileDialogData = { account };
    this.dialog
      .open(ReconcileDialogComponent, {
        data,
        width: '520px',
        maxWidth: '94vw',
        panelClass: 'txn-dialog-panel',
      })
      .afterClosed()
      .subscribe((r?: Reconciliation) => {
        if (!r) return;
        const msg = r.adjustment_id
          ? 'Adjustment added — the app now matches the bank'
          : this.same(r.bank_balance, r.app_balance)
            ? 'Matches the bank'
            : 'Check saved with the difference';
        this.snack.open(msg, 'OK', { duration: 3000 });
        this.load();
      });
  }
}
