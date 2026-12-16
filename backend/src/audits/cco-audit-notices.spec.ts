import * as qa from './audit-report-qa';
import {
  tellCcoActionRequested,
  tellCcoReportWaiting,
  tellRequesterActionDecided,
} from './cco-audit-notices';

describe('CCO audit notices', () => {
  const from = { userId: 'crm-1', roleCode: 'CRM' };
  let row: any;
  let notifications: { notifyUser: jest.Mock };
  let manager: any;
  let db: any;

  beforeEach(() => {
    row = {
      audit_code: 'AUD-2099-001',
      client_id: 'client-1',
      branch_id: 'branch-1',
      client_name: 'Test Client',
      cco_id: 'cco-1',
    };
    notifications = { notifyUser: jest.fn(async () => undefined) };
    manager = { query: jest.fn(async () => (row ? [row] : [])) };
    db = { transaction: jest.fn((fn: any) => fn(manager)) };
  });
  afterEach(() => jest.restoreAllMocks());
  const sample = (value: any) =>
    jest.spyOn(qa, 'publicationQa').mockResolvedValue(value);

  it('tells the responsible CCO that a sampled report is blocked', async () => {
    sample({ reason: 'HIGH_RISK', verdict: null, note: null, blocked: true });
    await tellCcoReportWaiting(db, notifications as any, 'report-1', from);
    expect(notifications.notifyUser).toHaveBeenCalledTimes(1);
    const [to, notice, options] = notifications.notifyUser.mock.calls[0];
    expect(to).toBe('cco-1');
    expect(notice).toMatchObject({
      queryType: 'AUDIT',
      clientId: 'client-1',
      branchId: 'branch-1',
      subject: 'Report waiting for your review: AUD-2099-001',
    });
    expect(options).toMatchObject({ fromUserId: 'crm-1', manager });
  });

  it.each([
    ['outside the sample', null],
    ['already cleared', { verdict: 'BENCHMARK', blocked: false }],
  ])('stays silent for a report %s', async (_name, value) => {
    sample(value);
    await tellCcoReportWaiting(db, notifications as any, 'report-1', from);
    expect(notifications.notifyUser).not.toHaveBeenCalled();
  });

  it('stays silent when the CRM has no active CCO', async () => {
    sample({ blocked: true });
    row.cco_id = null;
    await tellCcoReportWaiting(db, notifications as any, 'report-1', from);
    expect(notifications.notifyUser).not.toHaveBeenCalled();
  });

  it('never fails the decision when the notice cannot be sent', async () => {
    sample({ blocked: true });
    notifications.notifyUser.mockRejectedValue(new Error('down'));
    await expect(
      tellCcoReportWaiting(db, notifications as any, 'report-1', from),
    ).resolves.toBeUndefined();
  });

  it('tells the CCO about a request, and leaves out test audits', async () => {
    row = { ...row, action: 'DELETE', reason: 'Wrong unit' };
    await tellCcoActionRequested(db, notifications as any, 'request-1', from);
    const [to, notice] = notifications.notifyUser.mock.calls[0];
    expect(to).toBe('cco-1');
    expect(notice.subject).toBe('Request to delete audit AUD-2099-001');
    expect(notice.message).toContain('Reason: Wrong unit');
    row = null;
    await tellCcoActionRequested(db, notifications as any, 'request-1', from);
    expect(notifications.notifyUser).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['APPROVED', 'Deletion approved for audit AUD-2099-001', false],
    ['REJECTED', 'Deletion rejected for audit AUD-2099-001', true],
  ])(
    'tells the requester a deletion was %s',
    async (status, subject, unchanged) => {
      // The audit row is gone after an approved deletion: only the snapshot is left.
      row = {
        action: 'DELETE',
        status,
        review_note: 'Checked with the client',
        requested_by: 'crm-1',
        client_id: 'client-1',
        audit_snapshot: { audit_code: 'AUD-2099-001', branch_id: 'branch-1' },
      };
      await tellRequesterActionDecided(db, notifications as any, 'request-1', {
        userId: 'cco-1',
        roleCode: 'CCO',
      });
      const [to, notice] = notifications.notifyUser.mock.calls[0];
      expect(to).toBe('crm-1');
      expect(notice.subject).toBe(subject);
      expect(notice.message.includes('The audit is unchanged.')).toBe(
        unchanged,
      );
      expect(notice.message).toContain('Checked with the client');
    },
  );
});
