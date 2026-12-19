import * as ExcelJS from 'exceljs';
import { readFile, realpath, stat } from 'node:fs/promises';
jest.mock('node:fs/promises', () => ({
  ...jest.requireActual('node:fs/promises'),
  readFile: jest.fn(),
  realpath: jest.fn(),
  stat: jest.fn(),
}));
import { ContractorDocumentsService } from './contractor-documents.service';
import { ContractorComputationService } from './contractor-computation.service';

describe('contractor monthly evidence reuse', () => {
  const user = {
    id: 'vendor',
    clientId: 'company',
    roleCode: 'CONTRACTOR',
  } as any;
  const audit = {
    branchId: 'unit',
    auditType: 'CONTRACTOR',
    periodCode: '2026-9',
    auditCode: 'A1',
  };
  async function queryFor(record: unknown) {
    const qb: any = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    const findOne = jest.fn().mockResolvedValue(record);
    const service = new ContractorDocumentsService(
      { createQueryBuilder: () => qb } as any,
      {} as any,
      { findOne } as any,
      {} as any,
      {} as any,
    );
    await service.contractorList(user, {
      auditId: '11111111-1111-4111-8111-111111111111',
    });
    expect(findOne).toHaveBeenCalledWith({
      where: {
        id: '11111111-1111-4111-8111-111111111111',
        clientId: 'company',
        contractorUserId: 'vendor',
      },
    });
    return qb.andWhere.mock.calls;
  }
  it('includes only unassigned monthly records for the same deployment and month', async () => {
    const calls = await queryFor(audit);
    expect(calls).toContainEqual([
      expect.stringContaining(
        'd.audit_id IS NULL AND d.observation_id IS NULL',
      ),
      {
        auditId: '11111111-1111-4111-8111-111111111111',
        deployment: 'unit',
        auditMonth: '2026-09',
      },
    ]);
    expect(calls.at(-1)[0]).toContain('d.file_name');
  });
  it.each([
    null,
    { ...audit, branchId: null },
    { ...audit, periodCode: '2026-Q1' },
    { ...audit, notes: 'TEST ONLY audit' },
  ])('does not supplement ambiguous or test assignments', async (record) => {
    expect((await queryFor(record)).at(-1)).toEqual([
      'd.audit_id = :auditId',
      { auditId: '11111111-1111-4111-8111-111111111111' },
    ]);
  });
  it('does not fall back to file bytes when the supplied saved id is out of scope', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const service = Object.assign(
      Object.create(ContractorComputationService.prototype),
      { computationRepo: { manager: { query } } },
    );
    await expect(
      service.uploadAttendanceExcel(
        user,
        { uploadId: 'saved', periodMonth: '2026-09', branchId: 'unit' },
        { buffer: Buffer.from('ignored') },
      ),
    ).rejects.toThrow('No eligible');
    expect(query.mock.calls[0][1]).toEqual([
      'saved',
      'company',
      'vendor',
      'unit',
      '2026-09',
    ]);
    expect(query.mock.calls[0][0]).toContain('REJECTED');
  });

  it('reads the saved workbook once and submits its rows for branch approval, ignoring replacement bytes', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Test');
    sheet.addRow(['employee_code', 'days_worked']);
    sheet.addRow(['LOCAL-1', 24]);
    const bytes = await workbook.xlsx.writeBuffer();
    (realpath as jest.Mock).mockImplementation((path: string) =>
      Promise.resolve(path),
    );
    (stat as jest.Mock).mockResolvedValue({ size: bytes.byteLength });
    (readFile as jest.Mock).mockResolvedValue(Buffer.from(bytes));
    const query = jest
      .fn()
      .mockResolvedValue([{ file_path: 'fixture/month.xlsx' }]);
    const computeMcdRows = jest.fn().mockResolvedValue({ total: 1 });
    const service = Object.assign(
      Object.create(ContractorComputationService.prototype),
      { computationRepo: { manager: { query } }, computeMcdRows },
    );
    await service.uploadAttendanceExcel(
      user,
      {
        uploadId: 'saved',
        periodMonth: '2026-09',
        branchId: 'unit',
        reuseOnly: 'true',
      },
      { buffer: Buffer.from('ignored') },
    );
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(computeMcdRows).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        uploadId: 'saved',
        branchId: 'unit',
        periodMonth: '2026-09',
        savedPath: 'fixture/month.xlsx',
        reuseOnly: true,
        rows: [
          expect.objectContaining({
            employee_code: 'LOCAL-1',
            days_worked: 24,
          }),
        ],
      }),
    );
  });
});
