import { COMPLIANCE_NEWS_SOURCES } from '../client-contacts/client-comms-cron.service';
import { isHostAllowed } from './law-fetch-guard';

export interface LawSourceSeed {
  code: string;
  label: string;
  url: string;
  kind: 'LISTING' | 'DOCUMENT';
  category: 'CENTRAL' | 'STATE' | 'EPFO' | 'ESIC' | 'GAZETTE';
  stateCode: string | null;
}

/** Codes in the compliance-news list that are not labour-law sources. */
const NOT_LABOUR = new Set(['FSSAI_NOTIFICATIONS', 'FSSAI_ADVISORIES']);

function categoryFor(code: string): LawSourceSeed['category'] {
  if (code === 'EPFO') return 'EPFO';
  if (code === 'ESIC') return 'ESIC';
  if (code === 'CENTRAL_LABOUR') return 'CENTRAL';
  return 'STATE';
}

/**
 * Seeded from the official listing pages the compliance-news monitor already
 * reads, plus the central Gazette. Only hosts that pass the default allow-list
 * are seeded; an Admin can add the rest after allow-listing their host.
 * Seeds are inserted once (ON CONFLICT DO NOTHING): an Admin's deactivation
 * or edit is never undone by a restart.
 */
export const LAW_SOURCE_SEEDS: LawSourceSeed[] = (
  [
    ...COMPLIANCE_NEWS_SOURCES.filter((s) => !NOT_LABOUR.has(s.code)).map(
      (s): LawSourceSeed => {
        const m = s.code.match(/^([A-Z]+)_LABOUR$/);
        const stateCode = m && m[1] !== 'CENTRAL' ? m[1] : null;
        return {
          code: s.code,
          label: s.label,
          url: s.url,
          kind: 'LISTING',
          category: categoryFor(s.code),
          stateCode: stateCode && stateCode.length <= 3 ? stateCode : null,
        };
      },
    ),
    {
      code: 'EGAZETTE_EXTRAORDINARY',
      label: 'Gazette of India (eGazette)',
      url: 'https://egazette.gov.in/',
      kind: 'LISTING',
      category: 'GAZETTE',
      stateCode: null,
    },
    {
      code: 'CLC_MINIMUM_WAGES',
      label: 'Chief Labour Commissioner (Central) — Minimum Wages',
      url: 'https://clc.gov.in/clc/min-wages',
      kind: 'LISTING',
      category: 'CENTRAL',
      stateCode: null,
    },
  ] as LawSourceSeed[]
).filter((s) => {
  try {
    return isHostAllowed(new URL(s.url).hostname);
  } catch {
    return false;
  }
});
