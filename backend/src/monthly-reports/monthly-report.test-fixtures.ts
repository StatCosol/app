import { ClientMonthFacts } from './monthly-report.facts';

/** Shared spec fixture (not used at runtime). */
export function sampleFacts(
  over: Partial<ClientMonthFacts> = {},
): ClientMonthFacts {
  return {
    kind: 'CLIENT',
    clientId: 'c1',
    clientName: 'Demo Manufacturing',
    period: '2026-11',
    periodLabel: 'November 2026',
    asOf: '2026-12-01',
    complianceScore: 82.5,
    previousScore: 75,
    scoreChange: 7.5,
    items: { total: 40, onTime: 33, late: 4, missed: 3 },
    byBranch: [],
    openCorrections: { total: 6, critical: 1, high: 2 },
    audits: { completed: 2, keyFindings: [] },
    expiries: { windowDays: 60, next60Days: 3, items: [] },
    returns: { due: 12, filed: 11, filedOnTime: 10 },
    helpdesk: {
      tickets: 9,
      withSla: 8,
      metSla: 7,
      slaPercent: 87.5,
      openBreached: 1,
    },
    payroll: { runs: 1, onTime: 1, onTimePercent: 100 },
    trend: [],
    sections: [],
    ...over,
  };
}
