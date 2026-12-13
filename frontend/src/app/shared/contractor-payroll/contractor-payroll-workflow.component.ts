import { IconComponent } from '../ui/icon/icon.component';
import { PayrollPrecheckPanelComponent } from '../payroll-precheck/payroll-precheck-panel.component';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, Input, OnChanges, OnDestroy, signal, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';

@Component({
  selector: 'app-contractor-payroll-workflow',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule, PayrollPrecheckPanelComponent],
  template: `
    <section class="workflow" aria-label="Contractor payroll approvals">
      <h2>Payroll approval and verification</h2>
      <p>
        Contractor submits → CRM approves → Auditor verifies and locks. Returned payroll must be
        corrected; reopening requires Admin or CCO and a reason.
      </p>
      <button type="button" (click)="load()" [disabled]="busy()" class="standard-action" title="Refresh approvals" aria-label="Refresh approvals" data-action-label="Refresh approvals" data-action-icon="refresh"><ui-icon name="refresh" [size]="20" /> <span>Refresh approvals</span></button>
      @if (error()) {
        <p role="alert">{{ error() }}</p>
      }
      @if (busy()) {
        <p role="status">Loading…</p>
      }
      @for (item of versions(); track item.id) {
        <article>
          <strong
            >{{ item.periodMonth }} · Version {{ item.version }} ·
            {{ item.status.replaceAll('_', ' ') }}</strong
          >
          <p>{{ item.branchName }} · {{ item.contractorName }}</p>
          <p>
            {{ item.employeeCount }} employees · Gross {{ item.grossWage | number: '1.2-2' }} · Net
            {{ item.netSalary | number: '1.2-2' }} · {{ item.exceptions }} exceptions
          </p>
          @if(item.invoiceReview){<p><strong>Recorded invoice check</strong> · {{item.invoiceReview}}</p>}
          <details [open]="item.allowedActions.includes('submit')">
            <summary>Monthly invoice check · {{ item.evidence?.length || 0 }} supporting files</summary>
            @for (doc of item.evidence; track $index) {
              <p>{{ doc.type.replaceAll('_',' ') }} · {{ doc.fileName }} · {{ doc.status.replaceAll('_',' ') }}
              @if(doc.comparison){ · Payroll comparison {{ doc.comparison.replaceAll('_',' ') }} }</p>
            } @empty { <p>No matching monthly evidence for this branch and period.</p> }
            @if(item.allowedActions.includes('submit')){
              @if(currentBill(item); as bill){
                <p>Check wages against {{bill.fileName}} for {{item.periodMonth}}.</p>
              } @else { <p role="alert">Upload or correct the monthly invoice first.</p> }
              @if(!hasAttendance(item)){ <p role="alert">Contractor attendance upload is required even if device attendance is available.</p> }
            <label>Invoice gross wages only (₹) *
              <input type="number" min="0" step="0.01" [(ngModel)]="invoiceWages[item.id]" />
            </label>
            <p>Exclude taxes, employer contributions and service charges. Submission records this comparison for CRM. Explain any difference in the review reason.</p>
            @if(invoiceWages[item.id] !== null && invoiceWages[item.id] !== undefined){
              @if(invoiceDifference(invoiceWages[item.id],item.grossWage); as result){
                <p role="status">{{ result }}</p>
              }
            }
            }
          </details>
          @if (item.allowedActions.length) {
            <label
              >Review reason / evidence reference
              <textarea
                [(ngModel)]="notes[item.id]"
                maxlength="2000"
                placeholder="Explain the decision. For verification, reference attendance, rates, payments and statutory evidence."
              ></textarea>
            </label>
            @for (action of item.allowedActions; track action) {
              <button
                type="button"
                (click)="act(item, action)"
                [disabled]="busy() || (notes[item.id] || '').trim().length < 10 || (action==='submit' && !canCheck(item))"
              >
                {{ label(action) }}
              </button>
            }
          }
          @if (item.canDownload) {
            <button type="button" (click)="download(item)" [disabled]="busy()" class="standard-action" title="Download payroll working pack" aria-label="Download payroll working pack" data-action-label="Download payroll working pack" data-action-icon="download"><ui-icon name="download" [size]="20" /> <span>Download payroll working pack</span></button>
          }
          <button type="button" (click)="precheckFor.set(precheckFor() === item.id ? null : item.id)" class="standard-action" title="Pre-release check" aria-label="Pre-release check" [attr.aria-expanded]="precheckFor() === item.id"><ui-icon name="shield-check" [size]="20" /> <span>Pre-release check</span></button>
          @if (precheckFor() === item.id) {
            <app-payroll-precheck-panel kind="CONTRACTOR_VERSION" [runId]="item.id" />
          }
          <button type="button" (click)="showHistory(item)" [disabled]="busy()" class="standard-action" title="Review history" aria-label="Review history" data-action-label="Review history" data-action-icon="eye"><ui-icon name="eye" [size]="20" /> <span>Review history</span></button>
        </article>
      } @empty {
        @if (!busy() && !error()) {
          <p>
            No payroll versions are available in this view. Existing attendance calculations must be
            regenerated and submitted for approval.
          </p>
        }
      }
      @if (hasMore()) {
        <button type="button" (click)="load(true)" [disabled]="busy()" class="standard-action" title="Load more payroll versions" aria-label="Load more payroll versions" data-action-label="Load more payroll versions" data-action-icon="chevron-down"><ui-icon name="chevron-down" [size]="20" /> <span>Load more payroll versions</span></button>
      }
      @if (history().length) {
        <h3>Review history</h3>
        @for (event of history(); track $index) {
          <p>
            {{ event.createdAt | date: 'medium' }} · Version {{ event.version }} ·
            {{ event.actorRole }} · {{ event.action }}: {{ event.reason }}
          </p>
        }
      }
      <small
        >The working pack contains payroll, attendance and PF/ESI/PT/LWF calculations. Payment
        proofs and statutory filing receipts remain separate evidence.</small
      >
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      .workflow {
        background: #fff;
        border: 1px solid #cbd5e1;
        padding: 20px;
        border-radius: 12px;
        margin: 18px 0;
      }
      h2 {
        font-size: 20px;
        margin: 0 0 8px;
      }
      p {
        margin: 8px 0;
        overflow-wrap: anywhere;
      }
      article {
        padding: 16px 0;
        border-top: 1px solid #e2e8f0;
        margin-top: 12px;
      }
      label,
      textarea {
        display: block;
        width: 100%;
      }
      textarea {
        border: 1px solid #94a3b8;
        border-radius: 6px;
        padding: 8px;
        min-height: 70px;
      }
      button {
        padding: 8px 12px;
        border: 1px solid #94a3b8;
        border-radius: 6px;
        margin: 8px 8px 0 0;
      }
      button:disabled {
        opacity: 0.5;
      }
      [role='alert'] {
        color: #b91c1c;
      }
      small {
        display: block;
        margin-top: 12px;
        color: #475569;
      }
    `,
  ],
})
export class ContractorPayrollWorkflowComponent implements OnChanges, OnDestroy {
  @Input() clientId = '';
  @Input() periodMonth = '';
  @Input() branchId = '';
  versions = signal<any[]>([]);
  history = signal<any[]>([]);
  /** Version whose pre-release check panel is open. */
  precheckFor = signal<string | null>(null);
  busy = signal(false);
  hasMore = signal(false);
  error = signal('');
  notes: Record<string, string> = {};
  private request?: Subscription;
  private readonly base = '/api/v1/contractor-payroll/versions';
  constructor(private readonly http: HttpClient) {}
  currentBill(item:any){
    const bill=item.evidence?.find((d:any)=>['CONTRACTOR_BILL','INVOICE','CONTRACTOR_INVOICE'].includes(d.type));
    return bill?.proof && !['REJECTED','EXPIRED'].includes(bill.status) ? bill : null;
  }
  hasAttendance(item:any):boolean{
    return !!item.evidence?.some((d:any)=>['MUSTER_ROLL','MUSTER_ROLL_REGISTER','ATTENDANCE','ATTENDANCE_REGISTER','WAGE_CUM_MUSTER'].includes(d.type) && !['REJECTED','EXPIRED'].includes(d.status));
  }
  canCheck(item:any):boolean{
    const amount=this.invoiceWages[item.id];
    return !!this.currentBill(item) && this.hasAttendance(item) && Number.isFinite(amount) && amount>=0 &&
      Number.isSafeInteger(Math.round(amount*100)) && Math.abs(amount*100-Math.round(amount*100))<=0.00001;
  }
  invoiceWages: Record<string,number> = {};
  invoiceDifference(amount:number,gross:number):string {
    if (!Number.isFinite(amount) || amount<0 || !Number.isFinite(gross) || gross<0 ||
        !Number.isSafeInteger(Math.round(amount*100)) || Math.abs(amount*100-Math.round(amount*100))>0.00001)
      return 'Check the wage amount and use at most two decimal places.';
    const difference=Math.round(amount*100)-Math.round(gross*100);
    return difference===0?'Gross wages match.':('Invoice wages are ₹'+(Math.abs(difference)/100).toFixed(2)+(difference>0?' above payroll.':' below payroll.'));
  }
  ngOnChanges(): void {
    this.notes = {};
    this.load();
  }
  ngOnDestroy(): void {
    this.request?.unsubscribe();
  }
  load(append = false): void {
    this.request?.unsubscribe();
    if (!append) {
      this.invoiceWages = {};
      this.versions.set([]);
      this.history.set([]);
      this.hasMore.set(false);
    }
    this.error.set('');
    this.busy.set(true);
    const params: Record<string, string> = { offset: String(append ? this.versions().length : 0) };
    if (this.clientId) params['clientId'] = this.clientId;
    if (this.periodMonth) params['periodMonth'] = this.periodMonth;
    if (this.branchId) params['branchId'] = this.branchId;
    this.request = this.http.get<any>(this.base, { params }).subscribe({
      next: (res) => {
        this.versions.set(append ? [...this.versions(), ...(res.data || [])] : res.data || []);
        for (const item of res.data || []) {
          const saved = item.declaredBill;
          if (saved?.proof && saved.proof === this.currentBill(item)?.proof && typeof saved.wages === 'number') {
            this.invoiceWages[item.id] = saved.wages;
          }
        }
        this.hasMore.set(!!res.hasMore);
        this.busy.set(false);
      },
      error: (err) => this.fail(err),
    });
  }
  label(action: string): string {
    return (
      (
        {
          submit: 'Submit to CRM',
          approve: 'Approve payroll',
          verify: 'Verify and lock',
          return: 'Return for correction',
          reopen: 'Authorize reopening',
        } as Record<string, string>
      )[action] || action
    );
  }
  act(item: any, action: string): void {
    if(action==='submit' && !this.canCheck(item)) return;
    this.request?.unsubscribe();
    this.busy.set(true);
    this.error.set('');
    this.request = this.http
      .post(`${this.base}/${item.id}/actions/${action}`, { reason: this.notes[item.id], ...(action==='submit'? {invoice:this.currentBill(item).proof,wages:this.invoiceWages[item.id]} : {}) })
      .subscribe({
        next: () => this.load(),
        error: (err) => this.fail(err),
      });
  }
  showHistory(item: any): void {
    this.request?.unsubscribe();
    this.busy.set(true);
    this.error.set('');
    this.request = this.http.get<any[]>(`${this.base}/${item.id}/history`).subscribe({
      next: (events) => {
        this.history.set(events);
        this.busy.set(false);
      },
      error: (err) => this.fail(err),
    });
  }
  download(item: any): void {
    this.request?.unsubscribe();
    this.busy.set(true);
    this.error.set('');
    this.request = this.http
      .get(`${this.base}/${item.id}/pack`, { responseType: 'blob' })
      .subscribe({
        next: (blob) => {
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = `contractor-payroll-${item.periodMonth}-v${item.version}.xlsx`;
          anchor.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          this.busy.set(false);
        },
        error: (err) => this.fail(err),
      });
  }
  private fail(err: any): void {
    this.error.set(
      err?.error?.message || 'Could not complete the payroll request. Refresh and try again.',
    );
    this.busy.set(false);
  }
}
