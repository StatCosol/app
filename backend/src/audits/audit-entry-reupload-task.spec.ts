import { REUPLOAD_TASK, syncReuploadTask } from './audit-entry-reupload-task';

describe('Returned checklist documents in My Work', () => {
  const setup = (audit: any, open: number, existing = false) => {
    const query = jest.fn(async (sql: string) => {
      if (sql.startsWith('SELECT id, status')) return audit ? [audit] : [];
      if (sql.startsWith('SELECT count')) return [{ open }];
      if (sql.startsWith('WITH changed')) return existing ? [{ id: 't' }] : [];
      if (sql.startsWith('SELECT u.id')) return [{ id: 'branch-user' }];
      if (sql.startsWith('SELECT COALESCE')) return [{ type: 'BRANCH' }];
      return [];
    });
    const called = (start: string) =>
      (query.mock.calls as any[]).find(([sql]) => sql.startsWith(start));
    return { em: { query } as any, called };
  };
  const audit = {
    id: 'a',
    status: 'IN_PROGRESS',
    notes: null,
    auditCode: 'AUD-1',
    clientId: 'c',
    branchId: 'b',
    contractorId: null,
    uploadsOpen: true,
  };

  it('tells the contractor of a contractor audit', async () => {
    const t = setup({ ...audit, contractorId: 'vendor' }, 2);
    await syncReuploadTask(t.em, 'a');
    const params = t.called('INSERT INTO system_tasks')[1];
    expect(params[0]).toBe(REUPLOAD_TASK);
    expect(params[3]).toContain('2 checklist documents returned');
    expect(params[4]).toBe('vendor');
    expect(params[7]).toBe('CONTRACTOR');
    expect(params[8]).toBe('vendor');
  });
  it('tells the branch otherwise', async () => {
    const t = setup(audit, 1);
    await syncReuploadTask(t.em, 'a');
    const params = t.called('INSERT INTO system_tasks')[1];
    expect(params[4]).toBe('branch-user');
    expect(params[7]).toBe('BRANCH');
  });
  it('keeps one task per audit', async () => {
    const t = setup(audit, 1, true);
    await syncReuploadTask(t.em, 'a');
    expect(t.called('INSERT INTO system_tasks')).toBeUndefined();
  });
  it.each([
    ['nothing is returned any more', audit, 0],
    ['the audit was submitted', { ...audit, status: 'CORRECTION_PENDING' }, 1],
    ['uploads are closed', { ...audit, uploadsOpen: false }, 1],
    ['it is a test audit', { ...audit, notes: 'TEST ONLY' }, 1],
  ])('closes the task when %s', async (_name, row, open) => {
    const t = setup(row, open);
    await syncReuploadTask(t.em, 'a');
    expect(t.called('UPDATE system_tasks')).toBeDefined();
    expect(t.called('INSERT INTO system_tasks')).toBeUndefined();
  });
});
