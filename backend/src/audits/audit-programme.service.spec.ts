import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AuditProgrammeService } from './audit-programme.service';

const user = { userId: 'crm', roleCode: 'CRM' } as any;
const dto = {
  clientId: 'client',
  title: 'November programme',
  periodCode: '2026-11',
  recordScope: 'TEST' as const,
  auditIds: ['factory', 'vendor'],
};
function setup(
  over: {
    assigned?: boolean;
    existing?: boolean;
    rows?: any[];
    parent?: boolean;
  } = {},
) {
  const rows =
    over.rows ||
    dto.auditIds.map((id) => ({
      id,
      client_id: 'client',
      period_code: '2026-11',
      branchId: 'branch',
      notes: 'TEST ONLY schedule workflow',
    }));
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('client_assignments_current'))
      return over.assigned === false ? [] : [{ id: 1 }];
    if (sql.includes('FROM audits WHERE')) return rows;
    if (sql.includes('FROM audit_programme_members'))
      return over.existing ? [{ audit_id: 'factory' }] : [];
    if (sql.includes('FROM audit_programmes'))
      return over.parent === false ? [] : [{ id: 'programme' }];
    return [];
  });
  const db = { query, transaction: jest.fn((fn) => fn({ query })) };
  return { service: new AuditProgrammeService(db as any), query, db };
}
describe('explicit audit programmes', () => {
  it('groups selected component audits without modifying their decisions or evidence', async () => {
    const t = setup();
    const result = await t.service.create(user, dto);
    expect(result.componentCount).toBe(2);
    expect(t.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_programme_members'),
      [dto.auditIds, result.id],
    );
    expect(
      t.query.mock.calls.some(([sql]) =>
        /UPDATE audits|DELETE|audit_observations|audit_reports/.test(sql),
      ),
    ).toBe(false);
  });
  it.each([
    { client_id: 'other' },
    { period_code: '2026-12' },
    { branchId: null },
    { notes: 'Actual audit' },
  ])('rejects mixed or incomplete scope %j', async (mismatch) => {
    const t = setup({
      rows: [
        {
          id: 'factory',
          client_id: 'client',
          period_code: '2026-11',
          branchId: 'branch',
          notes: 'TEST ONLY fixture',
        },
        {
          id: 'vendor',
          client_id: 'client',
          period_code: '2026-11',
          branchId: 'branch',
          notes: 'TEST ONLY fixture',
          ...mismatch,
        },
      ],
    });
    await expect(t.service.create(user, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(t.query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(
      false,
    );
  });
  it('requires the current CRM assignment', async () => {
    const t = setup({ assigned: false });
    await expect(t.service.create(user, dto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
  it('does not reparent an existing member', async () => {
    const t = setup({ existing: true });
    await expect(t.service.create(user, dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
  it('adds components only to a matching existing programme', async () => {
    const t = setup({ parent: false });
    await expect(
      t.service.create(user, { ...dto, scheduleId: 'wrong' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(t.query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(
      false,
    );
  });
  it('only lists the auditor’s assigned components and keeps test scope explicit', async () => {
    const t = setup();
    await t.service.list(
      { userId: 'auditor', roleCode: 'AUDITOR' } as any,
      'TEST',
    );
    expect(t.query).toHaveBeenCalledWith(
      expect.stringContaining('a.assigned_auditor_id=$1'),
      ['auditor'],
    );
    expect(t.query.mock.calls[0][0]).toContain('AND NOT ');
  });
  it('rejects unsupported roles and scopes before querying', async () => {
    const t = setup();
    await expect(
      t.service.list({ roleCode: 'CLIENT' } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(t.service.list(user, 'ALL')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      t.service.create({ roleCode: 'AUDITOR' } as any, dto),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(t.query).not.toHaveBeenCalled();
  });
});
