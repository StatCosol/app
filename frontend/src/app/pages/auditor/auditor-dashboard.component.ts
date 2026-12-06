import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Subject, Subscription } from 'rxjs';
import { finalize, takeUntil, timeout } from 'rxjs/operators';
import { DashboardService } from '../../core/dashboard.service';
import {
  PageHeaderComponent,
  LoadingSpinnerComponent,
  EmptyStateComponent,
  ActionButtonComponent,
  FormSelectComponent,
} from '../../shared/ui';
import { AuditorWorklist, AuditorWorklistItem } from './auditor-dashboard.dto';

const EMPTY: AuditorWorklist = {
  needsYou: [],
  waiting: [],
  counts: { needsYou: 0, waiting: 0, overdue: 0, submittedThisMonth: 0 },
};

const REASON_LABELS: Record<string, string> = {
  RECHECK: 'Re-check',
  OVERDUE: 'Overdue',
  DUE_SOON: 'Due soon',
  CONTINUE: 'In progress',
  START: 'Not started',
  WAITING: 'Waiting',
};

/**
 * The auditor's home screen answers three questions in order: what needs me
 * today, what am I waiting on, and how am I doing. Each audit appears once,
 * with one button that opens it at the step that needs attention.
 */
@Component({
  selector: 'app-auditor-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    PageHeaderComponent,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    ActionButtonComponent,
    FormSelectComponent,
  ],
  templateUrl: './auditor-dashboard.component.html',
  styleUrls: ['./auditor-dashboard.component.scss'],
})
export class AuditorDashboardComponent implements OnInit, OnDestroy {
  loading = true;
  errorMsg: string | null = null;
  worklist: AuditorWorklist = EMPTY;
  /** '' shows every client. Filtering is local: the list is already loaded. */
  clientFilter = '';

  // Rebuilt only when the data or the chosen client changes, so the template
  // is handed the same arrays between renders.
  needsYou: AuditorWorklistItem[] = [];
  waiting: AuditorWorklistItem[] = [];
  clientOptions: Array<{ value: string; label: string }> = [];

  private destroy$ = new Subject<void>();
  private request?: Subscription;

  constructor(
    private readonly dashboard: DashboardService,
    private readonly router: Router,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  load(): void {
    // A slow earlier reply must not overwrite a newer one.
    this.request?.unsubscribe();
    this.loading = true;
    this.errorMsg = null;
    this.cdr.markForCheck();
    this.request = this.dashboard
      .getAuditorWorklist()
      .pipe(
        takeUntil(this.destroy$),
        timeout(20000),
        finalize(() => {
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (data) => this.setWorklist(data),
        error: (err) => {
          this.setWorklist(EMPTY);
          this.errorMsg =
            (typeof err?.error?.message === 'string' && err.error.message) ||
            'Your audits could not be loaded.';
        },
      });
  }

  setWorklist(data: AuditorWorklist | null | undefined): void {
    this.worklist = {
      needsYou: data?.needsYou || [],
      waiting: data?.waiting || [],
      counts: { ...EMPTY.counts, ...(data?.counts || {}) },
    };
    const clients = new Map<string, { name: string; count: number }>();
    for (const item of [...this.worklist.needsYou, ...this.worklist.waiting]) {
      const entry = clients.get(item.clientId) || {
        name: item.clientName || 'Client',
        count: 0,
      };
      entry.count++;
      clients.set(item.clientId, entry);
    }
    this.clientOptions = [
      { value: '', label: `All clients (${this.total})` },
      ...Array.from(clients, ([value, c]) => ({
        value,
        label: `${c.name} (${c.count})`,
      })).sort((a, b) => a.label.localeCompare(b.label)),
    ];
    if (!clients.has(this.clientFilter)) this.clientFilter = '';
    this.applyClientFilter();
  }

  applyClientFilter(): void {
    const keep = (item: AuditorWorklistItem) =>
      !this.clientFilter || item.clientId === this.clientFilter;
    this.needsYou = this.worklist.needsYou.filter(keep);
    this.waiting = this.worklist.waiting.filter(keep);
    this.cdr.markForCheck();
  }

  get total(): number {
    return this.worklist.needsYou.length + this.worklist.waiting.length;
  }

  /** A client picker only earns its space when there is more than one client. */
  get showClientFilter(): boolean {
    return this.clientOptions.length > 2;
  }

  get overdueShown(): number {
    return [...this.needsYou, ...this.waiting].filter(
      (i) => i.daysToDue !== null && i.daysToDue < 0,
    ).length;
  }

  open(item: AuditorWorklistItem): void {
    this.router.navigate(['/auditor/audits', item.auditId, 'workspace'], {
      queryParams: item.tab ? { tab: item.tab } : {},
    });
  }

  reasonLabel(item: AuditorWorklistItem): string {
    return REASON_LABELS[item.reason] || 'Open';
  }

  /** "Hyderabad Factory · Demo Facility Services": where, and whose audit. */
  place(item: AuditorWorklistItem): string {
    return [item.branchName, item.contractorName].filter(Boolean).join(' · ');
  }

  /** "Contractor audit · Nov 2026 · AUD-0012" */
  kind(item: AuditorWorklistItem): string {
    return [
      auditTypeLabel(item.auditType),
      periodLabel(item.periodCode),
      item.auditCode,
    ]
      .filter(Boolean)
      .join(' · ');
  }

  donePercent(item: AuditorWorklistItem): number | null {
    if (!item.checklistTotal) return null;
    const done = item.checklistTotal - item.checklistPending;
    return Math.round((done / item.checklistTotal) * 100);
  }
}

const AUDIT_TYPE_LABELS: Record<string, string> = {
  SHOPS_ESTABLISHMENT: 'Shops & Establishments audit',
  LABOUR_EMPLOYMENT: 'Labour law audit',
  E_MARKETING: 'E-marketing audit',
  FSSAI: 'FSSAI audit',
  HR: 'HR audit',
  GAP: 'Gap audit',
};

export function auditTypeLabel(code: string | null | undefined): string {
  const key = String(code || '').toUpperCase();
  if (!key) return '';
  if (AUDIT_TYPE_LABELS[key]) return AUDIT_TYPE_LABELS[key];
  const words = key.replace(/_/g, ' ').toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} audit`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11" reads as "Nov 2026"; anything else is shown as stored. */
export function periodLabel(code: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})$/.exec(String(code || ''));
  if (!match) return String(code || '');
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${month} ${match[1]}` : String(code);
}
