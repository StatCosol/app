import { ContractorDocumentsService } from './contractor-documents.service';

describe('documents carried into an audit', () => {
  const rows = [
    { id: 'old', docMonth: '2026-10', status: 'APPROVED' },
    { id: 'new', docMonth: '2026-11', status: 'PENDING_REVIEW' },
  ];
  function setup() {
    const qb: any = { getMany: async () => rows };
    qb.where = qb.andWhere = qb.orderBy = () => qb;
    const query = jest.fn(async (_sql: string, _params: any[]) => [
      { id: 'old' },
    ]);
    const s: any = Object.create(ContractorDocumentsService.prototype);
    s.repo = { createQueryBuilder: () => qb, query };
    s.auditRepo = { findOne: async () => null };
    return { s, query };
  }
  const user = { id: 'vendor', clientId: 'client' };

  it('keep their own month and are marked as carried forward', async () => {
    const { s, query } = setup();
    const list = await s.contractorList(user, {
      auditId: '46faed8e-f61b-46aa-af76-f8976db39877',
    });
    expect(list.map((d: any) => [d.id, d.docMonth, d.carriedForward])).toEqual([
      ['old', '2026-10', true],
      ['new', '2026-11', false],
    ]);
    expect(query.mock.calls[0][1]).toEqual([['old', 'new']]);
  });
  it('are not looked up outside an audit', async () => {
    const { s, query } = setup();
    await s.contractorList(user, {});
    expect(query).not.toHaveBeenCalled();
  });
});
