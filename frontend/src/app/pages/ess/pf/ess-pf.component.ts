import { I18N_PIPES } from '../../../core/i18n/i18n.pipes';
import { injectI18n } from '../../../core/i18n/i18n.service';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';

import { forkJoin, Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { EssApiService, StatutoryDetails, ContributionRow } from '../ess-api.service';
import { PageHeaderComponent } from '../../../shared/ui';

@Component({
  selector: 'app-ess-pf',
  standalone: true,
  imports: [...I18N_PIPES, PageHeaderComponent],
  template: `
    <div class="max-w-5xl mx-auto space-y-6">
      <ui-page-header [title]="'My PF Details' | t" [subtitle]="'Provident fund identity and monthly contributions' | t"></ui-page-header>

      @if (loading) {
<div class="text-gray-500 text-sm">{{ 'Loading...' | t }}</div>
}

      <!-- PF Identity Card -->
      @if (!loading && statutory) {
<div class="info-card">
        <h2 class="card-title">{{ 'Provident Fund Information' | t }}</h2>
        <div class="info-grid">
          <div class="info-item">
            <span class="info-label">UAN</span>
            <span class="info-value highlight">{{ statutory.pf.uan || 'Not assigned' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">{{ 'PF Member ID' | t }}</span>
            <span class="info-value highlight">{{ statutory.pf.memberId || 'Not assigned' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">{{ 'PF Join Date' | t }}</span>
            <span class="info-value">{{ statutory.pf.joinDate || '-' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">{{ 'PF Exit Date' | t }}</span>
            <span class="info-value">{{ statutory.pf.exitDate || 'Active' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">{{ 'PF Applicable' | t }}</span>
            <span class="info-value">
              <span class="status-badge" [class.active]="statutory.pf.applicable">
                {{ statutory.pf.applicable ? 'Yes' : 'No' }}
              </span>
            </span>
          </div>
          <div class="info-item">
            <span class="info-label">{{ 'PF Registered' | t }}</span>
            <span class="info-value">
              <span class="status-badge" [class.active]="statutory.pf.registered">
                {{ statutory.pf.registered ? 'Yes' : 'No' }}
              </span>
            </span>
          </div>
          @if (statutory.pf.wages) {
<div class="info-item">
            <span class="info-label">{{ 'PF Wages' | t }}</span>
            <span class="info-value">₹{{ statutory.pf.wages }}</span>
          </div>
}
        </div>
      </div>
}

      <!-- Monthly PF Contributions -->
      @if (!loading) {
<div class="info-card">
        <h2 class="card-title">{{ 'Monthly PF Contributions' | t }}</h2>

        @if (!pfContributions.length) {
<div class="text-gray-500 text-sm py-4">
          {{ 'No contribution data found for the selected period.' | t }}
        </div>
}

        @if (pfContributions.length) {
<div class="overflow-x-auto">
          <table class="data-table">
            <thead>
              <tr>
                <th>{{ 'Period' | t }}</th>
                <th class="text-right">{{ 'Gross Wages' | t }}</th>
                <th class="text-right">{{ 'Employee PF (12%)' | t }}</th>
                <th class="text-right">{{ 'Employer PF' | t }}</th>
                <th class="text-right">{{ 'EPS (Employer)' | t }}</th>
                <th class="text-right">{{ 'Total' | t }}</th>
              </tr>
            </thead>
            <tbody>
              @for (c of pfContributions; track c) {
<tr>
                <td class="font-medium">{{ monthName(c.periodMonth) }} {{ c.periodYear }}</td>
                <td class="text-right">₹{{ c.grossEarnings }}</td>
                <td class="text-right">₹{{ c.pfEmployee }}</td>
                <td class="text-right">₹{{ c.pfEmployer }}</td>
                <td class="text-right">₹{{ c.epsEmployer }}</td>
                <td class="text-right font-semibold">₹{{ pfTotal(c) }}</td>
              </tr>
}
            </tbody>
            <tfoot>
              <tr class="font-bold border-t-2 border-gray-300">
                <td>{{ 'Total' | t }}</td>
                <td class="text-right">₹{{ sumField('grossEarnings') }}</td>
                <td class="text-right">₹{{ sumField('pfEmployee') }}</td>
                <td class="text-right">₹{{ sumField('pfEmployer') }}</td>
                <td class="text-right">₹{{ sumField('epsEmployer') }}</td>
                <td class="text-right">₹{{ grandPfTotal() }}</td>
              </tr>
            </tfoot>
          </table>
        </div>
}
      </div>
}
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .info-card {
      background: white;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 20px;
    }
    .card-title {
      font-size: 16px;
      font-weight: 700;
      color: #111827;
      margin-bottom: 16px;
    }
    .info-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 16px;
    }
    .info-item { display: flex; flex-direction: column; gap: 2px; }
    .info-label { font-size: 12px; font-weight: 500; color: #5b6472; text-transform: uppercase; letter-spacing: 0.05em; }
    .info-value { font-size: 15px; color: #111827; }
    .info-value.highlight { font-weight: 700; color: #1d4ed8; font-size: 16px; }

    .status-badge {
      display: inline-block;
      padding: 2px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: #fee2e2;
      color: #b91c1c;
    }
    .status-badge.active { background: #dcfce7; color: #15803d; }

    .data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 14px;
    }
    .data-table th {
      text-align: left;
      padding: 8px 12px;
      font-weight: 600;
      color: #5b6472;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      border-bottom: 2px solid #e5e7eb;
    }
    .data-table td {
      padding: 10px 12px;
      border-bottom: 1px solid #f3f4f6;
      color: #111827;
    }
    .data-table tfoot td {
      padding: 12px;
      border-top: 2px solid #d1d5db;
    }
  `],
})
export class EssPfComponent implements OnInit, OnDestroy {
  protected readonly i18n = injectI18n();
  loading = false;
  private readonly destroy$ = new Subject<void>();
  statutory: StatutoryDetails | null = null;
  pfContributions: ContributionRow[] = [];

  private months = [
    '', 'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  constructor(private api: EssApiService, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.loading = true;
    forkJoin({
      statutory: this.api.getStatutory(),
      contributions: this.api.getContributions(),
    })
    .pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.loading = false; this.cdr.detectChanges(); }),
    )
    .subscribe({
      next: (data) => {
        this.loading = false;
        this.statutory = data.statutory;
        this.pfContributions = data.contributions;
      },
      error: () => {
        this.loading = false;
        this.statutory = null;
        this.pfContributions = [];
      },
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  monthName(m: number): string { return this.months[m] || String(m); }

  pfTotal(c: ContributionRow): string {
    return (parseFloat(c.pfEmployee) + parseFloat(c.pfEmployer) + parseFloat(c.epsEmployer)).toFixed(2);
  }

  sumField(field: keyof ContributionRow): string {
    return this.pfContributions
      .reduce((sum, c) => sum + parseFloat(String(c[field]) || '0'), 0)
      .toFixed(2);
  }

  grandPfTotal(): string {
    return this.pfContributions
      .reduce((sum, c) => sum + parseFloat(c.pfEmployee) + parseFloat(c.pfEmployer) + parseFloat(c.epsEmployer), 0)
      .toFixed(2);
  }
}
