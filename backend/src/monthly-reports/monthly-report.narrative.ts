import { MonthFacts } from './monthly-report.facts';

export interface Narrative {
  whatChanged: string;
  atRisk: string;
  nextSteps: string;
}
export const NARRATIVE_KEYS: Array<keyof Narrative> = [
  'whatChanged',
  'atRisk',
  'nextSteps',
];

/** Every number written in a piece of text (1,234 / 12.5 / 2026-11 / 10%). */
export function extractNumbers(text: string): string[] {
  return (String(text || '').match(/\d[\d,]*(?:\.\d+)?/g) || []).map((x) =>
    normalise(x),
  );
}
function normalise(x: string): string {
  const v = Number(x.replace(/,/g, ''));
  return Number.isFinite(v) ? String(Math.round(v * 10) / 10) : x;
}

/** All numbers that appear anywhere in the facts (values, labels, dates). */
export function allowedNumbers(facts: MonthFacts): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (v === null || v === undefined) return;
    if (typeof v === 'number') {
      out.add(normalise(String(v)));
      out.add(normalise(String(Math.abs(v))));
    } else if (typeof v === 'string')
      extractNumbers(v).forEach((x) => out.add(x));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(facts);
  return out;
}

/** Numbers in `text` that are not backed by the facts. Empty = safe. */
export function unsupportedNumbers(
  text: string,
  allowed: Set<string>,
): string[] {
  return extractNumbers(text).filter((x) => !allowed.has(x));
}

const f = (v: number | null, suffix = '%') =>
  v === null ? 'not available' : `${v}${suffix}`;

/** Deterministic prose used when AI is off or a paragraph fails the guard. */
export function templateNarrative(facts: MonthFacts): Narrative {
  const who = facts.kind === 'CLIENT' ? facts.clientName : 'Across all clients';
  const change =
    facts.scoreChange === null
      ? ''
      : facts.scoreChange === 0
        ? ', unchanged from the previous month'
        : `, ${facts.scoreChange > 0 ? 'up' : 'down'} ${Math.abs(facts.scoreChange)} points from the previous month`;
  const whatChanged =
    `${who}: the compliance score for ${facts.periodLabel} was ${f(facts.complianceScore)}${change}. ` +
    `${facts.items.onTime} of ${facts.items.total} compliance items were completed on time, ${facts.items.late} late and ${facts.items.missed} missed. ` +
    `${facts.returns.filed} of ${facts.returns.due} returns were filed and ${facts.audits.completed} audits were completed.`;
  const risk = [
    `${facts.openCorrections.total} audit corrections remain open (${facts.openCorrections.critical} critical, ${facts.openCorrections.high} high).`,
    `${facts.expiries.next60Days} registrations expire in the next 60 days.`,
    `${facts.helpdesk.openBreached} helpdesk tickets are open past their SLA.`,
    ...facts.sections
      .map((s) => s.riskSentence)
      .filter((s): s is string => !!s),
  ];
  const steps: string[] = [];
  if (facts.items.missed)
    steps.push(`close the ${facts.items.missed} missed compliance items`);
  if (facts.openCorrections.total)
    steps.push('resolve open audit corrections, critical first');
  if (facts.expiries.next60Days)
    steps.push('start renewals for expiring registrations');
  if (facts.returns.due > facts.returns.filed)
    steps.push(
      `file the ${facts.returns.due - facts.returns.filed} pending returns`,
    );
  return {
    whatChanged,
    atRisk: risk.join(' '),
    nextSteps: steps.length
      ? `Priorities for the coming month: ${steps.join('; ')}.`
      : 'No outstanding actions; keep the current filing rhythm.',
  };
}

/**
 * Merge AI paragraphs with the template: any AI paragraph that is empty or
 * contains a number not present in the facts is replaced by the template one.
 */
export function guardNarrative(
  ai: Partial<Record<keyof Narrative, unknown>> | null,
  facts: MonthFacts,
): {
  narrative: Narrative;
  rejected: Array<{ key: string; numbers: string[] }>;
  usedAi: boolean;
} {
  const tpl = templateNarrative(facts);
  const allowed = allowedNumbers(facts);
  const narrative = { ...tpl };
  const rejected: Array<{ key: string; numbers: string[] }> = [];
  let usedAi = false;
  for (const key of NARRATIVE_KEYS) {
    const text =
      typeof ai?.[key] === 'string' ? (ai[key] as string).trim() : '';
    if (!text) continue;
    const bad = unsupportedNumbers(text, allowed);
    if (bad.length) rejected.push({ key, numbers: bad });
    else {
      narrative[key] = text.slice(0, 1500);
      usedAi = true;
    }
  }
  return { narrative, rejected, usedAi };
}
