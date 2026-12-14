import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { releaseBlockers } from './payroll-precheck-panel.component';

describe('Release blockers', () => {
  it('groups only unresolved high findings even with PF and ESI advisories', () => {
    const bank = { severity: 'HIGH', acknowledged: false, ruleCode: 'BANK_MISSING' } as const;
    expect(releaseBlockers([
      bank, bank, { ...bank, acknowledged: true },
      { ...bank, ruleCode: 'MIN_WAGE_SHORTFALL' },
      { ...bank, severity: 'MEDIUM', ruleCode: 'PF_WITHOUT_UAN' },
      { ...bank, severity: 'LOW', ruleCode: 'ESI_WITHOUT_NUMBER' },
    ])).toEqual([{ code: 'BANK_MISSING', count: 2 }, { code: 'MIN_WAGE_SHORTFALL', count: 1 }]);
  });
});
