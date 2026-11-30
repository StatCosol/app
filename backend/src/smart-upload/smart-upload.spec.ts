import { ForbiddenException, NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  AUTO_SELECT_CONFIDENCE,
  ClassificationOptions,
  parseClassification,
  periodFromFilename,
  suggestFromFilename,
} from './smart-upload-classifier';
import { SmartUploadClassifierService } from './smart-upload-classifier.service';
import {
  SmartUploadStagingService,
  STAGING_TTL_MS,
} from './smart-upload-staging.service';
import { SmartUploadService } from './smart-upload.service';
import type { ReqUser } from '../access/access-scope.service';

const B1 = '11111111-1111-4111-8111-111111111111';
const B2 = '22222222-2222-4222-8222-222222222222';
const OTHER_BRANCH = '99999999-9999-4999-8999-999999999999';
const CLIENT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_CLIENT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const opts: ClassificationOptions = {
  mode: 'BRANCH',
  branches: [
    { id: B1, name: 'Chennai Plant' },
    { id: B2, name: 'Hyderabad Office' },
  ],
  items: [
    {
      code: 'PF_ECR',
      name: 'PF ECR Challan',
      frequency: 'MONTHLY',
      branchIds: [B1, B2],
    },
    {
      code: 'ESI_HALF',
      name: 'ESI Half Yearly Return',
      frequency: 'HALF_YEARLY',
      branchIds: [B1, B2],
    },
    {
      code: 'FACTORY_ANNUAL',
      name: 'Factories Annual Return',
      frequency: 'YEARLY',
      branchIds: [B1],
    },
  ],
};

const PDF = Buffer.from('%PDF-1.4\n%fake\n');

describe('smart upload classification parsing', () => {
  it('accepts a confident, complete answer from the allowed lists', () => {
    const s = parseClassification(
      JSON.stringify({
        itemCode: 'PF_ECR',
        branchId: B2,
        periodYear: 2026,
        periodMonth: 4,
        confidence: 0.93,
        reason: 'ECR header shows wage month April 2026',
      }),
      opts,
    );
    expect(s).toMatchObject({
      itemCode: 'PF_ECR',
      frequency: 'MONTHLY',
      branchId: B2,
      periodYear: 2026,
      periodMonth: 4,
      periodQuarter: null,
      source: 'AI',
      preselected: true,
    });
    expect(s.confidence).toBeGreaterThanOrEqual(AUTO_SELECT_CONFIDENCE);
  });

  it('never throws on malformed replies and returns an unselected row', () => {
    for (const raw of ['not json', '', null, '[1,2]', '"x"']) {
      const s = parseClassification(raw, opts);
      expect(s.itemCode).toBeNull();
      expect(s.confidence).toBe(0);
      expect(s.preselected).toBe(false);
    }
  });

  it('drops item codes that are not on the caller checklist', () => {
    const s = parseClassification(
      JSON.stringify({
        itemCode: 'INVENTED_RETURN',
        branchId: B1,
        periodYear: 2026,
        periodMonth: 4,
        confidence: 0.99,
      }),
      opts,
    );
    expect(s.itemCode).toBeNull();
    expect(s.confidence).toBe(0);
    expect(s.preselected).toBe(false);
    expect(s.reason).toMatch(/not on your checklist/);
  });

  it('drops branches outside the caller scope and refuses to pre-select', () => {
    const s = parseClassification(
      JSON.stringify({
        itemCode: 'PF_ECR',
        branchId: OTHER_BRANCH,
        periodYear: 2026,
        periodMonth: 4,
        confidence: 0.99,
      }),
      opts,
    );
    expect(s.branchId).toBeNull();
    expect(s.preselected).toBe(false);
    expect(s.confidence).toBeLessThanOrEqual(0.3);
  });

  it('rejects an item paired with a branch it does not apply to', () => {
    const s = parseClassification(
      JSON.stringify({
        itemCode: 'FACTORY_ANNUAL',
        branchId: B2,
        periodYear: 2025,
        confidence: 0.95,
      }),
      opts,
    );
    expect(s.branchId).toBeNull();
    expect(s.preselected).toBe(false);
  });

  it('keeps only the period field that matches the frequency', () => {
    const s = parseClassification(
      JSON.stringify({
        itemCode: 'ESI_HALF',
        branchId: B1,
        periodYear: 2026,
        periodMonth: 3,
        periodHalf: 1,
        confidence: 0.9,
      }),
      opts,
    );
    expect(s).toMatchObject({
      periodHalf: 1,
      periodMonth: null,
      preselected: true,
    });
  });

  it('low confidence is never pre-selected', () => {
    const s = parseClassification(
      JSON.stringify({
        itemCode: 'PF_ECR',
        branchId: B1,
        periodYear: 2026,
        periodMonth: 4,
        confidence: AUTO_SELECT_CONFIDENCE - 0.01,
      }),
      opts,
    );
    expect(s.itemCode).toBe('PF_ECR');
    expect(s.preselected).toBe(false);
  });

  it('a confident but incomplete answer is capped and not pre-selected', () => {
    const s = parseClassification(
      JSON.stringify({
        itemCode: 'PF_ECR',
        branchId: B1,
        periodYear: 2026,
        confidence: 0.97,
      }),
      opts,
    );
    expect(s.periodMonth).toBeNull();
    expect(s.confidence).toBeLessThanOrEqual(0.5);
    expect(s.preselected).toBe(false);
  });
});

describe('filename fallback', () => {
  it('reads common period patterns', () => {
    expect(periodFromFilename('PF_ECR_2026-04.pdf')).toMatchObject({
      year: 2026,
      month: 4,
    });
    expect(periodFromFilename('ecr 04-2026.pdf')).toMatchObject({
      year: 2026,
      month: 4,
    });
    expect(periodFromFilename('ESI challan Sept 2025.pdf')).toMatchObject({
      year: 2025,
      month: 9,
    });
  });

  it('suggests from the file name but never pre-selects', () => {
    const s = suggestFromFilename('PF_ECR Chennai Plant Apr 2026.pdf', opts);
    expect(s).toMatchObject({
      source: 'FILENAME',
      itemCode: 'PF_ECR',
      branchId: B1,
      periodYear: 2026,
      periodMonth: 4,
      preselected: false,
    });
    expect(s.confidence).toBeLessThan(AUTO_SELECT_CONFIDENCE);
  });
});

describe('SmartUploadStagingService', () => {
  let dir: string;
  let staging: SmartUploadStagingService;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-stage-'));
    process.env.SMART_UPLOAD_STAGING_DIR = dir;
    staging = new SmartUploadStagingService();
  });
  afterEach(() => {
    delete process.env.SMART_UPLOAD_STAGING_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('removes expired batches and keeps live ones', () => {
    const old = staging.createBatch({
      ownerUserId: 'u1',
      mode: 'BRANCH',
      clientId: CLIENT,
      now: new Date(Date.now() - STAGING_TTL_MS - 1000),
    });
    staging.addFile(old, {
      originalName: 'a.pdf',
      mimetype: 'application/pdf',
      size: PDF.length,
      buffer: PDF,
    });
    staging.save(old);
    const live = staging.createBatch({
      ownerUserId: 'u1',
      mode: 'BRANCH',
      clientId: CLIENT,
    });

    expect(staging.cleanupExpired()).toBe(1);
    expect(fs.existsSync(path.join(dir, old.id))).toBe(false);
    expect(fs.existsSync(path.join(dir, live.id))).toBe(true);
  });

  it('hides batches from other users and after expiry', () => {
    const b = staging.createBatch({
      ownerUserId: 'u1',
      mode: 'BRANCH',
      clientId: CLIENT,
    });
    expect(() => staging.load(b.id, 'someone-else')).toThrow(NotFoundException);
    expect(staging.load(b.id, 'u1').id).toBe(b.id);
    expect(() =>
      staging.load(b.id, 'u1', new Date(Date.now() + STAGING_TTL_MS + 1)),
    ).toThrow(NotFoundException);
    expect(fs.existsSync(path.join(dir, b.id))).toBe(false);
  });

  it('refuses path-like batch ids', () => {
    expect(() => staging.load('../../etc', 'u1')).toThrow(NotFoundException);
  });
});

describe('SmartUploadService', () => {
  let dir: string;
  let staging: SmartUploadStagingService;
  let branchCompliance: {
    getApplicableItemsForBranch: jest.Mock;
    uploadDocument: jest.Mock;
    crmUploadOnBehalf: jest.Mock;
  };
  let aiCore: {
    isReady: jest.Mock;
    completeWithTracking: jest.Mock;
    getConfig: jest.Mock;
  };
  let dataSource: { query: jest.Mock };
  let crmAssigned: boolean;
  let svc: SmartUploadService;

  const branchUser: ReqUser = {
    id: 'u-branch',
    userId: 'u-branch',
    roleCode: 'CLIENT',
    email: 'b@example.test',
    clientId: CLIENT,
    userType: 'BRANCH',
    employeeId: null,
    branchIds: [B1],
    assignedClientIds: [],
  };
  const crmUser: ReqUser = {
    ...branchUser,
    id: 'u-crm',
    userId: 'u-crm',
    roleCode: 'CRM',
    clientId: null,
    userType: null,
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-svc-'));
    process.env.SMART_UPLOAD_STAGING_DIR = dir;
    staging = new SmartUploadStagingService();
    crmAssigned = true;
    dataSource = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        if (sql.includes('client_assignments_current'))
          return crmAssigned && params[0] === CLIENT ? [{ '?column?': 1 }] : [];
        if (sql.includes('crm_on_behalf_enabled'))
          return [{ crm_on_behalf_enabled: true }];
        if (sql.includes('FROM client_branches b')) {
          // Branch user is mapped to B1 only; CRM sees the whole client.
          if (sql.includes('user_branches'))
            return [
              {
                id: B1,
                name: 'Chennai Plant',
                stateCode: 'TN',
                type: 'FACTORY',
              },
            ];
          return [
            { id: B1, name: 'Chennai Plant', stateCode: 'TN', type: 'FACTORY' },
            {
              id: B2,
              name: 'Hyderabad Office',
              stateCode: 'TS',
              type: 'OFFICE',
            },
          ];
        }
        return [];
      }),
    };
    branchCompliance = {
      getApplicableItemsForBranch: jest.fn(async () => [
        {
          returnCode: 'PF_ECR',
          returnName: 'PF ECR Challan',
          frequency: 'MONTHLY',
          lawArea: 'PF',
          uploadRequired: true,
        },
      ]),
      uploadDocument: jest.fn(async () => ({ id: 'doc-1' })),
      crmUploadOnBehalf: jest.fn(async () => ({ id: 'doc-crm' })),
    };
    aiCore = {
      isReady: jest.fn(async () => true),
      completeWithTracking: jest.fn(async () => ({
        content: JSON.stringify({
          itemCode: 'PF_ECR',
          branchId: B1,
          periodYear: 2026,
          periodMonth: 4,
          confidence: 0.95,
          reason: 'ECR for April',
        }),
        model: 'test-model',
        promptTokens: 10,
        completionTokens: 5,
      })),
      getConfig: jest.fn(async () => null),
    };
    const requestLog = {
      createRequest: jest.fn(async () => ({ id: 'req-1' })),
      completeRequest: jest.fn(async () => ({})),
      failRequest: jest.fn(async () => undefined),
    };
    const classifier = new SmartUploadClassifierService(
      aiCore as never,
      requestLog as never,
      { logUsage: jest.fn(async () => undefined) } as never,
    );
    svc = new SmartUploadService(
      dataSource as never,
      branchCompliance as never,
      {} as never,
      {} as never,
      classifier,
      staging,
      { log: jest.fn(async () => undefined) } as never,
    );
  });
  afterEach(() => {
    delete process.env.SMART_UPLOAD_STAGING_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const pdfFile = (name = 'ecr_apr_2026.pdf') => ({
    originalname: name,
    mimetype: 'application/pdf',
    size: PDF.length,
    buffer: PDF,
  });

  it('staging classifies but never files anything', async () => {
    const view = await svc.stage(branchUser, [pdfFile()], {});
    expect(view.files).toHaveLength(1);
    expect(view.files[0].suggestion).toMatchObject({
      itemCode: 'PF_ECR',
      branchId: B1,
      preselected: true,
    });
    expect(view.options.branches.map((b) => b.id)).toEqual([B1]);
    expect(branchCompliance.uploadDocument).not.toHaveBeenCalled();
    expect(branchCompliance.crmUploadOnBehalf).not.toHaveBeenCalled();
  });

  it('only offers the model the caller checklist and branches', async () => {
    await svc.stage(branchUser, [pdfFile()], {});
    const system: string = aiCore.completeWithTracking.mock.calls[0][0];
    expect(system).toContain('PF_ECR');
    expect(system).toContain(B1);
    expect(system).not.toContain(B2);
  });

  it('falls back to filename hints when AI is off', async () => {
    aiCore.isReady.mockResolvedValue(false);
    const view = await svc.stage(
      branchUser,
      [pdfFile('PF ECR Apr 2026.pdf')],
      {},
    );
    expect(aiCore.completeWithTracking).not.toHaveBeenCalled();
    expect(view.aiAvailable).toBe(false);
    expect(view.files[0].suggestion).toMatchObject({
      source: 'FILENAME',
      itemCode: 'PF_ECR',
      preselected: false,
    });
  });

  it('falls back to filename hints when the model fails', async () => {
    aiCore.completeWithTracking.mockResolvedValue(null);
    const view = await svc.stage(branchUser, [pdfFile()], {});
    expect(view.files[0].suggestion?.source).toBe('FILENAME');
    expect(view.files[0].suggestion?.preselected).toBe(false);
  });

  it('marks a spoofed file invalid without failing the batch', async () => {
    const view = await svc.stage(
      branchUser,
      [
        pdfFile(),
        {
          originalname: 'evil.pdf',
          mimetype: 'application/pdf',
          size: 4,
          buffer: Buffer.from('MZ\x90\x00'),
        },
      ],
      {},
    );
    expect(view.files.map((f) => f.status)).toEqual(['STAGED', 'INVALID']);
  });

  it('refuses a branch hint outside the caller scope', async () => {
    await expect(
      svc.stage(branchUser, [pdfFile()], { branchId: B2 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses another client for branch users and unassigned clients for CRM', async () => {
    await expect(
      svc.stage(branchUser, [pdfFile()], { companyId: OTHER_CLIENT }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.stage(crmUser, [pdfFile()], { companyId: OTHER_CLIENT }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('files confirmed rows through the existing upload path', async () => {
    const view = await svc.stage(branchUser, [pdfFile()], {});
    const res = await svc.commit(branchUser, view.batchId, {
      items: [
        {
          fileId: view.files[0].id,
          action: 'FILE',
          itemCode: 'PF_ECR',
          branchId: B1,
          periodYear: 2026,
          periodMonth: 4,
          periodQuarter: 2,
        },
      ],
    });
    expect(res.filed).toBe(1);
    expect(branchCompliance.uploadDocument).toHaveBeenCalledWith(
      branchUser,
      {
        branchId: B1,
        returnCode: 'PF_ECR',
        frequency: 'MONTHLY',
        periodYear: 2026,
        periodMonth: 4,
        remarks: undefined,
      },
      expect.objectContaining({ originalname: 'ecr_apr_2026.pdf' }),
    );
    // Batch is finished, so its folder is gone.
    expect(fs.existsSync(path.join(dir, view.batchId))).toBe(false);
  });

  it('cannot file into another branch or an item outside the checklist', async () => {
    const view = await svc.stage(branchUser, [pdfFile(), pdfFile('b.pdf')], {});
    const res = await svc.commit(branchUser, view.batchId, {
      items: [
        {
          fileId: view.files[0].id,
          action: 'FILE',
          itemCode: 'PF_ECR',
          branchId: B2,
          periodYear: 2026,
          periodMonth: 4,
        },
        {
          fileId: view.files[1].id,
          action: 'FILE',
          itemCode: 'SOMETHING_ELSE',
          branchId: B1,
          periodYear: 2026,
          periodMonth: 4,
        },
      ],
    });
    expect(res.failed).toBe(2);
    expect(res.results[0].error).toMatch(/outside your scope/);
    expect(res.results[1].error).toMatch(/from your list/);
    expect(branchCompliance.uploadDocument).not.toHaveBeenCalled();
  });

  it('rejected rows are discarded and never filed', async () => {
    const view = await svc.stage(branchUser, [pdfFile()], {});
    const res = await svc.commit(branchUser, view.batchId, {
      items: [{ fileId: view.files[0].id, action: 'REJECT' }],
    });
    expect(res.rejected).toBe(1);
    expect(branchCompliance.uploadDocument).not.toHaveBeenCalled();
  });

  it('another user cannot see or commit the batch', async () => {
    const view = await svc.stage(branchUser, [pdfFile()], {});
    const other = { ...branchUser, id: 'u-other', userId: 'u-other' };
    await expect(svc.getBatch(other, view.batchId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      svc.commit(other, view.batchId, {
        items: [{ fileId: view.files[0].id, action: 'FILE' }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('CRM files on behalf of the staged client only', async () => {
    const view = await svc.stage(crmUser, [pdfFile()], { companyId: CLIENT });
    expect(view.options.branches).toHaveLength(2);
    crmAssigned = false; // assignment removed after staging
    await expect(
      svc.commit(crmUser, view.batchId, {
        items: [
          {
            fileId: view.files[0].id,
            action: 'FILE',
            itemCode: 'PF_ECR',
            branchId: B1,
            periodYear: 2026,
            periodMonth: 4,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(branchCompliance.crmUploadOnBehalf).not.toHaveBeenCalled();
  });
});
