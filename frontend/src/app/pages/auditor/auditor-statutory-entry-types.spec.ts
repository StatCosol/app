import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { AuditorStatutoryEntryComponent, entryTypeOf } from './auditor-statutory-entry.component';
import { CrmAuditManagementPageComponent } from '../crm/audits/crm-audit-management-page.component';

const proto = AuditorStatutoryEntryComponent.prototype as any;
const get = (c: any, name: string) => Object.getOwnPropertyDescriptor(proto, name)!.get!.call(c);

const audit = (id: string, auditType: string, extra: Record<string, unknown> = {}) => ({
  id,
  clientId: 'client',
  clientName: 'Client',
  branchId: 'branch',
  branchName: 'Unit 1',
  contractorId: null,
  contractorName: null,
  auditType,
  auditCode: id.toUpperCase(),
  periodCode: '2026-11',
  status: 'ASSIGNED',
  auditorName: 'Auditor',
  ...extra,
});

describe('Statutory audit entry by audit type', () => {
  const assignments = [
    audit('f1', 'FACTORY'),
    audit('s1', 'SHOPS_ESTABLISHMENT'),
    audit('w1', 'WAREHOUSE'),
    audit('c1', 'CONTRACTOR', { contractorId: 'vendor', contractorName: 'Three Services' }),
    audit('c2', 'FACTORY', { contractorId: 'vendor-2', contractorName: 'Other Vendor' }),
    audit('p1', 'PAYROLL'),
  ];
  const context = (unitType: string) => {
    const c: any = { assignments, scheduleId: 'UNASSIGNED', clientId: 'client', unitType, branchId: 'branch', label: (v: string) => v };
    Object.defineProperty(c, 'scheduleAssignments', { get: () => get(c, 'scheduleAssignments') });
    Object.defineProperty(c, 'typeAssignments', { get: () => get(c, 'typeAssignments') });
    return c;
  };

  it('treats any audit of a contractor as a Contractor audit', () => {
    expect(entryTypeOf(assignments[0])).toBe('FACTORY');
    expect(entryTypeOf(assignments[3])).toBe('CONTRACTOR');
    expect(entryTypeOf(assignments[4])).toBe('CONTRACTOR');
  });

  it('lists the audits of the chosen type only', () => {
    const ids = (type: string) => get(context(type), 'audits').map((a: any) => a.id);
    expect(ids('FACTORY')).toEqual(['f1']);
    expect(ids('SHOPS_ESTABLISHMENT')).toEqual(['s1']);
    expect(ids('WAREHOUSE')).toEqual(['w1']);
    expect(ids('CONTRACTOR')).toEqual(['c1', 'c2']);
  });

  it('names the other types the company has audits for', () => {
    expect(get(context('WAREHOUSE'), 'otherClientAuditTypes')).toEqual(
      ['CONTRACTOR', 'FACTORY', 'PAYROLL', 'SHOPS_ESTABLISHMENT'],
    );
  });

  it('tells contractor audits apart by the contractor name', () => {
    expect(proto.auditOption(assignments[3])).toBe('C1 · 2026-11 · Three Services');
    expect(proto.auditOption(assignments[0])).toBe('F1 · 2026-11');
  });

  it('lists the categories written for the audit type first and keeps every other one', () => {
    const categories = [
      { name: 'PESO 2018', count: 82, unitTypes: ['FACTORY'] },
      { name: 'Shops & Establishments', count: 44, unitTypes: ['SHOPS_ESTABLISHMENT', 'WAREHOUSE'] },
      { name: 'Warehouse', count: 32, unitTypes: ['WAREHOUSE'] },
      { name: 'Labour Laws', count: 43, unitTypes: ['SHOPS_ESTABLISHMENT', 'WAREHOUSE'] },
      { name: 'Contractor', count: 53, unitTypes: ['CONTRACTOR'] },
      { name: 'Older list', count: 1 },
    ];
    const names = (unitType: string) => {
      const c: any = { categories, unitType, suitsType: proto.suitsType };
      return get(c, 'scopeCategories').map((x: any) => x.name);
    };
    expect(names('WAREHOUSE')).toEqual(
      ['Shops & Establishments', 'Warehouse', 'Labour Laws', 'PESO 2018', 'Contractor', 'Older list'],
    );
    expect(names('CONTRACTOR')[0]).toBe('Contractor');
    expect(names('FACTORY')[0]).toBe('PESO 2018');
    expect(names('SHOPS_ESTABLISHMENT')).toHaveLength(categories.length);
  });

  it('opens with the checklist type of the audit named in the link', () => {
    expect(entryTypeOf({ auditType: 'SHOPS_ESTABLISHMENT', contractorId: null })).toBe('SHOPS_ESTABLISHMENT');
  });
});

describe('CRM link to statutory points', () => {
  const has = CrmAuditManagementPageComponent.prototype.hasStatutoryPoints;
  it('is offered for every audit recorded point by point', () => {
    for (const auditType of ['FACTORY', 'SHOPS_ESTABLISHMENT', 'WAREHOUSE', 'CONTRACTOR'])
      expect(has({ auditType })).toBe(true);
    expect(has({ auditType: 'PAYROLL', contractorUserId: 'vendor' })).toBe(true);
    expect(has({ auditType: 'PAYROLL' })).toBe(false);
    expect(has({ auditType: 'HR', contractorUserId: null })).toBe(false);
  });
});
