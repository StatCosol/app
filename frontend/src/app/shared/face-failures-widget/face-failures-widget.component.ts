import { IconComponent } from '../ui/icon/icon.component';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Input,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';

import { RouterModule } from '@angular/router';
import {
  ClientMobileAttendanceService,
  FailedScanStats,
} from '../../pages/client/mobile-attendance/client-mobile-attendance.service';

@Component({
  selector: 'app-face-failures-widget',
  standalone: true,
  imports: [IconComponent, RouterModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
      <div class="flex items-center justify-between mb-3">
        <div class="flex items-center gap-2 min-w-0">
          <h3 class="text-sm font-semibold text-slate-800">
            Face-scan failures (last 7 days)
          </h3>
          @if (alertsCount > 0) {
<a
             [routerLink]="route"
             [title]="alertsCount + ' open spike alert(s) in the last 7 days'"
             class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-semibold hover:bg-rose-200">
            <span class="inline-block w-1.5 h-1.5 rounded-full bg-rose-500"></span>
            {{ alertsCount }} alert{{ alertsCount === 1 ? '' : 's' }}
          </a>
}
        </div>
        <a
          [routerLink]="route"
          class="compact-action text-xs font-medium text-brand-600 hover:text-brand-800"
         title="View all →" aria-label="View all →" data-action-label="View all →" data-action-icon="eye"><ui-icon name="eye" [size]="20" /></a>
      </div>

      @if (!loading) {

        @if (stats) {
<div class="grid grid-cols-3 gap-3">
          <div class="rounded-lg bg-slate-50 p-3 text-center">
            <p class="text-2xl font-bold text-slate-800">{{ stats.total }}</p>
            <p class="text-[11px] text-slate-500 mt-0.5">Total failures</p>
          </div>
          <div class="rounded-lg bg-brand-50 p-3 text-center">
            <p class="text-2xl font-bold text-brand-700">
              {{ stats.bySubject.employee }}
            </p>
            <p class="text-[11px] text-slate-500 mt-0.5">Employees</p>
          </div>
          <div class="rounded-lg bg-amber-50 p-3 text-center">
            <p class="text-2xl font-bold text-amber-700">
              {{ stats.bySubject.contractor }}
            </p>
            <p class="text-[11px] text-slate-500 mt-0.5">Contractors</p>
          </div>
        </div>
} @else {

          <p class="text-xs text-slate-400 py-3 text-center">
            No failure data
          </p>
        
}

        @if (stats && topReason(); as tr) {
<div

          class="mt-3 text-xs text-slate-600"
        >
          Top reason:
          <span class="font-medium text-slate-800" [title]="tr.reason">
            {{ tr.reason }}
          </span>
          <span class="text-slate-500"> ({{ tr.count }})</span>
        </div>
}


      
} @else {

        <div class="py-4 flex justify-center">
          <div
            class="h-5 w-5 border-2 border-slate-300 border-t-brand-500 rounded-full animate-spin"
          ></div>
        </div>

}

      
    </div>
  `,
})
export class FaceFailuresWidgetComponent implements OnInit, OnDestroy {
  @Input() route = '/client/face-failures';

  loading = true;
  stats: FailedScanStats | null = null;
  alertsCount = 0;
  private readonly destroy$ = new Subject<void>();

  constructor(
    private svc: ClientMobileAttendanceService,
    private cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    const today = new Date();
    const weekAgo = new Date(today.getTime() - 6 * 24 * 60 * 60 * 1000);
    const from = `${this.toIsoDate(weekAgo)}T00:00:00.000Z`;
    const to = `${this.toIsoDate(today)}T23:59:59.999Z`;
    this.svc
      .loadFailureWidgetSummary({ from, to }, 20)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: ({ stats, alertsCount }) => {
          this.stats = stats;
          this.alertsCount = alertsCount;
          this.loading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.alertsCount = 0;
          this.loading = false;
          this.cdr.markForCheck();
        },
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  topReason(): { reason: string; count: number } | null {
    return this.stats?.byReason?.[0] ?? null;
  }

  private toIsoDate(d: Date): string {
    const m = `${d.getMonth() + 1}`.padStart(2, '0');
    const day = `${d.getDate()}`.padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }
}
