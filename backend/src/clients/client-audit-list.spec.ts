import { ClientListController } from './client-list.controller';

describe('Client standard audit list', () => {
  const audit = {
    id: 'audit',
    auditCode: 'AUD-1',
    status: 'SUBMITTED',
    score: '40.00',
    finalRemark: 'Internal remark',
    notes: 'INTERNAL auditor remark',
    client: { id: 'client', clientName: 'Example', gstNo: 'GST' },
    branch: { id: 'branch', branchName: 'One', contactPhone: '99' },
  };
  const setup = () => {
    const audits = {
      list: jest.fn(async (_user: any, _q: any) => ({
        items: [audit],
        total: 1,
        page: 1,
        limit: 25,
      })),
    };
    const none: any = {};
    return {
      audits,
      controller: new ClientListController(
        none,
        none,
        none,
        none,
        audits as any,
      ),
    };
  };
  it('never carries the working score, the final remark or the client record', async () => {
    const { controller } = setup();
    const page = await controller.listAudits({} as any, { q: 'AUD' });
    expect(page.total).toBe(1);
    expect(JSON.parse(JSON.stringify(page.items))).toEqual([
      {
        id: 'audit',
        auditCode: 'AUD-1',
        status: 'SUBMITTED',
        branch: { id: 'branch', branchName: 'One' },
      },
    ]);
  });
  it('does not order the audits by a score the client cannot see', async () => {
    const { audits, controller } = setup();
    await controller.listAudits({} as any, { sort: 'score' });
    expect(audits.list.mock.calls[0][1].sort).toBeUndefined();
    await controller.listAudits({} as any, { sort: 'status' });
    expect(audits.list.mock.calls[1][1].sort).toBe('status');
  });
});
