import { createHash } from 'crypto';
import { ENTRY_CATEGORIES } from '../statutory-audit-entry.catalogue';

export type CopilotVerdict =
  | 'COMPLIED'
  | 'NON_COMPLIED'
  | 'NOT_APPLICABLE'
  | 'NEEDS_EVIDENCE';
export const COPILOT_VERDICTS: CopilotVerdict[] = [
  'COMPLIED',
  'NON_COMPLIED',
  'NOT_APPLICABLE',
  'NEEDS_EVIDENCE',
];

export interface CopilotItem {
  linkedDocId?: string | null;
  linkedDocTable?: string | null;
  id: string;
  itemLabel: string;
  docType: string | null;
  status: string;
  remarks: string | null;
  automatedRemarks: string | null;
  evidenceRevision: number;
  kind: string;
  evidence: { id: string; fileName: string; description: string | null }[];
}

export interface CopilotDocument {
  id: string;
  sourceTable: string;
  docType: string | null;
  fileName: string | null;
  title?: string | null;
  status: string; // the auditor's review in this audit: SUBMITTED|APPROVED|REJECTED|NOT_APPLICABLE
  reviewNotes?: string | null;
  expiryDate?: string | null;
  payrollCheck?: {
    status?: string;
    findings?: { remark?: string }[];
  } | null;
  createdAt?: string | Date | null;
  /** Latest stored AI document check for this file, when there is one. */
  aiCheck?: CopilotAiCheck | null;
}

export interface CopilotAiCheck {
  result: string; // PASS | WARN | FAIL | PENDING
  /** False when the AI never read the file (unsupported type, failed call). */
  contentRead: boolean;
  summary?: string | null;
  issues: { severity?: string; code?: string; message?: string }[];
}

export interface DocumentRef {
  id: string;
  source: string;
  name: string;
}

export interface ChecklistSuggestion {
  itemId: string;
  itemLabel: string;
  verdict: CopilotVerdict;
  reason: string;
  documents: DocumentRef[];
  /**
   * The documents relied on have not been reviewed by the auditor, so no
   * later pass (the AI refinement included) may turn this into COMPLIED.
   */
  unreviewed?: boolean;
}

/**
 * Suggested legal anchors keyed by checklist document code. Central rules
 * unless stated; the auditor confirms the state rule before relying on it.
 */
const DOC_TYPE_REFERENCES: Record<string, string> = {
  CLRA_LICENSE:
    'Contract Labour (R&A) Act, 1970, Section 12; CLRA Central Rules, 1971, Rule 21',
  EMPLOYMENT_REGISTER_F13:
    'CLRA Central Rules, 1971, Rule 75 (Register of workmen, Form XIII)',
  EMPLOYMENT_CARDS:
    'CLRA Central Rules, 1971, Rule 76 (Employment card, Form XIV)',
  SERVICE_CERTIFICATE:
    'CLRA Central Rules, 1971, Rule 77 (Service certificate, Form XV)',
  MUSTER_ROLL:
    'CLRA Central Rules, 1971, Rule 78(1)(a)(i) (Muster roll, Form XVI)',
  MUSTER_ROLL_REGISTER:
    'CLRA Central Rules, 1971, Rule 78(1)(a)(i) (Muster roll, Form XVI)',
  WAGE_REGISTER:
    'CLRA Central Rules, 1971, Rule 78(1)(a)(i) (Register of wages, Form XVII); Payment of Wages Act, 1936, Section 13A',
  WAGE_SLIPS: 'CLRA Central Rules, 1971, Rule 78(1)(b) (Wage slip, Form XIX)',
  REGISTER_OF_DEDUCTIONS:
    'CLRA Central Rules, 1971, Rule 78(1)(a)(ii) (Register of deductions, Form XX)',
  REGISTER_OF_FINES:
    'CLRA Central Rules, 1971, Rule 78(1)(a)(ii) (Register of fines, Form XXI); Payment of Wages Act, 1936, Section 8',
  REGISTER_OF_ADVANCES:
    'CLRA Central Rules, 1971, Rule 78(1)(a)(ii) (Register of advances, Form XXII)',
  OT_REGISTER:
    'CLRA Central Rules, 1971, Rule 78(1)(a)(ii) (Register of overtime, Form XXIII)',
  HALF_YEARLY_RETURNS_F14:
    'CLRA Central Rules, 1971, Rule 82(1) (Half-yearly return, Form XXIV)',
  PF_REGISTRATION:
    "Employees' Provident Funds & MP Act, 1952, Section 1(3); EPF Scheme, 1952, Para 36",
  PF_CHALLAN:
    "Employees' Provident Funds & MP Act, 1952, Section 6; EPF Scheme, 1952, Para 38",
  ESI_REGISTRATION: "Employees' State Insurance Act, 1948, Section 2A",
  ESI_CHALLAN:
    "Employees' State Insurance Act, 1948, Sections 39-40; ESI (Central) Regulations, 1950, Regulation 31",
  PT_REGISTRATION: 'State Professional Tax Act (registration/enrolment)',
  PT_CHALLAN: 'State Professional Tax Act (monthly remittance and return)',
  BONUS_FORM_C: 'Payment of Bonus Rules, 1975, Rule 4(c) (Form C)',
  FACTORY_LICENSE:
    'Factories Act, 1948, Section 6 read with the State Factories Rules',
  FACTORY_PLAN_APPROVAL:
    'Factories Act, 1948, Section 6 read with the State Factories Rules',
  SHOPS_EST_REGISTRATION: 'State Shops & Establishments Act (registration)',
};

const KEYWORD_REFERENCES: [RegExp, string][] = [
  [/\b(pf|provident)\b/i, "Employees' Provident Funds & MP Act, 1952"],
  [/\b(esi|esic)\b/i, "Employees' State Insurance Act, 1948"],
  [/\bclra\b|contract labour/i, 'Contract Labour (R&A) Act, 1970'],
  [/\bbonus\b/i, 'Payment of Bonus Act, 1965'],
  [/\bgratuity\b/i, 'Payment of Gratuity Act, 1972'],
  [/minimum wage/i, 'Minimum Wages Act, 1948 / Code on Wages, 2019'],
  [/\bwage|salary|payslip/i, 'Payment of Wages Act, 1936'],
  [/factory|boiler|machinery|canteen|creche/i, 'Factories Act, 1948'],
  [/maternity/i, 'Maternity Benefit Act, 1961'],
  [/professional tax|\bpt\b/i, 'State Professional Tax Act'],
  [/shops|establishment/i, 'State Shops & Establishments Act'],
];

const words = (s: string) =>
  (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length > 1)
    .map((w) => (w.endsWith('s') && w.length > 3 ? w.slice(0, -1) : w));

/** Act/Rule/section for a checklist point, from the checklist data only. */
export function checklistReference(
  label: string,
  docType: string | null,
): string | null {
  const code = (docType || '').toUpperCase();
  if (DOC_TYPE_REFERENCES[code]) return DOC_TYPE_REFERENCES[code];
  // Statutory entry catalogue (Factory exports) carries statute + provision.
  const target = new Set(words(label));
  if (target.size) {
    let best: { score: number; ref: string } | null = null;
    for (const category of ENTRY_CATEGORIES) {
      for (const item of category.items) {
        if (!item.legalProvision) continue;
        const cand = new Set(
          words(`${item.auditParameter || ''} ${item.description}`),
        );
        let common = 0;
        for (const w of target) if (cand.has(w)) common++;
        const score = common / target.size;
        if (score >= 0.6 && (!best || score > best.score))
          best = { score, ref: `${item.statute}, ${item.legalProvision}` };
      }
    }
    if (best) return best.ref;
  }
  const text = `${label} ${code.replace(/_/g, ' ')}`;
  for (const [re, ref] of KEYWORD_REFERENCES) if (re.test(text)) return ref;
  return null;
}

const norm = (s: string | null | undefined) =>
  (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Same matching idea as autoLinkChecklistItem: doc code first, then words. */
export function documentsForItem(
  item: Pick<
    CopilotItem,
    'itemLabel' | 'docType' | 'linkedDocId' | 'linkedDocTable'
  >,
  docs: CopilotDocument[],
): CopilotDocument[] {
  // An explicit checklist mapping takes precedence over filename/type guesses.
  // If that source is no longer in the authorized scope, do not substitute it.
  if (item.linkedDocId)
    return docs.filter(
      (d) => d.id === item.linkedDocId && d.sourceTable === item.linkedDocTable,
    );
  const canonical = (code: string | null | undefined) =>
    norm(code) === 'ax contractor induction' ? 'training register' : norm(code);
  const itemCode = canonical(item.docType);
  const labelWords = new Set(words(item.itemLabel));
  return docs.filter((doc) => {
    const code = canonical(doc.docType);
    if (itemCode && code) {
      // MUSTER_ROLL ~ MUSTER_ROLL_REGISTER, never PF_CHALLAN ~ ESI_CHALLAN.
      const a = words(itemCode);
      const b = new Set(words(code));
      const sub = (x: string[], y: Set<string>) => x.every((w) => y.has(w));
      return itemCode === code || sub(a, b) || sub([...b], new Set(a));
    }
    const codeWords = words(code);
    if (codeWords.length && codeWords.every((w) => labelWords.has(w)))
      return true;
    const significant = [...labelWords].filter((w) => w.length > 3);
    const file = norm(`${doc.fileName || ''} ${doc.title || ''}`);
    return significant.length > 0 && significant.every((w) => file.includes(w));
  });
}

const docName = (d: CopilotDocument) =>
  d.title || d.fileName || d.docType || 'document';

const SEVERITY_ORDER = ['HIGH', 'MEDIUM', 'LOW'];

/** What the AI document check found in a file it actually read, worst first. */
function aiCheckFinding(d: CopilotDocument): string | null {
  const check = d.aiCheck;
  if (!check?.contentRead) return null;
  const issue = [...(check.issues || [])]
    .filter((i) => i?.message)
    .sort(
      (a, b) =>
        SEVERITY_ORDER.indexOf(String(a.severity)) -
        SEVERITY_ORDER.indexOf(String(b.severity)),
    )[0];
  return issue
    ? String(issue.message)
        .trim()
        .replace(/[.\s]+$/, '')
        .slice(0, 160)
    : null;
}

/** Last day of the audit period, for expiry checks. */
export function periodEnd(periodCode: string, periodYear: number): Date {
  const [y, rest] = String(periodCode || '').split('-');
  const year = Number(y) || periodYear;
  if (/^\d{2}$/.test(rest || ''))
    return new Date(Date.UTC(year, Number(rest), 0));
  const q = /^Q([1-4])$/i.exec(rest || '');
  if (q) return new Date(Date.UTC(year, Number(q[1]) * 3, 0));
  const h = /^H([12])$/i.exec(rest || '');
  if (h) return new Date(Date.UTC(year, Number(h[1]) * 6, 0));
  return new Date(Date.UTC(year, 12, 0));
}

/**
 * Deterministic first opinion. It only reads what is on file; the auditor
 * (and, when configured, the AI pass) refine it. Never written as an answer.
 */
export function ruleSuggestion(
  item: CopilotItem,
  docs: CopilotDocument[],
  periodEndDate: Date,
): ChecklistSuggestion {
  const matched = documentsForItem(item, docs);
  const refs: DocumentRef[] = [
    ...matched.map((d) => ({
      id: d.id,
      source: d.sourceTable,
      name: docName(d),
    })),
    ...item.evidence.map((e) => ({
      id: e.id,
      source: 'audit_item_evidence',
      name: e.fileName,
    })),
  ];
  const out = (
    verdict: CopilotVerdict,
    reason: string,
    unreviewed = false,
  ): ChecklistSuggestion => ({
    itemId: item.id,
    itemLabel: item.itemLabel,
    verdict,
    reason,
    documents: refs,
    ...(unreviewed ? { unreviewed: true } : {}),
  });

  const rejected = matched.find((d) => d.status === 'REJECTED');
  if (rejected)
    return out(
      'NON_COMPLIED',
      `${docName(rejected)} was rejected in this audit${rejected.reviewNotes ? `: ${rejected.reviewNotes}` : ''}.`,
    );
  const flagged = matched.find((d) => d.payrollCheck?.status === 'NC');
  if (flagged)
    return out(
      'NON_COMPLIED',
      `Payroll reconciliation flagged ${docName(flagged)}${flagged.payrollCheck?.findings?.[0]?.remark ? `: ${flagged.payrollCheck.findings[0].remark}` : ''}.`,
    );
  const expired = matched.find(
    (d) => d.expiryDate && new Date(d.expiryDate) < periodEndDate,
  );
  if (expired)
    return out(
      'NON_COMPLIED',
      `${docName(expired)} expired on ${String(expired.expiryDate).slice(0, 10)}, before the end of the audit period.`,
    );

  // The AI document check read the file and found a serious mismatch. It is
  // a suggestion, so the point is sent back to the auditor, not failed. A
  // document the auditor already approved is the auditor's call.
  const aiFlagged = matched.find(
    (d) =>
      d.status !== 'APPROVED' &&
      d.aiCheck?.result === 'FAIL' &&
      aiCheckFinding(d),
  );
  if (aiFlagged)
    return out(
      'NEEDS_EVIDENCE',
      `AI check flagged ${docName(aiFlagged)}: ${aiCheckFinding(aiFlagged)}. Check the document before answering.`,
      true,
    );

  if (!refs.length) {
    if (/if applicable/i.test(item.itemLabel))
      return out(
        'NOT_APPLICABLE',
        'Point is conditional ("if applicable") and nothing was uploaded; confirm it does not apply to this site.',
      );
    return out(
      'NEEDS_EVIDENCE',
      item.kind === 'SITE_INSPECTION'
        ? 'Site-inspection point with no inspection evidence recorded yet.'
        : 'No document for this point was uploaded for the audit period.',
    );
  }
  const unclear = matched.find(
    (d) => d.payrollCheck?.status === 'NEEDS_REVIEW',
  );
  if (unclear)
    return out(
      'NEEDS_EVIDENCE',
      `${docName(unclear)} could not be reconciled automatically; check it manually.`,
    );
  if (item.automatedRemarks)
    return out(
      'NEEDS_EVIDENCE',
      `Automated check raised: ${item.automatedRemarks.slice(0, 200)}`,
    );
  const approved = matched.filter((d) => d.status === 'APPROVED');
  if (approved.length)
    return out(
      'COMPLIED',
      `${approved.map(docName).join(', ')} approved in this audit and in date.`,
    );
  // Something is on file but nobody has looked inside it. A file name and a
  // date are not compliance, so this is never offered as "Complied".
  const names = refs
    .map((r) => r.name)
    .slice(0, 3)
    .join(', ');
  const read = matched.find((d) => d.aiCheck?.contentRead);
  const finding = read ? aiCheckFinding(read) : null;
  const aiNote = !read
    ? ''
    : finding
      ? ` AI check asks you to look at: ${finding}.`
      : ' AI check read it and flagged nothing.';
  return out(
    'NEEDS_EVIDENCE',
    `${names} on file and in date, but not reviewed yet.${aiNote} Review it before answering.`,
    true,
  );
}

/** Normalised label for repeat-finding comparison across audits. */
export function findingKey(label: string): string {
  return words(label).join(' ');
}

/** Stable version of the exact mapped uploads shown for human review. */
export function mappedEvidenceToken(
  docs: Array<{ id: string; sourceTable: string; filePath?: unknown }>,
): string {
  return docs.length
    ? createHash('sha256')
        .update(
          JSON.stringify(
            docs
              .map((d) => [d.sourceTable, d.id, d.filePath])
              .sort((a, b) =>
                JSON.stringify(a).localeCompare(JSON.stringify(b)),
              ),
          ),
        )
        .digest('hex')
    : '';
}
