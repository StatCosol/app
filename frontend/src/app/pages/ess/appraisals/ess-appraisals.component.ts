import { I18N_PIPES } from '../../../core/i18n/i18n.pipes';
import { injectI18n } from '../../../core/i18n/i18n.service';
import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';

import { RouterLink } from '@angular/router';
import { Subject } from 'rxjs';
import { takeUntil, finalize } from 'rxjs/operators';
import { EssApiService } from '../ess-api.service';
import { PageHeaderComponent } from '../../../shared/ui';

@Component({
  selector: 'app-ess-appraisals',
  standalone: true,
  imports: [...I18N_PIPES, RouterLink, PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-7xl mx-auto px-4 sm:px-6 py-6">
      <ui-page-header
        [title]="'My Appraisals' | t"
        [subtitle]="'View your performance appraisals and submit self-ratings' | t">
      </ui-page-header>

      @if (loading) {
<div class="flex items-center justify-center py-20"><div class="spinner"></div></div>
}

      @if (!loading && !appraisals.length) {
<div class="table-card text-center py-16">
        <svg class="mx-auto mb-4 text-gray-300" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 00-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 00.75-.75 2.25 2.25 0 00-.1-.664m-5.8 0A2.251 2.251 0 0113.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25z" />
        </svg>
        <p class="text-gray-400 text-sm">{{ 'No appraisals found for your profile yet.' | t }}</p>
      </div>
}

      @if (!loading && appraisals.length) {
<div class="grid gap-4">
        @for (a of appraisals; track trackById($index, a)) {
<div
          class="table-card hover:shadow-md transition-shadow cursor-pointer"
          [routerLink]="['/ess/appraisals', a.id]">
          <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <h3 class="text-base font-semibold text-gray-900">{{ a.cycle_name }}</h3>
              <p class="text-xs text-gray-500 mt-0.5">{{ a.financial_year }}</p>
            </div>
            <div class="flex items-center gap-3 flex-wrap">
              <span class="badge"
                [class.bg-amber-100]="a.status === 'INITIATED' || a.status === 'SENT_BACK'"
                [class.text-amber-800]="a.status === 'INITIATED' || a.status === 'SENT_BACK'"
                [class.bg-brand-100]="a.status === 'SELF_SUBMITTED' || a.status === 'MANAGER_REVIEWED' || a.status === 'BRANCH_REVIEWED'"
                [class.text-brand-700]="a.status === 'SELF_SUBMITTED' || a.status === 'MANAGER_REVIEWED' || a.status === 'BRANCH_REVIEWED'"
                [class.bg-emerald-100]="a.status === 'CLIENT_APPROVED' || a.status === 'LOCKED'"
                [class.text-emerald-700]="a.status === 'CLIENT_APPROVED' || a.status === 'LOCKED'"
                [class.bg-red-100]="a.status === 'REJECTED'"
                [class.text-red-700]="a.status === 'REJECTED'">
                {{ formatStatus(a.status) }}
              </span>
              @if (a.total_score) {
<span class="text-sm font-semibold"
                [class.text-emerald-600]="a.total_score >= 3.5"
                [class.text-amber-600]="a.total_score >= 2 && a.total_score < 3.5"
                [class.text-red-600]="a.total_score < 2">
                {{ 'Score: {score}' | t: { score: a.total_score } }}
              </span>
}
              @if (a.final_rating_label) {
<span class="badge bg-brand-100 text-brand-700">{{ a.final_rating_label }}</span>
}
            </div>
          </div>
          <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3 text-sm">
            <div><span class="text-gray-500">{{ 'Department:' | t }}</span> <span class="font-medium ml-1">{{ a.department || '—' }}</span></div>
            <div><span class="text-gray-500">{{ 'Designation:' | t }}</span> <span class="font-medium ml-1">{{ a.designation || '—' }}</span></div>
            <div><span class="text-gray-500">{{ 'Branch:' | t }}</span> <span class="font-medium ml-1">{{ a.branch_name || '—' }}</span></div>
            <div>
              @if (canSelfReview(a)) {
<span class="text-brand-600 font-medium text-xs">{{ '✎ Self-rating pending' | t }}</span>
}
              @if (a.self_status === 'SUBMITTED') {
<span class="text-emerald-600 font-medium text-xs">{{ '✓ Self-rating submitted' | t }}</span>
}
            </div>
          </div>
        </div>
}
      </div>
}
    </div>
  `,
})
export class EssAppraisalsComponent implements OnInit, OnDestroy {
  protected readonly i18n = injectI18n();
  private destroy$ = new Subject<void>();
  loading = true;
  appraisals: any[] = [];

  constructor(private api: EssApiService, private cdr: ChangeDetectorRef) {}

  ngOnInit() {
    this.api.getMyAppraisals().pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); }),
    ).subscribe(data => { this.appraisals = data; });
  }

  canSelfReview(a: any): boolean {
    return ['INITIATED', 'SENT_BACK'].includes(a.status) && a.self_status !== 'SUBMITTED';
  }

  formatStatus(status: string): string {
    return (status || '').replace(/_/g, ' ');
  }

  trackById(_: number, item: any) { return item.id; }
  ngOnDestroy() { this.destroy$.next(); this.destroy$.complete(); }
}
