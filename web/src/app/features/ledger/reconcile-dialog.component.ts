import { Component, computed, inject, signal } from '@angular/core';
import { CurrencyPipe, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ApiService } from '../../core/api.service';
import { dateToIso } from '../../core/date';
import { Account, Reconciliation } from '../../core/models';
import { fromBankFigure, isCard, toPaise } from './ledger-math';

export interface ReconcileDialogData {
  account: Account;
}

/**
 * Compares the balance the bank shows on a date with the app's balance for
 * that date, and saves the check. When they differ, the user can save it as
 * it is or add a "Balance adjustment" that makes the app match the bank.
 */
@Component({
  selector: 'app-reconcile-dialog',
  imports: [CurrencyPipe, DatePipe, FormsModule, MatDatepickerModule, MatDialogModule, MatIconModule],
  template: `
    <div class="dialog">
      <header class="dialog-head">
        <div>
          <h2>Match with bank</h2>
          <p class="subtitle">{{ data.account.name }}</p>
        </div>
        <button type="button" class="close-btn" mat-dialog-close aria-label="Close">
          <mat-icon>close</mat-icon>
        </button>
      </header>

      <div class="dialog-body">
        <div class="field-row">
          <div class="field">
            <label for="rec-date">Balance as of</label>
            <div class="control date-control" (click)="picker.open()">
              <input
                id="rec-date"
                readonly
                [matDatepicker]="picker"
                [max]="today"
                [value]="date()"
                (dateChange)="setDate($event.value)"
              />
              <mat-datepicker-toggle class="date-toggle" [for]="picker" />
              <mat-datepicker #picker />
            </div>
          </div>
          <div class="field">
            <label for="rec-bank">{{ card ? 'Amount owed, per bank' : 'Balance, per bank' }}</label>
            <div class="control amount-control">
              <span class="rupee">₹</span>
              <input
                id="rec-bank"
                type="number"
                step="0.01"
                cdkFocusInitial
                placeholder="0.00"
                [ngModel]="bankFigure()"
                (ngModelChange)="bankFigure.set($event)"
              />
            </div>
          </div>
        </div>
        <p class="hint">
          Use the end-of-day balance from your bank app or statement for this date.
          @if (card) { Enter what you owe as a positive number. }
        </p>

        <div class="compare">
          <div>
            <span class="k">In the app</span>
            <span class="v">{{ appBalance() === null ? '…' : (shown(appBalance()!) | currency: 'INR' : 'symbol' : '1.2-2') }}</span>
          </div>
          <div>
            <span class="k">At the bank</span>
            <span class="v">{{ bankBalance() === null ? '—' : (shown(bankBalance()!) | currency: 'INR' : 'symbol' : '1.2-2') }}</span>
          </div>
          <div class="diff" [class.ok]="diff() === 0" [class.off]="diff() !== null && diff() !== 0">
            <span class="k">Difference</span>
            <span class="v">
              @if (diff() === null) { — }
              @else if (diff() === 0) { <mat-icon>check_circle</mat-icon> Matches }
              @else { {{ diffLabel() }} }
            </span>
          </div>
        </div>

        @if (diff() !== null && diff() !== 0) {
          <p class="explain">
            Look for a missing or duplicate transaction on or before
            {{ date() | date: 'd MMM yyyy' }} first. If you can't find one, add an adjustment:
            {{ diff()! > 0 ? 'an income' : 'an expense' }} of
            {{ absDiff() | currency: 'INR' : 'symbol' : '1.2-2' }} named “Balance adjustment”
            on that date.
          </p>
        }

        <div class="field">
          <label for="rec-note">Note (optional)</label>
          <input
            id="rec-note"
            class="control"
            maxlength="200"
            placeholder="e.g. December statement"
            [(ngModel)]="note"
          />
        </div>
      </div>

      <footer class="dialog-foot">
        <button type="button" class="btn-text" mat-dialog-close>Cancel</button>
        @if (diff() !== null && diff() !== 0) {
          <button type="button" class="btn-another" [disabled]="saving()" (click)="save(false)">
            Save without fixing
          </button>
          <button type="button" class="btn-save" [disabled]="saving()" (click)="save(true)">
            Add adjustment
          </button>
        } @else {
          <button type="button" class="btn-save" [disabled]="saving() || diff() === null" (click)="save(false)">
            Save check
          </button>
        }
      </footer>
    </div>
  `,
  styles: [
    `
      .dialog { display: flex; flex-direction: column; max-height: 90vh; }
      .dialog-head {
        display: flex; align-items: flex-start; justify-content: space-between;
        gap: 12px; padding: 20px 26px 14px;
      }
      .dialog-head h2 {
        margin: 0; font-size: 1.5rem; font-weight: 800; letter-spacing: -0.02em; color: var(--ink);
      }
      .subtitle { margin: 5px 0 0; color: var(--ink-faint); font-size: 0.92rem; }
      .close-btn {
        flex: none; display: grid; place-items: center; width: 38px; height: 38px;
        border-radius: 11px; border: 1px solid var(--field-border); background: var(--field-bg);
        color: var(--ink-soft); cursor: pointer;
        mat-icon { font-size: 20px; width: 20px; height: 20px; }
      }
      .close-btn:hover { background: var(--hover-bg); color: var(--ink); }

      .dialog-body {
        flex: 1 1 auto; min-height: 0; overflow-y: auto;
        padding: 4px 26px 14px; display: flex; flex-direction: column; gap: 14px;
      }
      .field { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
      .field label { font-size: 0.82rem; font-weight: 600; color: var(--ink-faint); }
      .field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }

      .control {
        width: 100%; box-sizing: border-box; border-radius: 13px;
        background: var(--field-bg); border: 1px solid var(--field-border);
        padding: 13px 15px; color: var(--ink); font: inherit; font-size: 0.98rem; outline: none;
      }
      .control::placeholder { color: var(--ink-faint); }
      .control:focus, .control:focus-within { border-color: var(--accent); }
      .date-control {
        display: flex; align-items: center; gap: 6px; padding: 5px 8px 5px 15px;
        min-height: 48px; cursor: pointer;
      }
      .date-control input, .amount-control input {
        flex: 1; min-width: 0; border: none; background: transparent; outline: none;
        color: var(--ink); font: inherit; font-size: 0.98rem;
      }
      .date-control input { cursor: pointer; }
      .date-control .date-toggle { flex: none; color: var(--ink-faint); }
      .amount-control { display: flex; align-items: center; gap: 8px; min-height: 48px; padding: 0 15px; }
      .amount-control .rupee { color: var(--accent); font-weight: 700; font-size: 1.05rem; }

      .hint { margin: -6px 0 0; font-size: 0.8rem; color: var(--ink-faint); }

      .compare {
        display: grid; grid-template-columns: repeat(3, 1fr); gap: 1px;
        border-radius: 13px; overflow: hidden; border: 1px solid var(--field-border);
        background: var(--field-border);

        > div {
          display: flex; flex-direction: column; gap: 4px; padding: 12px 14px;
          background: var(--surface-2);
        }
        .k { font-size: 0.72rem; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: var(--ink-faint); }
        .v {
          display: flex; align-items: center; gap: 4px;
          font-weight: 700; font-size: 1rem; color: var(--ink); font-variant-numeric: tabular-nums;
        }
        .v mat-icon { font-size: 18px; width: 18px; height: 18px; }
        .diff.ok .v { color: var(--accent-ink); }
        .diff.off .v { color: var(--danger); }
      }
      .explain { margin: 0; font-size: 0.86rem; line-height: 1.45; color: var(--ink-soft); }

      .dialog-foot {
        display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 10px;
        padding: 14px 26px 16px; border-top: 1px solid var(--hairline);
      }
      .btn-text {
        border: none; background: transparent; cursor: pointer; color: var(--accent-bright);
        font: inherit; font-weight: 700; font-size: 0.95rem; padding: 11px 18px; border-radius: 11px;
      }
      .btn-text:hover { background: var(--hover-bg); }
      .btn-another {
        border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
        background: color-mix(in srgb, var(--accent) 10%, transparent);
        cursor: pointer; color: var(--accent-ink); font: inherit; font-weight: 700;
        font-size: 0.95rem; padding: 10px 16px; border-radius: 11px;
      }
      .btn-save {
        border: none; cursor: pointer; font: inherit; font-weight: 700; font-size: 0.95rem;
        padding: 11px 22px; border-radius: 11px; background: var(--accent-grad); color: var(--on-accent);
      }
      .btn-save:disabled, .btn-another:disabled { opacity: 0.5; cursor: not-allowed; }

      @media (max-width: 700px) {
        .field-row { grid-template-columns: 1fr; }
        .compare { grid-template-columns: 1fr; }
      }
    `,
  ],
})
export class ReconcileDialogComponent {
  readonly data = inject<ReconcileDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<ReconcileDialogComponent, Reconciliation>);
  private readonly api = inject(ApiService);
  private readonly snack = inject(MatSnackBar);

  readonly card = isCard(this.data.account);
  readonly today = new Date();
  readonly date = signal(new Date());
  /** What the user typed: a balance, or for a card the amount owed. */
  readonly bankFigure = signal<number | null>(null);
  readonly appBalance = signal<number | null>(null);
  readonly saving = signal(false);
  note = '';

  readonly bankBalance = computed(() => {
    const v = this.bankFigure();
    return v === null || (v as unknown) === '' ? null : fromBankFigure(this.data.account, Number(v));
  });
  /** Bank minus app, in rupees; positive when the bank holds more. */
  readonly diff = computed(() => {
    const bank = this.bankBalance();
    const app = this.appBalance();
    if (bank === null || app === null) return null;
    return (toPaise(bank) - toPaise(app)) / 100;
  });
  readonly absDiff = computed(() => Math.abs(this.diff() ?? 0));
  readonly diffLabel = computed(() => {
    const d = this.diff() ?? 0;
    const amount = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Math.abs(d));
    if (this.card) return d > 0 ? `Bank says you owe ${amount} less` : `Bank says you owe ${amount} more`;
    return d > 0 ? `Bank has ${amount} more` : `Bank has ${amount} less`;
  });

  private request = 0;

  constructor() {
    this.loadAppBalance();
  }

  /** Cards read as the amount owed, so the numbers match the bank's wording. */
  shown(balance: number): number {
    return this.card ? -balance : balance;
  }

  setDate(d: Date | null) {
    if (!d) return;
    this.date.set(d);
    this.loadAppBalance();
  }

  private loadAppBalance() {
    const id = ++this.request;
    this.appBalance.set(null);
    this.api.accountBalanceOn(this.data.account.id, dateToIso(this.date())).subscribe({
      next: (r) => {
        if (id === this.request) this.appBalance.set(Number(r.balance));
      },
      error: () => this.snack.open('Could not load the app balance', 'OK', { duration: 4000 }),
    });
  }

  save(adjust: boolean) {
    const bank = this.bankBalance();
    if (bank === null || this.saving()) return;
    this.saving.set(true);
    this.api
      .reconcileAccount(this.data.account.id, {
        as_of: dateToIso(this.date()),
        bank_balance: bank,
        adjust,
        note: this.note.trim() || undefined,
      })
      .subscribe({
        next: (r) => this.ref.close(r),
        error: (e) => {
          this.saving.set(false);
          this.snack.open(e?.error?.message ?? 'Could not save', 'OK', { duration: 4000 });
        },
      });
  }
}
