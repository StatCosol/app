/**
 * Pure helpers for the AI "smart upload" sorter: the option lists the model
 * may choose from, parsing/validating what it returns, and the filename-only
 * fallback used when AI is off or fails.
 *
 * Everything here is deterministic and side-effect free so the scope rules
 * ("only the caller's own items/branches") are unit-testable without a model.
 */

export type SmartUploadMode = 'BRANCH' | 'CRM' | 'CONTRACTOR';
export type Frequency = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY';

/** A document type the caller is allowed to file. */
export interface AllowedItem {
  /** returnCode (branch/CRM) or docType (contractor). */
  code: string;
  name: string;
  frequency: Frequency;
  lawArea?: string | null;
  /** Branch ids this item applies to. */
  branchIds: string[];
}

export interface AllowedBranch {
  id: string;
  name: string;
}

export interface ClassificationOptions {
  mode: SmartUploadMode;
  items: AllowedItem[];
  branches: AllowedBranch[];
  /** Contractor mode: the contractor (the caller) the documents belong to. */
  contractor?: { id: string; name: string } | null;
}

export interface Suggestion {
  itemCode: string | null;
  itemName: string | null;
  frequency: Frequency | null;
  branchId: string | null;
  branchName: string | null;
  contractorId: string | null;
  periodYear: number | null;
  periodMonth: number | null;
  periodQuarter: number | null;
  periodHalf: number | null;
  /** 0..1 */
  confidence: number;
  reason: string;
  source: 'AI' | 'FILENAME';
  /** True only when confident AND every field needed to file is present. */
  preselected: boolean;
}

/** Below this nothing is pre-selected; the user must pick it themselves. */
export const AUTO_SELECT_CONFIDENCE = 0.85;
/** Filename guesses are hints, never confident enough to pre-select. */
export const FILENAME_HINT_MAX_CONFIDENCE = 0.6;

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

function asInt(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n =
    typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : NaN;
  return Number.isInteger(n) ? n : null;
}

function inRange(n: number | null, min: number, max: number): number | null {
  return n !== null && n >= min && n <= max ? n : null;
}

/** True when every field the target upload path requires is present. */
export function isComplete(s: Suggestion, mode: SmartUploadMode): boolean {
  if (!s.itemCode || !s.branchId || !s.frequency || !s.periodYear) return false;
  if (mode === 'CONTRACTOR') return !!s.periodMonth;
  if (s.frequency === 'MONTHLY') return !!s.periodMonth;
  if (s.frequency === 'QUARTERLY') return !!s.periodQuarter;
  if (s.frequency === 'HALF_YEARLY') return !!s.periodHalf;
  return true;
}

function finish(s: Suggestion, mode: SmartUploadMode): Suggestion {
  const complete = isComplete(s, mode);
  // An incomplete suggestion cannot be confidently right.
  if (!complete) s.confidence = Math.min(s.confidence, 0.5);
  s.confidence = Math.round(s.confidence * 100) / 100;
  s.preselected =
    complete && s.source === 'AI' && s.confidence >= AUTO_SELECT_CONFIDENCE;
  return s;
}

/** Keep only the period fields that apply to the frequency. */
function normalisePeriod(
  s: Suggestion,
  raw: {
    year: unknown;
    month: unknown;
    quarter: unknown;
    half: unknown;
  },
  mode: SmartUploadMode,
) {
  s.periodYear = inRange(asInt(raw.year), 2020, 2050);
  const month = inRange(asInt(raw.month), 1, 12);
  const quarter = inRange(asInt(raw.quarter), 1, 4);
  const half = inRange(asInt(raw.half), 1, 2);
  s.periodMonth = null;
  s.periodQuarter = null;
  s.periodHalf = null;
  // Contractor documents are always filed against a month.
  if (mode === 'CONTRACTOR' || s.frequency === 'MONTHLY') s.periodMonth = month;
  else if (s.frequency === 'QUARTERLY') s.periodQuarter = quarter;
  else if (s.frequency === 'HALF_YEARLY') s.periodHalf = half;
}

function emptySuggestion(source: Suggestion['source']): Suggestion {
  return {
    itemCode: null,
    itemName: null,
    frequency: null,
    branchId: null,
    branchName: null,
    contractorId: null,
    periodYear: null,
    periodMonth: null,
    periodQuarter: null,
    periodHalf: null,
    confidence: 0,
    reason: '',
    source,
    preselected: false,
  };
}

/**
 * Resolve item + branch against the allowed lists. Anything outside them is
 * dropped (and the confidence with it) rather than trusted.
 */
function applyChoice(
  s: Suggestion,
  opts: ClassificationOptions,
  itemCode: unknown,
  branchId: unknown,
  notes: string[],
) {
  const code = typeof itemCode === 'string' ? itemCode.trim() : '';
  const item = code
    ? opts.items.find((i) => i.code.toUpperCase() === code.toUpperCase())
    : undefined;
  if (code && !item) notes.push(`"${code}" is not on your checklist`);

  const bId = typeof branchId === 'string' ? branchId.trim() : '';
  let branch = bId ? opts.branches.find((b) => b.id === bId) : undefined;
  if (bId && !branch) notes.push('suggested branch is outside your access');
  if (!branch && opts.branches.length === 1) branch = opts.branches[0];
  // An item that applies to exactly one of the caller's branches decides it.
  if (!branch && item && item.branchIds.length === 1)
    branch = opts.branches.find((b) => b.id === item.branchIds[0]);

  if (item && branch && !item.branchIds.includes(branch.id)) {
    notes.push(`${item.name} does not apply to ${branch.name}`);
    branch = undefined;
  }

  if (item) {
    s.itemCode = item.code;
    s.itemName = item.name;
    s.frequency = item.frequency;
  }
  if (branch) {
    s.branchId = branch.id;
    s.branchName = branch.name;
  }
  if (opts.mode === 'CONTRACTOR' && opts.contractor)
    s.contractorId = opts.contractor.id;
  return { itemRejected: !!code && !item, branchRejected: !!bId && !branch };
}

/**
 * Parse and validate the model's JSON reply. Never throws: malformed input
 * yields an empty, zero-confidence suggestion that the user must fill in.
 */
export function parseClassification(
  raw: string | null | undefined,
  opts: ClassificationOptions,
): Suggestion {
  const s = emptySuggestion('AI');
  let obj: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(String(raw ?? ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('not an object');
    obj = parsed as Record<string, unknown>;
  } catch {
    s.reason = 'AI reply could not be read';
    return finish(s, opts.mode);
  }

  const notes: string[] = [];
  const { itemRejected, branchRejected } = applyChoice(
    s,
    opts,
    obj.itemCode ?? obj.returnCode ?? obj.docType,
    obj.branchId,
    notes,
  );
  normalisePeriod(
    s,
    {
      year: obj.periodYear,
      month: obj.periodMonth,
      quarter: obj.periodQuarter,
      half: obj.periodHalf,
    },
    opts.mode,
  );

  const conf = Number(obj.confidence);
  s.confidence = Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0;
  // A choice outside the allowed lists means the model was guessing.
  if (itemRejected || !s.itemCode) s.confidence = 0;
  if (branchRejected) s.confidence = Math.min(s.confidence, 0.3);

  const reason =
    typeof obj.reason === 'string' ? obj.reason.trim().slice(0, 300) : '';
  s.reason = [reason, ...notes].filter(Boolean).join('; ');
  return finish(s, opts.mode);
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length >= 2);
}

/** Pull a month/year out of a filename like "PF_ECR_Apr-2026.pdf". */
export function periodFromFilename(name: string): {
  year: number | null;
  month: number | null;
  quarter: number | null;
  half: number | null;
} {
  const lower = name.toLowerCase();
  let year: number | null = null;
  let month: number | null = null;

  const ym = /(20[2-4]\d)[-_. ]?(0[1-9]|1[0-2])(?!\d)/.exec(lower);
  const my = /(?<!\d)(0[1-9]|1[0-2])[-_. ](20[2-4]\d)/.exec(lower);
  if (ym) {
    year = Number(ym[1]);
    month = Number(ym[2]);
  } else if (my) {
    year = Number(my[2]);
    month = Number(my[1]);
  }
  if (!month) {
    const idx = MONTHS.findIndex((m) =>
      new RegExp(`(^|[^a-z])${m}[a-z]*([^a-z]|$)`).test(lower),
    );
    if (idx >= 0) month = idx + 1;
  }
  if (!year) {
    const y = /(?<!\d)(20[2-4]\d)(?!\d)/.exec(lower);
    if (y) year = Number(y[1]);
  }
  const q = /(?:^|[^a-z])q([1-4])(?:[^0-9]|$)/.exec(lower);
  const h = /(?:^|[^a-z])h([12])(?:[^0-9]|$)/.exec(lower);
  return {
    year,
    month,
    quarter: q ? Number(q[1]) : month ? Math.ceil(month / 3) : null,
    half: h ? Number(h[1]) : month ? (month <= 6 ? 1 : 2) : null,
  };
}

/**
 * Manual-mapping fallback: best guess from the filename alone (code or name
 * token overlap, month/year, branch name). Always below the pre-select bar.
 */
export function suggestFromFilename(
  fileName: string,
  opts: ClassificationOptions,
  why = 'AI unavailable',
): Suggestion {
  const s = emptySuggestion('FILENAME');
  const fileTokens = new Set(tokens(fileName.replace(/\.[^.]+$/, '')));
  const compact = fileName.toLowerCase().replace(/[^a-z0-9]/g, '');

  let best: AllowedItem | undefined;
  let bestScore = 0;
  for (const item of opts.items) {
    const codeCompact = item.code.toLowerCase().replace(/[^a-z0-9]/g, '');
    let score =
      codeCompact.length >= 3 && compact.includes(codeCompact) ? 2 : 0;
    const nameTokens = tokens(item.name).filter((t) => t.length >= 3);
    if (nameTokens.length) {
      const hit = nameTokens.filter((t) => fileTokens.has(t)).length;
      score += hit / nameTokens.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  let branchId: string | undefined;
  for (const b of opts.branches) {
    const bt = tokens(b.name).filter((t) => t.length >= 3);
    if (bt.length && bt.every((t) => fileTokens.has(t))) {
      branchId = b.id;
      break;
    }
  }

  const notes: string[] = [];
  applyChoice(
    s,
    opts,
    best && bestScore >= 0.5 ? best.code : undefined,
    branchId,
    notes,
  );
  const p = periodFromFilename(fileName);
  normalisePeriod(
    s,
    { year: p.year, month: p.month, quarter: p.quarter, half: p.half },
    opts.mode,
  );
  s.confidence = s.itemCode
    ? Math.min(FILENAME_HINT_MAX_CONFIDENCE, 0.3 + bestScore * 0.15)
    : 0;
  s.reason = `${why} — matched from the file name; please check`;
  return finish(s, opts.mode);
}

/** System prompt listing exactly the choices the model may return. */
export function buildSystemPrompt(
  opts: ClassificationOptions,
  today: Date,
): string {
  const items = opts.items.map((i) => ({
    code: i.code,
    name: i.name,
    frequency: i.frequency,
    lawArea: i.lawArea || undefined,
    branches:
      opts.branches.length > 1 && i.branchIds.length < opts.branches.length
        ? i.branchIds
        : undefined,
  }));
  const who =
    opts.mode === 'CONTRACTOR'
      ? `monthly statutory documents uploaded by the contractor "${opts.contractor?.name ?? ''}"`
      : 'labour-law compliance documents (returns, challans, registers, licences) uploaded for an Indian establishment';
  return [
    `You sort ${who}.`,
    `Today is ${today.toISOString().slice(0, 10)}.`,
    'Identify which ONE item from ALLOWED_ITEMS the document is, which branch from ALLOWED_BRANCHES it belongs to, and the period it covers (not the date it was paid or generated, unless that is the only date).',
    'Use ONLY codes and branch ids from the lists. If none fits, return null for itemCode. Do not invent codes.',
    'Period: periodYear (calendar year of the period), periodMonth 1-12 for MONTHLY, periodQuarter 1-4 for QUARTERLY, periodHalf 1-2 for HALF_YEARLY.',
    'confidence: 0..1 — how sure you are of item AND period together. Use < 0.6 when you are relying on the file name only.',
    'Reply with JSON only: {"itemCode": string|null, "branchId": string|null, "periodYear": number|null, "periodMonth": number|null, "periodQuarter": number|null, "periodHalf": number|null, "confidence": number, "reason": string (max 25 words)}',
    `ALLOWED_ITEMS=${JSON.stringify(items)}`,
    `ALLOWED_BRANCHES=${JSON.stringify(opts.branches)}`,
  ].join('\n');
}

export function buildUserPrompt(
  fileName: string,
  extractedText: string | null,
  hasImage: boolean,
): string {
  const parts = [`File name: ${fileName}`];
  if (extractedText) parts.push(`Extracted text:\n${extractedText}`);
  else if (hasImage) parts.push('The document image is attached.');
  else parts.push('No text could be extracted; decide from the file name.');
  return parts.join('\n\n');
}
