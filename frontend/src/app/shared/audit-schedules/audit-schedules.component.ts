import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnDestroy, OnInit, Optional } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';
import { PageHeaderComponent } from '../ui/page-header/page-header.component';

export interface ScheduledAudit {
  id: string; auditCode: string; clientId: string; clientName: string;
  branchId: string; branchName: string; auditType: string; periodCode: string;
  status: string; score: number | null; contractorName: string | null;
  scheduleId: string | null; scheduleTitle: string | null;
}

@Component({
  selector: 'app-audit-schedules', standalone: true,
  imports: [FormsModule, RouterLink, PageHeaderComponent], changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="schedules-page">
      <ui-page-header
        [eyebrow]="crm ? 'CRM AUDIT PROGRAMMES' : 'AUDITXPERT'"
        [title]="crm ? 'Audit programmes' : 'My audits'"
        [description]="crm ? 'Client → Schedule → Branch → Audit type → Audit workspace' : 'Every audit assigned to you. Narrow the list if you need to, then open the audit.'"
        icon="clipboard-check"
        [badge]="statusRows.length ? statusRows.length + (statusRows.length === 1 ? ' Audit' : ' Audits') : ''"
        badgeTone="default">
        <button type="button" class="standard-action btn btn-secondary" (click)="load()" [disabled]="saving || loading">
          {{ loading ? 'Refreshing…' : (crm ? 'Refresh schedules' : 'Refresh') }}
        </button>
      </ui-page-header>

      <div class="card schedules">
        <div class="toolbar">
          <label>Records <select [(ngModel)]="scope" (ngModelChange)="load()" [disabled]="saving">
            <option value="ACTUAL">Actual audits</option><option value="TEST">Test audits only</option>
          </select></label>
          <label>Work status <select [(ngModel)]="statusScope" (ngModelChange)="clientId='';changeClient()" [disabled]="saving">
            <option value="ALL">All assigned work</option><option value="PENDING">Pending work</option><option value="COMPLETED">Completed / closed</option>
          </select></label>
        </div>
        @if (error) { <div class="alert-error" role="alert">{{ error }}</div> }
        @if (loading) { <p class="status-note" role="status">Loading assigned schedules…</p> }
      @if (!loading && !error) {
        <div class="steps">
          <label>{{ crm ? '1. Client' : 'Client' }} <select [(ngModel)]="clientId" (ngModelChange)="changeClient()" [disabled]="saving">
            <option value="">{{ crm ? 'Select client' : 'All clients' }}</option>
            @for (c of clients; track c.id) { <option [value]="c.id">{{ c.name }}</option> }
          </select></label>
          <label>{{ crm ? '2. Schedule' : 'Schedule' }} <select [(ngModel)]="scheduleId" (ngModelChange)="changeSchedule()" [disabled]="!clientId || saving">
            <option value="">{{ crm ? 'Select schedule' : 'All schedules' }}</option>
            @for (s of schedules; track s.id) { <option [value]="s.id">{{ s.title }} · {{ s.period }}</option> }
            @if (unassigned.length) { <option value="UNASSIGNED">Awaiting schedule allocation ({{ unassigned.length }} audits)</option> }
          </select></label>
          <label>{{ crm ? '3. Branch' : 'Branch' }} <select [(ngModel)]="branchId" (ngModelChange)="auditType = ''" [disabled]="!scheduleId || saving">
            <option value="">{{ crm ? 'Select branch' : 'All branches' }}</option>
            @for (b of branches; track b.id) { <option [value]="b.id">{{ b.name }}</option> }
          </select></label>
          <label>{{ crm ? '4. Audit type' : 'Audit type' }} <select [(ngModel)]="auditType" [disabled]="!branchId || saving">
            <option value="">{{ crm ? 'Select audit type' : 'All audit types' }}</option>
            @for (t of types; track t) { <option [value]="t">{{ t }}</option> }
          </select></label>
          @if (!crm) { <label class="open-as">Open as <select [(ngModel)]="mode">
            <option value="ONLINE">Online — uploaded documents</option>
            <option value="OFFLINE">Offline — site evidence and remarks</option>
          </select></label> }
        </div>
        @if (!rows.length) { <p>No assigned audits in this record scope.</p> }
        @if (crm && clientId) { <p>{{ schedules.length }} schedules · {{ unassigned.length }} audits awaiting allocation</p> }
        @if (crm && scheduleId && scheduleId !== 'UNASSIGNED') {
          <p>{{ scheduleRows.length }} component audits in your scope · {{ pendingCount }} pending · {{ completeCount }} completed/closed</p>
        }
        @if (crm && scheduleId === 'UNASSIGNED') { <p>These legacy assignments have no confirmed parent schedule. CRM can allocate them explicitly. Existing audit work remains available.</p> }
        @if (!crm && rows.length) {
          <p class="status-note" role="status">{{ auditorRows.length }} of {{ statusRows.length }} audit(s) shown</p>
          <ul class="components" aria-label="My audits">
            @for (a of auditorRows; track a.id) {
              <li data-testid="my-audit">
                <span class="audit-line"><strong>{{ a.clientName }} · {{ a.branchName || 'Branch not set' }}</strong>
                  <span>{{ typeLabel(a.auditType) }}{{ a.contractorName ? ' · ' + a.contractorName : '' }} · {{ a.periodCode }} · {{ a.auditCode || 'No audit code' }}{{ a.scheduleTitle ? ' · ' + a.scheduleTitle : '' }}</span>
                  <span>{{ statusLabel(a.status) }} · {{ a.score === null ? 'Not scored' : 'Score ' + a.score + '%' }}</span></span>
                <a class="btn btn-primary" [routerLink]="['/auditor/audits',a.id,'workspace']"
                  [queryParams]="{mode:mode, tab: mode === 'ONLINE' ? 'documents' : 'checklist'}">Open audit</a>
              </li>
            }
          </ul>
          @if (!auditorRows.length) { <p>No audit matches these filters.</p> }
        }
        @if (!crm) {
          <p class="status-note">Audit not in this list? CRM assigns audits. For a unit you are already assigned to, you can also <a routerLink="/auditor/conduct-audit">open an audit for a period yourself</a>.</p>
        }
        @if (crm && auditType) {
          <ul class="components">
            @for (a of visible; track a.id) {
              <li><strong>{{ a.contractorName || typeLabel(a.auditType) }}</strong> · {{ a.auditCode || a.id }}
                <span>{{ a.periodCode }} · {{ statusLabel(a.status) }} · {{ a.score === null ? 'Not scored' : 'Score ' + a.score + '%' }}</span>
                @if (!crm) { <a class="btn btn-primary" [routerLink]="['/auditor/audits',a.id,'workspace']"
                  [queryParams]="{mode:mode, tab: mode === 'ONLINE' ? 'documents' : 'checklist'}">Open {{ mode === 'ONLINE' ? 'online' : 'offline' }} audit</a> }
              </li>
            }
          </ul>
          @if (auditType === 'FACTORY') { <p>Inside the workspace, use the applicable statutory sections and site checklist. Unconfigured sections must be configured before claiming complete coverage.</p> }
        }
        @if (crm && clientId && unassigned.length) {
          <details><summary>Allocate component audits to a schedule</summary>
            <p>Select the branches, audit types and contractors that belong to one programme. This preserves their evidence and decisions.</p>
            <label>Target schedule <select [(ngModel)]="targetSchedule" [disabled]="saving">
              <option value="">Create a new schedule</option>@for (s of schedules; track s.id) { <option [value]="s.id">{{ s.title }} · {{ s.period }}</option> }
            </select></label>
            @if (!targetSchedule) { <label>Schedule name <input [(ngModel)]="title" maxlength="160" [disabled]="saving" /></label> }
            <label>Period <select [(ngModel)]="period" (ngModelChange)="selected.clear()" [disabled]="saving">
              <option value="">Select period</option>@for (p of periods; track p) { <option [value]="p">{{ p }}</option> }
            </select></label>
            @for (a of allocationRows; track a.id) {
              <label class="allocation"><input type="checkbox" [checked]="selected.has(a.id)" (change)="toggle(a.id)" [disabled]="saving" />
                {{ a.branchName || 'Missing branch — correct assignment first' }} · {{ typeLabel(a.auditType) }} · {{ a.contractorName || a.auditCode }}
              </label>
            }
            <button type="button" (click)="create()" [disabled]="saving || !selected.size || (!targetSchedule && title.trim().length < 3)">{{ saving ? 'Saving…' : 'Allocate selected audits' }}</button>
          </details>
        }
      }
      </div>
    </section>`,
  styles: [`
    .schedules-page { max-width: 1280px; margin: 0 auto; }
    .schedules { padding: 1.25rem; margin-bottom: 1rem; background: #fff; border: 1px solid #d6e2dc; border-radius: 14px; }
    .toolbar { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 260px)); gap: 1rem; margin-bottom: 0.75rem; padding-bottom: 0.75rem; border-bottom: 1px solid #e6eee9; }
    /* Flex, not equal grid tracks: "Open as" needs room for "Offline — site evidence and remarks". */
    .steps { display: flex; flex-wrap: wrap; gap: 1rem; margin: 1rem 0; } .steps > label { flex: 1 1 180px; } .steps > label.open-as { flex-basis: 290px; max-width: 420px; }
    label { display: grid; gap: .35rem; margin: .25rem 0; font-size: 0.8125rem; font-weight: 600; color: #334155; }
    select, input { width: 100%; min-width: 0; padding: .55rem .65rem; border: 1px solid #cbd5e1; border-radius: .5rem; font-weight: 500; background: #fff; color: #0f172a; }
    .components { list-style: none; padding: 0; margin: 1rem 0 0; }
    li { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; justify-content: space-between; border-bottom: 1px solid #e2e8f0; padding: .9rem 0; }
    .audit-line { display: grid; gap: .2rem; min-width: 0; flex: 1 1 320px; overflow-wrap: anywhere; } .audit-line span { color: #475569; font-size: .8125rem; font-weight: 500; }
    .allocation { display: flex; align-items: center; } input[type=checkbox] { width: auto; } button { padding: .5rem .8rem; }
    .alert-error { margin: .75rem 0; padding: .75rem 1rem; border-radius: .65rem; border: 1px solid #fecaca; background: #fef2f2; color: #991b1b; font-size: .875rem; }
    .status-note { color: #475569; font-size: .875rem; margin: .5rem 0; }
  `],
})
export class AuditSchedulesComponent implements OnInit, OnDestroy {
  @Input() crm = false;
  rows: ScheduledAudit[] = []; scope: 'ACTUAL'|'TEST' = 'ACTUAL';
  statusScope='ALL';
  clientId=''; scheduleId=''; branchId=''; auditType=''; mode='ONLINE'; title=''; period=''; targetSchedule='';
  loading=false; saving=false; error=''; selected = new Set<string>();
  private generation=0; private readonly destroy$=new Subject<void>();
  private pendingQueryParams: { clientId?: string; branchId?: string; auditType?: string; auditId?: string } | null = null;
  constructor(
    private readonly http: HttpClient,
    private readonly cdr: ChangeDetectorRef,
    @Optional() private readonly route?: ActivatedRoute,
  ) {}
  ngOnInit() {
    const qp = this.route?.snapshot?.queryParamMap;
    if (qp) {
      if (qp.get('recordScope') === 'TEST') this.scope = 'TEST';
      const qClient = qp.get('clientId') || '';
      const qBranch = qp.get('branchId') || '';
      const qType = qp.get('auditType') || '';
      const qAudit = qp.get('fromAuditId') || '';
      if (qClient || qBranch || qType) {
        this.pendingQueryParams = { clientId: qClient, branchId: qBranch, auditType: qType, auditId: qAudit };
      }
    }
    this.load();
  }
  ngOnDestroy() { this.generation++; this.destroy$.next(); this.destroy$.complete(); }
  get statusRows() { return this.rows.filter(a=>this.statusScope==='ALL' || (this.statusScope==='COMPLETED' ? ['COMPLETED','CLOSED'].includes(a.status) : !['COMPLETED','CLOSED','CANCELLED'].includes(a.status))); }
  get clients() { return [...new Map(this.statusRows.map(a=>[a.clientId,{id:a.clientId,name:a.clientName}])).values()].sort((a,b)=>a.name.localeCompare(b.name)); }
  get clientRows() { return this.statusRows.filter(a=>a.clientId===this.clientId); }
  get schedules() { return [...new Map(this.clientRows.filter(a=>a.scheduleId).map(a=>[a.scheduleId!,{id:a.scheduleId!,title:a.scheduleTitle,period:a.periodCode}])).values()].sort((a,b)=>String(b.period||'').localeCompare(String(a.period||'')) || String(a.title||'').localeCompare(String(b.title||''))); }
  get unassigned() { return this.clientRows.filter(a=>!a.scheduleId); }
  get scheduleRows() { return this.scheduleId==='UNASSIGNED'?this.unassigned:this.clientRows.filter(a=>a.scheduleId===this.scheduleId); }
  get branches() { return [...new Map(this.scheduleRows.filter(a=>a.branchId).map(a=>[a.branchId,{id:a.branchId,name:a.branchName}])).values()].sort((a,b)=>a.name.localeCompare(b.name)); }
  get types() { return [...new Set(this.scheduleRows.filter(a=>a.branchId===this.branchId).map(a=>a.auditType))].sort(); }
  /** Auditor view: all assigned audits, narrowed by whichever selects are set. */
  get auditorRows() {
    return this.statusRows.filter(a =>
      (!this.clientId || a.clientId === this.clientId) &&
      (!this.scheduleId || (this.scheduleId === 'UNASSIGNED' ? !a.scheduleId : a.scheduleId === this.scheduleId)) &&
      (!this.branchId || a.branchId === this.branchId) &&
      (!this.auditType || a.auditType === this.auditType));
  }
  /** IN_PROGRESS -> "In progress": stored codes are not shown as they are. */
  statusLabel(value: string) { return String(value || '').toLowerCase().replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()); }
  typeLabel(value: string) { return this.statusLabel(value) + ' audit'; }
  get visible() { return this.scheduleRows.filter(a=>a.branchId===this.branchId && a.auditType===this.auditType); }
  get completeCount() { return this.scheduleRows.filter(a=>['COMPLETED','CLOSED'].includes(a.status)).length; }
  get pendingCount() { return this.scheduleRows.filter(a=>!['COMPLETED','CLOSED','CANCELLED'].includes(a.status)).length; }
  get periods() { return [...new Set(this.unassigned.map(a=>a.periodCode))].sort().reverse(); }
  get allocationRows() { return this.unassigned.filter(a=>a.periodCode===this.period); }
  changeClient() { this.scheduleId='';this.changeSchedule();this.selected.clear();this.title='';this.period='';this.targetSchedule=''; }
  changeSchedule() { this.branchId='';this.auditType='';this.cdr.markForCheck(); }
  toggle(id:string) {
    if (this.selected.has(id)) this.selected.delete(id);
    else this.selected.add(id);
  }
  private applyPendingQueryParams() {
    const qp = this.pendingQueryParams;
    if (!qp) return;
    this.pendingQueryParams = null;
    if (qp.clientId && this.clients.some((c) => c.id === qp.clientId)) {
      this.clientId = qp.clientId;
      if (qp.branchId) {
        const matches = this.clientRows.filter(
          (r) =>
            r.branchId === qp.branchId &&
            (!qp.auditType || r.auditType === qp.auditType),
        );
        // The audit the user came from names its schedule. Without it, a branch
        // in several schedules is not narrowed to an arbitrary one of them.
        const match =
          matches.find((r) => r.id === qp.auditId) ||
          (new Set(matches.map((r) => r.scheduleId)).size === 1 ? matches[0] : undefined);
        if (match) {
          this.scheduleId = match.scheduleId || 'UNASSIGNED';
          if (this.branches.some((b) => b.id === qp.branchId)) {
            this.branchId = qp.branchId;
            if (qp.auditType && this.types.includes(qp.auditType)) {
              this.auditType = qp.auditType;
            }
          }
        }
      }
    }
  }
  load() {
    if(this.saving)return;
    const generation=++this.generation; this.loading=true;this.error='';this.rows=[];this.clientId='';this.changeClient();
    this.http.get<ScheduledAudit[]>('/api/v1/audit-programmes',{params:{recordScope:this.scope}}).pipe(takeUntil(this.destroy$)).subscribe({
      next: rows=>{if(generation!==this.generation)return;this.rows=rows;this.loading=false;this.applyPendingQueryParams();this.cdr.markForCheck();},
      error:()=>{if(generation!==this.generation)return;this.error='Schedules could not be loaded. Retry Refresh schedules.';this.loading=false;this.cdr.markForCheck();}
    });
  }
  create() {
    if(!this.crm||this.saving||!this.selected.size||(!this.targetSchedule && this.title.trim().length<3))return;
    this.saving=true;this.error='';
    this.http.post('/api/v1/audit-programmes',{clientId:this.clientId,scheduleId:this.targetSchedule || undefined,title:this.title.trim() || 'Existing schedule',periodCode:this.period,recordScope:this.scope,auditIds:[...this.selected]}).pipe(takeUntil(this.destroy$)).subscribe({
      next:()=>{this.saving=false;this.load();},error:err=>{this.saving=false;this.error=err?.error?.message || 'Schedule could not be saved. Your selection is retained.';this.cdr.markForCheck();}
    });
  }
}
