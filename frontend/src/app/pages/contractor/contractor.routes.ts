import { Routes } from '@angular/router';
import { roleGuard } from '../../core/role.guard';

const ContractorLayoutComponent = () =>
  import('./contractor-layout/contractor-layout.component').then((m) => m.ContractorLayoutComponent);
const ContractorDashboardUpgradePageComponent = () =>
  import('./contractor-dashboard-upgrade-page.component').then(
    (m) => m.ContractorDashboardUpgradePageComponent,
  );
const ContractorNotificationsComponent = () =>
  import('./notifications/contractor-notifications.component').then(
    (m) => m.ContractorNotificationsComponent,
  );
const ContractorSupportComponent = () =>
  import('./contractor-support.component').then((m) => m.ContractorSupportComponent);
const ContractorUnifiedTaskCenterPageComponent = () =>
  import('./tasks/contractor-unified-task-center-page.component').then(
    (m) => m.ContractorUnifiedTaskCenterPageComponent,
  );
const ContractorProfileIdentityPageComponent = () =>
  import('./contractor-profile-identity-page.component').then(
    (m) => m.ContractorProfileIdentityPageComponent,
  );
const NewsDetailComponent = () =>
  import('../../shared/news/news-detail.component').then((m) => m.NewsDetailComponent);
const ContractorEmployeesPageComponent = () =>
  import('./employees/contractor-employees-page.component').then(
    (m) => m.ContractorEmployeesPageComponent,
  );
const ContractorPayrollComputationPageComponent = () =>
  import('../../shared/contractor-payroll/contractor-payroll-computation-page.component').then(
    (m) => m.ContractorPayrollComputationPageComponent,
  );
const ContractorClraWorkspaceComponent = () =>
  import('./clra/contractor-clra-workspace.component').then(
    (m) => m.ContractorClraWorkspaceComponent,
  );

const VendorAuditNcsComponent = () =>
  import('../shared-vendor/vendor-audit-ncs.component').then((m) => m.VendorAuditNcsComponent);

export const CONTRACTOR_ROUTES: Routes = [
  {
    path: 'contractor',
    loadComponent: ContractorLayoutComponent,
    canActivate: [roleGuard(['CONTRACTOR'])],
    children: [
      { path: 'audit-documents', loadComponent: ContractorUnifiedTaskCenterPageComponent, canDeactivate: [(component) => component.canLeave()] },
      // Point-wise uploads for an online audit that has a statutory checklist. Kept apart from
      // 'audit-documents', which is the contractor's workboard.
      { path: 'audit-checklist-documents', loadComponent: () => import('../../shared/statutory-audit-entry/auditee-audit-documents.component').then(m => m.AuditeeAuditDocumentsComponent), canDeactivate: [(component) => component.canLeave()] },
      { path: 'my-work', loadComponent: () => import('../../shared/my-work/my-work.component').then(m => m.MyWorkComponent) },
      { path: 'dashboard', loadComponent: ContractorDashboardUpgradePageComponent },
      { path: 'notifications', loadComponent: ContractorNotificationsComponent },
      { path: 'support', loadComponent: ContractorSupportComponent },
      { path: 'compliance', redirectTo: 'tasks', pathMatch: 'full' },
      { path: 'compliance/tasks', pathMatch: 'full', redirectTo: 'tasks' },
      { path: 'compliance/tasks/:id', pathMatch: 'full', redirectTo: 'tasks/:id' },
      { path: 'tasks', loadComponent: ContractorUnifiedTaskCenterPageComponent },
      { path: 'tasks/:id', loadComponent: ContractorUnifiedTaskCenterPageComponent, canDeactivate: [(component) => component.canLeave()] },
      { path: 'profile', loadComponent: ContractorProfileIdentityPageComponent },
      { path: 'news', loadComponent: NewsDetailComponent },
      { path: 'news/:newsId', loadComponent: NewsDetailComponent },
      { path: 'daily-punches', loadComponent: () => import('./daily-punches/contractor-daily-punches.component').then(m => m.ContractorDailyPunchesComponent) },
      { path: 'employees', loadComponent: ContractorEmployeesPageComponent },
      { path: 'clra', loadComponent: ContractorClraWorkspaceComponent },
      { path: 'invoice-verification', loadComponent: () => import('../../shared/contractor-payroll/invoice-verification.component').then(m => m.InvoiceVerificationComponent), data: { portal: 'contractor' } },
      { path: 'payroll-computation', loadComponent: ContractorPayrollComputationPageComponent, data: { portal: 'contractor' } },
      { path: 'audits/:id/non-compliances', loadComponent: VendorAuditNcsComponent },
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
    ],
  },
];
