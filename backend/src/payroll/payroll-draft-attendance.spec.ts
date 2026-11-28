import { PayrollProcessingController } from './payroll-processing.controller';

jest.mock('../common/safe-upload', () => ({ assertSafeFileOnDisk: jest.fn() }));

describe('draft-only attendance request', () => {
  function setup(status = 'DRAFT') {
    const controller: any = Object.create(
      PayrollProcessingController.prototype,
    );
    const run = { id: 'run', clientId: 'client', status };
    const repo = {
      findOne: jest.fn(async () => run),
      update: jest.fn(async () => ({ affected: 1 })),
    };
    const access = { assertClientAllowed: jest.fn(async () => undefined) };
    const upload = jest.fn(async () => ({ matched: 1 }));
    Object.assign(controller, {
      ds: { getRepository: () => repo },
      access,
      processingSvc: { uploadAttendance: upload },
    });
    return { controller, repo, access, upload, run };
  }
  const user = { id: 'maker', roleCode: 'PAYROLL' };
  const file = { path: 'validated-file' };
  it('checks client scope and forwards the explicit draft-only option', async () => {
    const { controller, access, repo, upload } = setup();
    await controller.uploadDraftAttendance('run', file, user);
    expect(access.assertClientAllowed).toHaveBeenCalledWith(user, 'client');
    expect(upload).toHaveBeenCalledWith('run', file, { draftOnly: true });
    expect(repo.update).not.toHaveBeenCalled();
  });
  it('rejects a processed run without demoting it or uploading', async () => {
    const { controller, repo, upload, run } = setup('PROCESSED');
    await expect(
      controller.uploadDraftAttendance('run', file, user),
    ).rejects.toThrow('DRAFT');
    expect(run.status).toBe('PROCESSED');
    expect(repo.update).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });
  it('retains ordinary upload invalidation and balance synchronization by default', async () => {
    const { controller, repo, upload } = setup('PROCESSED');
    await controller.uploadAttendance('run', file, user);
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'run', status: 'PROCESSED' },
      { status: 'DRAFT' },
    );
    expect(upload).toHaveBeenCalledWith('run', file);
  });
  it('does not upload for an unassigned client', async () => {
    const { controller, access, upload } = setup();
    access.assertClientAllowed.mockRejectedValue(new Error('not assigned'));
    await expect(
      controller.uploadDraftAttendance('run', file, user),
    ).rejects.toThrow('not assigned');
    expect(upload).not.toHaveBeenCalled();
  });
});
