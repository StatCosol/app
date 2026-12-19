import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ContractorService } from './contractor.service';
import { BranchContractorEntity } from '../branches/entities/branch-contractor.entity';
import { BranchEntity } from '../branches/entities/branch.entity';
import { BranchComplianceEntity } from '../checklists/entities/branch-compliance.entity';
import { ComplianceMasterEntity } from '../compliances/entities/compliance-master.entity';
import { ClientEntity } from '../clients/entities/client.entity';
import { UserEntity } from '../users/entities/user.entity';
import { ContractorDocumentEntity } from './entities/contractor-document.entity';
import { AuditEntity } from '../audits/entities/audit.entity';
import { UsersService } from '../users/users.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { publishedObservationSql } from '../audits/client-audit-progress';

describe('ContractorService', () => {
  let service: ContractorService;
  let branchContractorRepo: any;
  let branchRepo: any;
  let clientRepo: any;
  let contractorDocsRepo: any;
  let usersService: any;

  const makeRepo = () => ({
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    save: jest.fn(),
    create: jest.fn(),
    delete: jest.fn(),
    manager: { query: jest.fn().mockResolvedValue([{}]) },
  });

  beforeEach(async () => {
    branchContractorRepo = makeRepo();
    branchRepo = makeRepo();
    clientRepo = makeRepo();
    contractorDocsRepo = makeRepo();
    usersService = { findById: jest.fn(), findOne: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ContractorService,
        {
          provide: getRepositoryToken(BranchContractorEntity),
          useValue: branchContractorRepo,
        },
        {
          provide: getRepositoryToken(BranchEntity),
          useValue: branchRepo,
        },
        {
          provide: getRepositoryToken(BranchComplianceEntity),
          useValue: makeRepo(),
        },
        {
          provide: getRepositoryToken(ComplianceMasterEntity),
          useValue: makeRepo(),
        },
        {
          provide: getRepositoryToken(ClientEntity),
          useValue: clientRepo,
        },
        { provide: getRepositoryToken(UserEntity), useValue: makeRepo() },
        {
          provide: getRepositoryToken(ContractorDocumentEntity),
          useValue: contractorDocsRepo,
        },
        { provide: getRepositoryToken(AuditEntity), useValue: makeRepo() },
        { provide: UsersService, useValue: usersService },
        {
          provide: AssignmentsService,
          useValue: { getAssignmentsForUser: jest.fn().mockResolvedValue([]) },
        },
      ],
    }).compile();

    service = module.get<ContractorService>(ContractorService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('returns clientName even when the contractor has zero mapped branches', async () => {
    usersService.findById.mockResolvedValue({
      id: 'ctr-1',
      clientId: 'client-1',
    });
    clientRepo.findOne.mockResolvedValue({
      id: 'client-1',
      clientName: 'Acme Corp',
    });
    branchContractorRepo.find.mockResolvedValue([]);

    const res = await service.getDashboard('ctr-1');

    expect(res).toEqual({
      clientId: 'client-1',
      clientName: 'Acme Corp',
      branches: [],
      rejectedDocs: 0,
      pendingReviewDocs: 0,
      monthSummary: null,
    });
  });

  it('scopes all-time doc counts by client, excludes rejected/expired from satisfied docs, and avoids fake 100% score when requiredCount is 0', async () => {
    usersService.findById.mockResolvedValue({
      id: 'ctr-1',
      clientId: 'client-1',
    });
    clientRepo.findOne.mockResolvedValue({
      id: 'client-1',
      clientName: 'Acme Corp',
    });
    branchContractorRepo.find.mockResolvedValue([{ branchId: 'b-1' }]);
    branchRepo.find.mockResolvedValue([{ id: 'b-1', branchName: 'Main' }]);
    branchContractorRepo.manager.query.mockResolvedValueOnce([
      { requiredCount: 0, uploadedDistinct: 0 },
    ]);
    contractorDocsRepo.manager.query
      .mockResolvedValueOnce([{ rejectedCount: 0, expiredCount: 0 }])
      .mockResolvedValueOnce([{ riskPoints: '0' }])
      .mockResolvedValueOnce([{ rejectedDocs: 2, pendingReviewDocs: 3 }]);

    const res = await service.getDashboard('ctr-1');

    expect(branchContractorRepo.manager.query).toHaveBeenCalledWith(
      expect.stringContaining("d.status NOT IN ('REJECTED', 'EXPIRED')"),
      expect.arrayContaining(['client-1', 'ctr-1']),
    );
    expect(contractorDocsRepo.manager.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('ao.audit_id'),
      expect.any(Array),
    );
    expect(contractorDocsRepo.manager.query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('AND client_id = $1'),
      ['client-1', 'ctr-1'],
    );
    expect(res.monthSummary).toMatchObject({
      documentScore: null,
      uploadPercent: null,
      requiredCount: 0,
    });
  });

  it('counts audit risk only from observations whose findings are published', async () => {
    usersService.findById.mockResolvedValue({
      id: 'ctr-1',
      clientId: 'client-1',
    });
    clientRepo.findOne.mockResolvedValue({ id: 'client-1', clientName: 'A' });
    branchContractorRepo.find.mockResolvedValue([{ branchId: 'b-1' }]);
    branchRepo.find.mockResolvedValue([{ id: 'b-1', branchName: 'Main' }]);
    branchContractorRepo.manager.query.mockResolvedValueOnce([
      { requiredCount: 0, uploadedDistinct: 0 },
    ]);
    contractorDocsRepo.manager.query
      .mockResolvedValueOnce([{ rejectedCount: 0, expiredCount: 0 }])
      .mockResolvedValueOnce([{ riskPoints: '0' }])
      .mockResolvedValueOnce([{ rejectedDocs: 0, pendingReviewDocs: 0 }]);

    await service.getDashboard('ctr-1');

    expect(contractorDocsRepo.manager.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining(publishedObservationSql('ao', 'a')),
      expect.any(Array),
    );
  });
});
