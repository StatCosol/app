/**
 * Predictive compliance risk — transparent weighted model (no black box).
 *
 * Every subject (a branch, or a contractor at a branch) gets a 0–100 score that
 * is a plain weighted sum of capped sub-scores. Each sub-score is explainable on
 * its own ("on-time rate in the last 3 months was 40%"), so the top contributions
 * become the "top 3 reasons". The score is then mapped to a probability of
 * missing at least one item next month by a calibration table fitted on history
 * (did subjects with this score actually miss items the following month?).
 */
import { addCalendarDays } from '../common/operational-date';

export const PREDICTIVE_RISK_MODEL_VERSION = 'prisk-v1';

export type SubjectType = 'BRANCH' | 'CONTRACTOR';
export type RiskBand = 'LOW' | 'MEDIUM' | 'HIGH';

export interface ExpiringItem {
  kind: 'REGISTRATION' | 'CONTRACTOR_DOCUMENT';
  name: string;
  reference: string | null;
  expiryDate: string;
  daysLeft: number;
}

export interface BranchFeatures {
  /** Items (tasks + returns) due in each window up to the as-of date. */
  due3: number;
  onTime3: number;
  due6: number;
  onTime6: number;
  due12: number;
  onTime12: number;
  /** Average days late across late/missed items in the last 12 months. */
  avgDaysLate: number;
  /** Items sent back for correction (re-upload requests) in the last 6 months. */
  corrections6: number;
  /** Audit non-compliances raised in the last 6 months / of which repeats. */
  ncRaised6: number;
  ncRepeat6: number;
  /** Re-upload requests + NCs still open at the as-of date. */
  openCorrections: number;
  /** Registrations/licences expiring in the next 60 days (not yet renewed). */
  expiring: ExpiringItem[];
  /** Items already scheduled for the target month. */
  dueNextMonth: number;
  /** Helpdesk queries open for more than 2 days. */
  unansweredQueries: number;
  /** Average days payroll approval ran past the 7th of the following month (last 3 periods). */
  payrollDelayDays: number | null;
  /** Latest risk-snapshot score and its change over ~30 days. */
  latestRiskScore: number | null;
  riskScoreDelta: number | null;
}

export interface ContractorFeatures {
  expiring: ExpiringItem[];
  openCorrections: number;
  corrections6: number;
  rejectedDocs6: number;
  docs6: number;
  openNcs: number;
}

export interface Reason {
  key: string;
  points: number;
  text: string;
}

export interface RecommendedAction {
  key: string;
  text: string;
  dueDate: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
}

export interface ScoreResult {
  score: number;
  reasons: Reason[];
  actions: RecommendedAction[];
  limitedHistory: boolean;
}

const clamp01 = (value: number) =>
  Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
const pct = (value: number) => `${Math.round(value * 100)}%`;
const plural = (n: number, word: string, many = `${word}s`) =>
  `${n} ${n === 1 ? word : many}`;

/** Weights sum to 100 so a score reads as "points out of 100". */
export const BRANCH_WEIGHTS = {
  lateHistory: 30,
  daysLate: 10,
  correctionRepeat: 10,
  openCorrections: 10,
  expiries: 10,
  workload: 5,
  queries: 5,
  payroll: 10,
  riskTrend: 10,
} as const;

export const CONTRACTOR_WEIGHTS = {
  expiries: 35,
  openCorrections: 25,
  rejections: 20,
  openNcs: 20,
} as const;

function rate(onTime: number, due: number): number | null {
  return due > 0 ? onTime / due : null;
}

function sortReasons(reasons: Reason[]): Reason[] {
  return reasons
    .filter((r) => r.points >= 0.5)
    .sort((a, b) => b.points - a.points || a.key.localeCompare(b.key))
    .map((r) => ({ ...r, points: Math.round(r.points * 10) / 10 }));
}

function expiryActions(
  expiring: ExpiringItem[],
  asOf: string,
  max = 3,
): RecommendedAction[] {
  return expiring.slice(0, max).map((item) => ({
    key: `EXPIRY:${item.kind}:${item.reference ?? item.name}:${item.expiryDate}`,
    text: `${item.name}${item.reference ? ` (${item.reference})` : ''} expires in ${plural(item.daysLeft, 'day')} — start renewal`,
    // Leave ten days of slack before expiry, never earlier than tomorrow.
    dueDate: maxDate(
      addCalendarDays(item.expiryDate, -10),
      addCalendarDays(asOf, 1),
    ),
    priority:
      item.daysLeft <= 21 ? 'HIGH' : item.daysLeft <= 45 ? 'MEDIUM' : 'LOW',
  }));
}

function maxDate(a: string, b: string): string {
  return a > b ? a : b;
}

/** First day of the target month (YYYY-MM) as YYYY-MM-DD. */
export function monthStart(month: string): string {
  return `${month}-01`;
}
export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return d.toISOString().slice(0, 10);
}
export function nextMonth(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

export function scoreBranch(
  f: BranchFeatures,
  asOf: string,
  targetMonth: string,
): ScoreResult {
  const w = BRANCH_WEIGHTS;
  const reasons: Reason[] = [];
  const r3 = rate(f.onTime3, f.due3);
  const r6 = rate(f.onTime6, f.due6);
  const r12 = rate(f.onTime12, f.due12);
  const limitedHistory = f.due12 === 0;

  // Recent months count more than older ones; missing windows fall back to the
  // next wider one so a new branch is not scored on nothing.
  const late3 = 1 - (r3 ?? r6 ?? r12 ?? 1);
  const late6 = 1 - (r6 ?? r12 ?? 1);
  const late12 = 1 - (r12 ?? 1);
  const lateness = clamp01(0.5 * late3 + 0.3 * late6 + 0.2 * late12);
  if (!limitedHistory) {
    const shown = r3 ?? r6 ?? r12 ?? 1;
    const window = r3 !== null ? 3 : r6 !== null ? 6 : 12;
    reasons.push({
      key: 'LATE_HISTORY',
      points: w.lateHistory * lateness,
      text: `Only ${pct(shown)} of items were done on time in the last ${window} months`,
    });
  }
  const daysLate = clamp01(f.avgDaysLate / 15);
  reasons.push({
    key: 'DAYS_LATE',
    points: w.daysLate * daysLate,
    text: `Late items were on average ${Math.round(f.avgDaysLate)} days late`,
  });

  const correctionRate = f.due6 > 0 ? f.corrections6 / f.due6 : 0;
  const repeatRate = f.ncRaised6 > 0 ? f.ncRepeat6 / f.ncRaised6 : 0;
  const correctionRepeat = clamp01(
    0.6 * clamp01(correctionRate / 0.3) + 0.4 * repeatRate,
  );
  reasons.push({
    key: 'CORRECTION_REPEAT',
    points: w.correctionRepeat * correctionRepeat,
    text:
      f.ncRepeat6 > 0
        ? `${plural(f.ncRepeat6, 'audit finding')} repeated in the last 6 months`
        : `${plural(f.corrections6, 'upload')} sent back for correction in the last 6 months`,
  });

  reasons.push({
    key: 'OPEN_CORRECTIONS',
    points: w.openCorrections * clamp01(f.openCorrections / 5),
    text: `${plural(f.openCorrections, 'correction')} still open`,
  });

  const soon = f.expiring.filter((e) => e.daysLeft <= 21).length;
  reasons.push({
    key: 'EXPIRIES',
    points: w.expiries * clamp01(f.expiring.length / 3 + (soon > 0 ? 0.5 : 0)),
    text:
      f.expiring.length > 0
        ? `${f.expiring[0].name} expires in ${plural(f.expiring[0].daysLeft, 'day')}${f.expiring.length > 1 ? ` (+${f.expiring.length - 1} more within 60 days)` : ''}`
        : 'No renewals due',
  });

  // Workload only matters for a branch that has been late: a busy, punctual
  // branch is not at risk because it is busy.
  reasons.push({
    key: 'WORKLOAD',
    points: w.workload * clamp01(f.dueNextMonth / 15) * clamp01(lateness * 2),
    text: `${plural(f.dueNextMonth, 'item')} due in ${targetMonth}`,
  });

  reasons.push({
    key: 'QUERIES',
    points: w.queries * clamp01(f.unansweredQueries / 3),
    text: `${plural(f.unansweredQueries, 'query', 'queries')} waiting for a reply`,
  });

  if (f.payrollDelayDays !== null)
    reasons.push({
      key: 'PAYROLL_DELAY',
      points: w.payroll * clamp01(f.payrollDelayDays / 10),
      text: `Payroll was approved ${Math.round(f.payrollDelayDays)} days after the 7th on average`,
    });

  if (f.latestRiskScore !== null) {
    const rising = Math.max(f.riskScoreDelta ?? 0, 0);
    reasons.push({
      key: 'RISK_TREND',
      points:
        w.riskTrend *
        clamp01(0.6 * (f.latestRiskScore / 100) + 0.4 * clamp01(rising / 20)),
      text:
        rising >= 5
          ? `Current risk score rose by ${Math.round(rising)} points to ${Math.round(f.latestRiskScore)} this month`
          : `Current risk score is ${Math.round(f.latestRiskScore)}/100`,
    });
  }

  const score = Math.min(
    100,
    Math.round(reasons.reduce((sum, r) => sum + r.points, 0)),
  );
  const top = sortReasons(reasons).slice(0, 3);

  const actions: RecommendedAction[] = [...expiryActions(f.expiring, asOf)];
  const firstOfTarget = monthStart(targetMonth);
  if (f.openCorrections > 0)
    actions.push({
      key: 'CLOSE_CORRECTIONS',
      text: `Close ${plural(f.openCorrections, 'open correction')} before ${targetMonth} starts`,
      dueDate: maxDate(
        addCalendarDays(firstOfTarget, -1),
        addCalendarDays(asOf, 1),
      ),
      priority: f.openCorrections >= 3 ? 'HIGH' : 'MEDIUM',
    });
  if (!limitedHistory && lateness >= 0.2)
    actions.push({
      key: 'EARLY_UPLOADS',
      text: `Collect ${targetMonth} documents early — aim to upload by the 5th`,
      dueDate: addCalendarDays(firstOfTarget, 4),
      priority: lateness >= 0.5 ? 'HIGH' : 'MEDIUM',
    });
  if (f.unansweredQueries > 0)
    actions.push({
      key: 'ANSWER_QUERIES',
      text: `Reply to ${plural(f.unansweredQueries, 'open query', 'open queries')}`,
      dueDate: addCalendarDays(asOf, 2),
      priority: 'MEDIUM',
    });
  if ((f.payrollDelayDays ?? 0) >= 3)
    actions.push({
      key: 'PAYROLL_EARLY',
      text: `Close payroll for ${previousMonth(targetMonth)} by the 7th`,
      dueDate: maxDate(`${targetMonth}-07`, addCalendarDays(asOf, 1)),
      priority: 'MEDIUM',
    });
  // Order follows the reasons: the biggest driver's action first.
  const order = top.map((r) => r.key);
  const actionRank = (key: string) => {
    const map: Record<string, string> = {
      EXPIRY: 'EXPIRIES',
      CLOSE_CORRECTIONS: 'OPEN_CORRECTIONS',
      EARLY_UPLOADS: 'LATE_HISTORY',
      ANSWER_QUERIES: 'QUERIES',
      PAYROLL_EARLY: 'PAYROLL_DELAY',
    };
    const idx = order.indexOf(map[key.split(':')[0]] ?? '');
    return idx === -1 ? 99 : idx;
  };
  actions.sort((a, b) => actionRank(a.key) - actionRank(b.key));
  return { score, reasons: top, actions: actions.slice(0, 4), limitedHistory };
}

export function scoreContractor(
  f: ContractorFeatures,
  asOf: string,
  targetMonth: string,
): ScoreResult {
  const w = CONTRACTOR_WEIGHTS;
  const soon = f.expiring.filter((e) => e.daysLeft <= 21).length;
  const reasons: Reason[] = [
    {
      key: 'EXPIRIES',
      points:
        w.expiries * clamp01(f.expiring.length / 3 + (soon > 0 ? 0.5 : 0)),
      text:
        f.expiring.length > 0
          ? `${f.expiring[0].name} expires in ${plural(f.expiring[0].daysLeft, 'day')}${f.expiring.length > 1 ? ` (+${f.expiring.length - 1} more within 60 days)` : ''}`
          : 'No documents expiring',
    },
    {
      key: 'OPEN_CORRECTIONS',
      points: w.openCorrections * clamp01(f.openCorrections / 3),
      text: `${plural(f.openCorrections, 'document')} sent back and not yet re-uploaded`,
    },
    {
      key: 'REJECTIONS',
      points:
        w.rejections *
        clamp01(
          (f.docs6 > 0 ? f.rejectedDocs6 / f.docs6 / 0.3 : 0) * 0.6 +
            clamp01(f.corrections6 / 4) * 0.4,
        ),
      text:
        f.rejectedDocs6 > 0
          ? `${plural(f.rejectedDocs6, 'document')} rejected in the last 6 months`
          : `${plural(f.corrections6, 'correction request')} in the last 6 months`,
    },
    {
      key: 'OPEN_NCS',
      points: w.openNcs * clamp01(f.openNcs / 3),
      text: `${plural(f.openNcs, 'audit finding')} still open`,
    },
  ];
  const score = Math.min(
    100,
    Math.round(reasons.reduce((s, r) => s + r.points, 0)),
  );
  const top = sortReasons(reasons).slice(0, 3);
  const actions = expiryActions(f.expiring, asOf);
  if (f.openCorrections > 0)
    actions.push({
      key: 'CLOSE_CORRECTIONS',
      text: `Ask the contractor to re-upload ${plural(f.openCorrections, 'document')}`,
      dueDate: addCalendarDays(asOf, 5),
      priority: f.openCorrections >= 2 ? 'HIGH' : 'MEDIUM',
    });
  if (f.openNcs > 0)
    actions.push({
      key: 'CLOSE_NCS',
      text: `Follow up ${plural(f.openNcs, 'open audit finding')} with the contractor`,
      dueDate: addCalendarDays(asOf, 7),
      priority: 'MEDIUM',
    });
  return {
    score,
    reasons: top,
    actions: actions.slice(0, 4),
    limitedHistory: f.docs6 === 0 && f.corrections6 === 0,
  };
}

// ─── Calibration ────────────────────────────────────────────────────────────

/** Score buckets used to map a score to an observed miss rate. */
export const CALIBRATION_EDGES = [0, 10, 20, 30, 45, 60, 80, 101] as const;
/** Pseudo-count pulling sparse buckets toward the uncalibrated prior. */
const PRIOR_WEIGHT = 5;
/** Below this many labelled examples the table is not trusted at all. */
export const MIN_CALIBRATION_ROWS = 30;

export const BAND_THRESHOLDS = { HIGH: 0.5, MEDIUM: 0.25 } as const;

export interface CalibrationBucket {
  from: number;
  to: number;
  n: number;
  missed: number;
  probability: number;
}
export interface Calibration {
  subjectType: SubjectType;
  rows: number;
  calibrated: boolean;
  buckets: CalibrationBucket[];
}

/** Uncalibrated fallback: linear, so score 50 ≈ 0.38 and 80 ≈ 0.62. */
export function priorProbability(score: number): number {
  return Math.round(clamp01(score / 130) * 1000) / 1000;
}

function bucketIndex(score: number): number {
  for (let i = 0; i < CALIBRATION_EDGES.length - 1; i++)
    if (score >= CALIBRATION_EDGES[i] && score < CALIBRATION_EDGES[i + 1])
      return i;
  return CALIBRATION_EDGES.length - 2;
}

/**
 * Fit the score → probability table from (score, missed?) pairs. Each bucket's
 * rate is smoothed toward the prior and then forced to be non-decreasing
 * (pool-adjacent-violators), so a higher score never reads as safer.
 */
export function fitCalibration(
  subjectType: SubjectType,
  examples: { score: number; missed: boolean }[],
): Calibration {
  const buckets: CalibrationBucket[] = [];
  for (let i = 0; i < CALIBRATION_EDGES.length - 1; i++) {
    const from = CALIBRATION_EDGES[i];
    const to = CALIBRATION_EDGES[i + 1];
    buckets.push({ from, to, n: 0, missed: 0, probability: 0 });
  }
  for (const e of examples) {
    const b = buckets[bucketIndex(e.score)];
    b.n++;
    if (e.missed) b.missed++;
  }
  const calibrated = examples.length >= MIN_CALIBRATION_ROWS;
  const raw = buckets.map((b) => {
    const prior = priorProbability((b.from + Math.min(b.to, 100)) / 2);
    return calibrated
      ? (b.missed + PRIOR_WEIGHT * prior) / (b.n + PRIOR_WEIGHT)
      : prior;
  });
  // Pool adjacent violators, weighting by bucket size (+ prior weight).
  const blocks = raw.map((p, i) => ({
    p,
    w: buckets[i].n + PRIOR_WEIGHT,
    idx: [i],
  }));
  for (let i = 0; i < blocks.length - 1; ) {
    if (blocks[i].p > blocks[i + 1].p) {
      const a = blocks[i];
      const b = blocks[i + 1];
      const merged = {
        p: (a.p * a.w + b.p * b.w) / (a.w + b.w),
        w: a.w + b.w,
        idx: [...a.idx, ...b.idx],
      };
      blocks.splice(i, 2, merged);
      if (i > 0) i--;
    } else i++;
  }
  for (const block of blocks)
    for (const i of block.idx)
      buckets[i].probability = Math.round(block.p * 1000) / 1000;
  return { subjectType, rows: examples.length, calibrated, buckets };
}

export function probabilityFor(
  score: number,
  calibration?: Calibration,
): number {
  if (!calibration) return priorProbability(score);
  return calibration.buckets[bucketIndex(score)].probability;
}

export function bandFor(probability: number): RiskBand {
  if (probability >= BAND_THRESHOLDS.HIGH) return 'HIGH';
  if (probability >= BAND_THRESHOLDS.MEDIUM) return 'MEDIUM';
  return 'LOW';
}

/** Deterministic one-sentence summary; used when AI is off or fails. */
export function plainSummary(
  name: string,
  band: RiskBand,
  targetMonth: string,
  reasons: Reason[],
  actions: RecommendedAction[],
): string {
  const label =
    band === 'HIGH' ? 'is likely' : band === 'MEDIUM' ? 'may' : 'is unlikely';
  const verb = band === 'MEDIUM' ? 'miss' : 'to miss';
  const why = reasons.length
    ? ` — mainly because ${reasons[0].text.charAt(0).toLowerCase()}${reasons[0].text.slice(1)}`
    : '';
  const next =
    actions.length && band !== 'LOW'
      ? `. First step: ${actions[0].text}.`
      : '.';
  return `${name} ${label} ${verb} compliance items in ${targetMonth}${why}${next}`;
}

// ─── Backtest metrics ───────────────────────────────────────────────────────

export interface BacktestCounts {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
}
export function metrics(c: BacktestCounts): {
  precision: number | null;
  recall: number | null;
} {
  return {
    precision: c.tp + c.fp > 0 ? c.tp / (c.tp + c.fp) : null,
    recall: c.tp + c.fn > 0 ? c.tp / (c.tp + c.fn) : null,
  };
}
