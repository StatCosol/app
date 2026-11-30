/**
 * Point-in-time feature SQL for the predictive risk model.
 *
 * Every query is evaluated "as of" an IST calendar date C: only facts known on
 * or before C count (uploads after C are treated as not yet done), so the same
 * SQL serves the daily job (C = today) and the backtest (C = last day of the
 * month before the evaluated month).
 *
 * Timestamps are converted to IST calendar dates with
 * `(col::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`. Naive `timestamp`
 * columns are stored in UTC, so the executor MUST run with session time zone
 * UTC (see `withUtcSession`) for that cast to be correct.
 *
 * Test/synthetic records are excluded with the shared actual-records helpers
 * and the same explicit "TEST ONLY"/"SYNTHETIC TEST ONLY" prefix convention.
 */
import {
  actualAuditNcDocumentSql,
  actualAuditSql,
  actualContractorDocumentSql,
  actualRegistrationSql,
} from '../common/actual-records';
import { actualAuditRequestSql } from '../helpdesk/actual-audit-request';
import type {
  BranchFeatures,
  ContractorFeatures,
  ExpiringItem,
} from './predictive-risk.model';

export type QueryFn = (
  sql: string,
  params: unknown[],
) => Promise<Record<string, any>[]>;

export interface FeatureWindow {
  /** As-of IST date, YYYY-MM-DD. */
  asOf: string;
  /** Target month first/last day, YYYY-MM-DD. */
  targetStart: string;
  targetEnd: string;
  /** Optional restriction to some branches (tests, scoped recompute). */
  branchIds?: string[] | null;
}

export interface BranchSubject {
  branchId: string;
  clientId: string;
  branchName: string;
  clientName: string;
}
export interface ContractorSubject {
  branchId: string;
  clientId: string;
  contractorUserId: string;
  contractorName: string;
  branchName: string;
}
export interface Outcome {
  due: number;
  missed: number;
}

const TEST_PREFIX =
  "'^(TEST[ _-]ONLY|SYNTHETIC[ _-]TEST[ _-]ONLY)([ .:_-]|$)'";
const notTest = (col: string) => `COALESCE(${col}, '') !~* ${TEST_PREFIX}`;
/** IST calendar date of a timestamp column (session time zone must be UTC). */
export const ist = (col: string) =>
  `((${col})::timestamptz AT TIME ZONE 'Asia/Kolkata')::date`;

const OPTIONAL_TABLES = [
  'compliance_tasks',
  'compliance_evidence',
  'compliance_returns',
  'document_reupload_requests',
  'audits',
  'audit_non_compliances',
  'audit_observations',
  'branch_registrations',
  'helpdesk_tickets',
  'payroll_runs',
  'branch_risk_snapshots',
  'contractor_documents',
  'users',
] as const;
export type TableName = (typeof OPTIONAL_TABLES)[number];
export type TableSet = ReadonlySet<TableName>;

/** PostgreSQL resolves relations at parse time, so missing tables are checked here, not in SQL. */
export async function existingTables(query: QueryFn): Promise<TableSet> {
  const rows = await query(
    `SELECT t AS name FROM unnest($1::text[]) AS t WHERE to_regclass(t) IS NOT NULL`,
    [OPTIONAL_TABLES as unknown as string[]],
  );
  return new Set(rows.map((r) => r.name as TableName));
}

/** Compile `:asOf`, `:t0`, `:t1`, `:branchIds` placeholders into positional params (only those used). */
export function compile(
  sql: string,
  w: FeatureWindow,
): { sql: string; params: unknown[] } {
  const values: Record<string, [unknown, string]> = {
    asOf: [w.asOf, 'date'],
    t0: [w.targetStart, 'date'],
    t1: [w.targetEnd, 'date'],
    branchIds: [w.branchIds?.length ? w.branchIds : null, 'uuid[]'],
  };
  const order: string[] = [];
  const text = sql.replace(
    /(?<!:):(asOf|t0|t1|branchIds)\b/g,
    (_m, name: string) => {
      let idx = order.indexOf(name);
      if (idx === -1) {
        order.push(name);
        idx = order.length - 1;
      }
      return `$${idx + 1}::${values[name][1]}`;
    },
  );
  return { sql: text, params: order.map((n) => values[n][0]) };
}

async function run(query: QueryFn, sql: string, w: FeatureWindow) {
  const c = compile(sql, w);
  return query(c.sql, c.params);
}

const BRANCHES_CTE = `br AS (
  SELECT b.id AS branch_id, b.clientid AS client_id,
         COALESCE(NULLIF(b.branchname, ''), 'Unnamed branch') AS branch_name,
         c.client_name
    FROM client_branches b
    JOIN clients c ON c.id = b.clientid
   WHERE b.isdeleted = false AND b.status = 'ACTIVE' AND c.is_deleted = false
     AND (:branchIds IS NULL OR b.id = ANY(:branchIds))
)`;

/**
 * Compliance items (monthly tasks + statutory returns) with the IST date they
 * were first done. A task counts as done at its first evidence upload, or its
 * approval; a return at its filed date. NOT_APPLICABLE and test rows are out.
 */
function itemsCte(t: TableSet): string {
  const parts: string[] = [];
  if (t.has('compliance_tasks')) {
    const evidence = t.has('compliance_evidence')
      ? `(SELECT MIN(e.created_at) FROM compliance_evidence e WHERE e.task_id = ct.id)`
      : `NULL::timestamptz`;
    parts.push(`SELECT ct.branch_id, ct.due_date::date AS due_date,
        LEAST(${ist(evidence)}, ${ist('ct.approved_at')},
              CASE WHEN ct.status IN ('SUBMITTED','APPROVED') AND ct.approved_at IS NULL
                        AND ${evidence} IS NULL THEN ${ist('ct.updated_at')} END) AS done_date,
        ${ist('ct.created_at')} AS created_date
      FROM compliance_tasks ct
     WHERE ct.branch_id IN (SELECT branch_id FROM br)
       AND ct.status <> 'NOT_APPLICABLE' AND ${notTest('ct.title')}`);
  }
  if (t.has('compliance_returns'))
    parts.push(`SELECT r.branch_id, r.due_date::date, r.filed_date::date, ${ist('r.created_at')}
      FROM compliance_returns r
     WHERE r.branch_id IN (SELECT branch_id FROM br)
       AND r.is_deleted = false AND r.deleted_at IS NULL AND r.due_date IS NOT NULL
       AND r.status <> 'NOT_APPLICABLE' AND ${notTest('r.return_type')}`);
  if (!parts.length)
    parts.push(
      `SELECT NULL::uuid, NULL::date, NULL::date, NULL::date WHERE false`,
    );
  return `items(branch_id, due_date, done_date, created_date) AS (${parts.join('\nUNION ALL\n')})`;
}

export async function loadBranchSubjects(
  query: QueryFn,
  w: FeatureWindow,
): Promise<BranchSubject[]> {
  const rows = await run(
    query,
    `WITH ${BRANCHES_CTE}
     SELECT branch_id::text, client_id::text, branch_name, client_name FROM br
     ORDER BY client_name, branch_name, branch_id`,
    w,
  );
  return rows.map((r) => ({
    branchId: r.branch_id,
    clientId: r.client_id,
    branchName: r.branch_name,
    clientName: r.client_name,
  }));
}

export function emptyBranchFeatures(): BranchFeatures {
  return {
    due3: 0,
    onTime3: 0,
    due6: 0,
    onTime6: 0,
    due12: 0,
    onTime12: 0,
    avgDaysLate: 0,
    corrections6: 0,
    ncRaised6: 0,
    ncRepeat6: 0,
    openCorrections: 0,
    expiring: [],
    dueNextMonth: 0,
    unansweredQueries: 0,
    payrollDelayDays: null,
    latestRiskScore: null,
    riskScoreDelta: null,
  };
}

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const nOrNull = (v: unknown) =>
  v === null || v === undefined ? null : Number(v);

/** All branch features as of `w.asOf`, keyed by branch id. */
export async function loadBranchFeatures(
  query: QueryFn,
  w: FeatureWindow,
  tables: TableSet,
): Promise<Map<string, BranchFeatures>> {
  const subjects = await loadBranchSubjects(query, w);
  const out = new Map<string, BranchFeatures>();
  for (const s of subjects) out.set(s.branchId, emptyBranchFeatures());
  const get = (id: string) => out.get(id);

  // 1) On-time history + lateness + next month's workload.
  const ontime = `(i.done_date IS NOT NULL AND i.done_date <= :asOf AND i.done_date <= i.due_date)`;
  const hist = await run(
    query,
    `WITH ${BRANCHES_CTE}, ${itemsCte(tables)}
     SELECT i.branch_id::text AS branch_id,
       COUNT(*) FILTER (WHERE i.due_date < :asOf AND i.due_date >= (:asOf - interval '3 months')::date) AS due3,
       COUNT(*) FILTER (WHERE i.due_date < :asOf AND i.due_date >= (:asOf - interval '3 months')::date AND ${ontime}) AS ontime3,
       COUNT(*) FILTER (WHERE i.due_date < :asOf AND i.due_date >= (:asOf - interval '6 months')::date) AS due6,
       COUNT(*) FILTER (WHERE i.due_date < :asOf AND i.due_date >= (:asOf - interval '6 months')::date AND ${ontime}) AS ontime6,
       COUNT(*) FILTER (WHERE i.due_date < :asOf AND i.due_date >= (:asOf - interval '12 months')::date) AS due12,
       COUNT(*) FILTER (WHERE i.due_date < :asOf AND i.due_date >= (:asOf - interval '12 months')::date AND ${ontime}) AS ontime12,
       AVG((CASE WHEN i.done_date IS NOT NULL AND i.done_date <= :asOf THEN i.done_date ELSE :asOf END) - i.due_date)
         FILTER (WHERE i.due_date < :asOf AND i.due_date >= (:asOf - interval '12 months')::date AND NOT ${ontime}) AS avg_late,
       COUNT(*) FILTER (WHERE i.due_date BETWEEN :t0 AND :t1 AND i.created_date <= :asOf) AS due_next
     FROM items i GROUP BY i.branch_id`,
    w,
  );
  for (const r of hist) {
    const f = get(r.branch_id);
    if (!f) continue;
    f.due3 = n(r.due3);
    f.onTime3 = n(r.ontime3);
    f.due6 = n(r.due6);
    f.onTime6 = n(r.ontime6);
    f.due12 = n(r.due12);
    f.onTime12 = n(r.ontime12);
    f.avgDaysLate = Math.max(n(r.avg_late), 0);
    f.dueNextMonth = n(r.due_next);
  }

  // 2) Corrections (branch uploads sent back for re-upload).
  if (tables.has('document_reupload_requests')) {
    const rows = await run(
      query,
      `WITH ${BRANCHES_CTE}
       SELECT x.unit_id::text AS branch_id,
         COUNT(*) FILTER (WHERE x.created_d <= :asOf AND x.created_d > (:asOf - interval '6 months')::date) AS c6,
         COUNT(*) FILTER (WHERE x.created_d <= :asOf AND (x.closed_d IS NULL OR x.closed_d > :asOf)) AS open
       FROM (SELECT rr.unit_id, ${ist('rr.created_at')} AS created_d,
                    ${ist(`COALESCE(rr.submitted_at, CASE WHEN rr.status <> 'OPEN' THEN rr.updated_at END)`)} AS closed_d
               FROM document_reupload_requests rr
              WHERE rr.contractor_user_id IS NULL
                AND rr.unit_id IN (SELECT branch_id FROM br)) x
       GROUP BY x.unit_id`,
      w,
    );
    for (const r of rows) {
      const f = get(r.branch_id);
      if (!f) continue;
      f.corrections6 = n(r.c6);
      f.openCorrections += n(r.open);
    }
  }

  // 3) Audit non-compliances: repeats and those still open.
  if (tables.has('audit_non_compliances') && tables.has('audits')) {
    const rows = await run(
      query,
      `WITH ${BRANCHES_CTE}
       SELECT x.branch_id::text AS branch_id,
         COUNT(*) FILTER (WHERE x.raised_d <= :asOf AND x.raised_d > (:asOf - interval '6 months')::date) AS raised6,
         COUNT(*) FILTER (WHERE x.raised_d <= :asOf AND x.raised_d > (:asOf - interval '6 months')::date AND x.repeat) AS repeat6,
         COUNT(*) FILTER (WHERE x.raised_d <= :asOf AND (x.closed_d IS NULL OR x.closed_d > :asOf)) AS open
       FROM (SELECT a.branch_id,
                    ${ist('COALESCE(nc.raised_at, nc.created_at)')} AS raised_d,
                    ${ist(`COALESCE(nc.closed_at, CASE WHEN nc.status IN ('CLOSED','RESOLVED','ACCEPTED') THEN nc.updated_at END)`)} AS closed_d,
                    (COALESCE(nc.is_recurring, false) OR COALESCE(nc.recurrence_count, 0) > 0) AS repeat
               FROM audit_non_compliances nc
               JOIN audits a ON a.id = nc.audit_id
              WHERE a.branch_id IN (SELECT branch_id FROM br)
                AND ${actualAuditSql('a')} AND ${actualAuditNcDocumentSql('nc')}) x
       GROUP BY x.branch_id`,
      w,
    );
    for (const r of rows) {
      const f = get(r.branch_id);
      if (!f) continue;
      f.ncRaised6 = n(r.raised6);
      f.ncRepeat6 = n(r.repeat6);
      f.openCorrections += n(r.open);
    }
  }

  // 4) Registrations/licences expiring in the next 60 days, not yet renewed.
  if (tables.has('branch_registrations')) {
    const rows = await run(
      query,
      `WITH ${BRANCHES_CTE}
       SELECT r.branch_id::text AS branch_id, r.type AS name, r.registration_number AS reference,
              to_char(r.expiry_date::date, 'YYYY-MM-DD') AS expiry_date,
              (r.expiry_date::date - :asOf) AS days_left
         FROM branch_registrations r
        WHERE r.branch_id IN (SELECT branch_id FROM br)
          AND ${actualRegistrationSql('r')}
          AND COALESCE(r.status, '') <> 'DELETED'
          AND r.expiry_date::date > :asOf AND r.expiry_date::date <= :asOf + 60
          AND (r.renewed_on IS NULL OR r.renewed_on::date > :asOf)
          AND ${ist('r.created_at')} <= :asOf
          AND NOT EXISTS (
            SELECT 1 FROM branch_registrations r2
             WHERE r2.branch_id = r.branch_id AND r2.type = r.type AND r2.id <> r.id
               AND COALESCE(r2.status, '') <> 'DELETED' AND ${actualRegistrationSql('r2')}
               AND r2.expiry_date > r.expiry_date AND ${ist('r2.created_at')} <= :asOf)
        ORDER BY days_left, r.type`,
      w,
    );
    for (const r of rows) {
      const f = get(r.branch_id);
      if (!f) continue;
      f.expiring.push({
        kind: 'REGISTRATION',
        name: r.name || 'Registration',
        reference: r.reference || null,
        expiryDate: r.expiry_date,
        daysLeft: n(r.days_left),
      });
    }
  }

  // 5) Helpdesk queries open for more than two days.
  if (tables.has('helpdesk_tickets')) {
    const auditFilter =
      tables.has('audit_observations') && tables.has('audits')
        ? `AND ${actualAuditRequestSql()}`
        : '';
    const rows = await run(
      query,
      `WITH ${BRANCHES_CTE}
       SELECT t.branch_id::text AS branch_id, COUNT(*) AS open
         FROM helpdesk_tickets t
        WHERE t.branch_id IN (SELECT branch_id FROM br)
          AND COALESCE(t.is_test, false) = false ${auditFilter}
          AND ${ist('t.created_at')} <= :asOf - 2
          AND (t.status NOT IN ('RESOLVED','CLOSED') OR ${ist('t.updated_at')} > :asOf)
        GROUP BY t.branch_id`,
      w,
    );
    for (const r of rows) {
      const f = get(r.branch_id);
      if (f) f.unansweredQueries = n(r.open);
    }
  }

  // 6) Payroll approval delay past the 7th of the following month (last ~3 periods).
  if (tables.has('payroll_runs')) {
    const rows = await run(
      query,
      `WITH ${BRANCHES_CTE},
       per AS (
         SELECT b.branch_id, make_date(pr.period_year, pr.period_month, 1) AS ps,
                MIN(${ist('pr.approved_at')}) AS approved_d
           FROM br b
           JOIN payroll_runs pr ON pr.client_id = b.client_id
                AND (pr.branch_id IS NULL OR pr.branch_id = b.branch_id)
          WHERE pr.status NOT IN ('REJECTED','CANCELLED') AND ${notTest('pr.title')}
          GROUP BY b.branch_id, make_date(pr.period_year, pr.period_month, 1))
       SELECT branch_id::text AS branch_id,
              AVG(GREATEST(
                (CASE WHEN approved_d IS NOT NULL AND approved_d <= :asOf THEN approved_d ELSE :asOf END)
                - (ps + interval '1 month' + interval '6 days')::date, 0)) AS delay
         FROM per
        WHERE (ps + interval '1 month' + interval '6 days')::date < :asOf
          AND ps >= (date_trunc('month', :asOf) - interval '4 months')::date
        GROUP BY branch_id`,
      w,
    );
    for (const r of rows) {
      const f = get(r.branch_id);
      if (f) f.payrollDelayDays = nOrNull(r.delay);
    }
  }

  // 7) Existing risk score: latest value and ~30-day change.
  if (tables.has('branch_risk_snapshots')) {
    const rows = await run(
      query,
      `WITH ${BRANCHES_CTE}
       SELECT s.branch_id::text AS branch_id,
              (ARRAY_AGG(s.risk_score ORDER BY s.snapshot_date DESC))[1] AS latest,
              AVG(s.risk_score) FILTER (WHERE s.snapshot_date > :asOf - 7)
                - AVG(s.risk_score) FILTER (WHERE s.snapshot_date > :asOf - 37 AND s.snapshot_date <= :asOf - 30) AS delta
         FROM branch_risk_snapshots s
        WHERE s.branch_id IN (SELECT branch_id FROM br)
          AND s.snapshot_date <= :asOf AND s.snapshot_date > :asOf - 37
        GROUP BY s.branch_id`,
      w,
    );
    for (const r of rows) {
      const f = get(r.branch_id);
      if (!f) continue;
      f.latestRiskScore = nOrNull(r.latest);
      f.riskScoreDelta = nOrNull(r.delta);
    }
  }
  return out;
}

/** Did each branch miss (late or not done) any item due in the target month? */
export async function loadBranchOutcomes(
  query: QueryFn,
  w: FeatureWindow,
  tables: TableSet,
): Promise<Map<string, Outcome>> {
  const rows = await run(
    query,
    `WITH ${BRANCHES_CTE}, ${itemsCte(tables)}
     SELECT i.branch_id::text AS branch_id, COUNT(*) AS due,
            COUNT(*) FILTER (WHERE i.done_date IS NULL OR i.done_date > i.due_date) AS missed
       FROM items i
      WHERE i.due_date BETWEEN :t0 AND :t1
      GROUP BY i.branch_id`,
    w,
  );
  return new Map(
    rows.map((r) => [r.branch_id, { due: n(r.due), missed: n(r.missed) }]),
  );
}

// ─── Contractors ────────────────────────────────────────────────────────────

const CONTRACTOR_DOC_LIVE = `cd.status NOT IN ('REPLACED','ARCHIVED','REJECTED')`;

export const contractorKey = (branchId: string, contractorUserId: string) =>
  `${branchId}|${contractorUserId}`;

export async function loadContractorSubjects(
  query: QueryFn,
  w: FeatureWindow,
  tables: TableSet,
): Promise<ContractorSubject[]> {
  if (!tables.has('contractor_documents')) return [];
  const nameJoin = tables.has('users')
    ? `LEFT JOIN users u ON u.id = x.contractor_user_id`
    : '';
  const nameCol = tables.has('users')
    ? `COALESCE(NULLIF(u.name, ''), 'Contractor')`
    : `'Contractor'`;
  const rows = await run(
    query,
    `WITH ${BRANCHES_CTE},
     x AS (SELECT DISTINCT cd.branch_id, cd.contractor_user_id
             FROM contractor_documents cd
            WHERE cd.branch_id IN (SELECT branch_id FROM br)
              AND cd.contractor_user_id IS NOT NULL
              AND ${actualContractorDocumentSql('cd')}
              AND ${ist('cd.created_at')} <= :asOf)
     SELECT x.branch_id::text AS branch_id, br.client_id::text AS client_id,
            x.contractor_user_id::text AS contractor_user_id,
            ${nameCol} AS contractor_name, br.branch_name
       FROM x JOIN br ON br.branch_id = x.branch_id ${nameJoin}
      ORDER BY br.branch_name, contractor_name, x.contractor_user_id`,
    w,
  );
  return rows.map((r) => ({
    branchId: r.branch_id,
    clientId: r.client_id,
    contractorUserId: r.contractor_user_id,
    contractorName: r.contractor_name,
    branchName: r.branch_name,
  }));
}

export async function loadContractorFeatures(
  query: QueryFn,
  w: FeatureWindow,
  tables: TableSet,
): Promise<Map<string, ContractorFeatures>> {
  const subjects = await loadContractorSubjects(query, w, tables);
  const out = new Map<string, ContractorFeatures>();
  for (const s of subjects)
    out.set(contractorKey(s.branchId, s.contractorUserId), {
      expiring: [],
      openCorrections: 0,
      corrections6: 0,
      rejectedDocs6: 0,
      docs6: 0,
      openNcs: 0,
    });
  if (!subjects.length) return out;
  const get = (b: string, c: string) => out.get(contractorKey(b, c));

  const docs = await run(
    query,
    `WITH ${BRANCHES_CTE}
     SELECT cd.branch_id::text AS branch_id, cd.contractor_user_id::text AS contractor_user_id,
       COUNT(*) FILTER (WHERE ${ist('cd.created_at')} <= :asOf AND ${ist('cd.created_at')} > (:asOf - interval '6 months')::date) AS docs6,
       COUNT(*) FILTER (WHERE cd.status = 'REJECTED' AND ${ist('cd.reviewed_at')} <= :asOf
                          AND ${ist('cd.reviewed_at')} > (:asOf - interval '6 months')::date) AS rejected6
       FROM contractor_documents cd
      WHERE cd.branch_id IN (SELECT branch_id FROM br) AND cd.contractor_user_id IS NOT NULL
        AND ${actualContractorDocumentSql('cd')}
      GROUP BY cd.branch_id, cd.contractor_user_id`,
    w,
  );
  for (const r of docs) {
    const f = get(r.branch_id, r.contractor_user_id);
    if (!f) continue;
    f.docs6 = n(r.docs6);
    f.rejectedDocs6 = n(r.rejected6);
  }

  const expiring = await run(
    query,
    `WITH ${BRANCHES_CTE}
     SELECT cd.branch_id::text AS branch_id, cd.contractor_user_id::text AS contractor_user_id,
            COALESCE(NULLIF(cd.title, ''), cd.doc_type) AS name, cd.doc_type AS reference,
            to_char(cd.expiry_date::date, 'YYYY-MM-DD') AS expiry_date,
            (cd.expiry_date::date - :asOf) AS days_left
       FROM contractor_documents cd
      WHERE cd.branch_id IN (SELECT branch_id FROM br) AND cd.contractor_user_id IS NOT NULL
        AND ${actualContractorDocumentSql('cd')} AND ${CONTRACTOR_DOC_LIVE}
        AND cd.expiry_date::date > :asOf AND cd.expiry_date::date <= :asOf + 60
        AND ${ist('cd.created_at')} <= :asOf
        AND NOT EXISTS (
          SELECT 1 FROM contractor_documents d2
           WHERE d2.branch_id = cd.branch_id AND d2.contractor_user_id = cd.contractor_user_id
             AND d2.doc_type = cd.doc_type AND d2.id <> cd.id
             AND d2.status NOT IN ('REPLACED','ARCHIVED','REJECTED')
             AND ${actualContractorDocumentSql('d2')}
             AND (d2.expiry_date IS NULL OR d2.expiry_date > cd.expiry_date)
             AND ${ist('d2.created_at')} <= :asOf AND d2.created_at > cd.created_at)
      ORDER BY days_left, name`,
    w,
  );
  for (const r of expiring) {
    const f = get(r.branch_id, r.contractor_user_id);
    if (!f) continue;
    f.expiring.push({
      kind: 'CONTRACTOR_DOCUMENT',
      name: r.name || 'Contractor document',
      reference: null,
      expiryDate: r.expiry_date,
      daysLeft: n(r.days_left),
    } satisfies ExpiringItem);
  }

  if (tables.has('document_reupload_requests')) {
    const rows = await run(
      query,
      `WITH ${BRANCHES_CTE}
       SELECT x.unit_id::text AS branch_id, x.contractor_user_id::text AS contractor_user_id,
         COUNT(*) FILTER (WHERE x.created_d <= :asOf AND x.created_d > (:asOf - interval '6 months')::date) AS c6,
         COUNT(*) FILTER (WHERE x.created_d <= :asOf AND (x.closed_d IS NULL OR x.closed_d > :asOf)) AS open
       FROM (SELECT rr.unit_id, rr.contractor_user_id, ${ist('rr.created_at')} AS created_d,
                    ${ist(`COALESCE(rr.submitted_at, CASE WHEN rr.status <> 'OPEN' THEN rr.updated_at END)`)} AS closed_d
               FROM document_reupload_requests rr
              WHERE rr.contractor_user_id IS NOT NULL
                AND rr.unit_id IN (SELECT branch_id FROM br)) x
       GROUP BY x.unit_id, x.contractor_user_id`,
      w,
    );
    for (const r of rows) {
      const f = get(r.branch_id, r.contractor_user_id);
      if (!f) continue;
      f.corrections6 = n(r.c6);
      f.openCorrections = n(r.open);
    }
  }

  if (tables.has('audit_non_compliances') && tables.has('audits')) {
    const rows = await run(
      query,
      `WITH ${BRANCHES_CTE}
       SELECT a.branch_id::text AS branch_id, nc.requested_to_user_id::text AS contractor_user_id,
              COUNT(*) AS open
         FROM audit_non_compliances nc
         JOIN audits a ON a.id = nc.audit_id
        WHERE a.branch_id IN (SELECT branch_id FROM br) AND nc.requested_to_user_id IS NOT NULL
          AND ${actualAuditSql('a')} AND ${actualAuditNcDocumentSql('nc')}
          AND ${ist('COALESCE(nc.raised_at, nc.created_at)')} <= :asOf
          AND (${ist(`COALESCE(nc.closed_at, CASE WHEN nc.status IN ('CLOSED','RESOLVED','ACCEPTED') THEN nc.updated_at END)`)} IS NULL
               OR ${ist(`COALESCE(nc.closed_at, CASE WHEN nc.status IN ('CLOSED','RESOLVED','ACCEPTED') THEN nc.updated_at END)`)} > :asOf)
        GROUP BY a.branch_id, nc.requested_to_user_id`,
      w,
    );
    for (const r of rows) {
      const f = get(r.branch_id, r.contractor_user_id);
      if (f) f.openNcs = n(r.open);
    }
  }
  return out;
}

/**
 * Contractor miss in the target month: a re-upload deadline in the month was
 * not met, or a live document expired in the month without a replacement
 * uploaded by its expiry date.
 */
export async function loadContractorOutcomes(
  query: QueryFn,
  w: FeatureWindow,
  tables: TableSet,
): Promise<Map<string, Outcome>> {
  const out = new Map<string, Outcome>();
  if (!tables.has('contractor_documents')) return out;
  const add = (b: string, c: string, due: number, missed: number) => {
    const k = contractorKey(b, c);
    const o = out.get(k) ?? { due: 0, missed: 0 };
    o.due += due;
    o.missed += missed;
    out.set(k, o);
  };
  const docs = await run(
    query,
    `WITH ${BRANCHES_CTE}
     SELECT cd.branch_id::text AS branch_id, cd.contractor_user_id::text AS contractor_user_id,
            COUNT(*) AS due,
            COUNT(*) FILTER (WHERE NOT EXISTS (
              SELECT 1 FROM contractor_documents d2
               WHERE d2.branch_id = cd.branch_id AND d2.contractor_user_id = cd.contractor_user_id
                 AND d2.doc_type = cd.doc_type AND d2.id <> cd.id AND d2.created_at > cd.created_at
                 AND ${actualContractorDocumentSql('d2')}
                 AND ${ist('d2.created_at')} <= cd.expiry_date::date)) AS missed
       FROM contractor_documents cd
      WHERE cd.branch_id IN (SELECT branch_id FROM br) AND cd.contractor_user_id IS NOT NULL
        AND ${actualContractorDocumentSql('cd')} AND cd.status NOT IN ('ARCHIVED','REJECTED')
        AND cd.expiry_date::date BETWEEN :t0 AND :t1
      GROUP BY cd.branch_id, cd.contractor_user_id`,
    w,
  );
  for (const r of docs)
    add(r.branch_id, r.contractor_user_id, n(r.due), n(r.missed));
  if (tables.has('document_reupload_requests')) {
    const rows = await run(
      query,
      `WITH ${BRANCHES_CTE}
       SELECT rr.unit_id::text AS branch_id, rr.contractor_user_id::text AS contractor_user_id,
              COUNT(*) AS due,
              COUNT(*) FILTER (WHERE rr.submitted_at IS NULL OR ${ist('rr.submitted_at')} > rr.deadline_date::date) AS missed
         FROM document_reupload_requests rr
        WHERE rr.contractor_user_id IS NOT NULL AND rr.unit_id IN (SELECT branch_id FROM br)
          AND rr.deadline_date::date BETWEEN :t0 AND :t1
        GROUP BY rr.unit_id, rr.contractor_user_id`,
      w,
    );
    for (const r of rows)
      add(r.branch_id, r.contractor_user_id, n(r.due), n(r.missed));
  }
  return out;
}
