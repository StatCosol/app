import {
  confirmedComplianceWorkflow,
  isTestComplianceTask,
} from './confirmed-compliance-workflow';
import { ComplianceTask } from './entities/compliance-task.entity';
import { ComplianceEvidence } from './entities/compliance-evidence.entity';
import { ComplianceMcdItem } from './entities/compliance-mcd-item.entity';

describe('Confirmed compliance workflow guards', () => {
  function setup() {
    const task = {
      id: 42,
      clientId: 'client',
      branchId: 'branch',
      title: 'TEST ONLY evidence',
      description: '',
      status: 'SUBMITTED',
      assignedToUserId: 'contractor',
      remarks: 'Old',
    };
    const evidence: any[] = [
      { id: 1, taskId: 42, filePath: 'fixture.pdf', mcdItemId: 9 },
    ];
    const items: any[] = [{ id: 9, required: true, status: 'SUBMITTED' }];
    const taskRepo = { findOne: jest.fn(async () => task), update: jest.fn() };
    const evidenceRepo = { find: jest.fn(async () => evidence) };
    const qb: any = {
      where: jest.fn(() => qb),
      orderBy: jest.fn(() => qb),
      setLock: jest.fn(() => qb),
      getMany: jest.fn(async () => items),
    };
    const itemRepo = { createQueryBuilder: () => qb, update: jest.fn() };
    const tx: any = {
      queryRunner: { isTransactionActive: true },
      query: jest.fn(async () => [{ ok: true }]),
      getRepository: (type: unknown) =>
        type === ComplianceTask
          ? taskRepo
          : type === ComplianceEvidence
            ? evidenceRepo
            : type === ComplianceMcdItem
              ? itemRepo
              : undefined,
      save: jest.fn(),
    };
    const user: any = {
      id: 'crm',
      userId: 'crm',
      clientId: 'client',
      roleCode: 'CRM',
    };
    const run = (
      decision: 'SUBMIT' | 'APPROVE' | 'CORRECTION' = 'APPROVE',
      preview = true,
      remarks = 'Explicit review',
    ) => confirmedComplianceWorkflow(tx, user, 42, decision, remarks, preview);
    return { task, evidence, items, taskRepo, itemRepo, tx, user, run };
  }
  it('requires a transaction and the correct decision role', async () => {
    const x = setup();
    x.tx.queryRunner.isTransactionActive = false;
    await expect(x.run()).rejects.toThrow('transaction');
    x.tx.queryRunner.isTransactionActive = true;
    x.user.roleCode = 'ADMIN';
    await expect(x.run()).rejects.toThrow('Role');
    x.user.roleCode = 'CRM';
    await expect(x.run('SUBMIT')).rejects.toThrow('Role');
  });
  it('rejects missing tasks and revoked CRM assignments before writing', async () => {
    const x = setup();
    x.taskRepo.findOne.mockResolvedValueOnce(null as any);
    await expect(x.run()).rejects.toThrow('not found');
    x.tx.query.mockResolvedValue([]);
    await expect(x.run()).rejects.toThrow('not assigned');
    expect(x.taskRepo.update).not.toHaveBeenCalled();
  });
  it('rejects another contractor or an unassigned branch', async () => {
    const x = setup();
    x.user.roleCode = 'CONTRACTOR';
    x.user.id = 'another';
    x.task.status = 'PENDING';
    await expect(x.run('SUBMIT')).rejects.toThrow('another contractor');
    x.task.assignedToUserId = null as any;
    x.tx.query.mockResolvedValue([]);
    await expect(x.run('SUBMIT')).rejects.toThrow('branch');
    x.user.clientId = 'other';
    await expect(x.run('SUBMIT')).rejects.toThrow('another contractor');
  });
  it('keeps previews read-only and refuses missing evidence or remarks', async () => {
    const x = setup();
    x.user.roleCode = 'CONTRACTOR';
    x.user.id = 'contractor';
    x.task.status = 'PENDING';
    const result = await x.run('SUBMIT');
    expect(result.task).toEqual(x.task);
    expect(x.taskRepo.update).not.toHaveBeenCalled();
    expect(x.itemRepo.update).not.toHaveBeenCalled();
    await expect(x.run('SUBMIT', true, ' ')).rejects.toThrow('remarks');
    x.evidence.length = 0;
    await expect(x.run('SUBMIT')).rejects.toThrow('Upload evidence');
    x.evidence.push({ filePath: 'unrelated.pdf', mcdItemId: 10 });
    await expect(x.run('SUBMIT')).rejects.toThrow('required monthly');
  });
  it('rejects wrong task/item stages and allows correction without claiming approval', async () => {
    const x = setup();
    x.task.status = 'APPROVED';
    await expect(x.run()).rejects.toThrow('workflow stage');
    x.task.status = 'SUBMITTED';
    x.items[0].status = 'PENDING';
    await expect(x.run()).rejects.toThrow('submitted before approval');
    await x.run('CORRECTION', false, 'Replace evidence');
    expect(x.taskRepo.update).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        status: 'REJECTED',
        remarks: 'Replace evidence',
        approvedAt: null,
      }),
    );
    expect(x.itemRepo.update).toHaveBeenCalledWith(
      9,
      expect.objectContaining({ status: 'REJECTED', verifiedAt: null }),
    );
    expect(x.tx.save).not.toHaveBeenCalled();
  });
  it('persists approval metadata for task/items and expires branch risk data', async () => {
    const x = setup();
    await x.run('APPROVE', false);
    expect(x.taskRepo.update).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        status: 'APPROVED',
        approvedByUserId: 'crm',
        approvedAt: expect.any(Date),
      }),
    );
    expect(x.itemRepo.update).toHaveBeenCalledWith(
      9,
      expect.objectContaining({ status: 'VERIFIED', verifiedByUserId: 'crm' }),
    );
    expect(x.tx.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE ai_risk_assessments'),
      ['branch'],
    );
    expect(x.tx.save).not.toHaveBeenCalled();
  });
  it('claims an unassigned contractor task on submission and resets old verification', async () => {
    const x = setup();
    x.user.roleCode = 'CONTRACTOR';
    x.user.id = 'contractor';
    x.task.assignedToUserId = null as any;
    x.task.status = 'REJECTED';
    await x.run('SUBMIT', false);
    expect(x.taskRepo.update).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        assignedToUserId: 'contractor',
        status: 'SUBMITTED',
        approvedAt: null,
      }),
    );
    expect(x.itemRepo.update).toHaveBeenCalledWith(
      9,
      expect.objectContaining({ status: 'SUBMITTED', verifiedAt: null }),
    );
  });
  it.each([
    'TEST ONLY task',
    ' SYNTHETIC TEST ONLY: review',
    'test only-fixture',
  ])('excludes marked test evidence: %s', (title) => {
    expect(isTestComplianceTask({ title })).toBe(true);
  });
  it('does not classify normal titles as test evidence', () => {
    expect(
      isTestComplianceTask({ title: 'Test certificate', description: null }),
    ).toBe(false);
    expect(
      isTestComplianceTask({
        title: 'Normal',
        description: 'TEST ONLY linked fixture',
      }),
    ).toBe(true);
  });
});
