import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { PageHeaderComponent } from '../../../shared/ui';

interface Punch { time: string; direction: string; decision: string; source: string; }
interface Worker { id: string; name: string; employeeCode: string | null; branchName: string; punches: Punch[]; flags: string[]; }
interface DailyResponse { date: string; branches: { id: string; name: string }[]; offset: number; total: number; hasMore: boolean; data: Worker[]; }
export function contractorTodayIst(now = new Date()): string {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  return ['year', 'month', 'day'].map(k => p.find(v => v.type === k)!.value).join('-');
}

@Component({
  selector: 'app-contractor-daily-punches', standalone: true,
  imports: [FormsModule, PageHeaderComponent], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="daily-punches">
      <ui-page-header title="Daily Punches" subtitle="Review your workers’ IN/OUT punches by date and branch. Read-only attendance evidence." />
      <div class="filters">
        <label>Review date <input type="date" [(ngModel)]="date" (ngModelChange)="load(0)" /></label>
        <label>Branch <select [(ngModel)]="branchId" (ngModelChange)="load(0)">
          <option value="">All assigned branches</option>
          @for (branch of branches; track branch.id) { <option [value]="branch.id">{{ branch.name }}</option> }
        </select></label>
        <button type="button" class="primary" (click)="load(offset)" [disabled]="loading">Refresh</button>
      </div>
      <p class="guidance">All times are Indian Standard Time (IST). Missing punches may reflect an ongoing or overnight shift. No punches does not mean absent. AUTO means the device did not specify IN/OUT. Review warnings use accepted punches only.</p>
      @if (loading) { <p role="status">Loading daily punches…</p> }
      @if (error) { <div role="alert" class="error">{{ error }} <button type="button" (click)="load(offset)">Retry</button></div> }
      @if (!loading && !error) {
        <p class="summary" role="status">{{ total ? 'Showing ' + (offset + 1) + '–' + (offset + rows.length) + ' of ' + total : '0' }} workers · {{ loadedDate }} (IST)</p>
        @if (!rows.length) { <p class="empty">No workers available for this date and your current branch assignments.</p> }
        <div class="workers">
          @for (worker of rows; track worker.id) {
            <article class="worker" [attr.aria-label]="worker.name">
              <div class="worker-heading"><div><h2>{{ worker.name }}</h2><p>{{ worker.employeeCode || 'No employee code' }} · {{ worker.branchName }}</p></div>
                <div class="flags">@for (flag of worker.flags; track flag) { <span class="warning">{{ flag }}</span> }
                  @if (!worker.flags.length) { <span class="complete">Paired punches</span> }</div>
              </div>
              @if (!worker.punches.length) { <p>No punches recorded.</p> }
              <ul class="punches">
                @for (punch of worker.punches; track $index) {
                  <li><strong>{{ punch.time }} · {{ punch.direction }}</strong><span>{{ sourceLabel(punch.source) }}</span>
                    <span [class.review]="!accepted(punch)">{{ decisionLabel(punch.decision) }}</span></li>
                }
              </ul>
            </article>
          }
        </div>
        <nav class="pagination" aria-label="Worker pages">
          <button type="button" (click)="load(offset - 50)" [disabled]="offset === 0">Previous</button>
          <button type="button" (click)="load(offset + 50)" [disabled]="!hasMore">Next</button>
        </nav>
      }
    </section>`,
  styles: [`
    :host { display:block; min-width:0; } .daily-punches { padding:24px; max-width:1400px; margin:auto; }
    .filters { display:flex; align-items:end; flex-wrap:wrap; gap:16px; background:white; padding:20px; border:1px solid #dce4e0; border-radius:12px; }
    label { display:flex; flex-direction:column; gap:6px; font-weight:600; flex:1 1 220px; min-width:0; }
    input,select,button { font:inherit; border:1px solid #b7c9bf; border-radius:8px; padding:10px 14px; min-height:44px; max-width:100%; background:white; color:#173d32; }
    button { cursor:pointer; font-weight:600; } button.primary { background:#176752; color:white; } button:disabled { opacity:.5; cursor:default; }
    input:focus-visible,select:focus-visible,button:focus-visible { outline:3px solid #5cae98; outline-offset:2px; }
    .guidance { padding:14px; background:#edf5f3; border-radius:8px; line-height:1.6; margin:16px 0; color:#365c50; }
    .summary { margin:16px 0; } .workers { display:grid; gap:14px; } .worker { background:white; border:1px solid #dce4e0; padding:18px; border-radius:12px; min-width:0; }
    .worker-heading { display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; } h2 { font-size:1.05rem; font-weight:700; margin:0; overflow-wrap:anywhere; }
    .worker-heading p { color:#536b63; margin:5px 0 12px; overflow-wrap:anywhere; } .flags { display:flex; flex-wrap:wrap; gap:6px; align-items:start; }
    .flags span { padding:4px 9px; border-radius:6px; font-size:.85rem; } .warning,.review { color:#80470c; background:#fff2d9; } .complete { color:#1b6048; background:#e6f5ed; }
    .punches { display:flex; flex-wrap:wrap; padding:0; margin:0; gap:10px; list-style:none; }
    .punches li { display:flex; flex-direction:column; gap:4px; padding:10px 12px; background:#f6f8f7; border-radius:8px; overflow-wrap:anywhere; }
    .punches span { font-size:.85rem; } .pagination { display:flex; justify-content:space-between; gap:12px; margin-top:18px; }
    .error { color:#922b2b; padding:16px; background:#fff0f0; border-radius:8px; } .empty { padding:20px; background:white; }
    @media(max-width:600px) { .daily-punches { padding:12px; } .filters { padding:14px; gap:12px; } label { flex-basis:100%; } .punches { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); } .punches li { padding:8px; } }
  `],
})
export class ContractorDailyPunchesComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly cdr = inject(ChangeDetectorRef);
  private request?: Subscription;
  private version = 0;
  date = contractorTodayIst(); branchId = ''; loadedDate = ''; offset = 0;
  branches: DailyResponse['branches'] = []; rows: Worker[] = []; total = 0; hasMore = false; loading = false; error = '';
  ngOnInit() { this.load(); }
  ngOnDestroy() { this.version++; this.request?.unsubscribe(); }
  accepted(p: Punch) { return ['AUTO', 'REVIEW_APPROVED'].includes(p.decision); }
  sourceLabel(source: string) { return ({ FACE: 'Face capture', DEVICE: 'Device', MANUAL: 'Manual' } as Record<string,string>)[source] || source; }
  decisionLabel(decision: string) { return ({ AUTO: 'Accepted', REVIEW_APPROVED: 'Approved', REVIEW: 'Pending review', REJECTED: 'Rejected', REVIEW_REJECTED: 'Rejected' } as Record<string,string>)[decision] || decision.replace(/_/g, ' '); }
  load(offset = 0) {
    const version = ++this.version; this.request?.unsubscribe();
    this.rows = []; this.total = 0; this.hasMore = false; this.error = ''; this.offset = Math.max(0, offset);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(this.date)) { this.loading = false; this.error = 'Choose a valid review date.'; return; }
    this.loading = true;
    let params = new HttpParams().set('date', this.date).set('offset', this.offset);
    if (this.branchId) params = params.set('branchId', this.branchId);
    this.request = this.http.get<DailyResponse>('/api/v1/contractor/daily-punches', { params }).subscribe({
      next: result => { if (version !== this.version) return; if (this.offset > 0 && this.offset >= result.total) { this.load(Math.max(0, Math.floor((result.total - 1) / 50) * 50)); return; } this.rows = result.data; this.branches = result.branches; this.total = result.total; this.hasMore = result.hasMore; this.loadedDate = result.date; this.loading = false; this.cdr.markForCheck(); },
      error: () => { if (version !== this.version) return; this.error = 'Daily punches could not be loaded. Check your date and branch, then retry.'; this.loading = false; this.cdr.markForCheck(); },
    });
  }
}
