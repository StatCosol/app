import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  qaNotice,
  recordReportQa,
  reportQaDetail,
  reportQaQueue,
} from './audit-report-qa';

describe('CCO report quality review', () => {
  const cco = { userId: 'cco-1', roleCode: 'CCO' };
  const input = {
    citationAccuracy: 4,
    evidenceClarity: 3,
    briefProfessionalism: 5,
    verdict: 'COACHING_NOTE' as const,
    note: 'Cite the rule number on every finding.',
  };
  let report: any;
  let inserted: any[];
  let db: { query: jest.Mock };
  beforeEach(() => {
    report = {
      id: 'report-1',
      audit_id: 'audit-1',
      status: 'PUBLISHED',
      version_no: 2,
      client_id: 'client-1',
      branch_id: 'branch-1',
      audit_code: 'AUD-2026-095',
      assigned_auditor_id: 'auditor-1',
      assigned_crm_id: 'crm-1',
    };
    inserted = [{ id: 'review-1' }];
    db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM audit_reports r') && sql.includes('WHERE r.id'))
          return report ? [report] : [];
        if (sql.trim().startsWith('WITH published'))
          return [{ reportId: 'report-1', sampleReason: 'HIGH_RISK' }];
        if (sql.trim().startsWith('INSERT INTO audit_report_qa_reviews'))
          return inserted;
        return [];
      }),
    };
  });

  it('reads nothing for a CCO with no clients', async () => {
    expect(await reportQaQueue(db, [])).toEqual([]);
    expect(db.query).not.toHaveBeenCalled();
  });
  it('stores the scorecard against the report revision, with why it was sampled', async () => {
    const result = await recordReportQa(db, cco, 'report-1', input, [
      'client-1',
    ]);
    const [, params] = db.query.mock.calls.find(([sql]) =>
      sql.trim().startsWith('INSERT INTO audit_report_qa_reviews'),
    );
    expect(params).toEqual([
      'report-1',
      'audit-1',
      'client-1',
      2,
      4,
      3,
      5,
      null,
      'COACHING_NOTE',
      'Cite the rule number on every finding.',
      'HIGH_RISK',
      'cco-1',
    ]);
    expect(result.report).toMatchObject({
      auditorId: 'auditor-1',
      crmId: 'crm-1',
    });
  });
  it('refuses a report outside the CCO scope, an unpublished one, and a second review', async () => {
    await expect(
      recordReportQa(db, cco, 'report-1', input, ['other-client']),
    ).rejects.toBeInstanceOf(ForbiddenException);
    report.status = 'SUBMITTED';
    await expect(
      recordReportQa(db, cco, 'report-1', input, ['client-1']),
    ).rejects.toThrow('Release the hold');
    report.status = 'PUBLISHED';
    inserted = [];
    await expect(
      recordReportQa(db, cco, 'report-1', input, ['client-1']),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      recordReportQa(
        db,
        { userId: 'crm-1', roleCode: 'CRM' },
        'report-1',
        input,
        ['client-1'],
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('binds a pre-release correction to the approved revision', async () => {
    report.status = 'APPROVED';
    const save = (versionNo: number) =>
      recordReportQa(
        db,
        cco,
        report.id,
        {
          ...input,
          versionNo,
          expectedStatus: 'APPROVED',
          verdict: 'RECALL_REQUESTED',
        },
        ['client-1'],
      );
    await expect(save(1)).rejects.toThrow('Report changed');
    expect(qaNotice(await save(2)).message).toContain('Publication blocked');
    report.held_at = 'held';
    await expect(save(2)).rejects.toThrow('Release the hold');
  });
  it('needs every rating, and a reason for anything but a benchmark', async () => {
    const attempt = (change: any) =>
      recordReportQa(db, cco, 'report-1', { ...input, ...change }, [
        'client-1',
      ]);
    await expect(attempt({ citationAccuracy: 0 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(attempt({ evidenceClarity: 6 })).rejects.toThrow(
      'evidence clarity',
    );
    await expect(attempt({ aiOverrideAccuracy: 2.5 })).rejects.toThrow(
      'AI override',
    );
    await expect(attempt({ verdict: 'FINE' })).rejects.toThrow('verdict');
    await expect(
      attempt({ verdict: 'RECALL_REQUESTED', note: 'bad' }),
    ).rejects.toThrow('Explain');
    await expect(
      attempt({ verdict: 'BENCHMARK', note: '' }),
    ).resolves.toMatchObject({ verdict: 'BENCHMARK' });
  });
  it('tells the auditor and CRM what was decided, in plain words', async () => {
    const result = await recordReportQa(
      db,
      cco,
      'report-1',
      { ...input, verdict: 'RECALL_REQUESTED', aiOverrideAccuracy: 2 },
      ['client-1'],
    );
    const notice = qaNotice(result);
    expect(notice.subject).toBe(
      'Recall requested for the report for audit AUD-2026-095',
    );
    // The step it names is one the auditor really has.
    expect(notice.message).toContain('Start correction revision');
    expect(notice.message).toContain('AI overrides 2');
    expect(notice.message).toContain('Cite the rule number');
  });
  it('shows the CCO only the observations the published report printed', async () => {
    const detail = (selected: unknown) => {
      db.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM audit_reports r')
          ? [
              {
                reportId: 'report-1',
                auditId: 'audit-1',
                clientId: 'client-1',
                status: 'PUBLISHED',
                selectedObservationIds: selected,
              },
            ]
          : [],
      );
      return reportQaDetail(db, 'report-1', ['client-1']);
    };
    const result: any = await detail(['obs-2']);
    const [sql, params] = db.query.mock.calls.find(([q]: [string]) =>
      q.includes('FROM audit_observations'),
    );
    expect(sql).toContain(
      "$2::uuid[] = '{}'::uuid[] OR o.id = ANY($2::uuid[])",
    );
    expect(params).toEqual(['audit-1', ['obs-2']]);
    expect(result).not.toHaveProperty('selectedObservationIds');

    // Nothing picked means the report printed them all.
    db.query.mockClear();
    await detail(null);
    expect(
      db.query.mock.calls.find(([q]: [string]) =>
        q.includes('FROM audit_observations'),
      )[1],
    ).toEqual(['audit-1', []]);
    await expect(reportQaDetail(db, 'report-1', ['other'])).rejects.toThrow(
      ForbiddenException,
    );
  });
});
