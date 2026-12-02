import { randomUUID } from 'crypto';
import { AttendanceAction } from './attendance-action';
import { AttendanceApprovalAction } from './attendance-approval-action';
import { AuditAssignmentAction } from './audit-assignment-action';
import { AuditReviewAction, AdminItemAction } from './governance-actions';
import { PayrollDraftAction } from './payroll-draft-action';
import { PayrollDecisionAction } from './payroll-decision-action';
import { ComplianceAction } from './compliance-action';
import { AssistantWorkflowsService } from './assistant-workflows.service';
import { WORKFLOW_TOOLS } from './workflow-tool-definitions';

describe('Confirmed module action inputs and capabilities', () => {
  const id = randomUUID();
  const cases = [
    [
      new AttendanceAction({} as any),
      {
        employeeId: id,
        date: '2026-12-01',
        status: 'PRESENT',
        workedHours: 8,
        overtimeHours: 0,
        remarks: 'Explicit entry',
      },
    ],
    [new AttendanceApprovalAction({} as any), { ids: [id] }],
    [
      new AuditAssignmentAction({} as any),
      { auditId: id, assignedAuditorId: id, recordScope: 'TEST' },
    ],
    [
      new AuditReviewAction(),
      {
        auditId: id,
        reportId: id,
        decision: 'APPROVE',
        recordScope: 'TEST',
        remarks: 'Reviewed',
      },
    ],
    [
      new AdminItemAction(),
      { itemId: id, name: 'Item', isActive: true, frequency: 'MONTHLY' },
    ],
    [
      new PayrollDraftAction(),
      {
        clientId: id,
        periodYear: 2026,
        periodMonth: 11,
        payrollCategory: 'REGULAR',
        title: 'TEST ONLY draft',
        recordScope: 'TEST',
        employeeIds: [id],
      },
    ],
    [
      new PayrollDecisionAction({} as any),
      { runId: id, decision: 'SUBMIT', recordScope: 'TEST', remarks: 'Ready' },
    ],
    [
      new ComplianceAction(),
      {
        taskId: 42,
        decision: 'SUBMIT',
        recordScope: 'TEST',
        remarks: 'Evidence ready',
      },
    ],
  ] as const;
  it.each(cases)(
    'validates explicit fields for %s and rejects privilege injection',
    (adapter, input) => {
      expect(() => adapter.validate(input)).not.toThrow();
      expect(() =>
        adapter.validate({ ...input, roleCode: 'ADMIN', bypassApproval: true }),
      ).toThrow();
      expect(() => adapter.validate({})).toThrow();
    },
  );
  it('rejects ambiguous attendance, duplicate selections and misleading test drafts', () => {
    expect(() =>
      cases[0][0].validate({ ...cases[0][1], date: '2026-02-30' }),
    ).toThrow();
    expect(() =>
      cases[0][0].validate({
        ...cases[0][1],
        status: 'ABSENT',
        workedHours: 8,
      }),
    ).toThrow();
    expect(() => cases[1][0].validate({ ids: [id, id] })).toThrow();
    expect(() =>
      cases[5][0].validate({ ...cases[5][1], title: 'Actual wages' }),
    ).toThrow();
  });
  it.each(['checkIn', 'checkOut'])(
    'rejects explicit null or empty %s while allowing omission and valid times',
    (field) => {
      const [adapter, input] = cases[0];
      expect(() => adapter.validate({ ...input, [field]: null })).toThrow();
      expect(() => adapter.validate({ ...input, [field]: '' })).toThrow();
      expect(() => adapter.validate(input)).not.toThrow();
      expect(() =>
        adapter.validate({ ...input, [field]: '09:00' }),
      ).not.toThrow();
      expect(() =>
        adapter.validate({ ...input, [field]: '18:00:00' }),
      ).not.toThrow();
    },
  );
  it('offers only the role-specific tools, and the kill switch removes every action', () => {
    const svc = new AssistantWorkflowsService(
      {} as any,
      {} as any,
      {
        get: (key: string) =>
          key === 'ASK_STATCO_ACTIONS_ENABLED' ? 'true' : 'false',
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const expected: Record<string, string[]> = {
      PAYROLL: ['payroll.create-draft', 'payroll.review-run'],
      CLIENT: [
        'payroll.review-run',
        'attendance.record-manual',
        'attendance.approve-manual',
        'compliance.review-task',
        'leave.decide',
        'nominations.decide',
      ],
      CRM: [
        'audits.assign-auditor',
        'audits.review-report',
        'compliance.review-task',
      ],
      CCO: ['payroll.review-run'],
      ADMIN: [
        'payroll.create-draft',
        'payroll.review-run',
        'admin.configure-compliance-item',
      ],
      CONTRACTOR: ['compliance.review-task'],
      AUDITOR: [],
    };
    for (const [roleCode, actions] of Object.entries(expected)) {
      const available = svc
        .actions({ roleCode } as any)
        .filter((a) => WORKFLOW_TOOLS.some((t) => t.action === a));
      expect(available.sort()).toEqual(actions.sort());
    }
    const disabled = new AssistantWorkflowsService(
      {} as any,
      {} as any,
      { get: () => 'true' } as any,
    );
    expect(disabled.actions({ roleCode: 'ADMIN' } as any)).toEqual([]);
    expect(new Set(WORKFLOW_TOOLS.map((t) => t.name)).size).toBe(
      WORKFLOW_TOOLS.length,
    );
  });
});
