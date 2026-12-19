import { branchInvoiceAccessGuard } from './branch-invoice-access';
import { Routes } from '@angular/router';
import { branchPortalGuard } from '../../core/branch-portal.guard';
import { branchPayrollAccessGuard } from '../../core/branch-payroll-access.guard';
import { moduleAccessGuard } from '../../core/module-access.guard';

const BranchLayoutComponent = () =>
  import('./branch-layout/branch-layout.component').then((m) => m.BranchLayoutComponent);
const BranchDashboardComponent = () =>
  import('./branch-dashboard/branch-dashboard.component').then((m) => m.BranchDashboardComponent);
const BranchComplianceStatusComponent = () =>
  import('../client/compliance/client-compliance-status.component').then(
    (m) => m.ClientComplianceStatusComponent,
  );
const BranchEmployeesComponent = () =>
  import('./branch-employees/branch-employees.component').then((m) => m.BranchEmployeesComponent);
const BranchEmployeeFormComponent = () =>
  import('./branch-employees/branch-employee-form.component').then((m) => m.BranchEmployeeFormComponent);
const BranchEmployeeDetailComponent = () =>
  import('./branch-employees/branch-employee-detail.component').then((m) => m.BranchEmployeeDetailComponent);
const BranchContractorsComponent = () =>
  import('./branch-contractors/branch-contractors.component').then((m) => m.BranchContractorsComponent);
const BranchMcdComponent = () =>
  import('./compliance/branch-monthly-compliance-page.component').then(
    (m) => m.BranchMonthlyCompliancePageComponent,
  );
const BranchRegistrationsComponent = () =>
  import('./branch-registrations/branch-registrations-page.component').then(
    (m) => m.BranchRegistrationsPageComponent,
  );
const BranchAuditObservationsComponent = () =>
  import('./branch-audit-observations/branch-audit-observations-page.component').then(
    (m) => m.BranchAuditObservationsPageComponent,
  );
const BranchDocumentsComponent = () =>
  import('./branch-documents/branch-documents.component').then((m) => m.BranchDocumentsComponent);
const BranchReportsComponent = () =>
  import('./branch-reports/branch-reports.component').then((m) => m.BranchReportsComponent);
const BranchNotificationsComponent = () =>
  import('./branch-notifications/branch-notifications.component').then((m) => m.BranchNotificationsComponent);
const BranchHelpdeskComponent = () =>
  import('./branch-helpdesk/branch-helpdesk.component').then((m) => m.BranchHelpdeskComponent);
const BranchPeriodicUploadsPageComponent = () =>
  import('./branch-periodic-uploads/branch-periodic-uploads-page.component').then(
    (m) => m.BranchPeriodicUploadsPageComponent,
  );
const ComplianceCalendarComponent = () =>
  import('../../shared/calendar/compliance-calendar.component').then((m) => m.ComplianceCalendarComponent);
const HeatmapComponent = () =>
  import('../../shared/risk/heatmap.component').then((m) => m.HeatmapComponent);
const SlaTrackerComponent = () =>
  import('../../shared/sla/sla-tracker.component').then((m) => m.SlaTrackerComponent);
const RiskTrendComponent = () =>
  import('../../shared/risk/risk-trend.component').then((m) => m.RiskTrendComponent);
const EscalationsComponent = () =>
  import('../../shared/escalations/escalations.component').then((m) => m.EscalationsComponent);
const BranchUnitDocumentsComponent = () =>
  import('./branch-unit-documents/branch-unit-documents.component').then((m) => m.BranchUnitDocumentsComponent);
const BranchSafetyComponent = () =>
  import('./branch-safety/branch-safety-matrix-page.component').then(
    (m) => m.BranchSafetyMatrixPageComponent,
  );
const BranchComplianceItemsComponent = () =>
  import('../../shared/branch-compliance/branch-compliance-items.component').then((m) => m.BranchComplianceItemsComponent);
const BranchComplianceComponent = () =>
  import('../../shared/compliance/branch-compliance.component').then((m) => m.BranchComplianceComponent);
const BranchComplianceDocsComponent = () =>
  import('./branch-compliance-docs/branch-compliance-docs.component').then((m) => m.BranchComplianceDocsComponent);
const NewsDetailComponent = () =>
  import('../../shared/news/news-detail.component').then((m) => m.NewsDetailComponent);
const BranchPayrollComponent = () =>
  import('../client/payroll/client-payroll-monitoring-page.component').then(
    (m) => m.ClientPayrollMonitoringPageComponent,
  );
const BranchAttendanceReviewComponent = () =>
  import('../client/attendance/client-attendance-review-page.component').then(
    (m) => m.ClientAttendanceReviewPageComponent,
  );
const BranchDailyAttendanceComponent = () =>
  import('../client/attendance/client-daily-attendance-page.component').then(
    (m) => m.ClientDailyAttendancePage,
  );
const BranchMarkAttendanceComponent = () =>
  import('./branch-attendance/branch-mark-attendance.component').then(
    (m) => m.BranchMarkAttendanceComponent,
  );
const BranchNoticesComponent = () =>
  import('./notices/branch-notices.component').then((m) => m.BranchNoticesComponent);
const BranchCtcComponent = () =>
  import('./branch-ctc/branch-ctc.component').then((m) => m.BranchCtcComponent);
const BranchAppraisalDashboardComponent = () =>
  import('./performance-appraisal/branch-appraisal-dashboard.component').then((m) => m.BranchAppraisalDashboardComponent);
const BranchAppraisalsListComponent = () =>
  import('./performance-appraisal/branch-appraisals-list.component').then((m) => m.BranchAppraisalsListComponent);
const BranchAppraisalFormComponent = () =>
  import('./performance-appraisal/branch-appraisal-form.component').then((m) => m.BranchAppraisalFormComponent);
const BranchAppraisalCyclesComponent = () =>
  import('./performance-appraisal/branch-appraisal-cycles.component').then((m) => m.BranchAppraisalCyclesComponent);

const VendorAuditNcsComponent = () =>
  import('../shared-vendor/vendor-audit-ncs.component').then((m) => m.VendorAuditNcsComponent);

const BranchFaceDeskEnrollmentComponent = () =>
  import('./branch-facedesk/branch-facedesk-enrollment.component').then(
    (m) => m.BranchFaceDeskEnrollmentComponent,
  );
const BranchContractorAttendanceComponent = () =>
  import('./branch-contractor-attendance/branch-contractor-attendance.component').then(
    (m) => m.BranchContractorAttendanceComponent,
  );
const BranchFaceFailuresComponent = () =>
  import('./branch-face-failures/branch-face-failures.component').then(
    (m) => m.BranchFaceFailuresComponent,
  );
const ContractorPayrollComputationPageComponent = () =>
  import('../../shared/contractor-payroll/contractor-payroll-computation-page.component').then(
    (m) => m.ContractorPayrollComputationPageComponent,
  );

export const BRANCH_ROUTES: Routes = [
  {
    path: 'branch',
    loadComponent: BranchLayoutComponent,
    canActivate: [branchPortalGuard],
    children: [
      { path: 'audit-documents', loadComponent: () => import('../../shared/statutory-audit-entry/auditee-audit-documents.component').then(m => m.AuditeeAuditDocumentsComponent), canDeactivate: [(component) => component.canLeave()], canActivate: [moduleAccessGuard('CONTRACTOR_AUDIT')] },
      { path: 'my-work', loadComponent: () => import('../../shared/my-work/my-work.component').then(m => m.MyWorkComponent) },
      { path: 'monthly-close', loadComponent: () => import('../monthly-close/monthly-close.component').then(m => m.MonthlyCloseComponent) },
      { path: 'dashboard', loadComponent: BranchDashboardComponent },
      { path: 'compliance/status', loadComponent: BranchComplianceStatusComponent, data: { portal: 'branch' }, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')], runGuardsAndResolvers: 'always' },
      { path: 'interns/new', loadComponent: BranchEmployeeFormComponent, data: { internMode: true }, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'interns/:id/edit', loadComponent: BranchEmployeeFormComponent, data: { internMode: true }, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'interns', loadComponent: () => import('./branch-interns/branch-interns.component').then(m => m.BranchInternsComponent), canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'employees/new', loadComponent: BranchEmployeeFormComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'employees/:id/edit', loadComponent: BranchEmployeeFormComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'employees/:id', loadComponent: BranchEmployeeDetailComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'employees', loadComponent: BranchEmployeesComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'contractors', loadComponent: BranchContractorsComponent, canActivate: [moduleAccessGuard(['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS'])] },
      { path: 'invoice-verification', loadComponent: () => import('../../shared/contractor-payroll/invoice-verification.component').then(m => m.InvoiceVerificationComponent), data: { portal: 'branch' }, canActivate: [branchInvoiceAccessGuard] },
      { path: 'contractor-payroll', loadComponent: ContractorPayrollComputationPageComponent, data: { portal: 'branch' }, canActivate: [moduleAccessGuard(['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS', 'PAYROLL']), branchPayrollAccessGuard] },

      // Monthly compliance workbench
      { path: 'monthly-compliance', redirectTo: 'compliance/monthly', pathMatch: 'full' },
      { path: 'compliance/monthly', loadComponent: BranchMcdComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')], runGuardsAndResolvers: 'always' },

      // Factory / Office compliance consolidated into monthly
      { path: 'compliance/factory', redirectTo: 'compliance/monthly', pathMatch: 'full' },
      { path: 'compliance/office', redirectTo: 'compliance/monthly', pathMatch: 'full' },

      // Periodic uploads workspace
      { path: 'uploads', loadComponent: BranchPeriodicUploadsPageComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')], runGuardsAndResolvers: 'always' },
      { path: 'uploads/monthly', redirectTo: 'compliance/monthly', pathMatch: 'full' },
      { path: 'uploads/:periodicity', loadComponent: BranchPeriodicUploadsPageComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')], runGuardsAndResolvers: 'always' },

      // Legacy periodic aliases
      { path: 'returns-filings', loadComponent: () => import('../client/compliance/client-returns.component').then(m => m.ClientReturnsComponent), data: { portal: 'branch' }, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'compliance/quarterly', redirectTo: 'uploads/quarterly', pathMatch: 'full' },
      { path: 'compliance/half-yearly', redirectTo: 'uploads/half-yearly', pathMatch: 'full' },
      { path: 'compliance/yearly', redirectTo: 'uploads/yearly', pathMatch: 'full' },

      { path: 'registrations', loadComponent: BranchRegistrationsComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'audits/evidence', redirectTo: 'audits', pathMatch: 'full' },
      { path: 'audits', loadComponent: () => import('../client/audits/client-audits.component').then(m => m.ClientAuditsComponent), canActivate: [moduleAccessGuard('CONTRACTOR_AUDIT')] },
      { path: 'audits/observations', loadComponent: BranchAuditObservationsComponent, canActivate: [moduleAccessGuard('CONTRACTOR_AUDIT')] },
      { path: 'audit-observations', redirectTo: 'audits/observations', pathMatch: 'full' },
      { path: 'documents', loadComponent: BranchDocumentsComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'reports', loadComponent: BranchReportsComponent, canActivate: [moduleAccessGuard(['EMPLOYEE_COMPLIANCE', 'CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS'])] },
      { path: 'payroll', loadComponent: BranchPayrollComponent, canActivate: [moduleAccessGuard('PAYROLL'), branchPayrollAccessGuard] },
      { path: 'registers', loadComponent: () => import('../client/registers/client-registers-download-page.component').then(m => m.ClientRegistersDownloadPageComponent), canActivate: [moduleAccessGuard('PAYROLL'), branchPayrollAccessGuard] },
      { path: 'branch-ctc', loadComponent: BranchCtcComponent, canActivate: [moduleAccessGuard('PAYROLL'), branchPayrollAccessGuard] },
      { path: 'attendance', loadComponent: BranchAttendanceReviewComponent, canActivate: [moduleAccessGuard('EMPLOYEE_ATTENDANCE')] },
      { path: 'attendance/mark', loadComponent: BranchMarkAttendanceComponent, canActivate: [moduleAccessGuard('EMPLOYEE_ATTENDANCE')] },
      { path: 'attendance/daily', loadComponent: BranchDailyAttendanceComponent, canActivate: [moduleAccessGuard('EMPLOYEE_ATTENDANCE')] },
      { path: 'attendance/contractor', loadComponent: BranchContractorAttendanceComponent, canActivate: [moduleAccessGuard('CONTRACTOR_ATTENDANCE')] },
      { path: 'facedesk-enrollment', loadComponent: BranchFaceDeskEnrollmentComponent, canActivate: [moduleAccessGuard('CONTRACTOR_FACE_ATTENDANCE')] },
      { path: 'face-failures', loadComponent: BranchFaceFailuresComponent, canActivate: [moduleAccessGuard('CONTRACTOR_FACE_ATTENDANCE')] },
      { path: 'notifications', loadComponent: BranchNotificationsComponent },
      { path: 'helpdesk', loadComponent: BranchHelpdeskComponent },
      { path: 'compliance-items', loadComponent: BranchComplianceItemsComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'compliance', loadComponent: BranchComplianceComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'compliance-library', loadComponent: () => import('../client/compliance/client-compliance-library.component').then(m => m.ClientComplianceLibraryComponent), canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'compliance-docs', loadComponent: BranchComplianceDocsComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'calendar', loadComponent: ComplianceCalendarComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'heatmap', loadComponent: HeatmapComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'sla', loadComponent: SlaTrackerComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'risk-trend', loadComponent: RiskTrendComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'escalations', loadComponent: EscalationsComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'unit-documents', loadComponent: BranchUnitDocumentsComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'safety', loadComponent: BranchSafetyComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'news', loadComponent: NewsDetailComponent },
      { path: 'news/:newsId', loadComponent: NewsDetailComponent },
      { path: 'notices', loadComponent: BranchNoticesComponent, canActivate: [moduleAccessGuard('EMPLOYEE_COMPLIANCE')] },
      { path: 'appraisal-dashboard', loadComponent: BranchAppraisalDashboardComponent, canActivate: [moduleAccessGuard('APPRAISAL')] },
      { path: 'appraisals', loadComponent: BranchAppraisalsListComponent, canActivate: [moduleAccessGuard('APPRAISAL')] },
      { path: 'appraisals/:id', loadComponent: BranchAppraisalFormComponent, canActivate: [moduleAccessGuard('APPRAISAL')] },
      { path: 'appraisal-cycles', loadComponent: BranchAppraisalCyclesComponent, canActivate: [moduleAccessGuard('APPRAISAL')] },
      { path: 'audits/:id/non-compliances', loadComponent: VendorAuditNcsComponent, canActivate: [moduleAccessGuard('CONTRACTOR_AUDIT')] },
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
    ],
  },
];
