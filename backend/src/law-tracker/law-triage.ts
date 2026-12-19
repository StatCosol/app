import { REGISTER_JURISDICTIONS } from '../payroll/register-library/register-jurisdictions';
import { locateQuote } from './law-document-text';

export const LAW_CHANGE_TYPES = [
  'MINIMUM_WAGE',
  'VDA',
  'REGISTER_FORM',
  'RETURN_DUE_DATE',
  'THRESHOLD',
  'NEW_RULE',
  'CHECKLIST',
  'OTHER',
] as const;
export type LawChangeType = (typeof LAW_CHANGE_TYPES)[number];

/** Types whose approval writes data (minimum wages); the rest become content change requests. */
export const WAGE_CHANGE_TYPES: LawChangeType[] = ['MINIMUM_WAGE', 'VDA'];

export const MIN_CONFIDENCE = 0.7;
export const AI_TEXT_LIMIT = 60_000;

export const STATE_CODES = new Set<string>(
  REGISTER_JURISDICTIONS.map((j) => j.code),
);
const SKILLS = ['UNSKILLED', 'SEMI_SKILLED', 'SKILLED', 'HIGHLY_SKILLED'];

export interface ProposedWageRow {
  stateCode: string;
  skillCategory: string;
  scheduledEmployment: string | null;
  zone: string | null;
  occupation: string | null;
  rateType: 'UNSPECIFIED' | 'BASIC_ONLY' | 'TOTAL';
  monthlyWage: number;
  dailyWage: number | null;
  effectiveFrom: string;
}

export interface ProposalDraft {
  changeType: LawChangeType;
  status: 'PENDING' | 'NEEDS_READING';
  stateCodes: string[];
  acts: string[];
  effectiveDate: string | null;
  confidence: number;
  title: string;
  summary: string;
  sourceQuote: string | null;
  sourcePage: number | null;
  /** MINIMUM_WAGE/VDA: { rows }. Others: { description, details }. Null when it needs reading. */
  payload: Record<string, unknown> | null;
  warnings: string[];
}

export interface TriageOutcome {
  relevant: boolean;
  summary: string | null;
  proposals: ProposalDraft[];
}

export const TRIAGE_SYSTEM_PROMPT = `You review official Indian labour-law publications for a compliance software company.
Decide whether the document changes something an employer must do, and extract it precisely. Never guess numbers.
Return ONLY JSON:
{
  "relevant": boolean,              // true only for: minimum wage revision, VDA/DA revision, new or changed register/form, return or filing due-date change, threshold change (wage ceiling, headcount, contribution rate), new rule/notification under a labour law
  "summary": string,                // 1-3 plain sentences: what changed, for whom, from when
  "changes": [{
    "type": "MINIMUM_WAGE"|"VDA"|"REGISTER_FORM"|"RETURN_DUE_DATE"|"THRESHOLD"|"NEW_RULE"|"CHECKLIST"|"OTHER",
    "title": string,                // short headline
    "states": [string],             // Indian state/UT 2-letter codes (TS, KA, MH, TN, DL ...); [] for a central change
    "acts": [string],               // e.g. "Code on Wages, 2019", "Minimum Wages Act, 1948"
    "effectiveDate": "YYYY-MM-DD"|null,
    "confidence": number,           // 0..1, how sure you are the extraction is exactly right
    "sourceQuote": string,          // VERBATIM passage (<= 400 chars) from the document supporting this change
    "sourcePage": number|null,      // from the [[Page N]] markers
    "description": string,          // what must change in practice
    "wageRows": [{                  // ONLY for MINIMUM_WAGE / VDA: one row per state+skill(+zone/schedule)
      "stateCode": string, "skillCategory": "UNSKILLED"|"SEMI_SKILLED"|"SKILLED"|"HIGHLY_SKILLED",
      "scheduledEmployment": string|null, "zone": string|null, "occupation": string|null,
      "rateType": "TOTAL"|"BASIC_ONLY"|"UNSPECIFIED",   // TOTAL = basic + VDA
      "monthlyWage": number, "dailyWage": number|null
    }]
  }]
}
If the document is not relevant return {"relevant": false, "summary": "...", "changes": []}.
If you cannot read the figures reliably, keep the change but set confidence below 0.5 and omit wageRows.`;

export function buildTriagePrompt(input: {
  sourceLabel: string;
  sourceStateCode: string | null;
  title: string | null;
  url: string;
  text: string;
}): string {
  return [
    `Source: ${input.sourceLabel}${input.sourceStateCode ? ` (state ${input.sourceStateCode})` : ''}`,
    `Title: ${input.title || '(none)'}`,
    `URL: ${input.url}`,
    '--- DOCUMENT TEXT ---',
    input.text.slice(0, AI_TEXT_LIMIT),
  ].join('\n');
}

function str(v: unknown, max = 2000): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function positive(v: unknown): number | null {
  const n =
    typeof v === 'string' ? Number(v.replace(/[,₹\s]/g, '')) : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

export function parseWageRows(
  raw: unknown,
  effectiveDate: string | null,
  fallbackState: string | null,
): { rows: ProposedWageRow[]; dropped: number } {
  const list = Array.isArray(raw) ? raw : [];
  const rows: ProposedWageRow[] = [];
  let dropped = 0;
  for (const r of list) {
    const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const stateCode = (
      str(o.stateCode, 8) ??
      fallbackState ??
      ''
    ).toUpperCase();
    const skill = (str(o.skillCategory, 20) ?? '')
      .toUpperCase()
      .replace(/[\s-]+/g, '_');
    const monthly = positive(o.monthlyWage);
    const rateType = ['TOTAL', 'BASIC_ONLY', 'UNSPECIFIED'].includes(
      String(o.rateType),
    )
      ? (o.rateType as ProposedWageRow['rateType'])
      : 'UNSPECIFIED';
    if (
      !STATE_CODES.has(stateCode) ||
      !SKILLS.includes(skill) ||
      !monthly ||
      !effectiveDate
    ) {
      dropped++;
      continue;
    }
    rows.push({
      stateCode,
      skillCategory: skill,
      scheduledEmployment: str(o.scheduledEmployment, 120),
      zone: str(o.zone, 80),
      occupation: str(o.occupation, 160),
      rateType,
      monthlyWage: monthly,
      dailyWage: positive(o.dailyWage),
      effectiveFrom: effectiveDate,
    });
  }
  return { rows, dropped };
}

/**
 * Turn the model's JSON into proposals. Nothing here is trusted: the quote
 * must really occur in the document, dates and figures must parse, and
 * anything below MIN_CONFIDENCE is downgraded to "needs reading" with its
 * payload dropped, so an Admin reads the source instead of approving a guess.
 */
export function parseTriageResponse(
  content: string,
  docText: string,
  sourceStateCode: string | null,
): TriageOutcome {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content);
  } catch {
    return {
      relevant: true,
      summary: null,
      proposals: [
        needsReading('AI response was not valid JSON', null, sourceStateCode),
      ],
    };
  }
  const summary = str(parsed.summary, 1500);
  if (parsed.relevant !== true)
    return { relevant: false, summary, proposals: [] };

  const changes = Array.isArray(parsed.changes) ? parsed.changes : [];
  const proposals: ProposalDraft[] = [];
  for (const c of changes.slice(0, 20)) {
    const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const warnings: string[] = [];
    const changeType = (LAW_CHANGE_TYPES as readonly string[]).includes(
      String(o.type),
    )
      ? (o.type as LawChangeType)
      : 'OTHER';
    let confidence = Math.max(0, Math.min(1, Number(o.confidence) || 0));
    const stateCodes = (Array.isArray(o.states) ? o.states : [])
      .map((s) => String(s).toUpperCase().trim())
      .filter((s) => STATE_CODES.has(s));
    if (!stateCodes.length && sourceStateCode) stateCodes.push(sourceStateCode);
    const acts = (Array.isArray(o.acts) ? o.acts : [])
      .map((a) => str(a, 200))
      .filter((a): a is string => !!a)
      .slice(0, 10);
    const effectiveDate = isIsoDate(o.effectiveDate) ? o.effectiveDate : null;
    if (o.effectiveDate && !effectiveDate)
      warnings.push('Effective date unreadable');

    const sourceQuote = str(o.sourceQuote, 600);
    let sourcePage = Number.isInteger(o.sourcePage)
      ? (o.sourcePage as number)
      : null;
    if (!sourceQuote) {
      warnings.push('No supporting passage quoted');
      confidence = Math.min(confidence, 0.4);
    } else {
      const loc = locateQuote(docText, sourceQuote);
      if (!loc.found) {
        warnings.push('Quoted passage not found in the document');
        confidence = Math.min(confidence, 0.4);
      } else if (loc.page != null) sourcePage = loc.page;
    }

    let payload: Record<string, unknown> | null;
    if (WAGE_CHANGE_TYPES.includes(changeType)) {
      if (!effectiveDate) {
        warnings.push('Wage revision without an effective date');
        confidence = Math.min(confidence, 0.4);
      }
      const { rows, dropped } = parseWageRows(
        o.wageRows,
        effectiveDate,
        stateCodes.length === 1 ? stateCodes[0] : null,
      );
      if (dropped) warnings.push(`${dropped} wage row(s) could not be read`);
      if (!rows.length) confidence = Math.min(confidence, 0.4);
      for (const r of rows)
        if (!stateCodes.includes(r.stateCode)) stateCodes.push(r.stateCode);
      payload = { rows };
    } else {
      payload = {
        description: str(o.description, 4000) ?? str(o.title, 300) ?? '',
      };
    }

    const lowConfidence = confidence < MIN_CONFIDENCE;
    proposals.push({
      changeType,
      status: lowConfidence ? 'NEEDS_READING' : 'PENDING',
      stateCodes,
      acts,
      effectiveDate,
      confidence,
      title: str(o.title, 300) ?? changeType.replace(/_/g, ' '),
      summary: str(o.description, 2000) ?? summary ?? '',
      sourceQuote,
      sourcePage,
      payload: lowConfidence ? null : payload,
      warnings,
    });
  }
  if (!proposals.length)
    proposals.push(
      needsReading(
        summary ?? 'Relevant, but no specific change extracted',
        summary,
        sourceStateCode,
      ),
    );
  return { relevant: true, summary, proposals };
}

function needsReading(
  reason: string,
  summary: string | null,
  sourceStateCode: string | null,
): ProposalDraft {
  return {
    changeType: 'OTHER',
    status: 'NEEDS_READING',
    stateCodes: sourceStateCode ? [sourceStateCode] : [],
    acts: [],
    effectiveDate: null,
    confidence: 0,
    title: 'Needs reading',
    summary: summary ?? reason,
    sourceQuote: null,
    sourcePage: null,
    payload: null,
    warnings: [reason],
  };
}
