import * as ExcelJS from 'exceljs';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { PayrollProcessingService } from './payroll-processing.service';

/**
 * Which spreadsheet column each payroll value is read from.
 *
 * ExcelJS `eachCell` reports ONE-based column numbers, and the header map is
 * keyed by that number. The breakup importer then treated the same value as a
 * zero-based array index and added one to it, so every field was read from the
 * column to its right: the employee name arrived as the employee code, Basic
 * took HRA's amount, and the last column was dropped. The import reported
 * success with no errors.
 *
 * The attendance importer in the same file is correct — it keys by the same
 * one-based number and calls `getCell(col)` with no offset. Two conventions,
 * one file.
 */
describe('payroll breakup upload — column alignment', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'payroll-breakup-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A real .xlsx on disk, because the service reads one with ExcelJS. */
  async function writeSheet(
    rows: Array<Array<string | number>>,
    header: string[],
  ): Promise<string> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Breakup');
    ws.addRow(header);
    for (const r of rows) ws.addRow(r);
    const path = join(dir, `breakup-${Date.now()}-${Math.random()}.xlsx`);
    await wb.xlsx.writeFile(path);
    return path;
  }

  function makeService(components: string[], runStatus = 'DRAFT') {
    const savedRunEmps: any[] = [];
    const insertedValues: any[] = [];

    const runEmpRepo = {
      create: (v: any) => v,
      save: async (batch: any[]) => {
        const out = batch.map((b, i) => ({ ...b, id: `re-${i}` }));
        savedRunEmps.push(...out);
        return out;
      },
      find: async () => [],
    };

    const compValRepo = {
      createQueryBuilder: () => ({
        insert: () => ({
          values: (batch: any[]) => {
            insertedValues.push(...batch);
            return { orUpdate: () => ({ execute: async () => undefined }) };
          },
        }),
      }),
    };

    const manager = {
      getRepository: (entity: any) =>
        entity?.name === 'PayrollRunEmployeeEntity' ? runEmpRepo : compValRepo,
    };

    const run: any = {
      id: 'run-1',
      clientId: 'c1',
      branchId: 'b1',
      status: runStatus,
    };
    // Bound by name rather than constructor position: the parameter list has
    // changed under these tests before, and an index that silently shifts fails
    // in a way that looks like a product bug.
    const svc = new (PayrollProcessingService as any)();
    svc.runRepo = { findOne: async () => run, save: async (r: any) => r };
    svc.runEmpRepo = { find: async () => [] };
    svc.compRepo = {
      find: async () =>
        components.map((code) => ({ code, isActive: true, isRequired: false })),
    };
    svc.empRepo = { find: async () => [] };
    svc.ds = { transaction: async (cb: any) => cb(manager) };
    return { svc, savedRunEmps, insertedValues, run };
  }

  it.each([
    ['Test Only: Fixture', 'Example Employee'],
    ['Example Employee', 'SYNTHETIC TEST ONLY - Fixture'],
  ])(
    'rejects test-only workers from the master or sheet without saving the batch',
    async (name, uploadedName) => {
      const path = await writeSheet(
        [
          ['E001', 'Example One', 12000],
          ['E002', uploadedName, 500],
        ],
        ['Employee Code', 'Employee Name', 'Basic'],
      );
      const { svc, savedRunEmps, insertedValues } = makeService(['BASIC']);
      svc.empRepo.find = async () => [{ employeeCode: 'E002', name }];
      await expect(svc.uploadBreakup('run-1', { path })).rejects.toThrow(
        'Test-only employee E002',
      );
      expect(savedRunEmps).toHaveLength(0);
      expect(insertedValues).toHaveLength(0);
    },
  );

  it('does not interpret an employee code as a test marker when no name is provided', async () => {
    const path = await writeSheet(
      [['TEST_ONLY_1', 12000]],
      ['Employee Code', 'Basic'],
    );
    const { svc, savedRunEmps } = makeService(['BASIC']);
    await svc.uploadBreakup('run-1', { path });
    expect(savedRunEmps[0].employeeCode).toBe('TEST_ONLY_1');
  });
  it('reads each value from its own column, not the one to its right', async () => {
    const path = await writeSheet(
      [['E001', 'Example Employee', 15000, 6000]],
      ['Employee Code', 'Employee Name', 'Basic', 'HRA'],
    );

    const { svc, savedRunEmps, insertedValues } = makeService(['BASIC', 'HRA']);
    const res = await svc.uploadBreakup('run-1', { path } as any);

    expect(res.errors).toEqual([]);

    // The employee identity must come from its own columns.
    expect(savedRunEmps[0].employeeCode).toBe('E001');
    expect(savedRunEmps[0].employeeName).toBe('Example Employee');

    // …and each component from the column under its own header.
    const byCode = Object.fromEntries(
      insertedValues.map((v: any) => [v.componentCode, Number(v.amount)]),
    );
    expect(byCode).toEqual({ BASIC: 15000, HRA: 6000 });
  });

  describe('a batch with errors', () => {
    /**
     * Errors used to be collected and returned while the rows that caused them
     * were saved anyway — the caller got `imported: n` alongside complaints
     * about the data it had just accepted. The run then held values nobody
     * agreed to.
     */
    it('imports nothing when a row carries a negative amount', async () => {
      const path = await writeSheet(
        [
          ['E001', 'Good Row', 15000, 6000],
          ['E002', 'Bad Row', -500, 6000],
        ],
        ['Employee Code', 'Employee Name', 'Basic', 'HRA'],
      );

      const { svc, savedRunEmps, insertedValues } = makeService([
        'BASIC',
        'HRA',
      ]);

      await expect(svc.uploadBreakup('run-1', { path } as any)).rejects.toThrow(
        /nothing was imported/i,
      );

      // Including the row that was fine — a half-populated run is worse.
      expect(savedRunEmps).toHaveLength(0);
      expect(insertedValues).toHaveLength(0);
    });

    it('names the offending row and component', async () => {
      const path = await writeSheet(
        [['E002', 'Bad Row', -500, 6000]],
        ['Employee Code', 'Employee Name', 'Basic', 'HRA'],
      );
      const { svc } = makeService(['BASIC', 'HRA']);

      await expect(svc.uploadBreakup('run-1', { path } as any)).rejects.toThrow(
        /Row 2.*BASIC/s,
      );
    });

    it('rejects a duplicate employee code rather than importing one of them', async () => {
      const path = await writeSheet(
        [
          ['E001', 'First', 15000, 6000],
          ['E001', 'Second', 20000, 8000],
        ],
        ['Employee Code', 'Employee Name', 'Basic', 'HRA'],
      );
      const { svc, savedRunEmps } = makeService(['BASIC', 'HRA']);

      await expect(svc.uploadBreakup('run-1', { path } as any)).rejects.toThrow(
        /Duplicate employee code/i,
      );
      expect(savedRunEmps).toHaveLength(0);
    });

    it('says .xls is unsupported instead of failing inside the parser', async () => {
      // The endpoint advertises application/vnd.ms-excel, but ExcelJS cannot
      // read the legacy binary format at all.
      const path = await writeSheet(
        [['E001', 'Name', 1, 2]],
        ['Employee Code', 'Employee Name', 'Basic', 'HRA'],
      );
      const { svc } = makeService(['BASIC', 'HRA']);

      await expect(
        svc.uploadBreakup('run-1', { path, originalname: 'sheet.xls' } as any),
      ).rejects.toThrow(/.xls files are not supported/i);
    });
  });

  describe('which runs accept new input', () => {
    const sheet = () =>
      writeSheet(
        [['E001', 'Example', 15000, 6000]],
        ['Employee Code', 'Employee Name', 'Basic', 'HRA'],
      );

    it.each(['SUBMITTED', 'APPROVED', 'COMPLETED'])(
      'refuses an upload over a %s run',
      async (status) => {
        // The inputs would then disagree with the totals that were approved
        // and with payslips already issued, and the status stayed put so
        // nothing ever flagged it.
        const path = await sheet();
        const { svc, savedRunEmps } = makeService(['BASIC', 'HRA'], status);

        await expect(
          svc.uploadBreakup('run-1', { path } as any),
        ).rejects.toThrow(new RegExp(`run is "${status}"`));
        expect(savedRunEmps).toHaveLength(0);
      },
    );

    it.each(['DRAFT', 'REJECTED'])(
      'accepts an upload over a %s run',
      async (status) => {
        // REJECTED is editable on purpose: correcting the sheet is the point.
        const path = await sheet();
        const { svc, savedRunEmps } = makeService(['BASIC', 'HRA'], status);

        await svc.uploadBreakup('run-1', { path } as any);
        expect(savedRunEmps).toHaveLength(1);
      },
    );

    it('sends a PROCESSED run back to draft, because its totals are now stale', async () => {
      const path = await sheet();
      const { svc, run } = makeService(['BASIC', 'HRA'], 'PROCESSED');

      const res = await svc.uploadBreakup('run-1', { path } as any);

      expect(run.status).toBe('DRAFT');
      expect(res.warnings.join(' ')).toMatch(/returned to draft/i);
    });
  });

  it('does not silently drop the last column', async () => {
    // The off-by-one pushed the rightmost component past the end of the row,
    // so it vanished without an error — the failure mode that makes this
    // dangerous rather than merely wrong.
    const path = await writeSheet(
      [['E002', 'Second Worker', 20000, 8000, 1200]],
      ['Employee Code', 'Employee Name', 'Basic', 'HRA', 'Conveyance'],
    );

    const { svc, insertedValues } = makeService(['BASIC', 'HRA', 'CONVEYANCE']);
    await svc.uploadBreakup('run-1', { path } as any);

    const byCode = Object.fromEntries(
      insertedValues.map((v: any) => [v.componentCode, Number(v.amount)]),
    );
    expect(byCode).toEqual({ BASIC: 20000, HRA: 8000, CONVEYANCE: 1200 });
  });
  it('marks an explicit OT component as available when a breakup replaces attendance input', async () => {
    const { svc, insertedValues } = makeService(['OT_HOURS']);
    const path = await writeSheet([['E001', 0]], ['Employee Code', 'OT Hours']);
    await svc.uploadBreakup('run-1', { path } as any);
    expect(insertedValues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ componentCode: 'OT_HOURS', amount: '0' }),
        expect.objectContaining({
          componentCode: 'OT_HOURS_PRESENT',
          amount: '1',
        }),
      ]),
    );
  });
});
