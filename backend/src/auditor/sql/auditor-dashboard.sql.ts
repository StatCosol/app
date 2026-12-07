import { actualAuditSql } from '../../common/actual-records';
/**
 * Auditor Dashboard SQL Queries
 * Raw SQL with USER SCOPING enforced via my_audits CTE
 * Auditor can only see audits assigned to them
 * Uses positional parameters ($1, $2, etc.) for PostgreSQL
 * All operational deadlines use IST ((NOW() AT TIME ZONE 'Asia/Kolkata')::date).
 */

const IST_TODAY_CTE = `ist AS (
  SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS today
)`;

// Keep the queue and summary aligned with the audit workflow. ASSIGNED is
// retained for older records created before PLANNED became the initial status.
const ACTIVE_AUDIT_STATUSES =
  "'PLANNED','ASSIGNED','IN_PROGRESS','CORRECTION_PENDING','REVERIFICATION_PENDING'";

/**
 * C1) GET /api/auditor/dashboard/summary
 * Parameters: $1=auditorUserId (JWT), $2=clientId, $3=fromDate, $4=toDate, $5=windowDays, $6=auditType
 * ⚠️ CRITICAL: $1 must come from JWT token, never from query params
 */
export const AUDITOR_SUMMARY_SQL = `
WITH ${IST_TODAY_CTE},
my_audits AS (
  SELECT a.*
  FROM audits a
  WHERE ${actualAuditSql('a')} AND a.assigned_auditor_id = $1::uuid
    AND ($2::uuid IS NULL OR a.client_id = $2)
    AND ($6::text IS NULL OR a.audit_type = $6)
    AND ($3::date IS NULL OR a.due_date >= $3)
    AND ($4::date IS NULL OR a.due_date <= $4)
),
obs AS (
  SELECT
    COUNT(*) FILTER (WHERE o.status <> 'CLOSED') AS open_cnt,
    COUNT(*) FILTER (WHERE o.status <> 'CLOSED' AND o.risk IN ('CRITICAL', 'HIGH')) AS high_open_cnt
  FROM audit_observations o
  JOIN my_audits a ON a.id = o.audit_id
),
reports AS (
  SELECT COUNT(*) AS pending_cnt
  FROM my_audits a
  WHERE a.status = 'COMPLETED'
)
SELECT
  (SELECT COUNT(*) FROM my_audits WHERE status IN (${ACTIVE_AUDIT_STATUSES})) AS assigned_audits_count,
  (SELECT COUNT(*) FROM my_audits CROSS JOIN ist WHERE status IN (${ACTIVE_AUDIT_STATUSES}) AND due_date < ist.today) AS overdue_audits_count,
  (SELECT COUNT(*) FROM my_audits CROSS JOIN ist WHERE status IN (${ACTIVE_AUDIT_STATUSES})
     AND due_date >= ist.today
     AND due_date < (ist.today + ($5::int || ' days')::interval)
  ) AS due_soon_audits_count,
  (SELECT open_cnt FROM obs) AS observations_open_count,
  (SELECT high_open_cnt FROM obs) AS high_risk_open_count,
  (SELECT pending_cnt FROM reports) AS reports_pending_count;
`;

/**
 * C2) GET /api/auditor/dashboard/audits
 * Parameters: $1=auditorUserId (JWT), $2=clientId, $3=fromDate, $4=toDate, $5=windowDays, $6=tab, $7=limit, $8=offset, $9=auditType
 */
export const AUDITOR_AUDITS_SQL = `
WITH ${IST_TODAY_CTE},
my_audits AS (
  SELECT a.*
  FROM audits a
  WHERE ${actualAuditSql('a')} AND a.assigned_auditor_id = $1
    AND ($2::uuid IS NULL OR a.client_id = $2)
    AND ($9::text IS NULL OR a.audit_type = $9)
    AND ($3::date IS NULL OR a.due_date >= $3)
    AND ($4::date IS NULL OR a.due_date <= $4)
)
SELECT
  a.id AS "auditId",
  a.client_id AS "clientId",
  c.client_name AS "clientName",
  a.branch_id AS "branchId",
  COALESCE(b.branchname, '') AS "branchName",
  a.audit_type AS "auditType",
  a.audit_code AS "auditCode",
  a.period_code AS "periodCode",
  cu.name AS "contractorName",
  a.score AS "score",
  CONCAT(a.audit_type, ' – ', a.period_code) AS "auditName",
  a.due_date AS "dueDate",
  a.status,
  COALESCE(a.score, 0) AS "progressPct",
  a.updated_at AS "lastUpdatedAt"
FROM my_audits a
CROSS JOIN ist
LEFT JOIN clients c ON c.id = a.client_id
LEFT JOIN client_branches b ON b.id = a.branch_id
LEFT JOIN users cu ON cu.id = a.contractor_user_id
WHERE
  (
    ($6::text = 'ACTIVE' AND a.status IN (${ACTIVE_AUDIT_STATUSES}))
    OR ($6::text = 'OVERDUE' AND a.status IN (${ACTIVE_AUDIT_STATUSES}) AND a.due_date < ist.today)
    OR ($6::text = 'DUE_SOON' AND a.status IN (${ACTIVE_AUDIT_STATUSES})
        AND a.due_date >= ist.today
        AND a.due_date < (ist.today + ($5::int || ' days')::interval))
    OR ($6::text = 'COMPLETED' AND a.status IN ('COMPLETED','SUBMITTED','CLOSED'))
  )
ORDER BY a.due_date ASC, a.updated_at DESC, a.id ASC
LIMIT $7 OFFSET $8;
`;

/**
 * C3) GET /api/auditor/dashboard/observations
 * Parameters: $1=auditorUserId (JWT), $2=clientId, $3=status, $4=risk, $5=limit, $6=offset, $7=auditType, $8=fromDate, $9=toDate
 */
export const AUDITOR_OBSERVATIONS_SQL = `
WITH ${IST_TODAY_CTE},
my_audits AS (
  SELECT a.id, a.contractor_user_id
  FROM audits a
  WHERE ${actualAuditSql('a')} AND a.assigned_auditor_id = $1::uuid
    AND ($2::uuid IS NULL OR a.client_id = $2)
    AND ($7::text IS NULL OR a.audit_type = $7)
    AND ($8::date IS NULL OR a.due_date >= $8)
    AND ($9::date IS NULL OR a.due_date <= $9)
)
SELECT
  o.id            AS "observationId",
  o.audit_id      AS "auditId",
  a.client_id     AS "clientId",
  c.client_name   AS "clientName",
  a.branch_id     AS "branchId",
  br.branchname   AS "branchName",
  o.observation   AS "title",
  o.risk,
  o.status,
  GREATEST(0, (ist.today - (o.created_at AT TIME ZONE 'Asia/Kolkata')::date))::int AS "ageingDays",
  COALESCE(ou.name, br.branchname, 'Unassigned') AS "ownerName",
  CASE WHEN a.contractor_user_id IS NOT NULL THEN 'CONTRACTOR' ELSE 'BRANCH' END AS "ownerRole",
  o.created_at    AS "createdAt"
FROM audit_observations o
CROSS JOIN ist
JOIN audits a ON a.id = o.audit_id
JOIN my_audits ma ON ma.id = o.audit_id
LEFT JOIN clients c ON c.id = a.client_id
LEFT JOIN client_branches br ON br.id = a.branch_id
LEFT JOIN users ou ON ou.id = a.contractor_user_id
WHERE ($3::text IS NULL OR o.status = $3)
  AND ($4::text IS NULL OR o.risk = $4)
ORDER BY
  CASE UPPER(COALESCE(o.risk, ''))
    WHEN 'CRITICAL' THEN 1
    WHEN 'HIGH' THEN 2
    WHEN 'MEDIUM' THEN 3
    WHEN 'LOW' THEN 4
    ELSE 5
  END ASC,
  (ist.today - (o.created_at AT TIME ZONE 'Asia/Kolkata')::date) DESC
LIMIT $5 OFFSET $6;
`;

/**
 * C4) GET /api/auditor/dashboard/reports
 * Parameters: $1=auditorUserId (JWT), $2=status, $3=clientId, $4=fromDate, $5=toDate, $6=limit, $7=offset, $8=auditType
 */
export const AUDITOR_REPORTS_SQL = `
SELECT
  a.id             AS "auditId",
  rpt.id           AS "reportId",
  a.audit_code     AS "auditCode",
  a.audit_type     AS "auditType",
  a.period_code    AS "periodCode",
  CONCAT(a.audit_type, ' – ', a.period_code) AS "auditName",
  a.score          AS "score",
  cu.name          AS "contractorName",
  a.client_id      AS "clientId",
  c.client_name    AS "clientName",
  a.branch_id      AS "branchId",
  b.branchname     AS "branchName",
  a.due_date       AS "dueDate",
  a.status,
  a.updated_at     AS "lastUpdatedAt",
  rpt.status       AS "reportStatus",
  (rpt.held_at IS NOT NULL) AS "reportHeld"
FROM audits a
LEFT JOIN clients c ON c.id = a.client_id
LEFT JOIN client_branches b ON b.id = a.branch_id
LEFT JOIN users cu ON cu.id = a.contractor_user_id
-- The latest report decides whether the builder can still edit it.
LEFT JOIN LATERAL (
  SELECT r.id, r.status, r.held_at FROM audit_reports r
  WHERE r.audit_id = a.id
  ORDER BY r.updated_at DESC, r.created_at DESC
  LIMIT 1
) rpt ON true
WHERE ${actualAuditSql('a')} AND a.assigned_auditor_id = $1
  AND (
    ($2::text = 'PENDING_SUBMISSION' AND a.status = 'COMPLETED')
    OR ($2::text = 'SUBMITTED' AND a.status = 'SUBMITTED')
    OR ($2::text IS NULL)
  )
  AND ($3::uuid IS NULL OR a.client_id = $3)
  AND ($8::text IS NULL OR a.audit_type = $8)
  AND ($4::date IS NULL OR a.due_date >= $4)
  AND ($5::date IS NULL OR a.due_date <= $5)
ORDER BY a.due_date ASC, a.updated_at DESC
LIMIT $6 OFFSET $7;
`;
