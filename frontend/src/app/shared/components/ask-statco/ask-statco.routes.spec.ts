import { describe, expect, it } from 'vitest';
import { citationRoute, portalOf, starterQuestions } from './ask-statco.routes';

describe('Ask StatCo routing helpers', () => {
  it('detects portals and ignores public pages', () => {
    expect(portalOf('/pf-team/dashboard?x=1')).toBe('pf-team');
    expect(portalOf('/login')).toBeNull();
    expect(portalOf('/')).toBeNull();
  });
  it('maps cited records to routes that exist in that portal', () => {
    const nc = { ref: 'R1', kind: 'NC' as const, id: 'n1', auditId: 'a1', label: 'x' };
    expect(citationRoute('branch', nc).path).toEqual(['/', 'branch', 'audits', 'a1', 'non-compliances']);
    expect(citationRoute('client', nc).path).toEqual(['/', 'client', 'audits']);
    expect(citationRoute('ess', { ref: 'R2', kind: 'PAYSLIP', id: 'p', label: 'x' }).path).toEqual(['/', 'ess', 'payslips']);
    expect(citationRoute('payroll', { ref: 'R3', kind: 'PAYROLL_RUN', id: 'r', label: 'x' }).path).toEqual(['/', 'payroll', 'runs']);
    expect(citationRoute('sales', { ref: 'R4', kind: 'TASK', id: 't', label: 'x' }).path).toEqual(['/', 'sales', 'dashboard']);
  });
});

describe('Ask StatCo starter questions', () => {
  it('offers role-specific starters and a generic fallback', () => {
    expect(starterQuestions('ess')[0]).toMatch(/leave/i);
    expect(starterQuestions('sales')).toEqual(['What can you help me with?']);
    expect(starterQuestions(null)).toEqual(['What can you help me with?']);
  });

  it('opens the new approval and filing records where each portal keeps them', () => {
    const go = (portal: any, kind: any) => citationRoute(portal, { ref: 'R1', kind, id: 'x', label: 'x' }).path.join('/');
    expect(go('client', 'LEAVE_REQUEST')).toBe('//client/approvals');
    expect(go('client', 'NOMINATION')).toBe('//client/approvals');
    expect(go('branch', 'CONTRACTOR_ATTENDANCE')).toBe('//branch/attendance/contractor');
    expect(go('client', 'CONTRACTOR_ATTENDANCE')).toBe('//client/contractor-payroll');
    expect(go('contractor', 'CONTRACTOR_ATTENDANCE')).toBe('//contractor/payroll-computation');
    expect(go('crm', 'NOTICE')).toBe('//crm/notices');
    expect(go('crm', 'RETURN')).toBe('//crm/returns');
    expect(go('client', 'RETURN')).toBe('//client/compliance/returns');
    expect(go('client', 'TICKET')).toBe('//client/queries');
    expect(go('admin', 'TICKET')).toBe('//admin/helpdesk');
    // No screen for it in this portal: fall back to the dashboard, never a dead link.
    expect(go('ceo', 'NOTICE')).toBe('//ceo/dashboard');
    expect(go('branch', 'LEAVE_REQUEST')).toBe('//branch/dashboard');
  });
});
