import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { MonthlyReportsService } from './monthly-reports.service';
import { templateNarrative } from './monthly-report.narrative';
import { sampleFacts } from './monthly-report.test-fixtures';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

function row(over: Record<string, unknown> = {}) {
  const facts = sampleFacts({ clientId: A });
  return {
    id: 'r1',
    kind: 'CLIENT',
    clientId: A,
    clientName: 'Client A',
    period: '2026-11',
    status: 'DRAFT',
    facts,
    narrative: templateNarrative(facts),
    narrativeSource: 'TEMPLATE',
    aiRejected: null,
    revision: 1,
    generatedAt: '',
    approvedAt: null,
    sentAt: null,
    sentTo: null,
    sendStatus: null,
    sendError: null,
    ...over,
  };
}

function setup(
  current: Record<string, unknown>,
  extra: Partial<Record<string, any>> = {},
) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('FROM monthly_reports r') && sql.includes('WHERE r.id'))
        return [current];
      if (sql.includes("status='APPROVED'") && sql.startsWith('UPDATE')) {
        if (current.status !== 'DRAFT') return [];
        current.status = 'APPROVED';
        return [{ id: current.id }];
      }
      if (sql.includes('client_communication_policies'))
        return extra.policy ?? [];
      if (sql.includes('client_department_contacts'))
        return extra.contacts ?? [{ email: 'hr@a.test' }];
      return [];
    }),
  };
  const access = {
    assertClientAllowed: jest.fn(async (u: any, clientId: string) => {
      if (!u.assigned.includes(clientId)) throw new ForbiddenException();
    }),
    assertCcoClientAllowed: jest.fn(async () => undefined),
    getScope: jest.fn(async (u: any) => ({
      level: 'clients',
      clientIds: u.assigned,
    })),
    getCcoClientIds: jest.fn(async () => []),
  };
  const ai = {
    isReady: jest.fn(async () => false),
    completeWithTracking: jest.fn(),
  };
  const email = { send: jest.fn(async () => ({ skipped: true })) };
  const svc = new MonthlyReportsService(
    ds as any,
    access as any,
    ai as any,
    email as any,
    null,
  );
  return { svc, ds, calls, email, ai };
}

const crm = (assigned: string[]) =>
  ({ id: 'u-crm', roleCode: 'CRM', assigned }) as any;
const clientUser = (clientId: string, userType = 'MASTER') =>
  ({ id: 'u-c', roleCode: 'CLIENT', clientId, userType }) as any;

describe('MonthlyReportsService scope', () => {
  it('client B never sees client A report, even when approved', async () => {
    const { svc } = setup(row({ status: 'APPROVED' }));
    await expect(svc.get(clientUser(B), 'r1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(svc.get(clientUser(A), 'r1')).resolves.toMatchObject({
      id: 'r1',
    });
  });

  it('client users never see drafts, branch users never see client reports', async () => {
    await expect(
      setup(row()).svc.get(clientUser(A), 'r1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      setup(row({ status: 'SENT' })).svc.get(clientUser(A, 'BRANCH'), 'r1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('client history query is pinned to the caller client id', async () => {
    const { svc, calls } = setup(row());
    await svc.listForClient(clientUser(A));
    const q = calls.find((c) => c.sql.includes('FROM monthly_reports r'))!;
    expect(q.params).toEqual([A]);
    expect(q.sql).toContain("r.status IN ('APPROVED','SENT')");
  });

  it('CRM cannot read or approve an unassigned client report', async () => {
    const { svc } = setup(row());
    await expect(svc.get(crm([B]), 'r1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(svc.approve(crm([B]), 'r1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('CEO report is hidden from CRM and from CEO while draft', async () => {
    const ceoRow = row({ kind: 'CEO', clientId: null });
    await expect(setup(ceoRow).svc.get(crm([A]), 'r1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      setup(ceoRow).svc.get({ id: 'x', roleCode: 'CEO' } as any, 'r1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      setup({ ...ceoRow, status: 'APPROVED' }).svc.get(
        { id: 'x', roleCode: 'CEO' } as any,
        'r1',
      ),
    ).resolves.toBeTruthy();
  });

  it('CRM list is restricted to assigned clients', async () => {
    const { svc, calls } = setup(row());
    await svc.listForStaff(crm([A]), {});
    const q = calls.find((c) => c.sql.includes('FROM monthly_reports r'))!;
    expect(q.sql).toContain("r.kind = 'CLIENT' AND r.client_id = ANY(");
    expect(q.params).toEqual([[A]]);
  });
});

describe('MonthlyReportsService approval before send', () => {
  it('refuses to send a draft and never calls email', async () => {
    const { svc, email } = setup(row());
    await expect(svc.send(crm([A]), 'r1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(email.send).not.toHaveBeenCalled();
  });

  it('sends an approved report with a PDF to compliance contacts', async () => {
    const current = row();
    const { svc, email } = setup(current);
    await svc.approve(crm([A]), 'r1');
    await svc.send(crm([A]), 'r1');
    expect(email.send).toHaveBeenCalledTimes(1);
    const args = email.send.mock.calls[0] as unknown[];
    expect(args[0]).toEqual(['hr@a.test']);
    const extras = args[5] as { attachments: Array<{ content: Buffer }> };
    expect(extras.attachments[0].content.subarray(0, 4).toString()).toBe(
      '%PDF',
    );
  });

  it('respects a client that switched monthly report emails off', async () => {
    const { svc, email } = setup(row({ status: 'APPROVED' }), {
      policy: [{ enabled: false }],
    });
    await expect(svc.send(crm([A]), 'r1')).rejects.toThrow(/switched off/);
    expect(email.send).not.toHaveBeenCalled();
  });

  it('approved reports cannot be edited', async () => {
    const { svc } = setup(row({ status: 'APPROVED' }));
    await expect(
      svc.updateNarrative(crm([A]), 'r1', templateNarrative(sampleFacts())),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('MonthlyReportsService AI off', () => {
  it('writes a template-only narrative when AI is not configured', async () => {
    const { svc, ai } = setup(row());
    const facts = sampleFacts();
    const r = await svc.writeNarrative(facts);
    expect(ai.completeWithTracking).not.toHaveBeenCalled();
    expect(r.source).toBe('TEMPLATE');
    expect(r.narrative).toEqual(templateNarrative(facts));
  });

  it('falls back to the template when AI invents numbers', async () => {
    const { svc, ai } = setup(row());
    ai.isReady.mockResolvedValue(true);
    ai.completeWithTracking.mockResolvedValue({
      content: JSON.stringify({
        whatChanged: 'Score hit 99%.',
        atRisk: 'Expiries are coming.',
        nextSteps: 'File 50 returns.',
      }),
      model: 'm',
    });
    const facts = sampleFacts();
    const r = await svc.writeNarrative(facts);
    const tpl = templateNarrative(facts);
    expect(r.narrative.whatChanged).toBe(tpl.whatChanged);
    expect(r.narrative.atRisk).toBe('Expiries are coming.');
    expect(r.narrative.nextSteps).toBe(tpl.nextSteps);
    expect(r.rejected.map((x) => x.key)).toEqual(['whatChanged', 'nextSteps']);
  });
});
