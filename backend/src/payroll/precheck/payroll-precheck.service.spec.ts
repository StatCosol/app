import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { validate } from 'class-validator';
import { BulkAcknowledgePrecheckDto } from './precheck.dto';
import { PayrollPrecheckService } from './payroll-precheck.service';
import { PayrollPrecheckController } from './payroll-precheck.controller';
import { PayrollApprovalService } from '../payroll-approval.service';
import { runPrecheckRules } from './precheck-rules';
import {
  DEFAULT_PRECHECK_SETTINGS,
  PrecheckReport,
  PrecheckRow,
} from './precheck.types';

const RUN = '11111111-1111-4111-8111-111111111111';
const CLIENT = '22222222-2222-4222-8222-222222222222';

const report = (
  over: Partial<PrecheckReport['summary']> = {},
): PrecheckReport => ({
  runKind: 'EMPLOYEE_RUN',
  runId: RUN,
  clientId: CLIENT,
  checkedAt: new Date().toISOString(),
  trigger: 'PRE_APPROVE',
  aiStatus: 'OFF',
  aiMessage: null,
  summary: {
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
    total: 0,
    acknowledgedHigh: 0,
    blockingHigh: 0,
    employeesChecked: 2,
    ...over,
  },
  releasable: !over.blockingHigh,
  settings: { ...DEFAULT_PRECHECK_SETTINGS },
  findings: over.blockingHigh
    ? [
        {
          id: 'f1',
          ruleCode: 'MIN_WAGE_SHORTFALL',
          severity: 'HIGH',
          source: 'RULE',
          employeeCode: 'E001',
          employeeName: 'Ravi',
          message: 'short',
          details: {},
          fingerprint: 'MIN_WAGE_SHORTFALL|E001|',
          signature: '16500.00|18066.00',
          acknowledged: false,
          acknowledgedBy: null,
          acknowledgedByName: null,
          acknowledgedAt: null,
          ackReason: null,
        },
      ]
    : [],
});

const user = {
  id: 'u-cco',
  userId: 'u-cco',
  roleCode: 'CCO',
  email: 'cco@example.test',
} as any;

function makeService(
  over: { ds?: any; audit?: any; aiCore?: any; anomalies?: any } = {},
) {
  const audit = over.audit ?? { log: jest.fn() };
  const ds =
    over.ds ??
    ({
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn(async (fn: any) =>
        fn({ query: jest.fn().mockResolvedValue([]) }),
      ),
    } as any);
  const svc = new PayrollPrecheckService(
    ds,
    audit,
    over.aiCore,
    over.anomalies,
  );
  return { svc, ds, audit };
}

describe('PayrollPrecheckService — release gate', () => {
  it.each([
    ['PF', 'ESI', 'PF_WAGE', 'ESI_WAGE', 1800],
    ['PF', 'ESI', 'PF_WAGE', 'ESI_WAGE', 0],
    ['PF_EMP', 'ESI_EMP', 'PF_WAGES', 'ESI_WAGES', 1800],
    ['PF_EMP', 'ESI_EMP', 'PF_WAGES', 'ESI_WAGES', 0],
  ])(
    'reads calculated %s/%s and %s/%s including explicit zero (%s)',
    async (pfCode, esiCode, pfWageCode, esiWageCode, pf) => {
      const ds = {
        query: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: RUN,
              client_id: CLIENT,
              period_year: 2026,
              period_month: 11,
              payroll_category: 'REGULAR',
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 'member',
              employee_code: 'SYNTHETIC',
              total_days: 30,
              lop_days: 0,
              pf_employee: 999,
              esi_employee: 999,
              pf_registered: true,
              esi_registered: true,
              esi_ceiling_excluded_on: '2026-10-01',
            },
          ])
          .mockResolvedValueOnce([
            { run_employee_id: 'member', component_code: pfCode, amount: pf },
            {
              run_employee_id: 'member',
              component_code: esiCode,
              amount: pf === 0 ? 0 : 113,
            },
            {
              run_employee_id: 'member',
              component_code: pfWageCode,
              amount: 15000,
            },
            {
              run_employee_id: 'member',
              component_code: esiWageCode,
              amount: 15000,
            },
            // Old aliases must neither override nor double-count engine outputs.
            ...(pfCode === 'PF_EMP'
              ? [
                  {
                    run_employee_id: 'member',
                    component_code: 'PF',
                    amount: 999,
                  },
                  {
                    run_employee_id: 'member',
                    component_code: 'ESI',
                    amount: 999,
                  },
                ]
              : []),
          ])
          .mockResolvedValueOnce([]),
      };
      const { svc } = makeService({ ds });
      jest
        .spyOn(svc as any, 'getSettings')
        .mockResolvedValue(DEFAULT_PRECHECK_SETTINGS);
      jest
        .spyOn(svc as any, 'clientScheduledEmployment')
        .mockResolvedValue(null);
      jest.spyOn(svc as any, 'lookupMinWage').mockResolvedValue(null);
      const loaded = await (svc as any).loadEmployeeRun(RUN);
      expect(ds.query.mock.calls[1][0]).toContain('e.client_id = re.client_id');
      expect(ds.query.mock.calls[1][0]).toContain(
        're.employee_id IS NULL AND e.employee_code = re.employee_code',
      );
      expect(ds.query.mock.calls[1][0]).toContain(
        'esd.client_id = re.client_id',
      );
      expect(loaded.rows[0].esi.ceilingExcludedOn).toBe('2026-10-01');
      expect(loaded.rows[0].pf.employee).toBe(pf);
      expect(loaded.rows[0].esi.employee).toBe(pf === 0 ? 0 : 113);
      expect(loaded.rows[0].pf.wage).toBe(15000);
      expect(loaded.rows[0].esi.wage).toBe(15000);
      expect(ds.query.mock.calls[2][1][1]).toEqual(
        expect.arrayContaining([pfCode, esiCode, pfWageCode, esiWageCode]),
      );
      const codes = runPrecheckRules(loaded.rows, loaded.ctx).map(
        (f) => f.ruleCode,
      );
      for (const code of ['PF_NOT_DEDUCTED', 'ESI_NOT_DEDUCTED']) {
        if (pf === 0) expect(codes).toContain(code);
        else expect(codes).not.toContain(code);
      }
    },
  );
  it('blocks while a HIGH finding is unacknowledged', async () => {
    const { svc } = makeService();
    jest
      .spyOn(svc, 'check')
      .mockResolvedValue(report({ HIGH: 1, blockingHigh: 1 }));
    await expect(
      svc.assertReleasable('EMPLOYEE_RUN', RUN, 'PRE_APPROVE', user),
    ).rejects.toThrow(/1 unresolved HIGH finding.*E001: min wage shortfall/);
  });

  it('releases once every HIGH is acknowledged; MEDIUM never blocks', async () => {
    const { svc } = makeService();
    jest
      .spyOn(svc, 'check')
      .mockResolvedValue(report({ HIGH: 1, acknowledgedHigh: 1, MEDIUM: 4 }));
    await expect(
      svc.assertReleasable('EMPLOYEE_RUN', RUN, 'PRE_APPROVE', user),
    ).resolves.toMatchObject({ releasable: true });
  });

  it('fails closed when the check itself cannot run', async () => {
    const { svc } = makeService();
    jest.spyOn(svc, 'check').mockRejectedValue(new Error('relation missing'));
    await expect(
      svc.assertReleasable('EMPLOYEE_RUN', RUN, 'PRE_APPROVE', user),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('PayrollPrecheckService — acknowledgement', () => {
  it('requires a real reason', async () => {
    const { svc } = makeService();
    await expect(
      svc.acknowledge('EMPLOYEE_RUN', RUN, 'f1', 'ok', user),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('records who, when and why in the audit log', async () => {
    const finding = {
      id: 'f1',
      client_id: CLIENT,
      fingerprint: 'MIN_WAGE_SHORTFALL|E001|',
      signature: '16500.00|18066.00',
      rule_code: 'MIN_WAGE_SHORTFALL',
      severity: 'HIGH',
      employee_code: 'E001',
      message: 'short',
    };
    const inner = {
      query: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([finding])
        .mockResolvedValue([]),
    };
    const ds = {
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn(async (fn: any) => fn(inner)),
    };
    const { svc, audit } = makeService({ ds });
    await svc.acknowledge(
      'EMPLOYEE_RUN',
      RUN,
      'f1',
      'Arrears for Oct paid separately; MW met over two months',
      user,
    );
    // the ack row is bound to the finding's current figures (signature)
    expect(inner.query.mock.calls[2][1]).toEqual(
      expect.arrayContaining([
        finding.fingerprint,
        finding.signature,
        'u-cco',
        'CCO',
      ]),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'PAYROLL_RUN',
        entityId: RUN,
        action: 'PRECHECK_ACKNOWLEDGED',
        performedBy: 'u-cco',
        performedRole: 'CCO',
        reason: 'Arrears for Oct paid separately; MW met over two months',
        meta: expect.objectContaining({
          ruleCode: 'MIN_WAGE_SHORTFALL',
          employeeCode: 'E001',
        }),
      }),
      inner,
    );
  });
});

describe('Selected payroll acknowledgement', () => {
  const reason = 'Verified using the supporting records';
  const row = (id: string) => ({
    id,
    client_id: CLIENT,
    employee_code: id,
    rule_code: 'BANK_MISSING',
    severity: 'HIGH',
    message: 'Missing',
    fingerprint: 'BANK|' + id,
    signature: 'missing',
  });
  function batch(ids: string[]) {
    const m = {
      query: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(ids.map(row))
        .mockResolvedValue([]),
    };
    const ds = {
      transaction: jest.fn((fn) => fn(m)),
      query: jest.fn().mockResolvedValue([]),
    };
    const { svc, audit } = makeService({ ds });
    return { svc, audit, m, ds };
  }

  it('locks the run and records each selected finding with the same trimmed remark', async () => {
    const { svc, audit, m } = batch(['a', 'b']);
    await svc.acknowledgeSelected(
      RUN,
      CLIENT,
      ['a', 'b'],
      '  ' + reason + ' ',
      user,
    );
    expect(m.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('pg_advisory_xact_lock'),
      [`payroll-precheck:EMPLOYEE_RUN:${RUN}`],
    );
    expect(m.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('a.signature=f.signature'),
      ['EMPLOYEE_RUN', RUN, ['a', 'b'], CLIENT],
    );
    expect(audit.log).toHaveBeenCalledTimes(2);
    for (const id of ['a', 'b'])
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          reason,
          entityId: RUN,
          performedBy: user.id,
          meta: expect.objectContaining({ findingId: id, employeeCode: id }),
        }),
        m,
      );
  });

  it('refuses the entire selection when one row is no longer open or belongs to another run', async () => {
    const { svc, audit, m } = batch(['a']);
    await expect(
      svc.acknowledgeSelected(RUN, CLIENT, ['a', 'b'], reason, user),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(m.query).toHaveBeenCalledTimes(2);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('requires distinct UUIDs, a nonempty bounded batch and a valid trimmed reason', async () => {
    for (const findingIds of [
      [],
      [RUN, RUN],
      ['invalid'],
      Array(501).fill(RUN),
      [RUN],
    ]) {
      const dto = Object.assign(new BulkAcknowledgePrecheckDto(), {
        findingIds,
        reason,
      });
      expect((await validate(dto)).length === 0).toBe(
        findingIds.length === 1 && findingIds[0] === RUN,
      );
    }
    const { svc, ds } = batch([]);
    await expect(
      svc.acknowledgeSelected(RUN, CLIENT, [RUN], '         ok ', user),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ds.transaction).not.toHaveBeenCalled();
  });

  it('checks client access before passing the selected IDs to the service', async () => {
    const { svc } = batch([]);
    const save = jest
      .spyOn(svc, 'acknowledgeSelected')
      .mockResolvedValue(report());
    const access = {
      assertClientAllowed: jest
        .fn()
        .mockRejectedValueOnce(new ForbiddenException()),
    };
    const controller = new PayrollPrecheckController(
      svc,
      access as any,
      { query: jest.fn().mockResolvedValue([{ client_id: CLIENT }]) } as any,
    );
    const input = { findingIds: [RUN], reason };
    await expect(
      controller.acknowledgeSelected(RUN, input, user),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(save).not.toHaveBeenCalled();
    await controller.acknowledgeSelected(RUN, input, user);
    expect(save).toHaveBeenCalledWith(RUN, CLIENT, [RUN], reason, user);
  });
});

describe('PayrollPrecheckService — AI', () => {
  const row: PrecheckRow = {
    key: 'k',
    employeeCode: 'E001',
    employeeName: 'Ravi',
    paidDays: 30,
    attendancePayableDays: 30,
    dateOfJoining: null,
    dateOfExit: null,
    gross: 12000,
    net: 11000,
    minWage: { required: 18066, paid: 12000, rateLabel: 'DL UNSKILLED' },
    otHoursPaid: 0,
    otHoursAttendance: 0,
    otAmount: 0,
    pf: {
      wage: null,
      employee: 0,
      registered: null,
      applicable: null,
      uan: null,
    },
    esi: {
      wage: null,
      employee: 0,
      registered: null,
      applicable: null,
      number: null,
    },
    bankAccount: '123456789',
    ifsc: 'HDFC0000123',
    ifscTracked: true,
    previousGross: null,
  };
  const loaded = {
    clientId: CLIENT,
    ctx: {
      kind: 'EMPLOYEE_RUN',
      periodYear: 2026,
      periodMonth: 11,
      settings: { ...DEFAULT_PRECHECK_SETTINGS },
      previousTotals: null,
    },
    rows: [row],
    employeeIds: new Map([['emp-1', { code: 'E001', name: 'Ravi' }]]),
    aiApplicable: true,
  };

  function captureInserted(svc: PayrollPrecheckService) {
    const inserted: any[] = [];
    (svc as any).loadEmployeeRun = jest.fn().mockResolvedValue(loaded);
    (svc as any).insertFindings = jest.fn(async (_m, _k, _r, _c, drafts) =>
      inserted.push(...drafts),
    );
    jest.spyOn(svc, 'getReport').mockResolvedValue(report());
    return inserted;
  }

  it('AI off: deterministic rules still run and are stored', async () => {
    const anomalies = { detectAnomalies: jest.fn() };
    const { svc } = makeService({
      aiCore: { isReady: jest.fn().mockResolvedValue(false) },
      anomalies,
    });
    const inserted = captureInserted(svc);
    await svc.check('EMPLOYEE_RUN', RUN, 'COMPUTE', user);
    expect(anomalies.detectAnomalies).not.toHaveBeenCalled();
    expect(inserted.map((f) => f.ruleCode)).toContain('MIN_WAGE_SHORTFALL');
  });

  it('AI on: outliers are added as advisory (never HIGH) with an explanation, without persisting', async () => {
    const anomalies = {
      detectAnomalies: jest.fn().mockResolvedValue([
        {
          employeeId: 'emp-1',
          anomalyType: 'SUSPICIOUS_SALARY_STRUCTURE',
          severity: 'HIGH',
          description: 'Basic is 22% of gross',
          recommendation: 'Review structure for PF wage base',
          details: { basicPercent: 22 },
        },
      ]),
    };
    const { svc } = makeService({
      aiCore: { isReady: jest.fn().mockResolvedValue(true) },
      anomalies,
    });
    const inserted = captureInserted(svc);
    await svc.check('EMPLOYEE_RUN', RUN, 'COMPUTE', user);
    expect(anomalies.detectAnomalies).toHaveBeenCalledWith(CLIENT, RUN, {
      persist: false,
    });
    const ai = inserted.find((f) => f.source === 'AI');
    expect(ai).toMatchObject({
      severity: 'MEDIUM',
      employeeCode: 'E001',
      explanation: 'Review structure for PF wage base',
    });
  });
});

describe('Pre-release check — client scope', () => {
  it('refuses a run outside the caller’s clients', async () => {
    const precheck = { getReport: jest.fn(), check: jest.fn() } as any;
    const access = {
      assertClientAllowed: jest
        .fn()
        .mockRejectedValue(new ForbiddenException('outside scope')),
    } as any;
    const ds = {
      query: jest.fn().mockResolvedValue([{ client_id: 'other-client' }]),
    } as any;
    const ctrl = new PayrollPrecheckController(precheck, access, ds);
    await expect(ctrl.get(RUN, user)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(ctrl.run(RUN, user)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(access.assertClientAllowed).toHaveBeenCalledWith(
      user,
      'other-client',
    );
    expect(precheck.getReport).not.toHaveBeenCalled();
    expect(precheck.check).not.toHaveBeenCalled();
  });
});

describe('PayrollApprovalService — gate wiring', () => {
  function approval(precheck: any) {
    const run = {
      id: RUN,
      clientId: CLIENT,
      status: 'SUBMITTED',
      submittedByUserId: 'u-maker',
    };
    const runRepo = {
      findOne: jest.fn().mockResolvedValue(run),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const access = { assertClientAllowed: jest.fn() };
    const ds = {
      createQueryRunner: () => ({
        connect: async () => undefined,
        query: async () => [{ acquired: true }],
        release: async () => undefined,
      }),
    };
    const svc = new PayrollApprovalService(
      runRepo as any,
      {} as any,
      access as any,
      ds as any,
      precheck,
    );
    return { svc, runRepo };
  }

  it('does not approve while the pre-release check blocks', async () => {
    const precheck = {
      assertReleasable: jest
        .fn()
        .mockRejectedValue(
          new ConflictException('Pre-release check: 1 unresolved HIGH'),
        ),
    };
    const { svc, runRepo } = approval(precheck);
    await expect(svc.approveRun(RUN, 'u-cco', undefined, user)).rejects.toThrow(
      /Pre-release check/,
    );
    expect(precheck.assertReleasable).toHaveBeenCalledWith(
      'EMPLOYEE_RUN',
      RUN,
      'PRE_APPROVE',
      user,
    );
    expect(runRepo.update).not.toHaveBeenCalled();
  });

  it('approves once the check is clear', async () => {
    const precheck = {
      assertReleasable: jest.fn().mockResolvedValue(report()),
    };
    const { svc, runRepo } = approval(precheck);
    await expect(
      svc.approveRun(RUN, 'u-cco', undefined, user),
    ).resolves.toMatchObject({
      status: 'APPROVED',
    });
    expect(runRepo.update).toHaveBeenCalled();
  });
});
