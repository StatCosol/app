import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SalesService } from './sales.service';
import { LeadEntity } from './entities/lead.entity';
import { LeadActivityEntity } from './entities/lead-activity.entity';
import {
  LeadActivityOutcome,
  LeadActivityType,
  LeadStage,
} from './enums/lead.enums';

describe('SalesService', () => {
  let service: SalesService;
  let ds: { query: jest.Mock; transaction: jest.Mock };
  let leadRepo: {
    find: jest.Mock;
    findAndCount: jest.Mock;
    findOne: jest.Mock;
  };

  beforeEach(async () => {
    ds = {
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn(),
    };
    leadRepo = {
      find: jest.fn().mockResolvedValue([]),
      findAndCount: jest.fn().mockResolvedValue([[], 0]),
      findOne: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SalesService,
        { provide: DataSource, useValue: ds },
        {
          provide: getRepositoryToken(LeadEntity),
          useValue: leadRepo,
        },
        {
          provide: getRepositoryToken(LeadActivityEntity),
          useValue: { find: jest.fn().mockResolvedValue([]) },
        },
      ],
    }).compile();

    service = module.get<SalesService>(SalesService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('updates only stage metadata in addActivity so DB trigger timestamps are preserved', async () => {
    const txLeadRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'lead-1',
        ownerUserId: 'sales-1',
        stage: LeadStage.NEW,
        convertedAt: null,
        lastActivityAt: null,
        nextFollowupAt: null,
      }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      save: jest.fn(),
    };
    const txActivityRepo = {
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => ({ ...v, id: 'act-1' })),
    };
    ds.transaction.mockImplementation(async (cb) =>
      cb({
        getRepository: (entity: unknown) =>
          entity === LeadEntity ? txLeadRepo : txActivityRepo,
      }),
    );

    await service.addActivity(
      { id: 'sales-1', userId: 'sales-1', roleCode: 'SALES' },
      'lead-1',
      {
        activityType: LeadActivityType.CALL,
        outcome: LeadActivityOutcome.PROPOSAL_SENT,
        nextFollowupAt: '2026-12-15T10:00:00Z',
      },
    );

    expect(txLeadRepo.save).not.toHaveBeenCalled();
    expect(txLeadRepo.update).toHaveBeenCalledWith('lead-1', {
      updatedBy: 'sales-1',
      stage: LeadStage.PROPOSAL_SENT,
    });
  });

  it('filters overdue follow-ups in SQL with LessThanOrEqual', async () => {
    await service.myFollowups({
      id: 'sales-1',
      userId: 'sales-1',
      roleCode: 'SALES',
    });

    expect(leadRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          ownerUserId: 'sales-1',
          isArchived: false,
          nextFollowupAt: expect.objectContaining({
            _type: 'lessThanOrEqual',
          }),
        }),
        take: 200,
      }),
    );
  });

  it('excludes proforma invoices and uses IST date in ceoReceivables', async () => {
    ds.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { open_invoices: '2', outstanding: '5000', overdue_amount: '2000' },
      ])
      .mockResolvedValueOnce([]);

    const res = await service.ceoReceivables();

    expect(ds.query).toHaveBeenCalledTimes(3);
    for (const [sql, params] of ds.query.mock.calls) {
      expect(sql).toContain("invoice_type = 'TAX_INVOICE'");
      expect(sql).not.toContain('now()::date');
      expect(params).toEqual([expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)]);
    }
    expect(res.totals).toEqual({
      openInvoices: 2,
      outstanding: 5000,
      overdueAmount: 2000,
    });
  });

  it('supports multi-stage filtering via comma-separated stages query', async () => {
    await service.list(
      { id: 'sales-1', userId: 'sales-1', roleCode: 'SALES' },
      { bucket: 'open', stages: 'PROPOSAL_SENT,NEGOTIATION,AGREEMENT_SENT' },
    );

    expect(leadRepo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          ownerUserId: 'sales-1',
          stage: expect.objectContaining({
            _type: 'in',
            _value: ['PROPOSAL_SENT', 'NEGOTIATION', 'AGREEMENT_SENT'],
          }),
        }),
      }),
    );

    await expect(
      service.list(
        { id: 'sales-1', userId: 'sales-1', roleCode: 'SALES' },
        { stages: 'INVALID_STAGE' },
      ),
    ).rejects.toThrow('Invalid stage');
  });
});
