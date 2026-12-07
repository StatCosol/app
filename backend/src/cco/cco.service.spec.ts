import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { CcoService } from './cco.service';

describe('CcoService', () => {
  let service: CcoService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CcoService,
        {
          provide: DataSource,
          useValue: {
            query: jest.fn().mockResolvedValue([]),
          },
        },
      ],
    }).compile();

    service = module.get<CcoService>(CcoService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('scopes pendingApprovals to the CCO portfolio and excludes closed escalations', async () => {
    const query = jest.fn().mockResolvedValue([{ n: 0 }]);
    const scoped = new CcoService({ query } as unknown as DataSource);
    await scoped.getDashboard({ userId: 'cco-1', id: 'cco-1' } as any);

    const approvalCall = query.mock.calls.find(([sql]: [string]) =>
      sql.includes('FROM deletion_requests'),
    );
    expect(approvalCall?.[0]).toContain('target_crm.owner_cco_id = $1');

    const escalationCall = query.mock.calls.find(
      ([sql]: [string]) =>
        sql.includes('ct.escalated_at IS NOT NULL') && sql.includes('COUNT(*)'),
    );
    expect(escalationCall?.[0]).toContain("NOT IN ('APPROVED', 'COMPLETED')");
  });
});
