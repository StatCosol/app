import { AuditReportQaController } from './audit-report-qa.controller';
import * as qa from './audit-report-qa';

describe('CCO report review notices', () => {
  const user: any = { userId: 'cco-1', roleCode: 'CCO' };
  const reportId = '22222222-2222-4222-8222-222222222095';
  let report: any;
  let failFor: string[];
  let sentTo: string[];
  let controller: AuditReportQaController;

  beforeEach(() => {
    report = {
      id: reportId,
      auditId: 'audit-1',
      auditCode: 'AUD-2026-095',
      clientId: 'client-1',
      branchId: null,
      auditorId: 'auditor-1',
      crmId: 'crm-1',
    };
    failFor = [];
    sentTo = [];
    jest.spyOn(qa, 'recordReportQa').mockImplementation(
      async () =>
        ({
          id: 'review-1',
          verdict: 'RECALL_REQUESTED',
          note: 'Recall and correct the citations.',
          scores: { citation: 2, evidence: 2, brief: 2, aiOverride: null },
          report,
        }) as any,
    );
    const notifications = {
      notifyUser: jest.fn(async (to: string) => {
        if (failFor.includes(to)) throw new Error('mail down');
        sentTo.push(to);
      }),
    };
    const scope = { getCcoClientIds: jest.fn(async () => ['client-1']) };
    controller = new (AuditReportQaController as any)(
      { transaction: (fn: any) => fn({}) },
      scope,
      notifications,
    );
    (controller as any).logger = { warn: jest.fn() };
  });
  afterEach(() => jest.restoreAllMocks());

  const review = () => controller.review(user, reportId, {} as any);

  it('reports both people told when both notices go out', async () => {
    expect(await review()).toMatchObject({
      notified: 2,
      notice: { auditor: 'SENT', crm: 'SENT' },
    });
    expect(sentTo).toEqual(['auditor-1', 'crm-1']);
  });

  it('says which notice failed, and still saves the review', async () => {
    failFor = ['crm-1'];
    expect(await review()).toMatchObject({
      id: 'review-1',
      notified: 1,
      notice: { auditor: 'SENT', crm: 'FAILED' },
    });
    failFor = ['auditor-1'];
    expect(await review()).toMatchObject({
      notified: 1,
      notice: { auditor: 'FAILED', crm: 'SENT' },
    });
  });

  it('says when nobody is assigned, and sends one notice to a person holding both roles', async () => {
    report.crmId = null;
    expect(await review()).toMatchObject({
      notified: 1,
      notice: { auditor: 'SENT', crm: 'NONE' },
    });
    sentTo = [];
    report.crmId = 'auditor-1';
    expect(await review()).toMatchObject({
      notified: 1,
      notice: { auditor: 'SENT', crm: 'SENT' },
    });
    expect(sentTo).toEqual(['auditor-1']);
  });
});
