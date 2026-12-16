import { AuditsService } from './audits.service';

describe('Publishing preliminary findings', () => {
  const queries: string[] = [];
  const run = async (ncs: any[]) => {
    queries.length = 0;
    const audit: any = {
      id: 'audit',
      status: 'IN_PROGRESS',
      assignedAuditorId: 'auditor',
      clientId: 'client',
    };
    const builder: any = new Proxy(
      {},
      {
        get: (_t, key) => (key === 'getOne' ? async () => null : () => builder),
      },
    );
    const service = Object.assign(Object.create(AuditsService.prototype), {
      repo: { findOne: async () => audit, save: async (a: any) => a },
      ncRepo: {
        find: async () => ncs,
        save: async (n: any) => n,
        createQueryBuilder: () => builder,
      },
      logger: { warn: jest.fn() },
      dataSource: {
        query: async () => [],
        transaction: (work: any) =>
          work({
            getRepository: () => ({ save: async (a: any) => a }),
            query: async (sql: string) => {
              queries.push(sql);
              if (sql.startsWith('SELECT id, status'))
                return [{ ...audit, uploadsOpen: true }];
              return sql.startsWith('SELECT count') ? [{ open: 1 }] : [{}];
            },
          }),
      },
    });
    return service.preliminaryPublish(
      { userId: 'auditor', roleCode: 'AUDITOR' },
      'audit',
    );
  };

  it('leaves the audit in fieldwork when there is nothing to correct', async () => {
    await expect(run([])).resolves.toMatchObject({
      status: 'IN_PROGRESS',
      ncsPublished: 0,
    });
  });

  it('waits for corrections when findings were sent', async () => {
    await expect(
      run([{ id: 'nc', status: 'NC_RAISED', documentName: 'Register' }]),
    ).resolves.toMatchObject({ status: 'CORRECTION_PENDING', ncsPublished: 1 });
    // Checklist uploads are closed now, so My Work must stop asking for them.
    expect(queries.some((q) => q.includes("SET status='CLOSED'"))).toBe(true);
  });
});

it('refuses to continue fieldwork when corrections remain after the workspace was loaded', async () => {
  const save = jest.fn();
  const service = Object.assign(Object.create(AuditsService.prototype), {
    repo: {
      findOne: async () => ({
        id: 'audit',
        auditType: 'FACTORY',
        assignedAuditorId: 'auditor',
        status: 'CORRECTION_PENDING',
      }),
      save,
    },
    ncRepo: { count: async () => 1 },
  });
  await expect(
    service.updateStatus(
      { userId: 'auditor', roleCode: 'AUDITOR' },
      'audit',
      'IN_PROGRESS',
    ),
  ).rejects.toThrow('Review outstanding corrections');
  expect(save).not.toHaveBeenCalled();
});
