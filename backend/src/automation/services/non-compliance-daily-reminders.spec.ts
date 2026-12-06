import { NonComplianceEngineService } from './non-compliance-engine.service';

describe('daily audit correction reminders', () => {
  const audit = {
    id: 'audit-1',
    auditCode: 'AUD-1',
    clientId: 'client',
    branchId: 'branch',
    assignedAuditorId: 'auditor',
    createdByUserId: 'crm',
  };
  function build(ncs: Record<string, unknown>[]) {
    const rows = ncs.map((n, i) => ({
      id: `nc-${i}`,
      auditId: 'audit-1',
      documentName: 'PF challan',
      remark: 'Wrong month',
      raisedAt: new Date('2026-12-01'),
      requestedToRole: 'CONTRACTOR',
      requestedToUserId: 'vendor',
      ...n,
    }));
    const notifications = {
      sendNcReminder: jest.fn().mockResolvedValue(true),
      sendNcCorrectionRequest: jest.fn().mockResolvedValue(undefined),
    };
    const service = new NonComplianceEngineService(
      { find: jest.fn().mockResolvedValue(rows) } as any,
      { findOne: jest.fn().mockResolvedValue(audit) } as any,
      {} as any,
      notifications as any,
      {
        query: jest.fn().mockResolvedValue(
          rows.map((r) => ({
            id: r.id,
            client_id: 'client',
            branch_id: 'branch',
          })),
        ),
      } as any,
    );
    return { service, notifications };
  }

  it('does not ask the auditor to upload a correction that is the vendor’s to upload', async () => {
    for (const status of ['NC_RAISED', 'AWAITING_REUPLOAD']) {
      const { service, notifications } = build([{ status }]);
      const out = await service.sendDailyReminders();
      expect(notifications.sendNcReminder).not.toHaveBeenCalled();
      expect(notifications.sendNcCorrectionRequest).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'vendor', role: 'CONTRACTOR' }),
      );
      expect(out).toEqual({
        totalOpenNc: 1,
        remindersSent: 0,
        waitingOnAuditee: 1,
        failures: 0,
      });
    }
  });

  it('tells the auditor when a corrected document is waiting to be verified', async () => {
    for (const status of ['REUPLOADED', 'REVERIFICATION_PENDING']) {
      const { service, notifications } = build([{ status }]);
      const out = await service.sendDailyReminders();
      expect(notifications.sendNcCorrectionRequest).not.toHaveBeenCalled();
      const sent = notifications.sendNcReminder.mock.calls[0][0];
      expect(sent.userId).toBe('auditor');
      expect(sent.subject).toBe('Corrected document to verify — AUD-1');
      expect(sent.message).toMatch(/Please verify it/);
      expect(sent.message).not.toMatch(/Please upload/);
      expect(out.remindersSent).toBe(1);
    }
  });

  it('tells the auditor when nobody is named to upload the correction', async () => {
    const { service, notifications } = build([
      { status: 'NC_RAISED', requestedToUserId: null },
    ]);
    const out = await service.sendDailyReminders();
    expect(notifications.sendNcCorrectionRequest).not.toHaveBeenCalled();
    expect(notifications.sendNcReminder.mock.calls[0][0].subject).toBe(
      'Audit correction with nobody to upload it — AUD-1',
    );
    expect(out).toMatchObject({ remindersSent: 1, waitingOnAuditee: 0 });
  });

  it('counts a failure and carries on with the next correction', async () => {
    const { service, notifications } = build([
      { status: 'REUPLOADED' },
      { status: 'REUPLOADED' },
    ]);
    notifications.sendNcReminder.mockRejectedValueOnce(new Error('down'));
    const out = await service.sendDailyReminders();
    expect(out).toMatchObject({ remindersSent: 1, failures: 1 });
  });
});
