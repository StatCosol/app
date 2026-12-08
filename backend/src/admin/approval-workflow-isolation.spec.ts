import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AdminApprovalsService } from './admin-approvals.service';
import { CcoService } from '../cco/cco.service';
import { assertClientBranchScope } from '../ess/approval-decisions';

describe('Approval & workflow isolation regressions', () => {
  it('AdminApprovalsService blocks approving/rejecting non-admin request types without saving', async () => {
    const repo = {
      findOne: jest.fn(async () => ({
        id: 'req-1',
        status: 'PENDING',
        requestType: 'DELETE_CONTRACTOR_EMPLOYEE',
        targetEntityId: 'ce-1',
      })),
      save: jest.fn(),
    };
    const branches = {
      performDelete: jest.fn(),
      revertDeleteRequest: jest.fn(),
    };
    const svc = new AdminApprovalsService(repo as any, branches as any);

    await expect(svc.approve('req-1', 'admin-1')).rejects.toThrow(
      BadRequestException,
    );
    await expect(svc.reject('req-1', 'admin-1', 'nope')).rejects.toThrow(
      BadRequestException,
    );
    expect(repo.save).not.toHaveBeenCalled();
    expect(branches.performDelete).not.toHaveBeenCalled();
    expect(branches.revertDeleteRequest).not.toHaveBeenCalled();
  });

  it('CcoService.rejectRequest refuses non-USER deletion requests', async () => {
    const dataSource = {
      query: jest.fn(async () => [
        { id: 42, status: 'PENDING', entity_type: 'CLIENT' },
      ]),
    };
    const svc = new CcoService(dataSource as any);

    await expect(
      svc.rejectRequest({ userId: 'cco-1', roleCode: 'CCO' } as any, 42, 'bad'),
    ).rejects.toThrow(BadRequestException);
    expect(dataSource.query).toHaveBeenCalledTimes(1);
  });

  it('assertClientBranchScope blocks branch-scoped users from null-branch rows', () => {
    expect(() =>
      assertClientBranchScope({ clientId: 'c1', branchId: null }, 'c1', ['b1']),
    ).toThrow(ForbiddenException);

    expect(() =>
      assertClientBranchScope({ clientId: 'c1', branchId: null }, 'c1', 'ALL'),
    ).not.toThrow();
  });
});
