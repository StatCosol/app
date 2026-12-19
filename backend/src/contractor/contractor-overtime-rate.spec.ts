import * as ExcelJS from 'exceljs';
import {
  calculateRateCard,
  calculateRateCardSegments,
  ContractorRateCard,
  validateRateCard,
} from './contractor-rate-card';
import { ContractorComputationService } from './contractor-computation.service';

const card = (
  overtimeRate?: ContractorRateCard['overtimeRate'],
  withHourly = true,
): ContractorRateCard => ({
  divisor: 26,
  rounding: 'RUPEE',
  ...(overtimeRate ? { overtimeRate } : {}),
  components: [
    {
      code: 'BASIC_DA',
      label: 'Basic + DA',
      category: 'EARNING',
      method: 'FIXED',
      value: 15600,
      prorate: true,
    },
    ...(withHourly
      ? [
          {
            code: 'OT',
            label: 'Overtime',
            category: 'EARNING' as const,
            method: 'HOURLY' as const,
            value: 75,
            prorate: false,
          },
        ]
      : []),
  ],
});

describe('quotation overtime rate: single or double', () => {
  it('pays the hourly rate once when the option is absent or SINGLE', () => {
    expect(calculateRateCard(card(), 26, [], 10).amounts.OT).toBe(750);
    expect(calculateRateCard(card('SINGLE'), 26, [], 10).amounts.OT).toBe(750);
  });

  it('pays twice the hourly rate when the option is DOUBLE', () => {
    const result = calculateRateCard(card('DOUBLE'), 26, [], 10);
    expect(result.amounts.OT).toBe(1500);
    expect(result.earnings).toBe(15600 + 1500);
    expect(result.billingTotal).toBe(15600 + 1500);
  });

  it('leaves the regular wage untouched and pays nothing for zero hours', () => {
    const result = calculateRateCard(card('DOUBLE'), 13, [], 0);
    expect(result.amounts.BASIC_DA).toBe(7800);
    expect(result.amounts.OT).toBe(0);
  });

  it('applies each quotation revision its own option within a month', () => {
    const result = calculateRateCardSegments([
      { card: card('DOUBLE'), days: 13, hours: 4 },
      { card: card('SINGLE'), days: 13, hours: 2 },
    ]);
    expect(result.amounts.OT).toBe(4 * 75 * 2 + 2 * 75);
  });

  it('refuses an unknown option', () => {
    expect(() =>
      validateRateCard({ ...card(), overtimeRate: 'TRIPLE' }),
    ).toThrow('Overtime rate must be SINGLE or DOUBLE');
  });

  it('refuses DOUBLE on a card with no hourly-rate line', () => {
    expect(() => validateRateCard(card('DOUBLE', false))).toThrow(
      'Double overtime needs an hourly-rate line',
    );
    expect(() => validateRateCard(card('SINGLE', false))).not.toThrow();
  });
});

describe('quotation sheet overtime_rate column', () => {
  const HEAD = [
    'skill_category',
    'designation',
    'effective_from',
    'effective_to',
    'divisor',
    'rounding',
    'component_code',
    'label',
    'category',
    'method',
    'value',
    'basis',
    'ceiling',
    'prorate',
    'formula',
    'billable',
  ];
  const line = (
    code: string,
    method: string,
    value: number,
    prorate: string,
    rate: string | undefined,
  ) => [
    'SKILLED',
    'GUARD',
    '',
    '',
    '',
    'RUPEE',
    code,
    code,
    'EARNING',
    method,
    value,
    '',
    '',
    prorate,
    '',
    '',
    rate,
  ];
  function normalize(
    rates: Array<string | undefined>,
    withColumn = true,
  ): ContractorRateCard {
    const sheet = new ExcelJS.Workbook().addWorksheet('Components');
    sheet.addRow(withColumn ? [...HEAD, 'overtime_rate'] : HEAD);
    const rows = [
      line('BASIC_DA', 'FIXED', 15600, 'yes', rates[0]),
      line('OT', 'HOURLY', 75, 'no', rates[1]),
    ];
    for (const r of rows) sheet.addRow(withColumn ? r : r.slice(0, 16));
    const svc = Object.create(ContractorComputationService.prototype);
    const out: ExcelJS.Worksheet = svc.normalizeQuotationSheet(
      sheet,
      '2026-10-01',
    );
    return JSON.parse(out.getRow(2).getCell(5).value as string);
  }

  it('stores DOUBLE and calculates at twice the rate', () => {
    const result = normalize(['double', 'DOUBLE']);
    expect(result.overtimeRate).toBe('DOUBLE');
    expect(
      calculateRateCard({ ...result, divisor: 26 }, 26, [], 10).amounts.OT,
    ).toBe(1500);
  });

  it('treats a blank or missing column as single', () => {
    expect(normalize(['', '']).overtimeRate).toBeUndefined();
    expect(normalize(['SINGLE', '']).overtimeRate).toBeUndefined();
    expect(normalize([], false).overtimeRate).toBeUndefined();
  });

  it('refuses rows of one designation that disagree', () => {
    expect(() => normalize(['DOUBLE', 'SINGLE'])).toThrow(
      'same divisor, rounding, overtime rate and end date',
    );
  });

  it('refuses a value other than SINGLE or DOUBLE', () => {
    expect(() => normalize(['TRIPLE', 'TRIPLE'])).toThrow(
      'Overtime rate must be SINGLE, DOUBLE or blank',
    );
  });
});
