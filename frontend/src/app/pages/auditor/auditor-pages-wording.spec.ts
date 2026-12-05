import { describe, expect, it } from 'vitest';
import { AuditorOverdueNcsComponent } from './analytics/auditor-overdue-ncs.component';
import { AuditorNotificationsComponent } from './notifications/auditor-notifications.component';
import { ContractorPayrollComputationPageComponent } from '../../shared/contractor-payroll/contractor-payroll-computation-page.component';

describe('auditor pages say things in words', () => {
  it('names an overdue non-compliance status and who it is waiting on', () => {
    const page = new AuditorOverdueNcsComponent({} as any, {} as any);
    expect(page.statusLabel('AWAITING_REUPLOAD')).toBe('Waiting for corrected document');
    expect(page.statusLabel('NC_RAISED')).toBe('Raised, correction not yet requested');
    // An unknown code is still shown readable, never raw.
    expect(page.statusLabel('SOME_NEW_STATE')).toBe('Some new state');
    expect(page.waitingOn({ requestedToRole: 'CONTRACTOR' } as any)).toBe('the contractor');
    expect(page.waitingOn({ requestedToRole: null } as any)).toBe('');
  });

  it('links a query to the auditor\'s audits for its client and branch', () => {
    const page = new AuditorNotificationsComponent({} as any);
    expect(page.auditsLink({ id: 't', clientId: null } as any)).toBeNull();
    expect(page.auditsLink({ id: 't', clientId: 'c1', branchId: 'b1' } as any, { clientName: 'Acme', branchName: 'Pune' } as any)).toEqual({
      label: 'Open my audits for Acme, Pune',
      commands: ['/auditor/audits'],
      queryParams: { clientId: 'c1', branchId: 'b1' },
    });
    // No branch on the query: the branch of the list row is not claimed.
    expect(page.auditsLink({ id: 't', clientId: 'c1', branchId: null } as any, { clientName: 'Acme', branchName: 'Pune' } as any)).toEqual({
      label: 'Open my audits for Acme',
      commands: ['/auditor/audits'],
      queryParams: { clientId: 'c1' },
    });
  });

  it('shows the payment check row status in the words of its filter', () => {
    const page = new ContractorPayrollComputationPageComponent({} as any, {} as any, {} as any, {} as any);
    expect(page.matchLabel('NO_QUOTATION')).toBe('No quotation');
    expect(page.matchLabel('MATCHED')).toBe('Matched');
    expect(page.matchLabel('')).toBe('-');
  });
});
