/**
 * Orchestrates features → score → calibration → band for one as-of date, and
 * the walk-forward backtest. Takes a plain query function so the Nest service
 * and the stand-alone backtest script run exactly the same code.
 */
import { addCalendarDays } from '../common/operational-date';
import {
  BranchSubject,
  ContractorSubject,
  QueryFn,
  TableSet,
  contractorKey,
  existingTables,
  loadBranchFeatures,
  loadBranchOutcomes,
  loadBranchSubjects,
  loadContractorFeatures,
  loadContractorOutcomes,
  loadContractorSubjects,
} from './predictive-risk.features';
import {
  BacktestCounts,
  BranchFeatures,
  Calibration,
  ContractorFeatures,
  PREDICTIVE_RISK_MODEL_VERSION,
  Reason,
  RecommendedAction,
  RiskBand,
  SubjectType,
  bandFor,
  fitCalibration,
  metrics,
  monthEnd,
  monthStart,
  nextMonth,
  plainSummary,
  previousMonth,
  probabilityFor,
  scoreBranch,
  scoreContractor,
} from './predictive-risk.model';

export interface Prediction {
  subjectType: SubjectType;
  clientId: string;
  clientName?: string;
  branchId: string;
  branchName: string;
  contractorUserId: string | null;
  contractorName: string | null;
  asOfDate: string;
  targetMonth: string;
  score: number;
  probability: number;
  band: RiskBand;
  calibrated: boolean;
  limitedHistory: boolean;
  reasons: Reason[];
  actions: RecommendedAction[];
  features: BranchFeatures | ContractorFeatures;
  summary: string;
  modelVersion: string;
}

export interface Example {
  key: string;
  score: number;
  missed: boolean;
}

/** As-of date used to predict month M: the last day of the month before. */
export const asOfForMonth = (month: string) =>
  addCalendarDays(monthStart(month), -1);

const windowFor = (
  asOf: string,
  target: string,
  branchIds?: string[] | null,
) => ({
  asOf,
  targetStart: monthStart(target),
  targetEnd: monthEnd(target),
  branchIds: branchIds ?? null,
});

/** Labelled (score, missed?) examples for target month M. Subjects with nothing due in M are skipped. */
export async function examplesForMonth(
  query: QueryFn,
  tables: TableSet,
  month: string,
  branchIds?: string[] | null,
): Promise<Record<SubjectType, Example[]>> {
  const asOf = asOfForMonth(month);
  const w = windowFor(asOf, month, branchIds);
  const [bf, bo, cf, co] = [
    await loadBranchFeatures(query, w, tables),
    await loadBranchOutcomes(query, w, tables),
    await loadContractorFeatures(query, w, tables),
    await loadContractorOutcomes(query, w, tables),
  ];
  const branch: Example[] = [];
  for (const [id, f] of bf) {
    const o = bo.get(id);
    if (!o || o.due === 0) continue;
    branch.push({
      key: id,
      score: scoreBranch(f, asOf, month).score,
      missed: o.missed > 0,
    });
  }
  const contractor: Example[] = [];
  for (const [key, f] of cf) {
    const o = co.get(key);
    if (!o || o.due === 0) continue;
    contractor.push({
      key,
      score: scoreContractor(f, asOf, month).score,
      missed: o.missed > 0,
    });
  }
  return { BRANCH: branch, CONTRACTOR: contractor };
}

export interface CalibrationSet {
  BRANCH: Calibration;
  CONTRACTOR: Calibration;
}

/** Fit calibration from the `months` complete months before `targetMonth`'s as-of date. */
export async function fitCalibrationBefore(
  query: QueryFn,
  tables: TableSet,
  targetMonth: string,
  months = 12,
  cache?: Map<string, Record<SubjectType, Example[]>>,
  branchIds?: string[] | null,
): Promise<CalibrationSet> {
  // The latest usable month must be fully past at the as-of date, i.e. at
  // least two months before the target (target-1 is still running).
  const ex: Record<SubjectType, Example[]> = { BRANCH: [], CONTRACTOR: [] };
  let m = previousMonth(previousMonth(targetMonth));
  for (let i = 0; i < months; i++, m = previousMonth(m)) {
    let got = cache?.get(m);
    if (!got) {
      got = await examplesForMonth(query, tables, m, branchIds);
      cache?.set(m, got);
    }
    ex.BRANCH.push(...got.BRANCH);
    ex.CONTRACTOR.push(...got.CONTRACTOR);
  }
  return {
    BRANCH: fitCalibration('BRANCH', ex.BRANCH),
    CONTRACTOR: fitCalibration('CONTRACTOR', ex.CONTRACTOR),
  };
}

/** Predictions for every in-scope subject as of `asOf` (IST date) for the month after it. */
export async function computePredictions(
  query: QueryFn,
  asOf: string,
  opts: {
    calibrationMonths?: number;
    branchIds?: string[] | null;
    tables?: TableSet;
  } = {},
): Promise<{
  predictions: Prediction[];
  calibration: CalibrationSet;
  targetMonth: string;
}> {
  const tables = opts.tables ?? (await existingTables(query));
  const targetMonth = nextMonth(asOf);
  const w = windowFor(asOf, targetMonth, opts.branchIds);
  const calibration = await fitCalibrationBefore(
    query,
    tables,
    targetMonth,
    opts.calibrationMonths ?? 12,
    undefined,
    opts.branchIds,
  );
  const predictions: Prediction[] = [];

  const branches: BranchSubject[] = await loadBranchSubjects(query, w);
  const bf = await loadBranchFeatures(query, w, tables);
  for (const s of branches) {
    const f = bf.get(s.branchId);
    if (!f) continue;
    const r = scoreBranch(f, asOf, targetMonth);
    const probability = probabilityFor(r.score, calibration.BRANCH);
    const band = bandFor(probability);
    predictions.push({
      subjectType: 'BRANCH',
      clientId: s.clientId,
      clientName: s.clientName,
      branchId: s.branchId,
      branchName: s.branchName,
      contractorUserId: null,
      contractorName: null,
      asOfDate: asOf,
      targetMonth,
      score: r.score,
      probability,
      band,
      calibrated: calibration.BRANCH.calibrated,
      limitedHistory: r.limitedHistory,
      reasons: r.reasons,
      actions: r.actions,
      features: f,
      summary: plainSummary(
        s.branchName,
        band,
        targetMonth,
        r.reasons,
        r.actions,
      ),
      modelVersion: PREDICTIVE_RISK_MODEL_VERSION,
    });
  }

  const contractors: ContractorSubject[] = await loadContractorSubjects(
    query,
    w,
    tables,
  );
  const cf = await loadContractorFeatures(query, w, tables);
  for (const s of contractors) {
    const f = cf.get(contractorKey(s.branchId, s.contractorUserId));
    if (!f) continue;
    const r = scoreContractor(f, asOf, targetMonth);
    const probability = probabilityFor(r.score, calibration.CONTRACTOR);
    const band = bandFor(probability);
    const label = `${s.contractorName} at ${s.branchName}`;
    predictions.push({
      subjectType: 'CONTRACTOR',
      clientId: s.clientId,
      branchId: s.branchId,
      branchName: s.branchName,
      contractorUserId: s.contractorUserId,
      contractorName: s.contractorName,
      asOfDate: asOf,
      targetMonth,
      score: r.score,
      probability,
      band,
      calibrated: calibration.CONTRACTOR.calibrated,
      limitedHistory: r.limitedHistory,
      reasons: r.reasons,
      actions: r.actions,
      features: f,
      summary: plainSummary(label, band, targetMonth, r.reasons, r.actions),
      modelVersion: PREDICTIVE_RISK_MODEL_VERSION,
    });
  }
  return { predictions, calibration, targetMonth };
}

// ─── Backtest ───────────────────────────────────────────────────────────────

export interface BacktestMonth {
  month: string;
  subjectType: SubjectType;
  rows: number;
  missed: number;
  calibrated: boolean;
  high: BacktestCounts;
  highOrMedium: BacktestCounts;
}
export interface BacktestSummary {
  subjectType: SubjectType;
  rows: number;
  missed: number;
  baseRate: number | null;
  high: BacktestCounts & { precision: number | null; recall: number | null };
  highOrMedium: BacktestCounts & {
    precision: number | null;
    recall: number | null;
  };
}
export interface BacktestReport {
  modelVersion: string;
  months: string[];
  perMonth: BacktestMonth[];
  summary: BacktestSummary[];
}

const zero = (): BacktestCounts => ({ tp: 0, fp: 0, fn: 0, tn: 0 });
function tally(c: BacktestCounts, predicted: boolean, actual: boolean) {
  if (predicted && actual) c.tp++;
  else if (predicted) c.fp++;
  else if (actual) c.fn++;
  else c.tn++;
}

/**
 * Walk-forward backtest: for each of the last `months` complete months M,
 * score subjects as of the day before M, calibrate ONLY on months that were
 * already complete at that date, and compare the band with what happened.
 */
export async function runBacktest(
  query: QueryFn,
  opts: {
    months?: number;
    /** Last month to evaluate (default: the last fully past month before `today`). */
    lastMonth?: string;
    today: string;
    calibrationMonths?: number;
    branchIds?: string[] | null;
  },
): Promise<BacktestReport> {
  const tables = await existingTables(query);
  const count = Math.min(Math.max(opts.months ?? 6, 1), 24);
  const calMonths = opts.calibrationMonths ?? 12;
  let last = opts.lastMonth ?? previousMonth(opts.today.slice(0, 7));
  if (monthEnd(last) >= opts.today)
    last = previousMonth(opts.today.slice(0, 7));
  const evalMonths: string[] = [];
  for (let i = 0, m = last; i < count; i++, m = previousMonth(m))
    evalMonths.unshift(m);

  const cache = new Map<string, Record<SubjectType, Example[]>>();
  const perMonth: BacktestMonth[] = [];
  for (const month of evalMonths) {
    const calibration = await fitCalibrationBefore(
      query,
      tables,
      month,
      calMonths,
      cache,
      opts.branchIds,
    );
    let ex = cache.get(month);
    if (!ex) {
      ex = await examplesForMonth(query, tables, month, opts.branchIds);
      cache.set(month, ex);
    }
    for (const type of ['BRANCH', 'CONTRACTOR'] as SubjectType[]) {
      const high = zero();
      const hm = zero();
      for (const e of ex[type]) {
        const band = bandFor(probabilityFor(e.score, calibration[type]));
        tally(high, band === 'HIGH', e.missed);
        tally(hm, band !== 'LOW', e.missed);
      }
      perMonth.push({
        month,
        subjectType: type,
        rows: ex[type].length,
        missed: ex[type].filter((e) => e.missed).length,
        calibrated: calibration[type].calibrated,
        high,
        highOrMedium: hm,
      });
    }
  }
  const summary: BacktestSummary[] = (
    ['BRANCH', 'CONTRACTOR'] as SubjectType[]
  ).map((type) => {
    const rows = perMonth.filter((p) => p.subjectType === type);
    const sum = (pick: (p: BacktestMonth) => BacktestCounts) =>
      rows.reduce((acc, p) => {
        const c = pick(p);
        return {
          tp: acc.tp + c.tp,
          fp: acc.fp + c.fp,
          fn: acc.fn + c.fn,
          tn: acc.tn + c.tn,
        };
      }, zero());
    const high = sum((p) => p.high);
    const hm = sum((p) => p.highOrMedium);
    const total = rows.reduce((s, p) => s + p.rows, 0);
    const missed = rows.reduce((s, p) => s + p.missed, 0);
    return {
      subjectType: type,
      rows: total,
      missed,
      baseRate: total ? missed / total : null,
      high: { ...high, ...metrics(high) },
      highOrMedium: { ...hm, ...metrics(hm) },
    };
  });
  return {
    modelVersion: PREDICTIVE_RISK_MODEL_VERSION,
    months: evalMonths,
    perMonth,
    summary,
  };
}

const fmt = (v: number | null) =>
  v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`;
export function formatBacktest(r: BacktestReport): string {
  const lines = [
    `Predictive risk backtest (${r.modelVersion}) — months ${r.months[0]} … ${r.months[r.months.length - 1]}`,
    '',
    '| Subject | Rows | Missed (base rate) | HIGH precision | HIGH recall | HIGH+MEDIUM precision | HIGH+MEDIUM recall |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const s of r.summary)
    lines.push(
      `| ${s.subjectType} | ${s.rows} | ${s.missed} (${fmt(s.baseRate)}) | ${fmt(s.high.precision)} | ${fmt(s.high.recall)} | ${fmt(s.highOrMedium.precision)} | ${fmt(s.highOrMedium.recall)} |`,
    );
  lines.push(
    '',
    '| Month | Subject | Rows | Missed | Calibrated | HIGH tp/fp/fn | H+M tp/fp/fn |',
    '|---|---|---|---|---|---|---|',
  );
  for (const p of r.perMonth)
    lines.push(
      `| ${p.month} | ${p.subjectType} | ${p.rows} | ${p.missed} | ${p.calibrated ? 'yes' : 'no (prior)'} | ${p.high.tp}/${p.high.fp}/${p.high.fn} | ${p.highOrMedium.tp}/${p.highOrMedium.fp}/${p.highOrMedium.fn} |`,
    );
  return lines.join('\n');
}
