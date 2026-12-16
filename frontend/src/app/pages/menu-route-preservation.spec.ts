import { Component, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { BranchComplianceDocService } from '../core/branch-compliance-doc.service';
import { ClientBranchesService } from '../core/client-branches.service';
import { ClientPayrollSettingsService } from '../core/client-payroll-settings.service';
import { MenuRegistry, menuRoutes } from '../shared/navigation/menu-registry';
import { AccountsSidebarComponent } from './accounts/accounts-layout/accounts-sidebar.component';
import { AdminSidebarComponent } from './admin/admin-layout/admin-sidebar.component';
import { AuditorSidebarComponent } from './auditor/auditor-layout/auditor-sidebar.component';
import { BranchSidebarComponent } from './branch/branch-layout/branch-sidebar.component';
import { CcoSidebarComponent } from './cco/cco-layout/cco-sidebar.component';
import { CeoSidebarComponent } from './ceo/ceo-layout/ceo-sidebar.component';
import { ClientSidebarComponent } from './client/client-layout/client-sidebar.component';
import { ContractorSidebarComponent } from './contractor/contractor-layout/contractor-sidebar.component';
import { CrmSidebarComponent } from './crm/crm-layout/crm-sidebar.component';
import { PayrollSidebarComponent } from './payroll/payroll-layout/payroll-sidebar.component';

@Component({ standalone: true, template: '' })
class Destination {}

/**
 * Every supported sidebar destination, including intentional feature additions.
 * Regrouping may move items between groups but must never drop a route: each
 * set below has to stay identical. Payroll includes its client-workspace menu.
 */
const BEFORE: Record<string, string[]> = {
  accounts: [
    '/accounts/clients',
    '/accounts/dashboard',
    '/accounts/email-logs',
    '/accounts/invoices',
    '/accounts/invoices/new',
    '/accounts/payments',
    '/accounts/pending-payments',
    '/accounts/recurring',
    '/accounts/reports',
    '/accounts/settings',
  ],
  admin: [
    '/admin/ai-audit',
    '/admin/ai-config',
    '/admin/ai-hub',
    '/admin/ai-payroll',
    '/admin/ai-risk',
    '/admin/applicability',
    '/admin/applicability/config',
    '/admin/approvals',
    '/admin/archive',
    '/admin/assignments',
    '/admin/audit-logs',
    '/admin/automation',
    '/admin/automation-rules',
    '/admin/client-contacts',
    '/admin/clients',
    '/admin/dashboard',
    '/admin/digest',
    '/admin/escalations',
    '/admin/governance',
    '/admin/governance/unassigned',
    '/admin/heatmap',
    '/admin/helpdesk',
    '/admin/law-tracker',
    '/admin/mail-templates',
    '/admin/masters',
    '/admin/minimum-wages',
    '/admin/my-work',
    '/admin/news',
    '/admin/notifications',
    '/admin/payroll-assignments',
    '/admin/registers',
    '/admin/reports',
    '/admin/risk-trend',
    '/admin/service-packages',
    '/admin/sla',
    '/admin/users',
    '/admin/whatsapp',
  ],
  // One entry per job (2026-12-09). Four pages left the auditor menu on purpose and
  // are reached from the page they belong to: /auditor/my-work (same list as the
  // dashboard), /auditor/conduct-audit (link under My Audits), /auditor/entry (opened
  // from an audit) and /auditor/analytics/overdue-ncs (button on Corrections).
  auditor: [
    '/auditor/ai-audit',
    '/auditor/analytics/repeat-ncs',
    '/auditor/audits',
    '/auditor/contractor-payroll',
    '/auditor/dashboard',
    '/auditor/notifications',
    '/auditor/observations',
    '/auditor/reports',
  ],
  branch: [
    '/branch/appraisal-cycles',
    '/branch/appraisal-dashboard',
    '/branch/appraisals',
    '/branch/attendance',
    '/branch/attendance/contractor',
    '/branch/attendance/daily',
    '/branch/attendance/mark',
    '/branch/audit-documents',
    '/branch/audits',
    '/branch/audits/observations',
    '/branch/branch-ctc',
    '/branch/calendar',
    '/branch/compliance-docs',
    '/branch/compliance-items',
    '/branch/compliance/monthly',
    '/branch/compliance/status',
    '/branch/contractor-payroll',
    '/branch/contractors',
    '/branch/dashboard',
    '/branch/documents',
    '/branch/employees',
    '/branch/face-failures',
    '/branch/facedesk-enrollment',
    '/branch/helpdesk',
    '/branch/interns',
    '/branch/invoice-verification',
    '/branch/monthly-close',
    '/branch/my-work',
    '/branch/notices',
    '/branch/notifications',
    '/branch/payroll',
    '/branch/registers',
    '/branch/registrations',
    '/branch/reports',
    '/branch/returns-filings',
    '/branch/safety',
    '/branch/unit-documents',
    '/branch/uploads',
  ],
  cco: [
    '/cco/approvals',
    '/cco/audit-action-approvals',
    '/cco/controls',
    '/cco/crm-performance',
    '/cco/crms-under-me',
    '/cco/dashboard',
    '/cco/escalations',
    '/cco/monthly-reports',
    '/cco/my-work',
    '/cco/notifications',
    '/cco/oversight',
    '/cco/payroll-approvals',
    '/cco/profile',
    '/cco/registers',
    '/cco/report-quality',
    '/cco/risk-heatmap',
    '/cco/service-package-approvals',
  ],
  ceo: [
    '/ceo/approvals',
    '/ceo/branches',
    '/ceo/dashboard',
    '/ceo/escalations',
    '/ceo/followups',
    '/ceo/monthly-reports',
    '/ceo/my-work',
    '/ceo/notifications',
    '/ceo/oversight',
    '/ceo/profile',
    '/ceo/receivables',
    '/ceo/registers',
    '/ceo/reports',
    '/ceo/sales',
  ],
  client: [
    '/client/appraisal-cycles',
    '/client/appraisal-dashboard',
    '/client/appraisal-reports',
    '/client/appraisal-templates',
    '/client/appraisals',
    '/client/approvals',
    '/client/attendance',
    '/client/attendance/daily',
    '/client/audit-documents',
    '/client/audit-summaries',
    '/client/audits',
    '/client/automation-rules',
    '/client/biometric',
    '/client/branch-compliance',
    '/client/branches',
    '/client/calendar',
    '/client/compliance/library',
    '/client/compliance/mcd',
    '/client/compliance/registrations',
    '/client/compliance/returns',
    '/client/compliance/status',
    '/client/contractor-payroll',
    '/client/contractors',
    '/client/ctc-summary',
    '/client/dashboard',
    '/client/employees',
    '/client/escalations',
    '/client/face-failures',
    '/client/facedesk',
    '/client/heatmap',
    '/client/holidays',
    '/client/interns',
    '/client/invoice-verification',
    '/client/master-data',
    '/client/monthly-close',
    '/client/monthly-reports',
    '/client/my-work',
    '/client/notices',
    '/client/payroll',
    '/client/profile',
    '/client/queries',
    '/client/registers',
    '/client/reminders',
    '/client/renewals',
    '/client/renewals-status',
    '/client/risk-trend',
    '/client/safety',
    '/client/settings/access',
    '/client/sla',
    '/client/unit-documents',
  ],
  contractor: [
    '/contractor/audit-documents',
    '/contractor/clra',
    '/contractor/daily-punches',
    '/contractor/dashboard',
    '/contractor/employees',
    '/contractor/invoice-verification',
    '/contractor/my-work',
    '/contractor/notifications',
    '/contractor/payroll-computation',
    '/contractor/profile',
    '/contractor/support',
    '/contractor/tasks',
  ],
  crm: [
    '/crm/amendments',
    '/crm/audit-analytics/repeat-ncs',
    '/crm/audit-monitoring',
    '/crm/audits',
    '/crm/automation-rules',
    '/crm/branch-docs-review',
    '/crm/calendar',
    '/crm/clients',
    '/crm/compliance-tracker',
    '/crm/compliance/tasks',
    '/crm/contractor-computation',
    '/crm/dashboard',
    '/crm/escalations',
    '/crm/expiry-tasks',
    '/crm/heatmap',
    '/crm/helpdesk',
    '/crm/invoice-verification',
    '/crm/minimum-wages',
    '/crm/monthly-close',
    '/crm/monthly-reports',
    '/crm/my-work',
    '/crm/notices',
    '/crm/profile',
    '/crm/quotation-comparison',
    '/crm/registers',
    '/crm/registrations',
    '/crm/renewals',
    '/crm/reports',
    '/crm/returns',
    '/crm/risk-trend',
    '/crm/sla',
  ],
  payroll: [
    '/payroll/clients',
    '/payroll/clients/test-client/config',
    '/payroll/clients/test-client/employees',
    '/payroll/clients/test-client/full-and-final',
    '/payroll/clients/test-client/overview',
    '/payroll/clients/test-client/pf-esi',
    '/payroll/clients/test-client/queries',
    '/payroll/clients/test-client/registers',
    '/payroll/clients/test-client/rule-sets',
    '/payroll/clients/test-client/runs',
    '/payroll/clients/test-client/setup',
    '/payroll/clients/test-client/structures',
    '/payroll/dashboard',
    '/payroll/gratuity-calculator',
    '/payroll/my-work',
    '/payroll/profile',
    '/payroll/reports',
    '/payroll/tds-calculator',
  ],
};

const SIDEBARS: [string, Type<any>][] = [
  ['accounts', AccountsSidebarComponent], ['admin', AdminSidebarComponent], ['auditor', AuditorSidebarComponent],
  ['branch', BranchSidebarComponent], ['cco', CcoSidebarComponent], ['ceo', CeoSidebarComponent],
  ['client', ClientSidebarComponent], ['contractor', ContractorSidebarComponent], ['crm', CrmSidebarComponent],
  ['payroll', PayrollSidebarComponent],
];

function routesOf(sidebar: any): string[] {
  const groups = sidebar.navGroups ?? sidebar.navItems ?? [];
  return menuRoutes(groups, sidebar.collapsedLinks ?? []).filter(Boolean);
}

describe('Menu regrouping keeps every destination', () => {
  beforeEach(() => { try { localStorage.clear(); } catch { /* ignore */ } });
  afterEach(() => TestBed.resetTestingModule());

  it.each(SIDEBARS)('%s: the set of menu routes is unchanged', async (role, component) => {
    await TestBed.configureTestingModule({ imports: [component], providers: [
      provideRouter([{ path: '**', component: Destination }]),
      { provide: AuthService, useValue: { getServicePackage: () => null, isMasterUser: () => false, isBranchUser: () => false, hasModule: () => true, hasAnyModule: () => true, getBranchIds: () => [] } },
      { provide: BranchComplianceDocService, useValue: {} },
      { provide: ClientBranchesService, useValue: {} },
      { provide: ClientPayrollSettingsService, useValue: { get: () => of({ allowBranchPayrollAccess: true }) } },
    ] }).compileComponents();
    const fixture = TestBed.createComponent(component);
    fixture.detectChanges();
    const routes = new Set(routesOf(fixture.componentInstance));
    if (role === 'payroll') {
      await TestBed.inject(Router).navigateByUrl('/payroll/clients/test-client/overview');
      fixture.detectChanges();
      routesOf(fixture.componentInstance).forEach(r => routes.add(r));
    }
    expect([...routes].sort()).toEqual(BEFORE[role]);
    const groups = (fixture.componentInstance as any).navGroups ?? (fixture.componentInstance as any).navItems.filter((i: any) => i.children);
    expect(groups.length).toBeLessThanOrEqual(8);
    // The command palette receives the same menu.
    const published = TestBed.inject(MenuRegistry).entries().map(e => e.route);
    expect(published.length).toBeGreaterThan(0);
    for (const r of published) expect(BEFORE[role]).toContain(r);
    fixture.destroy();
  });
});
