import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Subject, of } from 'rxjs';
import { catchError, takeUntil } from 'rxjs/operators';
import { AuditsService } from '../../../core/audits.service';
import {
  EmptyStateComponent,
  LoadingSpinnerComponent,
  PageHeaderComponent,
} from '../../../shared/ui';

interface RepeatNcAuditRef {
  auditId: string;
  auditCode: string | null;
  /** Only the auditor's own audits can be opened from here. */
  mine: boolean;
}

interface RepeatNcItem {
  signature: string;
  remark?: string | null;
  auditRefs?: RepeatNcAuditRef[] | null;
  documentName: string | null;
  occurrences: number;
  audits: number;
  lastSeenAt: string | null;
  maxRecurrenceCount: number | null;
}

interface ClientOpt {
  client_id: string;
  client_name: string;
}

@Component({
  selector: 'app-auditor-repeat-nc-analytics',
  standalone: true,
  imports: [IconComponent,
    CommonModule,
    FormsModule,
    RouterLink,
    LoadingSpinnerComponent,
    PageHeaderComponent,
    EmptyStateComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ui-page-header
      title="Repeat findings"
      subtitle="The same finding raised in more than one audit of a client"
    ></ui-page-header>

    <div class="p-6 space-y-6">
      <div class="bg-white rounded-xl shadow-sm border border-slate-200 p-4">
        <label class="block text-xs font-semibold text-slate-600 uppercase mb-2">
          Client (from your assigned audits)
        </label>
        <div class="field-action-group wrap-when-narrow">
          <div class="action-field">
          <select
            [(ngModel)]="clientId"
            (ngModelChange)="onClientChange()"
            class="border border-slate-300 rounded-md px-3 py-2 text-sm w-full"
          >
            <option value="">— Select a client —</option>
            @for (c of clients; track c) {
<option [value]="c.client_id">
              {{ c.client_name }}
            </option>
}
          </select>
          </div><div class="attached-actions">
          <button
            type="button"
            (click)="reload()"
            [disabled]="!clientId || loading"
            class="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-600 text-white text-sm font-medium rounded-lg hover:bg-brand-700 disabled:opacity-50 transition-colors"
            aria-label="Refresh">
            <ui-icon name="refresh" [size]="16" />
            <span>Refresh</span>
          </button>
          </div>
        </div>
        <p class="text-xs text-slate-500 mt-2">
          A finding listed here was raised on the same document, with the same remark, in at least two audits of this client.
        </p>
      </div>

      @if (loading) {
<ui-loading-spinner></ui-loading-spinner>
}

      @if (!loading && !clientId) {
<div>
        <ui-empty-state
          title="Choose a client"
          description="Pick a client above to see the findings raised in more than one of its audits."
          icon="search"
        ></ui-empty-state>
      </div>
}

      @if (!loading && clientId && items.length === 0 && !error) {
<div>
        <ui-empty-state
          title="No repeat findings"
          description="No finding has been raised in more than one audit for this client."
          icon="check-circle"
        ></ui-empty-state>
      </div>
}

      @if (error) {
<div class="bg-rose-50 border border-rose-200 text-rose-700 rounded-md p-3 text-sm">
        {{ error }} <button type="button" (click)="clientId ? reload() : loadClients()">Retry</button>
      </div>
}

      @if (!loading && !error && items.length > 0) {
<div class="space-y-4">
        <div class="grid grid-cols-2 md:grid-cols-3 gap-4">
          <div class="bg-white rounded-xl shadow-sm border border-slate-200 p-4 text-center">
            <span class="text-xs text-slate-500 uppercase">Recurring findings</span>
            <p class="text-2xl font-bold text-slate-800">{{ items.length }}</p>
          </div>
          <div class="bg-white rounded-xl shadow-sm border border-slate-200 p-4 text-center">
            <span class="text-xs text-slate-500 uppercase">Times raised in total</span>
            <p class="text-2xl font-bold text-amber-600">{{ totalOccurrences }}</p>
          </div>
          <div class="bg-white rounded-xl shadow-sm border border-slate-200 p-4 text-center">
            <span class="text-xs text-slate-500 uppercase">Most audits with one finding</span>
            <p class="text-2xl font-bold text-rose-600">{{ maxAuditsAffected }}</p>
          </div>
        </div>

        <div class="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div class="table-wrap"><table class="w-full text-sm">
            <thead class="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th class="px-4 py-3 text-left">Document</th>
                <th class="px-4 py-3 text-left">Finding</th>
                <th class="px-4 py-3 text-left">Audits</th>
                <th class="px-4 py-3 text-center">Times raised</th>
                <th class="px-4 py-3 text-left">Last raised</th>
              </tr>
            </thead>
            <tbody>
              @for (it of items; track it) {
<tr

                class="border-b border-slate-100 hover:bg-slate-50"
              >
                <td class="px-4 py-3 font-medium text-slate-800">
                  {{ it.documentName || '—' }}
                </td>
                <td class="px-4 py-3 text-slate-600 max-w-md whitespace-normal break-words">
                  {{ it.remark || 'No remark was recorded' }}
                </td>
                <td class="px-4 py-3 text-slate-700">
                  @if (it.auditRefs?.length) {
                    <div class="flex flex-wrap gap-x-3 gap-y-1">
                      @for (ref of it.auditRefs; track ref.auditId) {
                        @if (ref.mine) {
                          <a [routerLink]="['/auditor/audits', ref.auditId, 'workspace']" [queryParams]="{ tab: 'corrected' }"
                             class="text-brand-600 hover:text-brand-800 font-semibold text-xs"
                             [attr.aria-label]="'Open audit ' + (ref.auditCode || '')">{{ ref.auditCode || 'Audit' }}</a>
                        } @else {
                          <span class="text-xs text-slate-500" title="Assigned to another auditor">{{ ref.auditCode || 'Another audit' }}</span>
                        }
                      }
                    </div>
                  } @else {
                    {{ it.audits }}
                  }
                </td>
                <td class="px-4 py-3 text-center text-amber-700 font-semibold">
                  {{ it.occurrences }}
                </td>
                <td class="px-4 py-3 text-slate-500">
                  {{ it.lastSeenAt ? (it.lastSeenAt | date: 'mediumDate') : '—' }}
                </td>
              </tr>
}
            </tbody>
          </table></div>
        </div>
      </div>
}
    </div>
  `,
})
export class AuditorRepeatNcAnalyticsComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  loading = false;
  error: string | null = null;
  clientId = '';
  clients: ClientOpt[] = [];
  items: RepeatNcItem[] = [];

  constructor(
    private readonly audits: AuditsService,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.loadClients();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  get totalOccurrences(): number {
    return this.items.reduce((s, it) => s + (it.occurrences || 0), 0);
  }

  get maxAuditsAffected(): number {
    return this.items.reduce((m, it) => Math.max(m, it.audits || 0), 0);
  }

  loadClients(): void {
    this.error = null;
    this.audits.auditorClientOptions().pipe(takeUntil(this.destroy$)).subscribe({
      next: (rows) => {
        this.clients = rows.map(row => ({ client_id: row.id, client_name: row.clientName }))
          .sort((a, b) => a.client_name.localeCompare(b.client_name));
        this.cdr.markForCheck();
      },
      error: () => {
        this.error = 'Assigned clients could not be loaded. Please retry.';
        this.cdr.markForCheck();
      },
    });
  }

  onClientChange(): void {
    if (this.clientId) this.reload();
    else {
      this.items = [];
      this.error = null;
      this.cdr.markForCheck();
    }
  }

  reload(): void {
    if (!this.clientId) return;
    this.loading = true;
    this.error = null;
    this.audits
      .auditorRepeatNcAnalytics(this.clientId)
      .pipe(
        takeUntil(this.destroy$),
        catchError((err) => {
          this.error =
            err?.error?.message ||
            err?.message ||
            'Recurring findings could not be loaded. Please retry.';
          return of({ items: [] as RepeatNcItem[] });
        }),
      )
      .subscribe((res: any) => {
        this.items = (res?.items || []) as RepeatNcItem[];
        this.loading = false;
        this.cdr.markForCheck();
      });
  }
}
