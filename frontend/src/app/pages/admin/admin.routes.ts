import { Routes } from '@angular/router';
import { roleGuard } from '../../core/role.guard';

const AdminLayoutComponent = () =>
  import('./admin-layout/admin-layout.component').then((m) => m.AdminLayoutComponent);
const AdminDashboardComponent = () =>
  import('./admin-dashboard.component').then((m) => m.AdminDashboardComponent);
const AdminReportsComponent = () =>
  import('./admin-reports.component').then((m) => m.AdminReportsComponent);
const UsersComponent = () =>
  import('./users/users.component').then((m) => m.UsersComponent);
const AdminClientsComponent = () =>
  import('./clients/admin-clients.component').then((m) => m.AdminClientsComponent);
const AdminAssignmentsComponent = () =>
  import('./assignments/admin-assignments.component').then((m) => m.AdminAssignmentsComponent);
const AdminHelpdeskCenterPageComponent = () =>
  import('./notifications/admin-helpdesk-center-page.component').then(
    (m) => m.AdminHelpdeskCenterPageComponent,
  );
const AdminDigestComponent = () =>
  import('./digest/admin-digest.component').then((m) => m.AdminDigestComponent);
const AdminWhatsAppComponent = () =>
  import('./whatsapp/admin-whatsapp.component').then((m) => m.AdminWhatsAppComponent);
const AdminPayrollAssignmentsComponent = () =>
  import('./payroll-assignments/admin-payroll-assignments.component').then(
    (m) => m.AdminPayrollAssignmentsComponent,
  );
const AdminMastersComponent = () =>
  import('./masters/admin-masters.component').then((m) => m.AdminMastersComponent);
const AdminApprovalsComponent = () =>
  import('./approvals/admin-approvals.component').then((m) => m.AdminApprovalsComponent);
const AiDashboardComponent = () =>
  import('./ai/ai-dashboard.component').then((m) => m.AiDashboardComponent);
const AiRiskComponent = () =>
  import('./ai/ai-risk.component').then((m) => m.AiRiskComponent);
const AiPayrollComponent = () =>
  import('./ai/ai-payroll.component').then((m) => m.AiPayrollComponent);
const AiConfigComponent = () =>
  import('./ai/ai-config.component').then((m) => m.AiConfigComponent);
const AiAuditComponent = () =>
  import('../auditor/ai-audit/auditor-ai-audit.component').then((m) => m.AuditorAiAuditComponent);
const SlaTrackerComponent = () =>
  import('../../shared/sla/sla-tracker.component').then((m) => m.SlaTrackerComponent);
const HeatmapComponent = () =>
  import('../../shared/risk/heatmap.component').then((m) => m.HeatmapComponent);
const RiskTrendComponent = () =>
  import('../../shared/risk/risk-trend.component').then((m) => m.RiskTrendComponent);
const EscalationsComponent = () =>
  import('../../shared/escalations/escalations.component').then((m) => m.EscalationsComponent);
const AdminAuditLogsComponent = () =>
  import('./audit-logs/admin-audit-logs.component').then((m) => m.AdminAuditLogsComponent);
const AdminGovernanceControlPageComponent = () =>
  import('./governance/admin-governance-control-page.component').then(
    (m) => m.AdminGovernanceControlPageComponent,
  );
const UnassignedClientsComponent = () =>
  import('./governance/unassigned-clients.component').then((m) => m.UnassignedClientsComponent);
const AdminArchiveComponent = () =>
  import('./archive/admin-archive.component').then((m) => m.AdminArchiveComponent);
const ApplicabilityListComponent = () =>
  import('./applicability/applicability-list.component').then((m) => m.ApplicabilityListComponent);
const BranchApplicabilityComponent = () =>
  import('./applicability/branch-applicability.component').then((m) => m.BranchApplicabilityComponent);
const EngineConfigComponent = () =>
  import('./applicability/engine-config.component').then((m) => m.EngineConfigComponent);
const AdminNewsComponent = () =>
  import('./news/admin-news.component').then((m) => m.AdminNewsComponent);
const NewsDetailComponent = () =>
  import('../../shared/news/news-detail.component').then((m) => m.NewsDetailComponent);
const AdminHelpdeskComponent = () =>
  import('./helpdesk/admin-helpdesk.component').then((m) => m.AdminHelpdeskComponent);
const AdminHelpdeskDetailComponent = () =>
  import('./helpdesk/admin-helpdesk-detail.component').then((m) => m.AdminHelpdeskDetailComponent);
const AdminClientContactsComponent = () =>
  import('./client-contacts/admin-client-contacts.component').then(
    (m) => m.AdminClientContactsComponent,
  );
const AdminMailTemplatesComponent = () =>
  import('./client-contacts/admin-mail-templates.component').then(
    (m) => m.AdminMailTemplatesComponent,
  );
const AdminServicePackagesComponent = () =>
  import('./service-packages/admin-service-packages.component').then(
    (m) => m.AdminServicePackagesComponent,
  );

export const ADMIN_ROUTES: Routes = [
  {
    path: 'admin',
    loadComponent: AdminLayoutComponent,
    canActivate: [roleGuard(['ADMIN'])],
    children: [
      { path: 'minimum-wages', loadComponent: () => import('../crm/minimum-wages/crm-minimum-wages.component').then(m => m.CrmMinimumWagesComponent) },
      { path: 'law-tracker', loadComponent: () => import('./law-tracker/admin-law-tracker.component').then(m => m.AdminLawTrackerComponent) },
      { path: 'audit-follow-ups', loadComponent: () => import('./audit-follow-ups/audit-follow-ups.component').then(m => m.AuditFollowUpsComponent) },
      { path: 'automation-rules', loadComponent: () => import('../../shared/automation-rules/automation-rules.component').then(m => m.AutomationRulesComponent) },
      { path: 'automation', loadComponent: () => import('../../shared/automation-control/automation-control.component').then(m => m.AutomationControlComponent) },
      { path: 'my-work', loadComponent: () => import('../../shared/my-work/my-work.component').then(m => m.MyWorkComponent) },
      { path: 'registers', loadComponent: () => import('../crm/registers/register-review.component').then(m => m.RegisterReviewComponent) },
      { path: 'dashboard', loadComponent: AdminDashboardComponent },
      { path: 'reports', loadComponent: AdminReportsComponent },
      { path: 'users', loadComponent: UsersComponent },
      { path: 'clients', loadComponent: AdminClientsComponent },
      { path: 'service-packages', loadComponent: AdminServicePackagesComponent },
      { path: 'clients/:id', loadComponent: AdminClientsComponent },
      { path: 'clients/:id/:tab', loadComponent: AdminClientsComponent },
      // Note: :id and :id/:tab are intentional — AdminClientsComponent reads both
      // ActivatedRoute.snapshot.params.id and .params.tab to show detail/tab views.
      { path: 'assignments', loadComponent: AdminAssignmentsComponent },
      { path: 'payroll-assignments', loadComponent: AdminPayrollAssignmentsComponent },
      { path: 'masters', loadComponent: AdminMastersComponent },
      { path: 'approvals', loadComponent: AdminApprovalsComponent },
      { path: 'notifications', loadComponent: AdminHelpdeskCenterPageComponent },
      { path: 'digest', loadComponent: AdminDigestComponent },
      { path: 'whatsapp', loadComponent: AdminWhatsAppComponent },
      { path: 'ai-hub', loadComponent: AiDashboardComponent },
      { path: 'ai-risk', loadComponent: AiRiskComponent },
      { path: 'ai-audit', loadComponent: AiAuditComponent },
      { path: 'ai-payroll', loadComponent: AiPayrollComponent },
      { path: 'ai-config', loadComponent: AiConfigComponent },
      { path: 'sla', loadComponent: SlaTrackerComponent },
      { path: 'heatmap', loadComponent: HeatmapComponent },
      { path: 'risk-trend', loadComponent: RiskTrendComponent },
      { path: 'escalations', loadComponent: EscalationsComponent },
      { path: 'audit-logs', loadComponent: AdminAuditLogsComponent },
      { path: 'governance', loadComponent: AdminGovernanceControlPageComponent },
      { path: 'governance/unassigned', loadComponent: UnassignedClientsComponent },
      { path: 'archive', loadComponent: AdminArchiveComponent },
      { path: 'applicability', loadComponent: ApplicabilityListComponent },
      { path: 'applicability/config', loadComponent: EngineConfigComponent },
      { path: 'branches/:branchId/applicability', loadComponent: BranchApplicabilityComponent },
      { path: 'news', loadComponent: AdminNewsComponent },
      { path: 'news/:newsId', loadComponent: NewsDetailComponent },
      { path: 'helpdesk', loadComponent: AdminHelpdeskComponent },
      { path: 'helpdesk/:id', loadComponent: AdminHelpdeskDetailComponent },
      { path: 'client-contacts', loadComponent: AdminClientContactsComponent },
      { path: 'mail-templates', loadComponent: AdminMailTemplatesComponent },
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
    ],
  },
];
