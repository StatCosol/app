import { IconComponent } from '../ui/icon/icon.component';
import { Component, OnDestroy, OnInit, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { Subscription } from 'rxjs';
import { HttpClient, HttpParams } from '@angular/common/http';
import { environment } from '../../../environments/environment';
import { AuthService } from '../../core/auth.service';
import { WorkGroup, WorkItem, WorkResult } from './my-work.models';

@Component({
  selector: 'app-my-work',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule, RouterModule],
  templateUrl: './my-work.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './my-work.component.scss',
})
export class MyWorkComponent implements OnInit, OnDestroy {
  result = signal<WorkResult | null>(null);
  loading = signal(false);
  error = signal('');
  selected = signal<WorkItem | null>(null);
  company = '';
  unassigned = '';
  branch = '';
  month = '';
  module = '';
  search = '';
  view = 'active';
  page = 1;
  companies: WorkResult['companies'] = [];
  branches: WorkResult['branches'] = [];
  modules: string[] = [];
  readonly cards = [
    { key: 'active', label: 'Needs attention' },
    { key: 'overdue', label: 'Overdue' },
    { key: 'soon', label: 'Due within 7 days' },
    { key: 'returned', label: 'Needs correction' },
    { key: 'closed', label: 'Closed' },
    { key: 'all', label: 'All tasks' },
  ];
  private routeRequest?: Subscription;
  private request?: Subscription;
  constructor(
    private http: HttpClient,
    private route: ActivatedRoute,
    private router: Router,
    private auth: AuthService,
  ) {}
  ngOnInit() {
    this.routeRequest = this.route.queryParamMap.subscribe((p) => {
      this.company = this.isClientPortal ? '' : p.get('clientId') || '';
      this.branch = p.get('branchId') || '';
      this.unassigned = ['client', 'branch'].includes(p.get('unassigned') || '') ? p.get('unassigned')! : '';
      this.month = p.get('month') || '';
      this.module = p.get('module') || '';
      this.search = p.get('q') || '';
      this.view = this.cards.some((c) => c.key === p.get('view')) ? p.get('view')! : 'active';
      this.page = Math.max(1, Number(p.get('page')) || 1);
      this.load();
    });
  }
  ngOnDestroy() {
    this.request?.unsubscribe();
    this.routeRequest?.unsubscribe();
  }
  get isClientPortal() { return ['client', 'branch'].includes(this.portal); }
  get groupLevel(): 'client' | 'branch' | null {
    if (this.unassigned || this.branch) return null;
    return !this.isClientPortal && !this.company ? 'client' : 'branch';
  }
  get workGroups(): WorkGroup[] | undefined {
    const r = this.result();
    return this.groupLevel === 'client' ? r?.clientGroups : this.groupLevel === 'branch' ? r?.branchGroups : undefined;
  }
  openGroup(group: WorkGroup) {
    if (this.groupLevel === 'client') {
      this.company = group.id || '';
      this.branch = '';
      this.unassigned = group.id ? '' : 'client';
    } else {
      this.branch = group.id || '';
      this.unassigned = group.id ? '' : 'branch';
    }
    this.update();
  }
  backToCompanies() {
    this.company = '';
    this.branch = '';
    this.unassigned = '';
    this.update();
  }
  backToBranches() {
    this.branch = '';
    this.unassigned = '';
    this.update();
  }
  get companyName() { return this.companies.find(c => c.id === this.company)?.name || 'Loading company…'; }
  get branchName() { return this.branches.find(b => b.id === this.branch)?.name || 'Selected branch'; }
  get pageTitle() { return this.isClientPortal ? 'Action Queue' : 'My Work'; }
  get reviewContext() { return { branchId: this.branch || null }; }
  get visibleBranches() {
    return this.branches.filter((b) => !this.company || b.clientId === this.company);
  }
  get portal() {
    return this.router.url.split('/')[1];
  }
  get introduction() {
    return (
      (
        {
          branch:
            'Prepare submissions, correct returned evidence and keep your branches on schedule.',
          client: 'Tasks assigned to your client account. Track deadlines and follow up with the responsible branch or team.',
          contractor: 'Complete your assigned submissions and correct returned evidence.',
          crm: 'Review submissions and coordinate the next step with each responsible owner.',
          auditor: 'Audits to start or continue, corrections that are overdue, corrected documents to verify and queries waiting for your reply.',
          payroll: 'Prioritize assigned payroll work and resolve outstanding inputs.',
          cco: 'Follow up on work within your managed companies.',
          ceo: 'Review the work assigned to your management queue.',
          admin: 'Review your assigned operational work.',
        } as Record<string, string>
      )[this.portal] || 'Review your assigned work and its next step.'
    );
  }
  update(resetPage = true) {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        clientId: this.isClientPortal ? null : this.company || null,
        branchId: this.branch || null,
        unassigned: this.unassigned || null,
        month: this.month || null,
        module: this.module || null,
        q: this.search.trim() || null,
        view: this.view,
        page: resetPage ? 1 : this.page,
      },
    });
  }
  companyChanged() {
    this.branch = '';
    this.unassigned = '';
    this.update();
  }
  chooseView(view: string) {
    this.view = view;
    this.update();
  }
  reset() {
    this.unassigned = '';
    if (!this.isClientPortal) this.company = '';
    this.branch = '';
    this.month = '';
    this.module = '';
    this.search = '';
    this.view = 'active';
    this.update();
  }
  changePage(delta: number) {
    this.page = (this.result()?.pagination.page || 1) + delta;
    this.update(false);
  }
  load() {
    this.request?.unsubscribe();
    this.loading.set(true);
    this.error.set('');
    this.result.set(null);
    this.selected.set(null);
    let params = new HttpParams().set('view', this.view).set('page', this.page).set('limit', 25);
    for (const [k, v] of Object.entries({
      clientId: this.isClientPortal ? '' : this.company,
      branchId: this.branch,
      unassigned: this.unassigned,
      month: this.month,
      module: this.module,
      q: this.search.trim(),
    }))
      if (v) params = params.set(k, v);
    this.request = this.http
      .get<WorkResult>(`${environment.apiBaseUrl}/api/v1/tasks/workspace`, { params })
      .subscribe({
        next: (r) => {
          this.result.set(r);
          this.companies = r.companies;
          if (
            ['client', 'branch'].includes(this.portal) &&
            !this.company &&
            this.companies.length === 1
          )
            this.company = this.companies[0].id;
          this.branches = r.branches;
          this.modules = r.modules;
          this.page = r.pagination.page;
          this.loading.set(false);
        },
        error: () => {
          this.error.set('Your work could not be loaded. Check your filters or try again.');
          this.loading.set(false);
        },
      });
  }
  label(value: string) {
    return value
      .toLowerCase()
      .replace(/_/g, ' ')
      .replace(/^./, (c) => c.toUpperCase());
  }
  nextStep(item: WorkItem) {
    if (['CLOSED', 'CANCELLED'].includes(item.status))
      return 'This task is no longer active. Check the source record for its approval or verification history.';
    if (item.reference_type === 'AUDIT')
      return item.status === 'OPEN'
        ? 'This audit has not been started. Open it, confirm its scope and begin the checklist.'
        : 'This audit is in progress. Open it to continue the checklist, record observations and finish the audit.';
    if (item.reference_type === 'AUDIT_OVERDUE_NC')
      return 'The date for this correction has passed and no corrected document has been accepted. Open the audit\'s corrections to follow up.';
    if (item.reference_type === 'NOTIFICATION_THREAD')
      return 'This query is assigned to you and the last message is not yours. Open Notifications to read it and reply.';
    if (item.reference_type === 'AUDIT_ENTRY_REUPLOAD')
      return 'The auditor returned documents for some checklist points. Open the checklist, read the feedback on each point and upload a new version.';
    if (item.reference_type === 'AUDIT_CHECKPOINTS')
      return this.portal === 'auditor'
        ? 'New evidence was uploaded for points you marked Non-complied. Open the checklist, check it and record your decision.'
        : 'Open the audit evidence page, read the remarks on each Non-complied point and upload the corrected evidence.';
    if (item.reference_type === 'REGISTER_REVIEW')
      return this.portal === 'payroll'
        ? 'Correct the source records, then prepare the register again. It goes back to the CRM for checking.'
        : 'Download the register, compare it with its source records, then approve it to publish it or return it to Payroll.';
    if (item.status === 'AWAITING_REUPLOAD')
      return 'Read the reviewer remarks in the source record, correct the evidence and resubmit for review.';
    if (item.status === 'REUPLOADED')
      return 'The evidence was resubmitted. Open the source record and follow the review step permitted for your role.';
    if (['client', 'cco', 'ceo'].includes(this.portal))
      return 'Follow up with the responsible owner and confirm progress in the source record.';
    if (this.portal === 'auditor')
      return 'Open the assigned audit, compare the evidence with the requirement and record your finding.';
    return 'Open the work area, locate this task and complete the next permitted step. Review any outstanding remarks first.';
  }
  /** Says where the link goes; "Open work area" for anything without a closer name. */
  workAreaLabel(item: WorkItem): string {
    if (this.portal === 'auditor' && item.audit_id) {
      if (item.reference_type === 'AUDIT') return 'Open audit';
      if (['AUDIT_OVERDUE_NC', 'AUDIT_NON_COMPLIANCE'].includes(item.reference_type || '')) return 'Open corrections';
    }
    if (item.reference_type === 'AUDIT_ENTRY_REUPLOAD') return 'Open checklist';
    if (item.reference_type === 'AUDIT_CHECKPOINTS') return this.portal === 'auditor' ? 'Open checklist' : 'Open audit evidence';
    if (item.reference_type === 'NOTIFICATION_THREAD') return 'Open Notifications';
    if (item.reference_type === 'REGISTER_REVIEW') return this.portal === 'payroll' ? 'Open registers' : 'Check register';
    return 'Open work area';
  }
  workContext(item: WorkItem): { tab?: string; auditId?: string | null; clientId?: string | null; branchId?: string | null; filingId?: string | null; registerId?: string | null } {
    if (this.portal === 'auditor' && item.audit_id) {
      if (item.reference_type === 'AUDIT') return {};
      if (['AUDIT_OVERDUE_NC', 'AUDIT_NON_COMPLIANCE'].includes(item.reference_type || '')) return { tab: 'corrected' };
    }
    if (item.reference_type === 'AUDIT_ENTRY_REUPLOAD') return { auditId: item.reference_id };
    if (item.reference_type === 'AUDIT_CHECKPOINTS') return this.portal === 'auditor' ? { tab: 'checklist' } : { auditId: item.audit_id };
    if (item.reference_type === 'NOTIFICATION_THREAD') return {};
    if (item.reference_type === 'REGISTER_REVIEW') return this.portal === 'payroll' ? {} : { registerId: item.reference_id };
    return { clientId: item.client_id, branchId: item.branch_id,
      filingId: ['COMPLIANCE_RETURN', 'RENEWAL_FILING'].includes(item.reference_type || '') ? item.reference_id : null };
  }
  workArea(item: WorkItem): string | null {
    if (item.reference_type === 'REGISTER_REVIEW') {
      if (['crm', 'admin'].includes(this.portal)) return `/${this.portal}/registers`;
      if (this.portal === 'payroll' && item.client_id) return `/payroll/clients/${item.client_id}/registers`;
    }
    if (item.reference_type === 'AUDIT_ENTRY_REUPLOAD') {
      if (this.portal === 'contractor') return '/contractor/audit-checklist-documents';
      if (['branch', 'client'].includes(this.portal)) return `/${this.portal}/audit-documents`;
    }
    if (item.reference_type === 'AUDIT_CHECKPOINTS' && item.audit_id) {
      if (this.portal === 'auditor') return `/auditor/audits/${item.audit_id}/workspace`;
      if (['branch', 'client'].includes(this.portal)) return `/${this.portal}/audits`;
    }
    if (this.portal === 'auditor') {
      if (['AUDIT', 'AUDIT_OVERDUE_NC'].includes(item.reference_type || '') && item.audit_id) return `/auditor/audits/${item.audit_id}/workspace`;
      if (item.reference_type === 'NOTIFICATION_THREAD') return '/auditor/notifications';
    }
    if (this.portal === 'crm' && ['COMPLIANCE_RETURN', 'RENEWAL_FILING'].includes(item.reference_type || '')) return '/crm/returns';
    if (item.reference_type === 'AUDIT_NON_COMPLIANCE' && item.audit_id) {
      if (this.portal === 'auditor') return `/auditor/audits/${item.audit_id}/workspace`;
      if (['branch', 'contractor'].includes(this.portal)) return `/${this.portal}/audits/${item.audit_id}/non-compliances`;
    }
    if (this.portal === 'contractor')
      return item.module === 'PAYROLL' ? '/contractor/payroll-computation' : '/contractor/tasks';
    if (this.portal === 'auditor' && item.module === 'AUDIT') return '/auditor/audits';
    if (this.portal === 'payroll' && item.module === 'PAYROLL') return '/payroll/clients';
    if (this.portal === 'cco' && item.module === 'PAYROLL') return '/cco/payroll-approvals';
    if (this.portal === 'crm')
      return (
        (
          {
            COMPLIANCE: '/crm/compliance/tasks',
            AUDIT: '/crm/audits',
            RETURNS: '/crm/returns',
            RENEWAL: '/crm/renewals',
          } as Record<string, string>
        )[item.module] || null
      );
    if (
      ['client', 'branch'].includes(this.portal) &&
      item.module === 'COMPLIANCE' &&
      this.auth.hasModule('EMPLOYEE_COMPLIANCE')
    )
      return `/${this.portal}/compliance/status`;
    if (
      ['client', 'branch'].includes(this.portal) &&
      item.module === 'RETURNS' &&
      this.auth.hasModule('EMPLOYEE_COMPLIANCE')
    )
      return this.portal === 'branch' ? '/branch/returns-filings' : '/client/compliance/returns';
    return null;
  }
}
