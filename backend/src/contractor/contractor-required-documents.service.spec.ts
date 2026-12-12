import { ContractorRequiredDocumentsService } from './contractor-required-documents.service';

describe('Contractor monthly checklist branch scope', () => {
  function setup() {
    const required = [
      { id: 'a-extra', docType: 'EXTRA', branchId: 'a' },
      { id: 'b-extra', docType: 'EXTRA', branchId: 'b' },
      { id: 'global', docType: 'GLOBAL_EXTRA', branchId: null },
    ];
    const uploads = [
      {
        id: 'upload-a',
        doc_type: 'WAGE_REGISTER',
        branch_id: 'a',
        status: 'APPROVED',
      },
      {
        id: 'extra-a',
        doc_type: 'EXTRA',
        branch_id: 'a',
        status: 'PENDING_REVIEW',
      },
      {
        id: 'unassigned',
        doc_type: 'PF_CHALLAN',
        branch_id: null,
        status: 'APPROVED',
      },
    ];
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ exists: 1 }])
      .mockResolvedValue(uploads);
    const repo = {
      find: jest.fn().mockResolvedValue(required),
      manager: { query },
    };
    const mappings = {
      find: jest.fn().mockResolvedValue([{ branchId: 'a' }, { branchId: 'b' }]),
    };
    const service = new ContractorRequiredDocumentsService(
      repo as any,
      {} as any,
      mappings as any,
    );
    return { service, mappings, query };
  }

  it('keeps standards and custom requirements separate for each mapped branch', async () => {
    const { service, mappings } = setup();
    const result = await service.getContractorChecklist(
      'contractor',
      'client',
      '2026-08',
    );
    expect(mappings.find).toHaveBeenCalledWith({
      where: { contractorUserId: 'contractor', clientId: 'client' },
      select: ['branchId'],
    });
    expect(result.items).toHaveLength(16);
    expect(new Set(result.items.map((i) => i.id)).size).toBe(16);
    for (const type of ['WAGE_REGISTER', 'EXTRA']) {
      expect(
        result.items.find((i) => i.docType === type && i.branchId === 'a')
          ?.uploaded,
      ).toBe(true);
      expect(
        result.items.find((i) => i.docType === type && i.branchId === 'b')
          ?.uploaded,
      ).toBe(false);
    }
    expect(
      result.items
        .filter((i) => i.docType === 'PF_CHALLAN')
        .every((i) => !i.uploaded),
    ).toBe(true);
  });

  it('returns only the selected branch without accepting another branch upload', async () => {
    const { service } = setup();
    const result = await service.getContractorChecklist(
      'contractor',
      'client',
      '2026-08',
      'b',
    );
    expect(result.items).toHaveLength(8);
    expect(result.items.every((i) => i.branchId === 'b' && !i.uploaded)).toBe(
      true,
    );
  });

  it('requires invoices without audits and adds scheduled evidence only for its branch', async () => {
    const { service, query } = setup();
    query
      .mockResolvedValueOnce([
        {
          doc_type: 'MUSTER_ROLL_REGISTER',
          branch_id: 'a',
          id: 'one',
          status: 'APPROVED',
        },
      ])
      .mockResolvedValueOnce([
        {
          branch_id: 'b',
          audit_code: 'A-1',
          empty: false,
          doc_type: 'CUSTOM_PROOF',
          item_label: 'Specific proof',
        },
      ]);
    const result = await service.getContractorChecklist(
      'contractor',
      'client',
      '2026-08',
      undefined,
      true,
    );
    expect(result.items).toHaveLength(19);
    expect(
      result.items.find(
        (i) => i.branchId === 'a' && i.docType === 'MUSTER_ROLL',
      )?.uploaded,
    ).toBe(true);
    expect(
      result.items.filter((i) => i.docType === 'CONTRACTOR_BILL'),
    ).toHaveLength(2);
    expect(result.items.filter((i) => i.docType === 'CUSTOM_PROOF')).toEqual([
      expect.objectContaining({
        branchId: 'b',
        label: 'Specific proof',
        isRequired: true,
        auditCodes: ['A-1'],
      }),
    ]);
    expect(
      result.additional?.some((i) => i.docType === 'MUSTER_ROLL_REGISTER'),
    ).toBe(false);
    expect(query.mock.calls[2][1]).toEqual([
      'contractor',
      'client',
      ['a', 'b'],
      '2026-08',
      '2026-8',
    ]);
  });
});
