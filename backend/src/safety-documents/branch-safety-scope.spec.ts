import { ForbiddenException } from '@nestjs/common';
import { BranchSafetyDocumentsController } from './controllers/branch-safety-documents.controller';

/** A user of several branches can ask for one of their own, never for another. */
describe('Branch safety figures for one branch', () => {
  const build = (ids: string[]) => {
    const svc = {
      getSafetyScore: jest.fn().mockResolvedValue({}),
      getExpiringDocuments: jest.fn().mockResolvedValue([]),
    };
    const access = { getUserBranchIds: jest.fn().mockResolvedValue(ids) };
    return {
      svc,
      ctl: new BranchSafetyDocumentsController(svc as any, access as any),
    };
  };
  const user = { id: 'u', clientId: 'c', userType: 'BRANCH' } as any;

  it('limits the score and the expiring list to the branch asked for', async () => {
    const { ctl, svc } = build(['a', 'b']);
    await ctl.getSafetyScore(user, 'b');
    await ctl.getExpiring(user, 'b');
    const scope = { branchIds: ['b'], clientId: 'c' };
    expect(svc.getSafetyScore).toHaveBeenCalledWith(scope);
    expect(svc.getExpiringDocuments).toHaveBeenCalledWith(scope);
  });

  it('refuses a branch that is not theirs', async () => {
    const { ctl, svc } = build(['a', 'b']);
    await expect(ctl.getSafetyScore(user, 'x')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(ctl.getExpiring(user, 'x')).rejects.toThrow(
      ForbiddenException,
    );
    expect(svc.getSafetyScore).not.toHaveBeenCalled();
    expect(svc.getExpiringDocuments).not.toHaveBeenCalled();
  });

  it('keeps every branch when none is asked for', async () => {
    const { ctl, svc } = build(['a', 'b']);
    await ctl.getSafetyScore(user);
    expect(svc.getSafetyScore).toHaveBeenCalledWith({
      branchIds: ['a', 'b'],
      clientId: 'c',
    });
  });

  it('keeps a master user inside their own client', async () => {
    const { ctl, svc } = build([]);
    await ctl.getExpiring({ ...user, userType: 'MASTER' }, 'z');
    expect(svc.getExpiringDocuments).toHaveBeenCalledWith({
      clientId: 'c',
      branchIds: ['z'],
    });
  });
});
