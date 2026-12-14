import { ForbiddenException } from '@nestjs/common';
import { BranchAccessService } from '../auth/branch-access.service';
import type { ReqUser } from '../access/access-scope.service';
import { ClientBranchDocumentsController } from './branch-documents.controller';
import { BranchReportsController } from './branch-reports.controller';
import { BranchRegistrationsService } from './branch-registrations.service';
import { BranchUnitDocumentsController } from '../crm-documents/controllers/branch-unit-documents.controller';
import { CrmDocumentsService } from '../crm-documents/crm-documents.service';

function setup(
  ids: string[],
  roleCode = 'CLIENT',
  userType: string | null = 'BRANCH',
) {
  const user = {
    id: 'u',
    userId: 'u',
    clientId: 'company',
    roleCode,
    userType,
    branchIds: ids,
  } as ReqUser;
  const access = new BranchAccessService({
    query: jest.fn(async () => ids.map((branchId) => ({ branchId }))),
  } as any);
  const db = { query: jest.fn().mockResolvedValue([]) };
  const service = new BranchRegistrationsService(
    {} as any,
    {} as any,
    db as any,
  );
  const list = jest.spyOn(service, 'listByBranch').mockResolvedValue([]);
  const controller = new ClientBranchDocumentsController(
    {} as any,
    service,
    access,
  );
  const reports = new BranchReportsController(db as any, access);
  const docs = new CrmDocumentsService(
    {
      findOne: jest
        .fn()
        .mockResolvedValue({ clientId: 'company', branchId: 'other' }),
      manager: {
        query: jest.fn().mockResolvedValue([{ clientid: 'company' }]),
      },
    } as any,
    {} as any,
  );
  const docList = jest.spyOn(docs, 'listForBranch').mockResolvedValue([]);
  const certificates = new BranchUnitDocumentsController(docs, access);
  return { user, db, list, controller, reports, certificates, docList };
}

describe.each([
  ['CLIENT', 'BRANCH'],
  ['BRANCH_DESK', null],
] as const)('%s registration scope', (role, type) => {
  for (const ids of [['one'], ['one', 'two'], []] as string[][]) {
    it(
      'limits registrations, reminders and certificates to ' +
        ids.length +
        ' assigned branches',
      async () => {
        const { user, db, list, controller, reports, certificates, docList } =
          setup(ids, role, type);
        for (const id of ids) {
          await controller.listRegistrations(id, user);
          expect(list).toHaveBeenCalledWith(id, 'company');
          await controller.registrationAlerts(user, id);
          expect(db.query).toHaveBeenLastCalledWith(
            expect.stringContaining('ANY($4::uuid[])'),
            ['company', 50, id, ids],
          );
        }
        await certificates.list(user, {});
        if (ids.length)
          expect(docList).toHaveBeenCalledWith(ids, expect.anything());
        else expect(docList).not.toHaveBeenCalled();
        await expect(
          certificates.download('other-file', user, {} as any),
        ).rejects.toThrow(ForbiddenException);
        await expect(certificates.registrations(user, 'other')).rejects.toThrow(
          ForbiddenException,
        );
        await expect(
          controller.listRegistrations('other', user),
        ).rejects.toThrow(ForbiddenException);
        await expect(
          controller.registrationSummary('other', user),
        ).rejects.toThrow(ForbiddenException);
        await expect(
          controller.registrationAlerts(user, 'other'),
        ).rejects.toThrow(ForbiddenException);
        expect(list).toHaveBeenCalledTimes(ids.length);
        db.query.mockClear();
        await controller.registrationAlerts(user);
        if (ids.length)
          expect(db.query).toHaveBeenCalledWith(
            expect.stringContaining('ANY($3::uuid[])'),
            ['company', 50, ids],
          );
        else expect(db.query).not.toHaveBeenCalled();
        await controller.clientRegistrationSummary(user);
        expect(db.query).toHaveBeenLastCalledWith(
          expect.stringContaining('ANY($2::uuid[])'),
          ['company', ids],
        );
        db.query.mockClear();
        if (!ids.length) {
          await expect(reports.registrationExpiry(user)).rejects.toThrow(
            ForbiddenException,
          );
          expect(db.query).not.toHaveBeenCalled();
        } else {
          await reports.registrationExpiry(user);
          expect(db.query).toHaveBeenLastCalledWith(
            expect.stringContaining('r.branch_id = $2'),
            ['company', ids[0]],
          );
        }
      },
    );
  }
});
it('keeps a client master scoped to their own company', async () => {
  const { controller, user, db } = setup([], 'CLIENT', 'MASTER');
  await controller.clientRegistrationSummary(user);
  expect(db.query).toHaveBeenLastCalledWith(expect.any(String), ['company']);
  await controller.registrationAlerts(user);
  expect(db.query).toHaveBeenLastCalledWith(expect.any(String), [
    'company',
    50,
  ]);
});
