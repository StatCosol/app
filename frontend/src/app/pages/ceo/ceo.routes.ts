import { Routes } from '@angular/router';
import { roleGuard } from '../../core/role.guard';

const CeoLayoutComponent = () =>
  import('./ceo-layout/ceo-layout.component').then((m) => m.CeoLayoutComponent);
const CeoExecutiveDashboardPageComponent = () =>
  import('./ceo-executive-dashboard-page.component').then(
    (m) => m.CeoExecutiveDashboardPageComponent,
  );
const CeoApprovalsComponent = () =>
  import('./ceo-approvals.component').then((m) => m.CeoApprovalsComponent);
const CeoEscalationsComponent = () =>
  import('./ceo-escalations.component').then((m) => m.CeoEscalationsComponent);
const CeoOversightComponent = () =>
  import('./oversight/ceo-cco-oversight.component').then(
    (m) => m.CeoCcoOversightComponent,
  );
const MonthlyReportsPageComponent = () =>
  import('../../shared/monthly-reports/monthly-reports-page.component').then((m) => m.MonthlyReportsPageComponent);
const CeoExecutiveReportsPageComponent = () =>
  import('./ceo-executive-reports-page.component').then(
    (m) => m.CeoExecutiveReportsPageComponent,
  );
const CeoNotificationsComponent = () =>
  import('./ceo-notifications.component').then((m) => m.CeoNotificationsComponent);
const CeoProfileComponent = () =>
  import('./ceo-profile.component').then((m) => m.CeoProfileComponent);
const CeoBranchesComponent = () =>
  import('./branches/ceo-branches.component').then((m) => m.CeoBranchesComponent);
const CeoBranchDetailComponent = () =>
  import('./branches/ceo-branch-detail.component').then((m) => m.CeoBranchDetailComponent);
const NewsDetailComponent = () =>
  import('../../shared/news/news-detail.component').then((m) => m.NewsDetailComponent);
const CeoRegistersComponent = () =>
  import('./registers/ceo-registers.component').then((m) => m.CeoRegistersComponent);

export const CEO_ROUTES: Routes = [
  {
    path: 'ceo',
    loadComponent: CeoLayoutComponent,
    canActivate: [roleGuard(['CEO'])],
    children: [
      { path: 'my-work', loadComponent: () => import('../../shared/my-work/my-work.component').then(m => m.MyWorkComponent) },
      { path: 'dashboard', loadComponent: CeoExecutiveDashboardPageComponent },
      { path: 'approvals', loadComponent: CeoApprovalsComponent },
      { path: 'escalations', loadComponent: CeoEscalationsComponent },
      { path: 'oversight', loadComponent: CeoOversightComponent },
      { path: 'branches', loadComponent: CeoBranchesComponent },
      { path: 'branches/:branchId', loadComponent: CeoBranchDetailComponent },
      { path: 'sales', loadComponent: () => import('./sales/ceo-sales-summary.component').then(m => m.CeoSalesSummaryComponent) },
      { path: 'followups', loadComponent: () => import('./sales/ceo-sales-followups.component').then(m => m.CeoSalesFollowupsComponent) },
      { path: 'receivables', loadComponent: () => import('./receivables/ceo-receivables.component').then(m => m.CeoReceivablesComponent) },
      { path: 'registers', loadComponent: CeoRegistersComponent },
      { path: 'monthly-reports', loadComponent: MonthlyReportsPageComponent, data: { kind: 'CEO' } },
      { path: 'reports', loadComponent: CeoExecutiveReportsPageComponent },
      { path: 'notifications', loadComponent: CeoNotificationsComponent },
      { path: 'news', loadComponent: NewsDetailComponent },
      { path: 'news/:newsId', loadComponent: NewsDetailComponent },
      { path: 'profile', loadComponent: CeoProfileComponent },
      { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
    ],
  },

  // Details pages must also be protected (they are outside the CeoLayout child tree)
  {
    path: 'ceo/approvals/:id',
    canActivate: [roleGuard(['CEO'])],
    loadComponent: () =>
      import('./approvals/approval-details.component').then(
        (m) => m.ApprovalDetailsComponent,
      ),
  },
  {
    path: 'ceo/escalations/:id',
    canActivate: [roleGuard(['CEO'])],
    loadComponent: () =>
      import('./escalations/escalation-details.component').then(
        (m) => m.EscalationDetailsComponent,
      ),
  },
];
