import { I18N_PIPES } from '../../../core/i18n/i18n.pipes';
import { injectI18n, markT } from '../../../core/i18n/i18n.service';
import { downloadBlob } from "../../../shared/utils/download-blob";
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { EssApiService, Payslip } from '../ess-api.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { PageHeaderComponent } from '../../../shared/ui';

@Component({
  selector: 'app-ess-payslips',
  standalone: true,
  imports: [...I18N_PIPES, CommonModule, FormsModule, PageHeaderComponent],
  template: `
    <div class="max-w-5xl mx-auto space-y-6">
      <ui-page-header [title]="'My Payslips' | t" [subtitle]="'Download monthly salary slips' | t"></ui-page-header>

      <!-- Filter bar -->
      <div class="flex flex-wrap items-end gap-3">
        <div>
          <label for="payslip-year" class="block text-xs text-gray-500 mb-1">{{ 'Year' | t }}</label>
          <select id="payslip-year" name="filterYear" [(ngModel)]="filterYear" (ngModelChange)="applyFilter()" class="input-sm">
            <option value="">{{ 'All Years' | t }}</option>
            @for (y of yearOptions; track y) {
<option [value]="y">{{ y }}</option>
}
          </select>
        </div>
        <div>
          <label for="payslip-month" class="block text-xs text-gray-500 mb-1">{{ 'Month' | t }}</label>
          <select id="payslip-month" name="filterMonth" [(ngModel)]="filterMonth" (ngModelChange)="applyFilter()" class="input-sm">
            <option value="">{{ 'All Months' | t }}</option>
            @for (m of monthFilterOptions; track m) {
<option [value]="m.value">{{ m.label | t }}</option>
}
          </select>
        </div>
        <span class="text-sm text-gray-500 ml-auto">{{ (filteredPayslips.length === 1 ? '1 payslip' : '{count} payslips') | t: { count: filteredPayslips.length } }}</span>
      </div>

      @if (loading) {
<div class="text-gray-500 text-sm">{{ 'Loading...' | t }}</div>
}

      @if (!loading && !filteredPayslips.length) {
<div
           class="bg-white border border-gray-200 rounded-xl p-8 text-center text-gray-500">
        {{ 'No payslips found for the selected filter.' | t }}
      </div>
}

      @if (!loading && filteredPayslips.length) {
<div class="section-card">
        <div class="table-wrap"><table class="data-table">
          <thead>
            <tr>
              <th>{{ 'Period' | t }}</th>
              <th>{{ 'File' | t }}</th>
              <th>{{ 'Size' | t }}</th>
              <th class="text-right">{{ 'Generated' | t }}</th>
              <th class="text-right">{{ 'Download' | t }}</th>
            </tr>
          </thead>
          <tbody>
            @for (p of filteredPayslips; track p) {
<tr>
              <td class="font-medium">{{ monthName(p.periodMonth) }} {{ p.periodYear }}</td>
              <td>
                @if (p.fileName) {
<span class="text-gray-700">{{ p.fileName }}</span>
}
                @if (!p.fileName) {
<span class="text-gray-400">-</span>
}
              </td>
              <td class="text-sm text-gray-500">{{ formatSize(p.fileSize) }}</td>
              <td class="text-right text-sm text-gray-500">{{ p.generatedAt | date:'mediumDate' }}</td>
              <td class="text-right">
                <button (click)="download(p)" [disabled]="downloading.has(p.id)" class="download-btn">
                  @if (!downloading.has(p.id)) {
<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                          d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/>
                  </svg>
}
                  <span>{{ downloading.has(p.id) ? 'Downloading...' : 'PDF' }}</span>
                </button>
              </td>
            </tr>
}
          </tbody>
        </table></div>
      </div>
}
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .section-card {
      background: white;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 20px;
      overflow-x: auto;
    }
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
    .download-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: #0f2547;
      color: white;
      padding: 6px 14px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 600;
      border: none;
      cursor: pointer;
      transition: opacity 0.15s;
    }
    .download-btn:hover { opacity: 0.9; }
    .download-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .download-btn svg { width: 16px; height: 16px; }
    .input-sm {
      border: 1px solid #d1d5db; border-radius: 0.5rem;
      padding: 0.375rem 0.75rem; font-size: 0.875rem;
      background: white; min-width: 120px;
    }
  `],
})
export class EssPayslipsComponent implements OnInit, OnDestroy {
  protected readonly i18n = injectI18n();
  payslips: Payslip[] = [];
  filteredPayslips: Payslip[] = [];
  loading = false;
  downloading = new Set<string>();
  filterYear = '';
  filterMonth = '';
  private readonly destroy$ = new Subject<void>();

  private months = [
    '', 'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  readonly yearOptions: number[] = (() => {
    const now = new Date().getFullYear();
    return [now, now - 1, now - 2, now - 3];
  })();

  readonly monthFilterOptions = [
    { value: '1', label: markT('January') }, { value: '2', label: markT('February') },
    { value: '3', label: markT('March') }, { value: '4', label: markT('April') },
    { value: '5', label: markT('May') }, { value: '6', label: markT('June') },
    { value: '7', label: markT('July') }, { value: '8', label: markT('August') },
    { value: '9', label: markT('September') }, { value: '10', label: markT('October') },
    { value: '11', label: markT('November') }, { value: '12', label: markT('December') },
  ];

  constructor(private api: EssApiService, private cdr: ChangeDetectorRef, private toast: ToastService) {}

  ngOnInit(): void {
    this.loading = true;
    this.api.listPayslips()
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.loading = false; this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: (list) => { this.loading = false; this.payslips = list; this.applyFilter(); },
        error: () => { this.loading = false; this.payslips = []; this.filteredPayslips = []; },
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  applyFilter(): void {
    let result = [...this.payslips];
    if (this.filterYear) {
      result = result.filter(p => String(p.periodYear) === this.filterYear);
    }
    if (this.filterMonth) {
      result = result.filter(p => String(p.periodMonth) === this.filterMonth);
    }
    this.filteredPayslips = result;
  }

  monthName(m: number): string {
    return this.months[m] || String(m);
  }

  formatSize(bytes: string): string {
    const b = parseInt(bytes, 10);
    if (isNaN(b) || b === 0) return '-';
    if (b < 1024) return `${b} B`;
    if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / 1048576).toFixed(1)} MB`;
  }

  download(p: Payslip): void {
    if (this.downloading.has(p.id)) return; // prevent double-click
    this.downloading.add(p.id);
    this.cdr.detectChanges();
    this.api.downloadPayslip(p.id)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.downloading.delete(p.id); this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: (blob) => {
          this.downloading.delete(p.id);
          void downloadBlob(blob, p.fileName || `payslip_${p.periodYear}_${p.periodMonth}.pdf`)
            .catch(() => this.toast.error(this.i18n.t('Could not save payslip.')));
        },
        error: () => {
          this.downloading.delete(p.id);
          this.toast.error(this.i18n.t('Failed to download payslip. The file may not be available.'));
        },
      });
  }
}
