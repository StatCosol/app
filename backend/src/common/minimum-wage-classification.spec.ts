import { normalizeWageClassification } from './minimum-wage-classification';

describe('Minimum-wage classification input', () => {
  it('keeps missing metadata unknown instead of assuming all occupations or zones', () => {
    expect(normalizeWageClassification({})).toEqual({
      zone: null,
      occupation: null,
      rateType: 'UNSPECIFIED',
    });
  });
  it('preserves official occupation wording and normalizes an explicit ALL', () => {
    expect(
      normalizeWageClassification({
        zone: ' all ',
        occupation: ' Welder / Fitter ',
        rateType: 'TOTAL',
      }),
    ).toEqual({
      zone: 'ALL',
      occupation: 'Welder / Fitter',
      rateType: 'TOTAL',
    });
  });
  it.each([
    { zone: 3 },
    { occupation: [] },
    { rateType: 'APPROVED' },
    { zone: 'x'.repeat(81) },
    { occupation: 'x'.repeat(161) },
  ])('rejects malformed classification %j', (input) => {
    expect(() => normalizeWageClassification(input as any)).toThrow();
  });
  it('retains BASIC_ONLY as an explicit non-total rate', () => {
    expect(
      normalizeWageClassification({ rateType: 'BASIC_ONLY' }).rateType,
    ).toBe('BASIC_ONLY');
  });
});
