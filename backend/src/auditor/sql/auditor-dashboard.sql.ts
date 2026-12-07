import { actualAuditSql } from '../../common/actual-records';
/**
 * Auditor Dashboard SQL Queries
 * Raw SQL with USER SCOPING enforced via my_audits CTE
 * Auditor can only see audits assigned to them
 * Uses positional parameters ($1, $2, etc.) for PostgreSQL
 */

// Keep the queue and summary aligned with the audit workflow. ASSIGNED is
// retained for older records created before PLANNED became the initial status.
const ACTIVE_AUDIT_STATUSES =
  "'PLANNED','ASSIGNED','IN_PROGRESS','CORRECTION_PENDING','REVERIFICATION_PENDING'";

/**
 * C1) GET /api/auditor/dashboard/summary
 * Parameters: $1=auditorUserId (JWT), $2=clientId, $3=fromDate, $4=toDate, $5=windowDays
 * ⚠️ CRITICAL: $1 must come from JWT token, never from query params
 */
export const AUDITOR_SUMMARY_SQL = `
WITH my_audits AS (
  SELECT a.*
  FROM audits a
  WHERE ${actualAuditSql()} AND a.assigned_auditor_id = $1::uuid
    AND ($2::uuid IS NULL OR a.client_id = $2)
    AND ($6::text IS NULL OR a.audit_type = $6)
    AND ($3::date IS NULL OR a.due_date >= $3)
    AND ($4::date IS NULL OR a.due_date <= $4)
),
obs AS (
  SELECT
    COUNT(*) FILTER (WHERE o.status <> 'CLOSED') AS open_cnt,
    COUNT(*) FILTER (WHERE o.status <> 'CLOSED' AND o.risk='HIGH') AS high_open_cnt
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
  (SELECT COUNT(*) FROM my_audits WHERE status IN (${ACTIVE_AUDIT_STATUSES}) AND due_date < CURRENT_DATE) AS overdue_audits_count,
  (SELECT COUNT(*) FROM my_audits WHERE status IN (${ACTIVE_AUDIT_STATUSES})
     AND due_date >= CURRENT_DATE
     AND due_date < (CURRENT_DATE + ($5::int || ' days')::interval)
  ) AS due_soon_audits_count,
  (SELECT open_cnt FROM obs) AS observations_open_count,
  (SELECT high_open_cnt FROM obs) AS high_risk_open_count,
  (SELECT pending_cnt FROM reports) AS reports_pending_count;
`;

/**
 * C2) GET /api/auditor/dashboard/audits
 * Parameters: $1=auditorUserId (JWT), $2=clientId, $3=fromDate, $4=toDate, $5=windowDays, $6=tab, $7=limit, $8=offset
 */
export const AUDITOR_AUDITS_SQL = `
WITH my_audits AS (
  SELECT a.*
  FROM audits a
  WHERE ${actualAuditSql()} AND a.assigned_auditor_id = $1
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
LEFT JOIN clients c ON c.id = a.client_id
LEFT JOIN client_branches b ON b.id = a.branch_id
LEFT JOIN users cu ON cu.id = a.contractor_user_id
WHERE
  (
    ($6::text = 'ACTIVE' AND a.status IN (${ACTIVE_AUDIT_STATUSES}))
    OR ($6::text = 'OVERDUE' AND a.status IN (${ACTIVE_AUDIT_STATUSES}) AND a.due_date < CURRENT_DATE)
    OR ($6::text = 'DUE_SOON' AND a.status IN (${ACTIVE_AUDIT_STATUSES})
        AND a.due_date >= CURRENT_DATE
        AND a.due_date < (CURRENT_DATE + ($5::int || ' days')::interval))
    OR ($6::text = 'COMPLETED' AND a.status IN ('COMPLETED','SUBMITTED','CLOSED'))
  )
ORDER BY a.due_date ASC, a.updated_at DESC, a.id ASC
LIMIT $7 OFFSET $8;
`;

/**
 * GET /api/auditor/dashboard/worklist
 * Every open audit of this auditor with what is outstanding on it.
 * Parameters: $1=auditorUserId (JWT), $2=clientId
 * Dates are counted in India time: the server clock is UTC, and an audit due
 * "today" must not read as overdue before 05:30.
 */
export const AUDITOR_WORKLIST_SQL = `
WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS d),
my_audits AS (
  SELECT a.*
  FROM audits a
  WHERE ${actualAuditSql()} AND a.assigned_auditor_id = $1::uuid
    AND ($2::uuid IS NULL OR a.client_id = $2)
    AND a.status IN (${ACTIVE_AUDIT_STATUSES})
),
items AS (
  SELECT i.audit_id, COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE i.status IN ('PENDING','UPLOADED') OR (COALESCE(i.automated_remarks, '') <> '' AND NOT COALESCE(i.automation_reviewed, false)))::int AS pending
  FROM audit_checklist_items i JOIN my_audits a ON a.id = i.audit_id
  GROUP BY i.audit_id
),
reviews AS (
  SELECT r.audit_id, COUNT(DISTINCT (r.document_id, r.source_table))::int AS reviewed
  FROM audit_document_reviews r JOIN my_audits a ON a.id = r.audit_id
  GROUP BY r.audit_id
),
scoped_documents AS (
  SELECT a.id AS audit_id, bd.id AS document_id, 'branch_documents' AS source_table
  FROM my_audits a JOIN branch_documents bd ON bd.client_id=a.client_id AND bd.branch_id=a.branch_id
    AND bd.period_year=CASE WHEN split_part(a.period_code,'-',1) ~ '^[0-9]{4}$' THEN split_part(a.period_code,'-',1)::int ELSE a.period_year END
    AND (CASE WHEN split_part(a.period_code,'-',2) ~ '^[0-9]{1,2}$' THEN bd.period_month=split_part(a.period_code,'-',2)::int ELSE TRUE END)
  UNION ALL
  SELECT a.id, cd.id, 'contractor_documents'
  FROM my_audits a JOIN contractor_documents cd ON cd.client_id=a.client_id
    AND (a.contractor_user_id IS NULL OR cd.contractor_user_id=a.contractor_user_id)
    AND (a.branch_id IS NULL OR cd.branch_id=a.branch_id)
    AND (cd.audit_id=a.id OR cd.doc_month=a.period_code)
),
documents_pending AS (
  SELECT d.audit_id, COUNT(*)::int AS pending
  FROM scoped_documents d
  WHERE NOT EXISTS (SELECT 1 FROM audit_document_reviews r WHERE r.audit_id=d.audit_id AND r.document_id=d.document_id AND r.source_table=d.source_table)
  GROUP BY d.audit_id
),
ncs AS (
  SELECT n.audit_id,
         COUNT(*) FILTER (WHERE n.status IN ('REUPLOADED','REVERIFICATION_PENDING'))::int AS to_recheck,
         COUNT(*) FILTER (WHERE n.status IN ('NC_RAISED','AWAITING_REUPLOAD'))::int AS with_others,
         MIN(n.raised_at) FILTER (WHERE n.status IN ('NC_RAISED','AWAITING_REUPLOAD')) AS oldest_request,
         STRING_AGG(DISTINCT n.requested_to_role, ',')
           FILTER (WHERE n.status IN ('NC_RAISED','AWAITING_REUPLOAD')) AS roles
  FROM audit_non_compliances n JOIN my_audits a ON a.id = n.audit_id
  GROUP BY n.audit_id
)
SELECT
  a.id AS "auditId",
  a.audit_code AS "auditCode",
  a.audit_type AS "auditType",
  a.period_code AS "periodCode",
  a.status,
  a.client_id AS "clientId",
  c.client_name AS "clientName",
  b.branchname AS "branchName",
  cu.name AS "contractorName",
  TO_CHAR(a.due_date, 'YYYY-MM-DD') AS "dueDate",
  (a.due_date - (SELECT d FROM today))::int AS "daysToDue",
  COALESCE(items.total, 0) AS "checklistTotal",
  COALESCE(items.pending, 0) AS "checklistPending",
  COALESCE(reviews.reviewed, 0) AS "documentsReviewed",
  COALESCE(documents_pending.pending, 0) AS "documentsPending",
  COALESCE(ncs.to_recheck, 0) AS "correctionsToRecheck",
  COALESCE(ncs.with_others, 0) AS "correctionsWithOthers",
  ((SELECT d FROM today) - (ncs.oldest_request AT TIME ZONE 'Asia/Kolkata')::date)::int AS "oldestRequestDays",
  ncs.roles AS "waitingOnRoles"
FROM my_audits a
LEFT JOIN clients c ON c.id = a.client_id
LEFT JOIN client_branches b ON b.id = a.branch_id
LEFT JOIN users cu ON cu.id = a.contractor_user_id
LEFT JOIN items ON items.audit_id = a.id
LEFT JOIN reviews ON reviews.audit_id = a.id
LEFT JOIN documents_pending ON documents_pending.audit_id = a.id
LEFT JOIN ncs ON ncs.audit_id = a.id
ORDER BY a.due_date ASC NULLS LAST, a.id ASC
LIMIT 1000;
`;

/** Audits this auditor submitted in the current India-time month. $1, $2 as above. */
export const AUDITOR_SUBMITTED_THIS_MONTH_SQL = `
SELECT COUNT(*)::int AS n
FROM audits a
WHERE ${actualAuditSql()} AND a.assigned_auditor_id = $1::uuid
  AND ($2::uuid IS NULL OR a.client_id = $2)
  AND a.submitted_at IS NOT NULL
  AND DATE_TRUNC('month', a.submitted_at AT TIME ZONE 'Asia/Kolkata')
    = DATE_TRUNC('month', now() AT TIME ZONE 'Asia/Kolkata');
`;

/**
 * C3) GET /api/auditor/dashboard/observations
 * Parameters: $1=auditorUserId (JWT), $2=clientId, $3=status, $4=risk, $5=limit, $6=offset
 */
export const AUDITOR_OBSERVATIONS_SQL = `
WITH my_audits AS (
  SELECT a.id, a.contractor_user_id
  FROM audits a
  WHERE ${actualAuditSql()} AND a.assigned_auditor_id = $1::uuid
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
  (CURRENT_DATE - o.created_at::date) AS "ageingDays",
  COALESCE(ou.name, br.branchname, 'Unassigned') AS "ownerName",
  CASE WHEN a.contractor_user_id IS NOT NULL THEN 'CONTRACTOR' ELSE 'BRANCH' END AS "ownerRole",
  o.created_at    AS "createdAt"
FROM audit_observations o
JOIN audits a ON a.id = o.audit_id
JOIN my_audits ma ON ma.id = o.audit_id
LEFT JOIN clients c ON c.id = a.client_id
LEFT JOIN client_branches br ON br.id = a.branch_id
LEFT JOIN users ou ON ou.id = a.contractor_user_id
WHERE ($3::text IS NULL OR o.status = $3)
  AND ($4::text IS NULL OR o.risk = $4)
ORDER BY o.risk DESC, (CURRENT_DATE - o.created_at::date) DESC
LIMIT $5 OFFSET $6;
`;

/**
 * C4) GET /api/auditor/dashboard/reports
 * Parameters: $1=auditorUserId (JWT), $2=status, $3=clientId, $4=fromDate, $5=toDate, $6=limit, $7=offset
 */
export const AUDITOR_REPORTS_SQL = `
SELECT
  a.id             AS "auditId",
  a.audit_code     AS "auditCode",
  a.audit_type AS "auditType",
  a.period_code AS "periodCode",
  cu.name AS "contractorName",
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
  SELECT r.status, r.held_at FROM audit_reports r
  WHERE r.audit_id = a.id
  ORDER BY r.updated_at DESC, r.created_at DESC
  LIMIT 1
) rpt ON true
WHERE ${actualAuditSql()} AND a.assigned_auditor_id = $1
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
