import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Subject, Subscription } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { downloadErrorMessage } from '../../../shared/files/utils/download-error';
import { ToastService } from '../../../shared/toast/toast.service';
import {
  ActionButtonComponent,
  EmptyStateComponent,
  LoadingSpinnerComponent,
  PageHeaderComponent,
  StatusBadgeComponent,
} from '../../../shared/ui';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { PayrollRegistersService, RegisterRecordRow } from '../../payroll/payroll-registers.service';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The CRM's check of a register Payroll prepared. Approving it publishes it. */
@Component({
  selector: 'app-register-review',
  standalone: true,
  imports: [DatePipe, FormsModule, ActionButtonComponent, EmptyStateComponent, LoadingSpinnerComponent, PageHeaderComponent, StatusBadgeComponent],
  template: `
    <div class="page">
      <ui-page-header title="Registers" subtitle="Check each register Payroll has prepared. The company can see it only after you approve it.">
        <ui-button slot="actions" variant="secondary" [disabled]="loading" (clicked)="load()" icon="refresh" [iconOnly]="true" label="Refresh">Refresh</ui-button>
      </ui-page-header>

      <div class="filters">
        <label>Status
          <select class="form-select" name="status" [(ngModel)]="status" (ngModelChange)="clearFocus()">
            <option value="PENDING">To check ({{ count('PENDING') }})</option>
            <option value="REJECTED">Returned to Payroll ({{ count('REJECTED') }})</option>
            <option value="APPROVED">Published ({{ count('APPROVED') }})</option>
            <option value="">All ({{ rows.length }})</option>
          </select>
        </label>
        <label>Company
          <select class="form-select" name="company" [(ngModel)]="clientId" (ngModelChange)="clearFocus()">
            <option value="">All companies</option>
            @for (c of companies; track c.id) { <option [value]="c.id">{{ c.name }}</option> }
          </select>
        </label>
        <label>Period
          <select class="form-select" name="period" [(ngModel)]="period" (ngModelChange)="clearFocus()">
            <option value="">All periods</option>
            @for (p of periods; track p) { <option [value]="p">{{ periodLabel(p) }}</option> }
          </select>
        </label>
      </div>

      @if (focusId && !loading && !error) {
        <p class="focus" role="status">
          {{ visible.length ? 'Showing the register from your task.' : 'This register is no longer available to you.' }}
          <button type="button" class="link" (click)="clearFocus()">Show all registers</button>
        </p>
      }
      @if (loading) {
        <ui-loading-spinner text="Loading registers..." size="lg"></ui-loading-spinner>
      } @else if (error) {
        <ui-empty-state title="Registers could not be loaded" [description]="error"></ui-empty-state>
      } @else if (!visible.length && !focusId) {
        <ui-empty-state title="No registers here" [description]="status === 'PENDING' ? 'Nothing is waiting for your check. Registers appear here when Payroll prepares them.' : 'No registers match these filters.'"></ui-empty-state>
      }
      @if (!loading && !error) {
        <ul class="list">
          @for (r of visible; track r.id) {
            <li class="item">
              <div class="what">
                <h3>{{ r.title }}</h3>
                <p>{{ r.clientName || 'Company' }} · {{ r.branchName || 'All branches' }} · {{ periodLabel(periodOf(r)) }}</p>
                @if (r.generatedAt) { <p class="muted">Prepared {{ r.generatedAt | date: 'd MMM y, h:mm a' }}</p> }
                @if (r.approvalStatus === 'REJECTED' && r.returnReason) { <p class="reason">Returned: {{ r.returnReason }}</p> }
                @if (!r.canReview && r.approvalStatus === 'PENDING') { <p class="muted">Waiting for the company's CRM</p> }
              </div>
              <ui-status-badge [status]="r.approvalStatus || 'PENDING'"></ui-status-badge>
              <div class="acts">
                <ui-button size="sm" variant="secondary" [disabled]="busyId === r.id" (clicked)="open(r)">Download</ui-button>
                @if (r.canReview && r.approvalStatus !== 'APPROVED') {
                  <ui-button size="sm" variant="primary" [disabled]="busyId === r.id" (clicked)="approve(r)">Approve and publish</ui-button>
                }
                @if (r.canReview && r.approvalStatus !== 'REJECTED') {
                  <ui-button size="sm" variant="danger" [disabled]="busyId === r.id" (clicked)="giveBack(r)">Return to Payroll</ui-button>
                }
              </div>
            </li>
          }
        </ul>
      }
    </div>
  `,
  styles: [`
    .page { max-width: 1280px; margin: 0 auto; padding: 1rem; }
    .filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 1rem; margin-bottom: 1rem; }
    .filters label { display: grid; gap: .35rem; font-size: .875rem; font-weight: 500; }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: .75rem; }
    .item { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem 1rem; padding: 1rem; background: #fff; border: 1px solid #d9e2dc; border-radius: .75rem; }
    .what { flex: 1 1 280px; min-width: 0; overflow-wrap: anywhere; }
    .what h3 { margin: 0 0 .25rem; font-size: 1rem; font-weight: 600; }
    .what p { margin: 0; font-size: .875rem; }
    .muted { color: #52645a; }
    .reason { margin-top: .35rem !important; color: #8f2318; }
    .acts { display: flex; flex-wrap: wrap; gap: .5rem; }
    .focus { font-size: .875rem; }
    .link { border: 0; background: none; padding: .25rem; text-decoration: underline; cursor: pointer; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RegisterReviewComponent implements OnInit, OnDestroy {
  rows: RegisterRecordRow[] = [];
  loading = true;
  error = '';
  status = 'PENDING';
  clientId = '';
  period = '';
  focusId = '';
  busyId = '';
  private request?: Subscription;
  private destroy$ = new Subject<void>();

  constructor(
    private api: PayrollRegistersService,
    private dialog: ConfirmDialogService,
    private toast: ToastService,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.route.queryParamMap.pipe(takeUntil(this.destroy$)).subscribe((p) => {
      this.focusId = p.get('registerId') || '';
      this.load();
    });
  }

  ngOnDestroy(): void {
    this.request?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  get visible(): RegisterRecordRow[] {
    if (this.focusId) return this.rows.filter((r) => r.id === this.focusId);
    return this.rows.filter((r) =>
      (!this.status || r.approvalStatus === this.status) &&
      (!this.clientId || r.clientId === this.clientId) &&
      (!this.period || this.periodOf(r) === this.period));
  }

  get companies(): { id: string; name: string }[] {
    return [...new Map(this.rows.map((r) => [r.clientId, r.clientName || 'Company']))]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  get periods(): string[] {
    return [...new Set(this.rows.map((r) => this.periodOf(r)))].filter(Boolean).sort().reverse();
  }

  count(status: string): number {
    return this.rows.filter((r) => r.approvalStatus === status).length;
  }

  periodOf(r: RegisterRecordRow): string {
    return r.periodYear ? `${r.periodYear}-${String(r.periodMonth || 0).padStart(2, '0')}` : '';
  }

  periodLabel(period: string): string {
    const [year, month] = period.split('-').map(Number);
    return year ? `${month ? MONTHS[month - 1] + ' ' : ''}${year}` : 'No period';
  }

  clearFocus(): void {
    this.focusId = '';
  }

  load(): void {
    this.request?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.request = this.api.listRegisters({ category: 'REGISTER' }).pipe(
      finalize(() => { this.loading = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (rows) => { this.rows = rows; },
      error: (e) => { this.error = e?.error?.message || 'Refresh to try again.'; },
    });
  }

  open(r: RegisterRecordRow): void {
    this.api.downloadRegister(r.id).pipe(takeUntil(this.destroy$)).subscribe({
      next: (blob) => this.api.saveBlob(blob, r.fileName || 'register.xlsx'),
      error: async (e) => this.toast.error(await downloadErrorMessage(e, 'Download failed')),
    });
  }

  async approve(r: RegisterRecordRow): Promise<void> {
    const ok = await this.dialog.confirm('Publish this register?', `${r.title}\n\n${r.clientName || 'The company'} will be able to see and download it.`, { confirmText: 'Approve and publish' });
    if (ok) this.decide(r, this.api.approveRegister(r.id, r.reviewVersion), 'Register published');
  }

  async giveBack(r: RegisterRecordRow): Promise<void> {
    const answer = await this.dialog.prompt('Return to Payroll', 'What must Payroll correct?', { placeholder: 'Reason (required)', confirmText: 'Return' });
    if (!answer.confirmed) return;
    const reason = (answer.value || '').trim();
    if (!reason) { this.toast.error('Enter what Payroll must correct.'); return; }
    this.decide(r, this.api.rejectRegister(r.id, reason, r.reviewVersion), 'Register returned to Payroll');
  }

  private decide(r: RegisterRecordRow, call: ReturnType<PayrollRegistersService['approveRegister']>, done: string): void {
    if (this.busyId) return;
    this.busyId = r.id;
    this.cdr.markForCheck();
    call.pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.busyId = ''; this.cdr.markForCheck(); }),
    ).subscribe({
      next: () => { this.toast.success(done); this.load(); },
      error: (e) => { this.toast.error(e?.error?.message || 'The register was not updated. Refresh and try again.'); this.load(); },
    });
  }
}
