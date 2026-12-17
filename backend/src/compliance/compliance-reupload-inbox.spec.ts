import { ForbiddenException } from '@nestjs/common';
import { ComplianceReuploadService } from './compliance-reupload.service';

/**
 * The branch and client re-upload inboxes: a branch user with several
 * branches sees and acts on all of theirs (never another branch's), and each
 * row carries what the page needs to download the document and to know a
 * corrected file was uploaded (Submit depends on it).
 */

const inValues = (v: any) =>
  v && typeof v === 'object' && Array.isArray(v._value) ? v._value : null;
const matches = (row: any, where: any = {}) =>
  Object.entries(where).every(([k, v]) => {
    const list = inValues(v);
    return list
      ? list.map(String).includes(String(row[k]))
      : String(row[k]) === String(v);
  });

function repo(rows: any[] = []) {
  return {
    rows,
    findOne: jest.fn(
      async (o: any) => rows.find((r) => matches(r, o?.where)) ?? null,
    ),
    find: jest.fn(async (o: any) => rows.filter((r) => matches(r, o?.where))),
    count: jest.fn(
      async (o: any) => rows.filter((r) => matches(r, o?.where)).length,
    ),
    create: jest.fn((v: any) => ({ ...v })),
    save: jest.fn(async (v: any) => {
      if (!v.id) v.id = `v-${rows.length + 1}`;
      rows.push(v);
      return v;
    }),
    update: jest.fn(async (where: any, patch: any) => {
      rows
        .filter((r) => matches(r, where))
        .forEach((r) => Object.assign(r, patch));
    }),
    /** Enough of a query builder for the list queries. */
    createQueryBuilder: jest.fn(() => {
      const filters: Array<(r: any) => boolean> = [];
      const add = (sql: string, params: any) => {
        const [col] = sql.replace('req.', '').split(' ');
        const value = Object.values(params)[0];
        filters.push((r) =>
          Array.isArray(value)
            ? value.map(String).includes(String(r[col]))
            : String(r[col]) === String(value),
        );
      };
      const qb: any = {
        where: (sql: string, p: any) => (add(sql, p), qb),
        andWhere: (sql: string, p: any) => (add(sql, p), qb),
        orderBy: () => qb,
        getMany: async () => rows.filter((r) => filters.every((f) => f(r))),
      };
      return qb;
    }),
  };
}

function setup() {
  const requests = repo([
    {
      id: 'rA',
      targetRole: 'BRANCH',
      unitId: 'branch-a',
      clientId: 'c1',
      documentId: 11,
      status: 'OPEN',
    },
    {
      id: 'rB',
      targetRole: 'BRANCH',
      unitId: 'branch-b',
      clientId: 'c1',
      documentId: 12,
      status: 'OPEN',
    },
    {
      id: 'rX',
      targetRole: 'BRANCH',
      unitId: 'branch-x',
      clientId: 'c1',
      documentId: 13,
      status: 'OPEN',
    },
    {
      id: 'rC',
      targetRole: 'CLIENT',
      unitId: null,
      clientId: 'c1',
      documentId: 14,
      status: 'OPEN',
    },
  ]);
  const evidence = repo([
    {
      id: 11,
      taskId: 5,
      fileName: 'a.pdf',
      filePath: 'uploads/compliance/a.pdf',
    },
    {
      id: 12,
      taskId: 5,
      fileName: 'b.pdf',
      filePath: 'uploads/compliance/b.pdf',
    },
    {
      id: 13,
      taskId: 5,
      fileName: 'x.pdf',
      filePath: 'uploads/compliance/x.pdf',
    },
    {
      id: 14,
      taskId: 5,
      fileName: 'c.pdf',
      filePath: 'uploads/compliance/c.pdf',
    },
  ]);
  const versions = repo();
  const service = new ComplianceReuploadService(
    repo() as any,
    evidence as any,
    repo() as any,
    requests as any,
    versions as any,
    repo() as any,
    repo([
      { id: 'branch-a', branchName: 'North' },
      { id: 'branch-b', branchName: 'South' },
    ]) as any,
    { getAssignedClientsForCrm: jest.fn(async () => []) } as any,
    {
      notifyUser: jest.fn(async () => undefined),
      createTicket: jest.fn(),
    } as any,
    { send: jest.fn(async () => undefined) } as any,
    { invalidateBranch: jest.fn() } as any,
  );
  return { service, requests, versions };
}

const file = {
  path: 'uploads\\compliance\\fixed.pdf',
  originalname: 'fixed.pdf',
  mimetype: 'application/pdf',
  size: 10,
} as Express.Multer.File;

const branchUser = {
  roleCode: 'CLIENT',
  clientId: 'c1',
  userId: 'u-branch',
  branchIds: ['branch-a', 'branch-b'],
} as any;

describe('re-upload inboxes', () => {
  it('lists every branch of a branch user with several branches, and no other branch', async () => {
    const { service } = setup();
    const { data } = await service.branchListReuploadRequests(branchUser);
    expect(data.map((r: any) => r.id).sort()).toEqual(['rA', 'rB']);
  });

  it('lets that user upload and submit for a branch that is not their first', async () => {
    const { service, requests } = setup();
    await service.branchReuploadFile(branchUser, 'rB', file);
    await service.branchSubmitReupload(branchUser, 'rB');
    expect(requests.rows.find((r) => r.id === 'rB').status).toBe('SUBMITTED');
    await expect(
      service.branchReuploadFile(branchUser, 'rX', file),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.branchMarkReuploadNotApplicable(branchUser, 'rX', 'n/a'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('gives each branch row the file to download, and shows the upload once made', async () => {
    const { service } = setup();
    let row: any = (
      await service.branchListReuploadRequests(branchUser)
    ).data.find((r: any) => r.id === 'rA');
    expect(row.latestFileUrl).toBe('uploads/compliance/a.pdf');
    expect(row.latestFileName).toBe('a.pdf');
    expect(row.unitName).toBe('North');
    expect(row.latestUpload).toBeNull();

    await service.branchReuploadFile(branchUser, 'rA', file);
    row = (await service.branchListReuploadRequests(branchUser)).data.find(
      (r: any) => r.id === 'rA',
    );
    expect(row.latestFileUrl).toBe('uploads/compliance/fixed.pdf');
    expect(row.latestUpload).toEqual(
      expect.objectContaining({ fileName: 'fixed.pdf' }),
    );
  });

  it('gives client rows the same download and upload state', async () => {
    const { service } = setup();
    const client = {
      roleCode: 'CLIENT',
      clientId: 'c1',
      userId: 'u-master',
    } as any;
    let [row] = (await service.clientListReuploadRequests(client))
      .data as any[];
    expect(row.id).toBe('rC');
    expect(row.latestFileUrl).toBe('uploads/compliance/c.pdf');
    expect(row.latestUpload).toBeNull();
    await service.clientReuploadFile(client, 'rC', file);
    [row] = (await service.clientListReuploadRequests(client)).data as any[];
    expect(row.latestUpload?.fileName).toBe('fixed.pdf');
  });
});
