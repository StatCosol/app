import { AuditReportService } from './audit-report.service';

describe('Audit report closure and holds', () => {
  const auditor = { userId: 'auditor', roleCode: 'AUDITOR' } as any;
  const crm = { userId: 'crm', roleCode: 'CRM' } as any;
  it.each(['approveReportForCrm', 'publishReportForCrm'] as const)(
    'refuses LegitX %s before accessing a report',
    async (method) => {
      const t = setup();
      if (method === 'publishReportForCrm') t.report.status = 'APPROVED';
      await expect(
        t.service[method]({ ...crm, roleCode: 'CLIENT' }, 'audit', 'Test only'),
      ).rejects.toThrow('CRM access only');
      expect(t.query).not.toHaveBeenCalled();
    },
  );

  function setup() {
    const audit = {
      id: 'audit',
      clientId: 'client',
      assignedAuditorId: 'auditor',
      status: 'SUBMITTED',
    };
    const report = {
      id: 'report',
      status: 'SUBMITTED',
      held_at: null as Date | null,
      updated_at: new Date('2077-01-05T10:00:00.123Z'),
      revision: '2077-01-05 10:00:00.123456+00',
      hold_remarks: null as string | null,
      executive_summary: 'A sufficiently detailed audit summary.',
      scope: 'The audited site and period.',
      methodology: 'Review of documents and site inspection.',
      findings: 'Detailed findings for the selected audit.',
      recommendations: 'Recommendations and corrective follow-up actions.',
      selected_observation_ids: [] as string[],
    };
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('information_schema')) return [];
      if (sql.startsWith('SELECT 1 FROM audit_entry_sessions')) return [];
      if (sql.includes('FROM audit_observations')) return [];
      if (sql.startsWith('SELECT id, status, assigned_auditor_id FROM audits'))
        return [{ ...audit, assigned_auditor_id: audit.assignedAuditorId }];
      if (sql.startsWith('WITH ')) return [{ id: report.id }];
      if (sql.startsWith('UPDATE')) return [];
      return [report];
    });
    const assignment = jest.fn().mockResolvedValue(true);
    const service = new AuditReportService(
      { findOne: jest.fn().mockResolvedValue(audit) } as any,
      {} as any,
      { query, transaction: (fn: any) => fn({ query }) } as any,
      { isClientAssignedToCrm: assignment } as any,
    );
    return { service, audit, report, query, assignment };
  }

  it.each(['COMPLETED', 'CLOSED', 'CANCELLED'])(
    'denies author mutations on %s audits',
    async (status) => {
      const t = setup();
      t.audit.status = status;
      await expect(
        t.service.saveReportDraftForAuditor(auditor, 'audit', {}),
      ).rejects.toThrow('completion or closure');
      await expect(
        t.service.finalizeReportForAuditor(auditor, 'audit'),
      ).rejects.toThrow('completed or closed');
      await expect(
        t.service.reopenReportForAuditor(auditor, 'audit'),
      ).rejects.toThrow('completion or closure');
      expect(
        t.query.mock.calls.some(([sql]) => /^(UPDATE|INSERT|WITH )/.test(sql)),
      ).toBe(false);
    },
  );

  it('stores hold metadata and exposes it to both audiences on reload', async () => {
    const t = setup();
    await t.service.holdReportForCrm(crm, 'audit', ' Awaiting evidence ');
    expect(t.query).toHaveBeenCalledWith(
      expect.stringContaining('held_by_user_id = $2'),
      ['report', 'crm', 'Awaiting evidence'],
    );
    t.report.held_at = new Date();
    t.report.hold_remarks = 'Awaiting evidence';
    for (const status of [
      await t.service.getReportStatusForCrm(crm, 'audit'),
      await t.service.getReportStatusForAuditor(auditor, 'audit'),
    ]) {
      expect(status).toMatchObject({
        held: true,
        holdRemarks: 'Awaiting evidence',
        stage: 'FINAL',
      });
    }
  });

  it.each([
    ['CLIENT', 'CLIENT'],
    ['INTERNAL', 'INTERNAL'],
    [null, 'INTERNAL'],
  ])(
    'tells both audiences which version the report is (%s)',
    async (stored, shown) => {
      const t = setup();
      (t.report as any).report_type = stored;
      for (const status of [
        await t.service.getReportStatusForCrm(crm, 'audit'),
        await t.service.getReportStatusForAuditor(auditor, 'audit'),
      ])
        expect(status).toMatchObject({ version: shown });
    },
  );

  it('blocks approval publication and author reopen while held', async () => {
    const t = setup();
    t.report.held_at = new Date();
    await expect(t.service.approveReportForCrm(crm, 'audit')).rejects.toThrow(
      'hold',
    );
    await expect(t.service.publishReportForCrm(crm, 'audit')).rejects.toThrow(
      'hold',
    );
    await expect(
      t.service.reopenReportForAuditor(auditor, 'audit'),
    ).rejects.toThrow('hold');
    expect(t.query.mock.calls.some(([sql]) => sql.startsWith('WITH '))).toBe(
      false,
    );
  });

  it.each([
    'approveReportForCrm',
    'publishReportForCrm',
    'holdReportForCrm',
    'sendBackReportForCrm',
    'reopenReportForAuditor',
  ] as const)('detects concurrent changes in %s', async (method) => {
    const t = setup();
    if (method === 'publishReportForCrm') t.report.status = 'APPROVED';
    t.query.mockImplementation(async (sql) =>
      sql.startsWith('WITH ') || sql.includes('information_schema')
        ? []
        : [t.report],
    );
    await expect(
      t.service[method](
        method === 'reopenReportForAuditor' ? auditor : crm,
        'audit',
        'Reason',
      ),
    ).rejects.toThrow('Report changed');
  });

  describe.each([
    ['approveReportForCrm', 'SUBMITTED'],
    ['publishReportForCrm', 'APPROVED'],
    ['sendBackReportForCrm', 'SUBMITTED'],
  ] as const)('%s decides only on the report that was read', (method, from) => {
    const decide = (t: ReturnType<typeof setup>, seen?: string) => {
      t.report.status = from;
      return t.service[method](crm, 'audit', 'Reviewed', seen);
    };
    const wrote = (t: ReturnType<typeof setup>) =>
      t.query.mock.calls.some(([sql]) => sql.startsWith('WITH '));

    it('refuses a report the auditor changed and submitted again', async () => {
      const t = setup();
      await expect(decide(t, '2077-01-05T09:00:00.000Z')).rejects.toMatchObject(
        {
          status: 409,
          message: expect.stringContaining('Read the new version'),
        },
      );
      expect(wrote(t)).toBe(false);
    });

    it('refuses a value that is not a date', async () => {
      const t = setup();
      await expect(decide(t, 'yesterday-ish')).rejects.toThrow('Reload');
      expect(wrote(t)).toBe(false);
    });

    it.each(['2077-01-05T10:00:00.123Z', undefined])(
      'accepts the version that was read, and older pages that send none (%s)',
      async (seen) => {
        const t = setup();
        // Archiving the published PDF needs more than this fake database.
        await decide(t, seen).catch((error) => {
          if (method !== 'publishReportForCrm') throw error;
        });
        expect(wrote(t)).toBe(true);
      },
    );
  });

  it('clears all hold fields on release and send-back', async () => {
    const t = setup();
    await t.service.releaseReportHoldForCrm(crm, 'audit');
    expect(t.query).toHaveBeenCalledWith(
      expect.stringContaining(
        'held_at = NULL, held_by_user_id = NULL, hold_remarks = NULL',
      ),
      ['audit'],
    );
    await t.service.sendBackReportForCrm(crm, 'audit', 'Evidence incomplete');
    expect(t.query).toHaveBeenCalledWith(
      expect.stringContaining(
        'held_at = NULL, held_by_user_id = NULL, hold_remarks = NULL',
      ),
      ['report', 'audit', 'crm', 'Evidence incomplete', t.report.revision],
    );
  });

  it('denies unassigned CRM hold release without touching report storage', async () => {
    const t = setup();
    t.assignment.mockResolvedValue(false);
    await expect(
      t.service.releaseReportHoldForCrm(crm, 'audit'),
    ).rejects.toThrow('not assigned');
    expect(t.query).not.toHaveBeenCalled();
  });

  it.each(['DRAFT', 'PUBLISHED'])(
    'does not hold a %s report',
    async (status) => {
      const t = setup();
      t.report.status = status;
      await expect(t.service.holdReportForCrm(crm, 'audit')).rejects.toThrow(
        'Only SUBMITTED/APPROVED',
      );
    },
  );
  it.each(['approveReportForCrm', 'publishReportForCrm'] as const)(
    'blocks %s until the audit is submitted',
    async (method) => {
      const t = setup();
      t.audit.status = 'IN_PROGRESS';
      await expect(t.service[method](crm, 'audit')).rejects.toThrow(
        'Submit the final audit',
      );
      expect(t.query).not.toHaveBeenCalled();
    },
  );

  it('blocks finalization of an untouched pending checklist without locking uploads', async () => {
    const t = setup();
    t.report.status = 'DRAFT';
    t.query.mockImplementation(async (sql) => {
      if (sql.includes('information_schema')) return [];
      if (sql.startsWith('SELECT 1 FROM audit_entry_sessions')) return [];
      if (sql.includes('FROM audit_observations')) return [];
      if (sql.startsWith('SELECT id, status, assigned_auditor_id FROM audits'))
        return [
          { ...t.audit, assigned_auditor_id: t.audit.assignedAuditorId },
        ] as any;
      if (sql.includes('FROM audit_checklist_items'))
        return [{ id: 'pending-point' }] as any;
      return [t.report];
    });
    await expect(
      t.service.finalizeReportForAuditor(auditor, 'audit'),
    ).rejects.toThrow('Review all audit evidence');
    expect(t.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(
      false,
    );
    expect(t.report.status).toBe('DRAFT');
  });

  it('asks for the checklist first instead of failing in the database', async () => {
    const t = setup();
    t.report.status = 'DRAFT';
    const original = t.query.getMockImplementation()!;
    t.query.mockImplementation(async (sql) => {
      if (sql.includes('FROM audit_checklist_items')) return [];
      if (sql.includes('FROM audit_entry_sessions')) return [{}] as any;
      return original(sql);
    });
    await expect(
      t.service.finalizeReportForAuditor(auditor, 'audit'),
    ).rejects.toThrow('Submit the audit checklist first');
    expect(
      t.query.mock.calls.some(([sql]) => sql.startsWith('WITH changed')),
    ).toBe(false);
  });

  it('locks the audit then report and rechecks finalization state in one transaction', async () => {
    const t = setup();
    t.report.status = 'DRAFT';
    const original = t.query.getMockImplementation()!;
    t.query.mockImplementation(async (sql) =>
      sql.includes('FROM audit_checklist_items') ? [] : original(sql),
    );
    await t.service.finalizeReportForAuditor(auditor, 'audit');
    const statements = t.query.mock.calls.map(([sql]) => sql);
    const auditLock = statements.findIndex((sql) =>
      sql.includes('FROM audits WHERE id=$1 FOR UPDATE'),
    );
    const reportLock = statements.findIndex((sql) =>
      sql.includes('LIMIT 1 FOR UPDATE'),
    );
    const update = statements.findIndex((sql) =>
      sql.startsWith('WITH changed'),
    );
    expect(auditLock).toBeGreaterThan(-1);
    expect(reportLock).toBeGreaterThan(auditLock);
    expect(update).toBeGreaterThan(reportLock);
  });

  it.each([
    'executive_summary',
    'scope',
    'methodology',
    'findings',
    'recommendations',
  ] as const)(
    'rejects an incomplete %s before submitting the report',
    async (field) => {
      const t = setup();
      t.report.status = 'DRAFT';
      t.report[field] = 'short';
      await expect(
        t.service.finalizeReportForAuditor(auditor, 'audit'),
      ).rejects.toThrow('characters');
      expect(
        t.query.mock.calls.some(([sql]) => sql.startsWith('WITH changed')),
      ).toBe(false);
    },
  );

  it.each([
    { selected: [] as string[] },
    { selected: ['foreign-observation'] },
  ])(
    'rejects missing or foreign observation selection: %j',
    async ({ selected }) => {
      const t = setup();
      t.report.status = 'DRAFT';
      t.report.selected_observation_ids = selected;
      const original = t.query.getMockImplementation()!;
      t.query.mockImplementation(async (sql) =>
        sql.includes('FROM audit_observations')
          ? ([{ id: 'owned-observation' }] as any)
          : original(sql),
      );
      await expect(
        t.service.finalizeReportForAuditor(auditor, 'audit'),
      ).rejects.toThrow(/observation/);
      expect(
        t.query.mock.calls.some(([sql]) => sql.startsWith('WITH changed')),
      ).toBe(false);
    },
  );

  it('accepts complete persisted sections and observations belonging to the audit', async () => {
    const t = setup();
    t.report.status = 'DRAFT';
    t.report.selected_observation_ids = ['owned-observation'];
    const original = t.query.getMockImplementation()!;
    t.query.mockImplementation(async (sql) => {
      if (sql.includes('FROM audit_observations'))
        return [{ id: 'owned-observation' }] as any;
      if (sql.includes('FROM audit_checklist_items')) return [];
      return original(sql);
    });
    await t.service.finalizeReportForAuditor(auditor, 'audit');
    expect(
      t.query.mock.calls.some(([sql]) => sql.startsWith('WITH changed')),
    ).toBe(true);
  });
});
