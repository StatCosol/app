import { ChangeDetectionStrategy, Component, DestroyRef, Input, OnChanges, OnInit, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { Subscription } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AtRiskItem, PredictiveAction, PredictiveRiskApi } from '../../../core/api/predictive-risk.api';

/**
 * "At risk next month" — sits beside the existing risk scores (does not replace
 * them). Lists branches/contractors the daily prediction job thinks are likely
 * to miss compliance next month, with the top reasons and one-click tasks.
 * The server scopes the list to the signed-in user.
 */
@Component({
  selector: 'app-at-risk-next-month',
  standalone: true,
  imports: [DecimalPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="rounded-2xl border border-gray-200 bg-white p-4 mb-4" aria-labelledby="at-risk-next-month-title">
      <div class="flex items-start justify-between gap-3 mb-3">
        <div>
          <h3 id="at-risk-next-month-title" class="text-lg font-semibold text-gray-900">At risk next month</h3>
          <p class="text-xs text-gray-600">
            Likely to miss compliance items{{ targetMonth() ? ' in ' + targetMonth() : '' }} — predicted daily from past uploads, corrections, renewals and payroll.
          </p>
        </div>
        <button type="button" class="px-3 py-1.5 rounded-lg border border-gray-300 text-sm text-gray-700 hover:bg-gray-50"
          (click)="load()" [disabled]="loading()">{{ loading() ? 'Loading…' : 'Refresh' }}</button>
      </div>

      @if (error()) {
        <p class="text-sm text-red-700" role="alert">{{ error() }}</p>
      } @else if (!loading() && !items().length) {
        <p class="text-sm text-gray-600">No branch or contractor is currently predicted to be at risk.</p>
      }

      <ul class="divide-y divide-gray-100">
        @for (item of items(); track item.id) {
          <li class="py-3">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-xs font-semibold px-2 py-0.5 rounded-full" [class]="badge(item.band)">{{ item.band }}</span>
              <span class="font-medium text-gray-900">{{ title(item) }}</span>
              @if (showClient && item.clientName) {
                <span class="text-xs text-gray-600">· {{ item.clientName }}</span>
              }
              <span class="ml-auto text-xs text-gray-700"
                [title]="item.calibrated ? 'Calibrated on past months' : 'Not enough history yet to calibrate'">
                {{ item.probability * 100 | number: '1.0-0' }}% chance{{ item.calibrated ? '' : ' (estimate)' }}
              </span>
            </div>
            <p class="text-sm text-gray-700 mt-1">{{ item.summary }}</p>
            @if (item.reasons.length) {
              <ol class="mt-1 ml-5 list-decimal text-xs text-gray-700">
                @for (r of item.reasons; track r.key) {
                  <li>{{ r.text }}</li>
                }
              </ol>
            }
            @if (item.actions.length) {
              <div class="mt-2 flex flex-col gap-1">
                @for (a of item.actions; track a.key) {
                  <div class="flex flex-wrap items-center gap-2 text-xs">
                    <span class="text-gray-800">{{ a.text }}</span>
                    <span class="text-gray-600">by {{ a.dueDate }}</span>
                    @if (a.taskId) {
                      <span class="px-2 py-0.5 rounded bg-green-50 text-green-800 border border-green-200">Task created</span>
                    } @else {
                      <button type="button" class="px-2 py-0.5 rounded border border-indigo-300 text-indigo-800 hover:bg-indigo-50"
                        [disabled]="busy() === item.id + a.key" (click)="createTask(item, a)"
                        [attr.aria-label]="'Create task: ' + a.text">Create task</button>
                    }
                  </div>
                }
              </div>
            }
          </li>
        }
      </ul>
    </section>
  `,
})
export class AtRiskNextMonthComponent implements OnChanges, OnInit {
  /** Optional client filter (e.g. a CRM's selected client). The server enforces scope either way. */
  @Input() clientId: string | null = null;
  @Input() limit = 10;
  /** Show the company name (multi-client dashboards). */
  @Input() showClient = true;

  private readonly api = inject(PredictiveRiskApi);
  private readonly destroyRef = inject(DestroyRef);
  private loadSub?: Subscription;
  readonly items = signal<AtRiskItem[]>([]);
  readonly targetMonth = signal<string | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly busy = signal<string | null>(null);
  private loaded = false;

  ngOnChanges(): void {
    this.load();
  }

  ngOnInit(): void {
    // ngOnChanges does not fire when no input is bound.
    if (!this.loaded) this.load();
  }

  load(): void {
    this.loaded = true;
    this.loading.set(true);
    this.error.set(null);
    this.loadSub?.unsubscribe();
    this.loadSub = this.api
      .atRisk({ clientId: this.clientId, limit: this.limit })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.items.set(res.items ?? []);
          this.targetMonth.set(res.targetMonth);
          this.loading.set(false);
        },
        error: () => {
          this.error.set('Predictions could not be loaded.');
          this.loading.set(false);
        },
      });
  }

  title(item: AtRiskItem): string {
    return item.subjectType === 'CONTRACTOR'
      ? `${item.contractorName ?? 'Contractor'} @ ${item.branchName ?? 'branch'}`
      : (item.branchName ?? 'Branch');
  }

  badge(band: string): string {
    return band === 'HIGH'
      ? 'bg-red-100 text-red-800'
      : band === 'MEDIUM'
        ? 'bg-amber-100 text-amber-900'
        : 'bg-green-100 text-green-800';
  }

  createTask(item: AtRiskItem, action: PredictiveAction): void {
    this.busy.set(item.id + action.key);
    this.api
      .createTask(item.id, action.key)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
      next: (res) => {
        this.items.update((list) =>
          list.map((i) =>
            i.id !== item.id
              ? i
              : { ...i, actions: i.actions.map((a) => (a.key === action.key ? { ...a, taskId: res.taskId } : a)) },
          ),
        );
        this.busy.set(null);
      },
      error: () => {
        this.error.set('The task could not be created.');
        this.busy.set(null);
      },
    });
  }
}
