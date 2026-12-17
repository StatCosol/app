import { LicenceAlertsComponent } from '../../../shared/licence-alerts/licence-alerts.component';
import { IconComponent } from '../../../shared/ui/icon/icon.component';
import {
  Component, OnInit, ChangeDetectionStrategy, ChangeDetectorRef, OnDestroy, Optional
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { Subject, forkJoin, of } from 'rxjs';
import { takeUntil, catchError, map } from 'rxjs/operators';
import { LegitxDashboardService } from '../../../core/legitx-dashboard.service';
import { DashboardService } from '../../../core/dashboard.service';
import { AuthService } from '../../../core/auth.service';
import { ClientBranchesService } from '../../../core/client-branches.service';
import { TaskCenterService, TaskSummary, SystemTask } from '../../../core/task-center.service';
import { BranchComplianceDocService } from '../../../core/branch-compliance-doc.service';
import { uploadStatusSummary } from '../../../shared/compliance/upload-status-summary';
import { ClientPayrollSettingsService } from '../../../core/client-payroll-settings.service';
import { FaceFailuresWidgetComponent } from '../../../shared/face-failures-widget/face-failures-widget.component';

@Component({
  selector: 'app-branch-dashboard',
  standalone: true,
  imports: [LicenceAlertsComponent, IconComponent, CommonModule, FormsModule, RouterModule, FaceFailuresWidgetComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './branch-dashboard.component.html',
  styleUrls: ['./branch-dashboard.component.scss'],
})
export class BranchDashboardComponent implements OnInit, OnDestroy {
  dataUnavailable = false;
  private unavailable<T>(fallback: T) {
    this.dataUnavailable = true;
    this.cdr.markForCheck();
    return of(fallback);
  }

  loading = true;
  branchId = '';
  assignedBranches: string[] = [];
  branchLabels: Record<string,string> = {};
  private dashboardRequest?: import('rxjs').Subscription;
  private loadSeq = 0;
  currentMonth = '';
  branchName = 'Branch';
  branchPayrollAllowed = true;
  private regAlerts: any[] = [];

  // KPI Row 1
  employeeTotal = 0;
  employeeMale = 0;
  employeeFemale = 0;
  contractorTotal = 0;
  contractorMale = 0;
  contractorFemale = 0;
  pfPending = 0;
  esicPending = 0;

  // KPI Row 2 - Compliance Status
  compliancePercent = 0;
  documentUploadPercent = 0;
  openObservations = 0;
  auditScore: number | null = null;

  // PF/ESI detail
  pfRegistered = 0;
  /** Registered but with no UAN — no return can be filed for them. */
  pfNoNumber = 0;
  /** Registered but with no ESIC number. */
  esiNoNumber = 0;
  pfNotRegistered = 0;
  pfPendingEmployees: any[] = [];
  esiRegistered = 0;
  esiNotRegistered = 0;
  esiPendingEmployees: any[] = [];

  // Expiry tracker
  expiryItems: ExpiryItem[] = [];

  // Quick actions pending
  pendingActions: PendingAction[] = [];

  // Vendor scores
  vendorScorePercent = 0;
  topVendors: VendorScore[] = [];
  bottomVendors: VendorScore[] = [];

  // Task Center
  taskSummary: TaskSummary = { open: 0, overdue: 0, dueSoon: 0, total: 0 };
  pendingTasks: SystemTask[] = [];

  // Hero compliance ring
  readonly ringCircumference = 2 * Math.PI * 52;

  private readonly destroy$ = new Subject<void>();

  get greeting(): string {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }

  get complianceRingOffset(): number {
    return this.ringCircumference - (this.compliancePercent / 100) * this.ringCircumference;
  }

  get complianceRingStroke(): string {
    if (this.compliancePercent >= 80) return '#34d399';
    if (this.compliancePercent >= 60) return '#fbbf24';
    return '#f87171';
  }

  get hasPayrollModule(): boolean {
    return this.authService.hasModule('PAYROLL') && this.branchPayrollAllowed;
  }

  get hasEmployeeComplianceModule(): boolean {
    return this.authService.hasModule('EMPLOYEE_COMPLIANCE');
  }

  get hasContractorModule(): boolean {
    return this.authService.hasModule('CONTRACTOR_AUDIT') || this.authService.hasModule('CONTRACTOR_DOCUMENTS');
  }

  get hasContractorDocumentsModule(): boolean {
    return this.authService.hasModule('CONTRACTOR_DOCUMENTS');
  }

  get hasContractorAuditModule(): boolean {
    return this.authService.hasModule('CONTRACTOR_AUDIT');
  }

  get hasContractorFaceAttendanceModule(): boolean {
    return this.authService.hasModule('CONTRACTOR_FACE_ATTENDANCE');
  }

  constructor(
    private cdr: ChangeDetectorRef,
    private legitxService: LegitxDashboardService,
    private dashboardService: DashboardService,
    private authService: AuthService,
    private branchesService: ClientBranchesService,
    private taskCenterService: TaskCenterService,
    @Optional() private payrollSettingsService?: ClientPayrollSettingsService,
    @Optional() private complianceDocs?: BranchComplianceDocService,
  ) {}

  ngOnInit(): void {
    const branchIds = this.authService.getBranchIds();
    this.assignedBranches = branchIds || [];
    this.assignedBranches.forEach((id, index) => this.branchLabels[id] = 'Branch ' + (index + 1));
    this.branchesService.list().pipe(takeUntil(this.destroy$)).subscribe({next: rows => {
      for (const branch of rows) this.branchLabels[branch.id] = branch.branchName || (branch as any).name || this.branchLabels[branch.id];
      this.cdr.markForCheck();
    }, error: () => { this.cdr.markForCheck(); }});
    this.branchId = branchIds?.length === 1 ? branchIds[0] : '';
    const user = this.authService.getUser();
    this.branchName = user?.branchName || user?.branch?.name || 'Branch';

    const now = new Date();
    this.currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    if (this.authService.hasModule('PAYROLL') && this.payrollSettingsService) {
      this.branchPayrollAllowed = false;
      this.payrollSettingsService
        .get()
        .pipe(
          takeUntil(this.destroy$),
          catchError(() => of({ allowBranchPayrollAccess: false })),
        )
        .subscribe((settings) => {
          this.branchPayrollAllowed = settings?.allowBranchPayrollAccess === true;
          this.loadDashboard();
        });
    } else {
      this.loadDashboard();
    }
  }

  ngOnDestroy(): void {
    this.dashboardRequest?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadDashboard(): void {
    this.dashboardRequest?.unsubscribe();
    const seq = ++this.loadSeq;
    this.dataUnavailable = false;
    this.loading = true;
    this.cdr.markForCheck();

    const [year, month] = this.currentMonth.split('-');
    const hasPayroll = this.hasPayrollModule;
    const hasEmployeeCompliance = this.hasEmployeeComplianceModule;
    const hasContractor = this.hasContractorModule;
    const hasContractorDocs = this.hasContractorDocumentsModule;
    const hasContractorAudit = this.hasContractorAuditModule;
    const canLoadComplianceDashboard = hasEmployeeCompliance || hasContractorAudit;

    const user = this.authService.getUser();
    const taskScope = { role: 'BRANCH', userId: user?.userId || user?.id, branchId: this.branchId || undefined };
    this.pendingTasks = [];
    const regAlerts$ =
      hasEmployeeCompliance && typeof this.branchesService?.getRegistrationAlerts === 'function'
        ? this.branchesService
            .getRegistrationAlerts(this.branchId || undefined)
            .pipe(catchError(() => of([])))
        : of([]);
    // The documents the monthly compliance page still asks for, so both show one number.
    const branches = this.branchId ? [this.branchId] : this.assignedBranches;
    const pendingUploads$ = hasEmployeeCompliance && this.complianceDocs && branches.length
      ? forkJoin(branches.map(branchId => this.complianceDocs!.getChecklist({
          branchId, year: +year, month: +month, frequency: 'MONTHLY', recordScope: 'ACTUAL',
        }))).pipe(
          map(lists => lists.reduce((sum, list) => {
            const s = uploadStatusSummary(list.data || []);
            return sum + s.total - s.uploaded;
          }, 0)),
          catchError(() => this.unavailable(0)),
        )
      : of(0);
    this.dashboardRequest = forkJoin({
      pendingUploads: pendingUploads$,
      taskSummary: this.taskCenterService.getMySummary(taskScope).pipe(catchError(() => this.unavailable({ open: 0, overdue: 0, dueSoon: 0, total: 0 }))),
      tasks: this.taskCenterService.getMyItems({ ...taskScope, status: 'OPEN' }).pipe(catchError(() => this.unavailable([]))),
      legitx: canLoadComplianceDashboard
        ? this.legitxService.getSummary({
          month: +month,
          year: +year,
          branchId: this.branchId || undefined,
        }).pipe(catchError(() => this.unavailable(null as any)))
        : of(null as any),
      pfEsi: hasPayroll
        ? this.dashboardService.getClientPfEsiSummary({
          month: this.currentMonth,
          branchId: this.branchId || undefined,
        }).pipe(catchError(() => this.unavailable(null as any)))
        : of(null as any),
      contractor: hasContractorDocs
        ? this.dashboardService.getClientContractorUploadSummary({
          month: this.currentMonth,
          branchId: this.branchId || undefined,
        }).pipe(catchError(() => this.unavailable(null as any)))
        : of(null as any),
      branchDash: this.branchId && (hasContractorDocs || hasEmployeeCompliance)
        ? this.branchesService.getDashboard(this.branchId, this.currentMonth).pipe(catchError(() => this.unavailable(null)))
        : of(null),
      regAlerts: regAlerts$,
    })
    .pipe(takeUntil(this.destroy$))
    .subscribe({
      next: ({ pendingUploads, legitx, pfEsi, contractor, branchDash, taskSummary, tasks, regAlerts }) => {
        if (seq !== this.loadSeq) return;
        if (this.dataUnavailable) {
          this.loading = false;
          this.cdr.markForCheck();
          return;
        }
        this.taskSummary = taskSummary;
        this.pendingTasks = tasks.slice(0, 10);
        const kpis = legitx?.kpis;

        // Employee headcount
        this.employeeTotal = hasEmployeeCompliance ? (kpis?.employees?.total || 0) : 0;
        this.employeeMale = hasEmployeeCompliance ? (kpis?.employees?.male || 0) : 0;
        this.employeeFemale = hasEmployeeCompliance ? (kpis?.employees?.female || 0) : 0;

        // Contractor headcount
        this.contractorTotal = hasContractor ? (kpis?.contractors?.total || 0) : 0;
        this.contractorMale = hasContractor ? (kpis?.contractors?.male || 0) : 0;
        this.contractorFemale = hasContractor ? (kpis?.contractors?.female || 0) : 0;

        // PF/ESI from pf-esi-summary
        this.pfRegistered = pfEsi?.pf?.registered || 0;
        this.pfNotRegistered = pfEsi?.pf?.notRegisteredApplicable || 0;
        this.pfPending = this.pfNotRegistered;
        this.pfPendingEmployees = pfEsi?.pf?.pendingEmployees || [];
        this.pfNoNumber = pfEsi?.pf?.registeredWithoutNumber || 0;

        this.esiRegistered = pfEsi?.esi?.registered || 0;
        this.esiNotRegistered = pfEsi?.esi?.notRegisteredApplicable || 0;
        this.esicPending = this.esiNotRegistered;
        this.esiPendingEmployees = pfEsi?.esi?.pendingEmployees || [];
        this.esiNoNumber = pfEsi?.esi?.registeredWithoutNumber || 0;

        // Compliance
        this.compliancePercent = hasEmployeeCompliance ? (kpis?.compliance?.overallPercent || 0) : 0;
        this.documentUploadPercent = hasContractorDocs ? (contractor?.overallPercent || 0) : 0;
        this.auditScore = hasContractorAudit ? (kpis?.audits?.overallAuditScore ?? null) : null;
        this.openObservations = hasContractorAudit ? (kpis?.audits?.pending || 0) : 0;

        // Vendor scores from branch dashboard API (reset when switching to "All assigned branches")
        if (branchDash) {
          this.vendorScorePercent = branchDash.vendorScorePercent || 0;
          this.topVendors = branchDash.contractors?.top10HighScoreVendors || [];
          this.bottomVendors = branchDash.contractors?.top10LowScoreVendors || [];
        } else {
          this.vendorScorePercent = 0;
          this.topVendors = [];
          this.bottomVendors = [];
        }

        this.regAlerts = Array.isArray(regAlerts) ? regAlerts : [];

        // Build expiry tracker from registration/licence alerts + PF/ESI pending
        this.buildExpiryTracker();

        // Build pending actions
        this.buildPendingActions(legitx, pendingUploads);

        this.loading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        if (seq !== this.loadSeq) return;
        this.loading = false;
        this.cdr.markForCheck();
      },
    });
  }

  getStatusClass(status: string): string {
    switch (status) {
      case 'Active': return 'badge-active';
      case 'Expiring Soon': return 'badge-expiring';
      case 'Expired': return 'badge-expired';
      default: return 'badge-active';
    }
  }

  getComplianceColor(): string {
    if (this.compliancePercent >= 80) return '#047857';
    if (this.compliancePercent >= 60) return '#b45309';
    return '#b91c1c';
  }

  getUploadColor(): string {
    if (this.documentUploadPercent >= 80) return '#047857';
    if (this.documentUploadPercent >= 60) return '#b45309';
    return '#b91c1c';
  }

  onMonthChange(): void {
    this.loadDashboard();
  }

  getVendorScoreColor(score: number): string {
    if (score >= 85) return '#047857';
    if (score >= 70) return '#b45309';
    return '#b91c1c';
  }

  getVendorScoreBg(score: number): string {
    if (score >= 85) return 'bg-emerald-100 text-emerald-700';
    if (score >= 70) return 'bg-amber-100 text-amber-700';
    return 'bg-red-100 text-red-700';
  }

  private buildExpiryTracker(): void {
    // Build from branch registration/licence alerts + PF/ESI pending
    const items: ExpiryItem[] = [];

    for (const alert of this.regAlerts) {
      const priority = String(alert?.priority || '').toUpperCase();
      const status: ExpiryItem['status'] =
        priority === 'CRITICAL'
          ? 'Expired'
          : priority === 'HIGH' || priority === 'MEDIUM'
            ? 'Expiring Soon'
            : 'Active';
      items.push({
        type: alert?.title || alert?.type || 'Registration / Licence',
        detail: alert?.message || alert?.registrationNumber || 'Renewal attention required',
        dueDate: alert?.expiryDate ? String(alert.expiryDate).slice(0, 10) : 'Check schedule',
        status,
        count: 1,
      });
    }

    if (this.pfPendingEmployees.length > 0) {
      items.push({
        type: 'PF Registration',
        detail: `${this.pfPendingEmployees.length} employees pending`,
        dueDate: 'Immediate',
        status: 'Expired',
        count: this.pfPendingEmployees.length,
      });
    }

    if (this.esiPendingEmployees.length > 0) {
      items.push({
        type: 'ESIC Registration',
        detail: `${this.esiPendingEmployees.length} employees pending`,
        dueDate: 'Immediate',
        status: 'Expired',
        count: this.esiPendingEmployees.length,
      });
    }

    this.expiryItems = items;
  }

  private buildPendingActions(legitx: any, pendingUploads: number): void {
    const actions: PendingAction[] = [];
    const queues = legitx?.queues;

    if (this.hasPayrollModule && this.pfPending > 0) {
      actions.push({ label: 'Complete PF registrations', count: this.pfPending, severity: 'high', route: '/branch/employees' });
    }
    if (this.hasPayrollModule && this.esicPending > 0) {
      actions.push({ label: 'Complete ESIC registrations', count: this.esicPending, severity: 'high', route: '/branch/employees' });
    }
    if (this.hasContractorAuditModule && this.openObservations > 0) {
      actions.push({ label: 'Open audits', count: this.openObservations, severity: 'medium', route: '/branch/audits' });
    }
    if (this.hasEmployeeComplianceModule && queues?.critical?.length > 0) {
      actions.push({ label: 'Address critical compliance items', count: queues.critical.length, severity: 'high', route: '/branch/monthly-compliance' });
    }
    if (pendingUploads > 0) {
      actions.push({
        label: 'Complete pending uploads', count: pendingUploads, severity: 'low', route: '/branch/compliance/monthly',
        queryParams: { month: this.currentMonth, branchId: this.branchId || undefined },
      });
    }

    this.pendingActions = actions;
  }
}

interface ExpiryItem {
  type: string;
  detail: string;
  dueDate: string;
  status: 'Active' | 'Expiring Soon' | 'Expired';
  count: number;
}

interface PendingAction {
  label: string;
  count: number;
  severity: 'high' | 'medium' | 'low';
  route: string;
  queryParams?: Record<string, string | undefined>;
}

interface VendorScore {
  contractorUserId: string;
  contractorName: string;
  requiredCount: number;
  uploadedCount: number;
  rejectedCount: number;
  expiredCount: number;
  missingCount: number;
  score: number;
}
