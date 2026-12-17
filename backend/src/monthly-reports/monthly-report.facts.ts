import {
  actualAuditObservationSql,
  actualAuditSql,
  actualRegistrationSql,
} from '../common/actual-records';
import { publishedObservationSql } from '../audits/client-audit-progress';

/**
 * Monthly report facts. These numbers are the single source of truth for a
 * report: they are computed here in SQL, frozen into monthly_reports.facts,
 * and the AI only writes prose around them (see monthly-report.narrative.ts).
 *
 * Every query takes the client ids as `$1::uuid[]` and filters on it, so a
 * client report can only ever read that client's rows and the CEO report is
 * simply the same queries over every active client.
 */

export type QueryFn = (sql: string, params: unknown[]) => Promise<any[]>;

export interface ItemCounts {
  total: number;
  onTime: number;
  late: number;
  missed: number;
}
export interface BranchItems extends ItemCounts {
  branchId: string | null;
  branchName: string;
}
export interface KeyFinding {
  auditCode: string | null;
  branchName: string;
  risk: string;
  observation: string;
}
export interface ExpiryItem {
  branchName: string;
  type: string;
  expiryDate: string;
}
export interface ReturnCounts {
  due: number;
  filed: number;
  filedOnTime: number;
}
export interface HelpdeskCounts {
  tickets: number;
  withSla: number;
  metSla: number;
  slaPercent: number | null;
  openBreached: number;
}
export interface PayrollCounts {
  runs: number;
  onTime: number;
  onTimePercent: number | null;
}
export interface CorrectionCounts {
  total: number;
  critical: number;
  high: number;
}
export interface ScorePoint {
  period: string;
  score: number | null;
}

/**
 * Optional extra sections (e.g. predicted compliance risk) contributed by other
 * modules. Their numbers are part of the facts and therefore allowed in prose.
 */
export interface ReportSection {
  key: string;
  title: string;
  rows: Array<{ label: string; value: string | number }>;
  /** One factual sentence the template narrative can use for "at risk". */
  riskSentence?: string;
}

export interface ClientMonthFacts {
  kind: 'CLIENT';
  clientId: string;
  clientName: string;
  period: string; // YYYY-MM
  periodLabel: string; // November 2026
  asOf: string; // first day after the period (YYYY-MM-DD)
  complianceScore: number | null;
  previousScore: number | null;
  scoreChange: number | null;
  items: ItemCounts;
  byBranch: BranchItems[];
  openCorrections: CorrectionCounts;
  audits: { completed: number; keyFindings: KeyFinding[] };
  expiries: { windowDays: number; next60Days: number; items: ExpiryItem[] };
  returns: ReturnCounts;
  helpdesk: HelpdeskCounts;
  payroll: PayrollCounts;
  trend: ScorePoint[];
  sections: ReportSection[];
}

export interface ClientRanking {
  clientId: string;
  clientName: string;
  score: number | null;
  scoreChange: number | null;
  missed: number;
}
export interface CrmPerformance {
  crmId: string | null;
  crmName: string;
  clients: number;
  score: number | null;
  missed: number;
  openCorrections: number;
  helpdeskSlaPercent: number | null;
}

export interface CeoMonthFacts {
  kind: 'CEO';
  period: string;
  periodLabel: string;
  asOf: string;
  clients: number;
  complianceScore: number | null;
  previousScore: number | null;
  scoreChange: number | null;
  items: ItemCounts;
  openCorrections: CorrectionCounts;
  audits: { completed: number };
  expiries: { windowDays: number; next60Days: number };
  returns: ReturnCounts;
  helpdesk: HelpdeskCounts;
  payroll: PayrollCounts;
  topClients: ClientRanking[];
  bottomClients: ClientRanking[];
  crmPerformance: CrmPerformance[];
  trend: ScorePoint[];
  sections: ReportSection[];
}

export type MonthFacts = ClientMonthFacts | CeoMonthFacts;

/* ------------------------------------------------------------------ */
/*  Period helpers                                                     */
/* ------------------------------------------------------------------ */

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function parsePeriod(period: string): {
  start: string;
  end: string;
  label: string;
  year: number;
  month: number;
} {
  const m = /^(\d{4})-(\d{2})$/.exec(period || '');
  const year = m ? Number(m[1]) : NaN;
  const month = m ? Number(m[2]) : NaN;
  if (!m || month < 1 || month > 12 || year < 2020 || year > 2100)
    throw new Error('Period must be YYYY-MM');
  const ny = month === 12 ? year + 1 : year;
  const nm = month === 12 ? 1 : month + 1;
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    start: `${year}-${pad(month)}-01`,
    end: `${ny}-${pad(nm)}-01`,
    label: `${MONTHS[month - 1]} ${year}`,
    year,
    month,
  };
}

/** The month that closed before `now` in India (the report's period). */
export function previousClosedPeriod(now = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60_000);
  let y = ist.getUTCFullYear();
  let m = ist.getUTCMonth(); // 0-based current month == 1-based previous month
  if (m === 0) {
    y -= 1;
    m = 12;
  }
  return `${y}-${String(m).padStart(2, '0')}`;
}

const n = (v: unknown): number => Number(v ?? 0) || 0;
const pct = (num: number, den: number): number | null =>
  den > 0 ? Math.round((num * 1000) / den) / 10 : null;
const diff = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : Math.round((a - b) * 10) / 10;

/* ------------------------------------------------------------------ */
/*  SQL                                                                */
/* ------------------------------------------------------------------ */

/** IST calendar date of a timestamp column. */
const istDate = (col: string) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`;

/** Midnight IST of a date parameter, as timestamptz (independent of the session time zone). */
const istMidnight = (param: string) =>
  `(${param}::date::timestamp AT TIME ZONE 'Asia/Kolkata')`;

/**
 * Compliance items due in the month. On time = submitted/approved on or before
 * the due date; late = completed after it; missed = not completed at all.
 * Score = share of items completed on time.
 */
export const ITEMS_SQL = `
  SELECT ct.client_id, ct.branch_id,
         COALESCE(b.branchname, 'Company level') AS branch_name,
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE ct.status IN ('APPROVED','SUBMITTED')
            AND ${istDate('COALESCE(ct.approved_at, ct.updated_at)')} <= ct.due_date)::int AS on_time,
         COUNT(*) FILTER (WHERE ct.status IN ('APPROVED','SUBMITTED')
            AND ${istDate('COALESCE(ct.approved_at, ct.updated_at)')} > ct.due_date)::int AS late,
         COUNT(*) FILTER (WHERE ct.status NOT IN ('APPROVED','SUBMITTED'))::int AS missed
    FROM compliance_tasks ct
    LEFT JOIN client_branches b ON b.id = ct.branch_id
   WHERE ct.client_id = ANY($1::uuid[])
     AND ct.due_date >= $2::date AND ct.due_date < $3::date
     AND ct.status <> 'NOT_APPLICABLE'
     AND (ct.branch_id IS NULL OR COALESCE(b.isdeleted, false) = false)
   GROUP BY ct.client_id, ct.branch_id, b.branchname
   ORDER BY branch_name`;

/** Monthly score per client for the six months ending with the period. */
export const TREND_SQL = `
  WITH months AS (
    SELECT generate_series($2::date - interval '5 months', $2::date, interval '1 month')::date AS m
  )
  SELECT ct.client_id, to_char(months.m, 'YYYY-MM') AS period,
         COUNT(ct.id)::int AS total,
         COUNT(ct.id) FILTER (WHERE ct.status IN ('APPROVED','SUBMITTED')
            AND ${istDate('COALESCE(ct.approved_at, ct.updated_at)')} <= ct.due_date)::int AS on_time
    FROM months
    JOIN compliance_tasks ct
      ON ct.due_date >= months.m AND ct.due_date < (months.m + interval '1 month')::date
     AND ct.client_id = ANY($1::uuid[])
     AND ct.status <> 'NOT_APPLICABLE'
    LEFT JOIN client_branches b ON b.id = ct.branch_id
   WHERE (ct.branch_id IS NULL OR COALESCE(b.isdeleted, false) = false)
   GROUP BY ct.client_id, months.m
   ORDER BY months.m`;

/** Audit observations still open that were raised before the period ended. */
export const CORRECTIONS_SQL = `
  SELECT a.client_id,
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE UPPER(COALESCE(o.risk,'')) = 'CRITICAL')::int AS critical,
         COUNT(*) FILTER (WHERE UPPER(COALESCE(o.risk,'')) = 'HIGH')::int AS high
    FROM audit_observations o
    JOIN audits a ON a.id = o.audit_id
   WHERE a.client_id = ANY($1::uuid[])
     AND UPPER(COALESCE(o.status,'OPEN')) NOT IN ('RESOLVED','CLOSED')
     AND o.created_at < ${istMidnight('$2')}
     AND ${actualAuditSql('a')}
     AND ${actualAuditObservationSql('o')}
     AND ${publishedObservationSql('o', 'a')}
   GROUP BY a.client_id`;

export const AUDITS_DONE_SQL = `
  SELECT a.client_id, COUNT(*)::int AS completed
    FROM audits a
   WHERE a.client_id = ANY($1::uuid[])
     AND a.status = 'COMPLETED'
     AND COALESCE(a.submitted_at, a.updated_at) >= ${istMidnight('$2')}
     AND COALESCE(a.submitted_at, a.updated_at) < ${istMidnight('$3')}
     AND ${actualAuditSql('a')}
   GROUP BY a.client_id`;

export const KEY_FINDINGS_SQL = `
  SELECT a.audit_code, COALESCE(b.branchname, 'Company level') AS branch_name,
         UPPER(COALESCE(o.risk, 'UNRATED')) AS risk,
         LEFT(o.observation, 180) AS observation
    FROM audit_observations o
    JOIN audits a ON a.id = o.audit_id
    LEFT JOIN client_branches b ON b.id = a.branch_id
   WHERE a.client_id = ANY($1::uuid[])
     AND a.status = 'COMPLETED'
     AND COALESCE(a.submitted_at, a.updated_at) >= ${istMidnight('$2')}
     AND COALESCE(a.submitted_at, a.updated_at) < ${istMidnight('$3')}
     AND ${actualAuditSql('a')}
     AND ${actualAuditObservationSql('o')}
     AND ${publishedObservationSql('o', 'a')}
   ORDER BY CASE UPPER(COALESCE(o.risk,'')) WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1
              WHEN 'MEDIUM' THEN 2 ELSE 3 END, o.created_at
   LIMIT 5`;

/** Registrations expiring within 60 days after the period closed. */
export const EXPIRIES_SQL = `
  SELECT r.client_id, COALESCE(b.branchname, 'Company level') AS branch_name,
         r.type, to_char(r.expiry_date, 'YYYY-MM-DD') AS expiry_date
    FROM branch_registrations r
    LEFT JOIN client_branches b ON b.id = r.branch_id
   WHERE r.client_id = ANY($1::uuid[])
     AND r.expiry_date >= $2::date
     AND r.expiry_date < ($2::date + 60)
     AND COALESCE(b.isdeleted, false) = false
     AND ${actualRegistrationSql('r')}
   ORDER BY r.expiry_date, branch_name`;

export const RETURNS_SQL = `
  SELECT r.client_id,
         COUNT(*)::int AS due,
         COUNT(*) FILTER (WHERE r.status IN ('SUBMITTED','APPROVED'))::int AS filed,
         COUNT(*) FILTER (WHERE r.status IN ('SUBMITTED','APPROVED')
            AND (r.due_date IS NULL OR r.filed_date <= r.due_date))::int AS filed_on_time
    FROM compliance_returns r
   WHERE r.client_id = ANY($1::uuid[])
     AND COALESCE(r.is_deleted, false) = false
     AND r.period_year = $2::int AND r.period_month = $3::int
     AND r.status <> 'NOT_APPLICABLE'
   GROUP BY r.client_id`;

/** Tickets raised in the month; met = resolved/closed by the SLA due time. */
export const HELPDESK_SQL = `
  SELECT t.client_id,
         COUNT(*)::int AS tickets,
         COUNT(*) FILTER (WHERE t.sla_due_at IS NOT NULL)::int AS with_sla,
         COUNT(*) FILTER (WHERE t.sla_due_at IS NOT NULL
            AND UPPER(t.status) IN ('RESOLVED','CLOSED')
            AND t.updated_at <= t.sla_due_at)::int AS met_sla,
         COUNT(*) FILTER (WHERE t.sla_due_at IS NOT NULL
            AND UPPER(t.status) NOT IN ('RESOLVED','CLOSED')
            AND t.sla_due_at < ${istMidnight('$3')})::int AS open_breached
    FROM helpdesk_tickets t
   WHERE t.client_id = ANY($1::uuid[])
     AND COALESCE(t.is_test, false) = false
     AND t.created_at >= ${istMidnight('$2')} AND t.created_at < ${istMidnight('$3')}
   GROUP BY t.client_id`;

/**
 * Payroll runs approved in the month. On time = approved by the 7th of the
 * month after the payroll period.
 */
export const PAYROLL_DUE_DAY = 7;
export const PAYROLL_SQL = `
  SELECT pr.client_id,
         COUNT(*)::int AS runs,
         COUNT(*) FILTER (WHERE ${istDate('pr.approved_at')} <=
            (make_date(pr.period_year, pr.period_month, 1) + interval '1 month')::date + ${PAYROLL_DUE_DAY - 1})::int AS on_time
    FROM payroll_runs pr
   WHERE pr.client_id = ANY($1::uuid[])
     AND pr.approved_at IS NOT NULL
     AND pr.approved_at >= ${istMidnight('$2')} AND pr.approved_at < ${istMidnight('$3')}
   GROUP BY pr.client_id`;

export const ACTIVE_CLIENTS_SQL = `
  SELECT c.id, c.client_name
    FROM clients c
   WHERE c.is_active = true AND COALESCE(c.is_deleted, false) = false
   ORDER BY c.client_name`;

export const CLIENT_CRM_SQL = `
  SELECT c.id AS client_id,
         COALESCE(cac.assigned_to_user_id, c.assigned_crm_id) AS crm_id,
         u.name AS crm_name
    FROM clients c
    LEFT JOIN client_assignments_current cac
      ON cac.client_id = c.id AND cac.assignment_type = 'CRM'
    LEFT JOIN users u ON u.id = COALESCE(cac.assigned_to_user_id, c.assigned_crm_id)
   WHERE c.id = ANY($1::uuid[])`;

/* ------------------------------------------------------------------ */
/*  Assembly                                                           */
/* ------------------------------------------------------------------ */

interface RawFacts {
  items: any[];
  trend: any[];
  corrections: any[];
  audits: any[];
  expiries: any[];
  returns: any[];
  helpdesk: any[];
  payroll: any[];
}

async function loadRaw(
  q: QueryFn,
  clientIds: string[],
  period: string,
): Promise<RawFacts> {
  const p = parsePeriod(period);
  const base = [clientIds, p.start, p.end];
  const [
    items,
    trend,
    corrections,
    audits,
    expiries,
    returns,
    helpdesk,
    payroll,
  ] = await Promise.all([
    q(ITEMS_SQL, base),
    q(TREND_SQL, [clientIds, p.start]),
    q(CORRECTIONS_SQL, [clientIds, p.end]),
    q(AUDITS_DONE_SQL, base),
    q(EXPIRIES_SQL, [clientIds, p.end]),
    q(RETURNS_SQL, [clientIds, p.year, p.month]),
    q(HELPDESK_SQL, base),
    q(PAYROLL_SQL, base),
  ]);
  return {
    items,
    trend,
    corrections,
    audits,
    expiries,
    returns,
    helpdesk,
    payroll,
  };
}

function sumItems(rows: any[]): ItemCounts {
  return rows.reduce(
    (acc, r) => ({
      total: acc.total + n(r.total),
      onTime: acc.onTime + n(r.on_time),
      late: acc.late + n(r.late),
      missed: acc.missed + n(r.missed),
    }),
    { total: 0, onTime: 0, late: 0, missed: 0 },
  );
}

function trendFor(rows: any[], period: string): ScorePoint[] {
  const p = parsePeriod(period);
  const out: ScorePoint[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(p.year, p.month - 1 - i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const hit = rows.filter((r) => r.period === key);
    const total = hit.reduce((s, r) => s + n(r.total), 0);
    const onTime = hit.reduce((s, r) => s + n(r.on_time), 0);
    out.push({ period: key, score: pct(onTime, total) });
  }
  return out;
}

function helpdeskFrom(rows: any[]): HelpdeskCounts {
  const tickets = rows.reduce((s, r) => s + n(r.tickets), 0);
  const withSla = rows.reduce((s, r) => s + n(r.with_sla), 0);
  const metSla = rows.reduce((s, r) => s + n(r.met_sla), 0);
  const openBreached = rows.reduce((s, r) => s + n(r.open_breached), 0);
  return {
    tickets,
    withSla,
    metSla,
    slaPercent: pct(metSla, withSla),
    openBreached,
  };
}

function payrollFrom(rows: any[]): PayrollCounts {
  const runs = rows.reduce((s, r) => s + n(r.runs), 0);
  const onTime = rows.reduce((s, r) => s + n(r.on_time), 0);
  return { runs, onTime, onTimePercent: pct(onTime, runs) };
}

function returnsFrom(rows: any[]): ReturnCounts {
  return {
    due: rows.reduce((s, r) => s + n(r.due), 0),
    filed: rows.reduce((s, r) => s + n(r.filed), 0),
    filedOnTime: rows.reduce((s, r) => s + n(r.filed_on_time), 0),
  };
}

function correctionsFrom(rows: any[]): CorrectionCounts {
  return {
    total: rows.reduce((s, r) => s + n(r.total), 0),
    critical: rows.reduce((s, r) => s + n(r.critical), 0),
    high: rows.reduce((s, r) => s + n(r.high), 0),
  };
}

export async function computeClientFacts(
  q: QueryFn,
  client: { id: string; name: string },
  period: string,
): Promise<ClientMonthFacts> {
  const p = parsePeriod(period);
  const ids = [client.id];
  const raw = await loadRaw(q, ids, period);
  const findings = await q(KEY_FINDINGS_SQL, [ids, p.start, p.end]);
  const items = sumItems(raw.items);
  const trend = trendFor(raw.trend, period);
  const score = pct(items.onTime, items.total);
  const previousScore = trend[4]?.score ?? null;
  return {
    kind: 'CLIENT',
    clientId: client.id,
    clientName: client.name,
    period,
    periodLabel: p.label,
    asOf: p.end,
    complianceScore: score,
    previousScore,
    scoreChange: diff(score, previousScore),
    items,
    byBranch: raw.items.map((r) => ({
      branchId: r.branch_id ?? null,
      branchName: r.branch_name,
      total: n(r.total),
      onTime: n(r.on_time),
      late: n(r.late),
      missed: n(r.missed),
    })),
    openCorrections: correctionsFrom(raw.corrections),
    audits: {
      completed: raw.audits.reduce((s, r) => s + n(r.completed), 0),
      keyFindings: findings.map((f) => ({
        auditCode: f.audit_code ?? null,
        branchName: f.branch_name,
        risk: f.risk,
        observation: String(f.observation || '').trim(),
      })),
    },
    expiries: {
      windowDays: 60,
      next60Days: raw.expiries.length,
      items: raw.expiries.slice(0, 10).map((e) => ({
        branchName: e.branch_name,
        type: e.type,
        expiryDate: e.expiry_date,
      })),
    },
    returns: returnsFrom(raw.returns),
    helpdesk: helpdeskFrom(raw.helpdesk),
    payroll: payrollFrom(raw.payroll),
    trend,
    sections: [],
  };
}

export async function computeCeoFacts(
  q: QueryFn,
  period: string,
): Promise<CeoMonthFacts> {
  const p = parsePeriod(period);
  const clients: Array<{ id: string; client_name: string }> = await q(
    ACTIVE_CLIENTS_SQL,
    [],
  );
  const ids = clients.map((c) => c.id);
  const raw = await loadRaw(q, ids, period);
  const crmRows = ids.length ? await q(CLIENT_CRM_SQL, [ids]) : [];
  const items = sumItems(raw.items);
  const trend = trendFor(raw.trend, period);
  const score = pct(items.onTime, items.total);
  const previousScore = trend[4]?.score ?? null;
  const by = <T>(rows: any[], id: string) =>
    rows.filter((r) => r.client_id === id) as T[];
  const prevKey = trend[4]?.period;

  const perClient = clients.map((c) => {
    const it = sumItems(by(raw.items, c.id));
    const s = pct(it.onTime, it.total);
    const prevRows = by<any>(raw.trend, c.id).filter(
      (r) => r.period === prevKey,
    );
    const prev = pct(
      prevRows.reduce((a, r) => a + n(r.on_time), 0),
      prevRows.reduce((a, r) => a + n(r.total), 0),
    );
    return {
      clientId: c.id,
      clientName: c.client_name,
      items: it,
      score: s,
      scoreChange: diff(s, prev),
      missed: it.missed,
      corrections: correctionsFrom(by(raw.corrections, c.id)).total,
      helpdesk: helpdeskFrom(by(raw.helpdesk, c.id)),
    };
  });
  const ranked = perClient
    .filter((c) => c.score !== null)
    .sort(
      (a, b) =>
        (b.score as number) - (a.score as number) ||
        a.clientName.localeCompare(b.clientName),
    );
  const toRank = (c: (typeof perClient)[number]): ClientRanking => ({
    clientId: c.clientId,
    clientName: c.clientName,
    score: c.score,
    scoreChange: c.scoreChange,
    missed: c.missed,
  });

  const crmMap = new Map<
    string,
    { id: string | null; name: string; clientIds: string[] }
  >();
  for (const c of clients) {
    const row = crmRows.find((r) => r.client_id === c.id);
    const key = row?.crm_id ?? 'unassigned';
    const entry: { id: string | null; name: string; clientIds: string[] } =
      crmMap.get(key) ?? {
        id: row?.crm_id ?? null,
        name: row?.crm_name ?? 'Unassigned',
        clientIds: [],
      };
    entry.clientIds.push(c.id);
    crmMap.set(key, entry);
  }
  const crmPerformance: CrmPerformance[] = [...crmMap.values()]
    .map((crm) => {
      const mine = perClient.filter((c) => crm.clientIds.includes(c.clientId));
      const it = sumItems(
        mine.map((c) => ({
          total: c.items.total,
          on_time: c.items.onTime,
          late: c.items.late,
          missed: c.items.missed,
        })),
      );
      const met = mine.reduce((s, c) => s + c.helpdesk.metSla, 0);
      const withSla = mine.reduce((s, c) => s + c.helpdesk.withSla, 0);
      return {
        crmId: crm.id,
        crmName: crm.name,
        clients: crm.clientIds.length,
        score: pct(it.onTime, it.total),
        missed: it.missed,
        openCorrections: mine.reduce((s, c) => s + c.corrections, 0),
        helpdeskSlaPercent: pct(met, withSla),
      };
    })
    .sort(
      (a, b) =>
        (b.score ?? -1) - (a.score ?? -1) || a.crmName.localeCompare(b.crmName),
    );

  return {
    kind: 'CEO',
    period,
    periodLabel: p.label,
    asOf: p.end,
    clients: clients.length,
    complianceScore: score,
    previousScore,
    scoreChange: diff(score, previousScore),
    items,
    openCorrections: correctionsFrom(raw.corrections),
    audits: { completed: raw.audits.reduce((s, r) => s + n(r.completed), 0) },
    expiries: { windowDays: 60, next60Days: raw.expiries.length },
    returns: returnsFrom(raw.returns),
    helpdesk: helpdeskFrom(raw.helpdesk),
    payroll: payrollFrom(raw.payroll),
    topClients: ranked.slice(0, 5).map(toRank),
    // Never repeat a top-five client in the bottom list.
    bottomClients: ranked
      .slice(Math.max(5, ranked.length - 5))
      .reverse()
      .map(toRank),
    crmPerformance,
    trend,
    sections: [],
  };
}
