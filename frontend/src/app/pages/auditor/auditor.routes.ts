import { Routes } from '@angular/router';
import { roleGuard } from '../../core/role.guard';

const AuditorLayoutComponent = () =>
  import('./auditor-layout/auditor-layout.component').then((m) => m.AuditorLayoutComponent);
const AuditorDashboardComponent = () =>
  import('./auditor-action-dashboard.component').then((m) => m.AuditorActionDashboardComponent);
const AuditorAuditsComponent = () =>
  import('./auditor-audits.component').then((m) => m.AuditorAuditsComponent);
const AuditorObservationsVerificationPageComponent = () =>
  import('./observations/auditor-observations-verification-page.component').then(
    (m) => m.AuditorObservationsVerificationPageComponent,
  );
const AuditorNotificationsComponent = () =>
  import('./notifications/auditor-notifications.component').then(
    (m) => m.AuditorNotificationsComponent,
  );
const AuditorAuditCockpitPageComponent = () =>
  import('./audit-cockpit/auditor-audit-cockpit-page.component').then(
    (m) => m.AuditorAuditCockpitPageComponent,
  );
const AuditorReportsComponent = () =>
  import('./reports/auditor-reports.component').then(
    (m) => m.AuditorReportsComponent,
  );
const AuditorReportBuilderPageComponent = () =>
  import('./reports/auditor-report-builder-page.component').then(
    (m) => m.AuditorReportBuilderPageComponent,
  );
const AuditorAiAuditComponent = () =>
  import('./ai-audit/auditor-ai-audit.component').then(
    (m) => m.AuditorAiAuditComponent,
  );
const AuditorRepeatNcAnalyticsComponent = () =>
  import('./analytics/auditor-repeat-nc-analytics.component').then(
    (m) => m.AuditorRepeatNcAnalyticsComponent,
  );
const AuditorOverdueNcsComponent = () =>
  import('./analytics/auditor-overdue-ncs.component').then(
    (m) => m.AuditorOverdueNcsComponent,
  );
const ContractorPayrollComputationPageComponent = () =>
  import('../../shared/contractor-payroll/contractor-payroll-computation-page.component').then(
    (m) => m.ContractorPayrollComputationPageComponent,
  );
const NewsDetailComponent = () =>
  import('../../shared/news/news-detail.component').then((m) => m.NewsDetailComponent);
export const AUDITOR_ROUTES: Routes = [
  {
    path: 'auditor',
    loadComponent: AuditorLayoutComponent,
    canActivate: [roleGuard(['AUDITOR'])],
    children: [
      { path: 'entry', loadComponent: () => import('./auditor-statutory-entry.component').then(m => m.AuditorStatutoryEntryComponent), canDeactivate: [(component: {canLeave:()=>boolean}) => component.canLeave()] },
      { path: 'my-work', loadComponent: () => import('../../shared/my-work/my-work.component').then(m => m.MyWorkComponent) },
      { path: 'dashboard', loadComponent: AuditorDashboardComponent },
      { path: 'conduct-audit', loadComponent: () => import('./auditor-entry.component').then(m => m.AuditorEntryComponent) },
      { path: 'new-audit', loadComponent: () => import('./auditor-entry.component').then(m => m.AuditorEntryComponent) },
      { path: 'audits/:auditId/workspace', loadComponent: AuditorAuditCockpitPageComponent },
      { path: 'audits/:auditId/crm-queries', loadComponent: () => import('./auditor-crm-queries.component').then(m => m.AuditorCrmQueriesComponent) },
      { path: 'audits/list', loadComponent: AuditorAuditsComponent },
      { path: 'audits', loadComponent: () => import('../../shared/audit-schedules/audit-schedules.component').then(m => m.AuditSchedulesComponent) },
      { path: 'audit-workspace', redirectTo: 'conduct-audit', pathMatch: 'full' },
      { path: 'observations', loadComponent: AuditorObservationsVerificationPageComponent },
      { path: 'contractor-payroll', loadComponent: ContractorPayrollComputationPageComponent, data: { portal: 'auditor' } },
      { path: 'reverification', redirectTo: 'observations', pathMatch: 'full' },
      { path: 'compliance', redirectTo: 'observations', pathMatch: 'full' },
      { path: 'registers', redirectTo: 'audits', pathMatch: 'full' },
      { path: 'reports/:auditId/builder', loadComponent: AuditorReportBuilderPageComponent, canDeactivate: [(component: { canLeave(): boolean }) => component.canLeave()] },
      { path: 'reports', loadComponent: AuditorReportsComponent },
      { path: 'notifications', loadComponent: AuditorNotificationsComponent },
      { path: 'news', loadComponent: NewsDetailComponent },
      { path: 'news/:newsId', loadComponent: NewsDetailComponent },
      { path: 'ai-audit', loadComponent: AuditorAiAuditComponent },
      { path: 'analytics/repeat-ncs', loadComponent: AuditorRepeatNcAnalyticsComponent },
      { path: 'analytics/overdue-ncs', loadComponent: AuditorOverdueNcsComponent },
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
    ],
  },
];
