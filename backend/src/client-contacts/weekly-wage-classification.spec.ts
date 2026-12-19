import { ClientCommsCronService } from './client-comms-cron.service';

describe('Weekly wage classification content', () => {
  const service = Object.create(ClientCommsCronService.prototype);
  const rate = {
    stateCode: 'ZZ',
    skillCategory: 'SKILLED',
    scheduledEmployment: 'Synthetic schedule',
    zone: 'III',
    occupation: 'Welder <script>',
    rateType: 'TOTAL',
    monthlyWage: 12345,
    dailyWage: 475,
    effectiveFrom: '2026-11-01',
    effectiveTo: null,
    source: 'Synthetic source',
  };
  it('shows zone, occupation and total basis with escaped text', () => {
    const html = service.renderMinimumWageDigest([rate]);
    expect(html).toContain('Zone: III');
    expect(html).toContain('Welder &lt;script&gt;');
    expect(html).toContain('Monthly total');
    expect(html).toContain('including applicable VDA');
    expect(html).toContain('Publication alone does not apply');
    expect(html).not.toContain('<script>');
  });
  it('never labels a basic-only or unknown row as a verified total', () => {
    const basic = service.renderMinimumWageDigest([
      { ...rate, rateType: 'BASIC_ONLY' },
    ]);
    expect(basic).toContain('Monthly basic only');
    expect(basic).toContain('VDA not included');
    expect(basic).not.toContain('Verified total');
    const unknown = service.renderMinimumWageDigest([
      { ...rate, rateType: 'UNSPECIFIED', zone: null, occupation: null },
    ]);
    expect(unknown).toContain('Rate basis unverified');
    expect(unknown).toContain('Zone: Unverified');
    expect(unknown).not.toContain('Monthly total');
  });
  it('does not add a wage block when there are no published totals', () => {
    expect(service.renderMinimumWageDigest([])).toBe('');
  });
});
