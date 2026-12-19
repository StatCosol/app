import {
  currentFilingTaskSql,
  isRegisterSql,
} from '../../returns/filing-task-owner';
import {
  actualAuditNcDocumentSql,
  actualAuditSql,
  actualContractorDocumentSql,
  actualRegistrationSql,
  actualUnitDocumentSql,
} from '../../common/actual-records';
import {
  MAX_SUBJECTS_PER_EVALUATION,
  RuleConditions,
  RuleTrigger,
  TRIGGER_CATALOG,
} from './rule.types';

/**
 * Trigger SQL. Every branch selects the same normalised columns (RuleSubject),
 * so one wrapper can apply tenant scope, deleted-client/branch exclusion,
 * synthetic-record exclusion and the rule's IF-conditions uniformly.
 *
 * Parameters: $1 = operational date (IST, YYYY-MM-DD), $2 = trigger number,
 * $3/$4 = last month's year/month (monthly triggers only).
 */
const COLS = (
  key: string,
  type: string,
  id: string,
  client: string,
  branch: string,
  state: string,
  category: string,
  docType: string,
  priority: string,
  title: string,
  due: string,
  owner: string,
  auditor: string,
) => `${key} AS subject_key, ${type}::text AS subject_type, ${id}::text AS subject_id,
  ${client}::uuid AS client_id, ${branch}::uuid AS branch_id, ${state}::text AS state_code,
  ${category}::text AS category, ${docType}::text AS document_type, ${priority}::text AS priority,
  COALESCE(${title}::text, '') AS title, ${due}::text AS due_date,
  ${owner}::uuid AS owner_user_id, ${auditor}::uuid AS auditor_user_id`;

const OPEN_COMPLIANCE_TASK = `ct.status IN ('PENDING','IN_PROGRESS','REJECTED','OVERDUE')`;

export const TRIGGER_SQL: Record<RuleTrigger['type'], string> = {
  DOCUMENT_EXPIRING: `
    SELECT ${COLS(`'registration:' || br.id || ':' || br.expiry_date`, `'REGISTRATION'`, 'br.id', 'br.client_id', 'br.branch_id', 'NULL', `'REGISTRATION'`, 'br.type', 'NULL', `COALESCE(br.type, 'Registration')`, 'br.expiry_date', 'NULL', 'NULL')}
    FROM branch_registrations br
    WHERE br.status = 'ACTIVE' AND br.expiry_date BETWEEN $1::date AND $1::date + $2::int
      AND ${actualRegistrationSql('br')}
    UNION ALL
    SELECT ${COLS(`'branch-document:' || bd.id || ':' || bd.expiry_date`, `'BRANCH_DOCUMENT'`, 'bd.id', 'bd.client_id', 'bd.branch_id', 'NULL', 'bd.category', 'bd.doc_type', 'NULL', 'COALESCE(bd.doc_type, bd.file_name)', 'bd.expiry_date', 'bd.uploaded_by', 'NULL')}
    FROM branch_documents bd
    WHERE bd.expiry_date BETWEEN $1::date AND $1::date + $2::int
      AND bd.status NOT IN ('EXPIRED','CANCELLED') AND ${actualUnitDocumentSql('bd')}
    UNION ALL
    SELECT ${COLS(`'contractor-document:' || cd.id || ':' || cd.expiry_date`, `'CONTRACTOR_DOCUMENT'`, 'cd.id', 'cd.client_id', 'cd.branch_id', 'NULL', `'CONTRACTOR_DOCUMENT'`, 'cd.doc_type', 'NULL', 'cd.title', 'cd.expiry_date', 'cd.contractor_user_id', 'NULL')}
    FROM contractor_documents cd
    WHERE cd.expiry_date BETWEEN $1::date AND $1::date + $2::int
      AND cd.status NOT IN ('EXPIRED','CANCELLED') AND ${actualContractorDocumentSql('cd')}`,

  COMPLIANCE_DUE: `
    SELECT ${COLS(`'return:' || cr.id || ':' || cr.due_date`, `'RETURN'`, 'cr.id', 'cr.client_id', 'cr.branch_id', 'NULL', 'cr.law_type', 'cr.return_type', 'NULL', `cr.return_type || COALESCE(' ' || cr.period_label, '')`, 'cr.due_date', 'NULL', 'NULL')}
    FROM compliance_returns cr
    WHERE cr.status IN ('PENDING','IN_PROGRESS') AND cr.is_deleted = false
      AND NOT ${isRegisterSql('cr.return_type')}
      AND cr.due_date BETWEEN $1::date AND $1::date + $2::int
    UNION ALL
    SELECT ${COLS(`'compliance-task:' || ct.id || ':' || ct.due_date`, `'COMPLIANCE_TASK'`, 'ct.id', 'ct.client_id', 'ct.branch_id', 'NULL', 'ct.frequency', 'ct.title', 'NULL', 'ct.title', 'ct.due_date', 'ct.assigned_to_user_id', 'NULL')}
    FROM compliance_tasks ct
    WHERE ${OPEN_COMPLIANCE_TASK} AND ct.due_date BETWEEN $1::date AND $1::date + $2::int`,

  COMPLIANCE_OVERDUE: `
    SELECT ${COLS(`'return:' || cr.id || ':' || cr.due_date`, `'RETURN'`, 'cr.id', 'cr.client_id', 'cr.branch_id', 'NULL', 'cr.law_type', 'cr.return_type', 'NULL', `cr.return_type || COALESCE(' ' || cr.period_label, '')`, 'cr.due_date', 'NULL', 'NULL')}
    FROM compliance_returns cr
    WHERE cr.status IN ('PENDING','IN_PROGRESS') AND cr.is_deleted = false
      AND NOT ${isRegisterSql('cr.return_type')}
      AND cr.due_date < $1::date AND cr.due_date <= $1::date - $2::int
    UNION ALL
    SELECT ${COLS(`'compliance-task:' || ct.id || ':' || ct.due_date`, `'COMPLIANCE_TASK'`, 'ct.id', 'ct.client_id', 'ct.branch_id', 'NULL', 'ct.frequency', 'ct.title', 'NULL', 'ct.title', 'ct.due_date', 'ct.assigned_to_user_id', 'NULL')}
    FROM compliance_tasks ct
    WHERE ${OPEN_COMPLIANCE_TASK} AND ct.due_date < $1::date AND ct.due_date <= $1::date - $2::int`,

  UPLOAD_MISSING: `
    SELECT ${COLS(`'upload:' || i.id`, `'MONTHLY_UPLOAD'`, 'i.id', 'ct.client_id', 'ct.branch_id', 'i.state_code', 'i.unit_type', 'i.item_label', 'NULL', `i.item_label || ' (' || ct.period_year || '-' || lpad(ct.period_month::text, 2, '0') || ')'`, 'ct.due_date', 'ct.assigned_to_user_id', 'NULL')}
    FROM compliance_mcd_items i
    JOIN compliance_tasks ct ON ct.id = i.task_id
    WHERE i.required = true AND i.status IN ('PENDING','REJECTED')
      AND ct.period_year = $3::int AND ct.period_month = $4::int
      AND ct.status <> 'NOT_APPLICABLE' AND $2::int > 0`,

  AUDIT_NC_OPEN: `
    SELECT ${COLS(`'audit-nc:' || nc.id`, `'AUDIT_NC'`, 'nc.id', 'a.client_id', 'a.branch_id', 'NULL', 'a.audit_type', 'nc.document_name', 'NULL', `COALESCE(nc.document_name, 'Audit non-compliance') || COALESCE(' — ' || a.audit_code, '')`, 'nc.due_date', 'nc.requested_to_user_id', 'a.assigned_auditor_id')}
    FROM audit_non_compliances nc
    JOIN audits a ON a.id = nc.audit_id
    WHERE nc.closed_at IS NULL
      AND nc.status IN ('NC_RAISED','AWAITING_REUPLOAD','REUPLOADED','REVERIFICATION_PENDING')
      AND (nc.raised_at AT TIME ZONE 'Asia/Kolkata')::date <= $1::date - $2::int
      AND ${actualAuditSql('a')} AND ${actualAuditNcDocumentSql('nc')}`,

  // Tasks that a rule created are excluded: an overdue-task rule that creates
  // tasks would otherwise feed on its own output every day.
  TASK_OVERDUE: `
    SELECT ${COLS(`'task:' || t.id || ':' || t.due_date`, `'TASK'`, 't.id', 't.client_id', 't.branch_id', 'NULL', 't.module', 't.reference_type', 't.priority', 't.title', 't.due_date', 't.assigned_user_id', 'NULL')}
    FROM system_tasks t
    WHERE t.status IN ('OPEN','IN_PROGRESS','AWAITING_REUPLOAD')
      AND t.client_id IS NOT NULL
      AND t.reference_type IS DISTINCT FROM 'AUTOMATION_RULE'
      AND ${currentFilingTaskSql}
      AND t.due_date < $1::date AND t.due_date <= $1::date - $2::int`,

  PAYROLL_NOT_RELEASED: `
    SELECT ${COLS(`'payroll:' || c.id || ':' || $3::int || '-' || lpad($4::text, 2, '0')`, `'PAYROLL_PERIOD'`, 'c.id', 'c.id', 'NULL', 'NULL', `'PAYROLL'`, `'PAYROLL'`, 'NULL', `'Payroll ' || $3::int || '-' || lpad($4::text, 2, '0')`, 'NULL', 'NULL', 'NULL')}
    FROM clients c
    WHERE $2::int > 0
      AND EXISTS (
        SELECT 1 FROM payroll_runs r WHERE r.client_id = c.id
          AND make_date(r.period_year, r.period_month, 1) >= make_date($3::int, $4::int, 1) - interval '6 months')
      AND NOT EXISTS (
        SELECT 1 FROM payroll_runs r WHERE r.client_id = c.id
          AND r.period_year = $3::int AND r.period_month = $4::int
          AND r.status IN ('APPROVED','COMPLETED'))`,
};

/** Last month as [year, month] for an IST operational date. */
export function previousPeriod(today: string): [number, number] {
  const [y, m] = today.split('-').map(Number);
  return m === 1 ? [y - 1, 12] : [y, m - 1];
}

const TEST_TITLE = `'^(TEST[ _-]ONLY|SYNTHETIC[ _-]TEST[ _-]ONLY)([ .:_-]|$)'`;
const upper = (values?: string[]) =>
  (values || []).map((v) => v.trim().toUpperCase()).filter(Boolean);

/**
 * Build the full, parameterised evaluation query for a trigger + conditions.
 * Returns null when a monthly trigger is not yet active this month.
 */
export function buildTriggerQuery(
  trigger: RuleTrigger,
  conditions: RuleConditions,
  clientId: string | null,
  today: string,
  limit = MAX_SUBJECTS_PER_EVALUATION,
): { sql: string; params: unknown[] } | null {
  const meta = TRIGGER_CATALOG[trigger.type];
  const value =
    meta.param === 'days'
      ? (trigger.days ?? meta.defaultValue)
      : (trigger.dayOfMonth ?? meta.defaultValue);
  if (meta.param === 'dayOfMonth' && Number(today.slice(8, 10)) < value)
    return null;
  const [year, month] = previousPeriod(today);
  const params: unknown[] = [today, value, year, month];
  const bind = (v: unknown) => {
    params.push(v);
    return '$' + params.length;
  };
  const where = [
    // Deleted / inactive tenants never receive automated work.
    'c.is_deleted = false',
    `(s.branch_id IS NULL OR (b.id IS NOT NULL AND b.isactive = true AND b.deletedat IS NULL))`,
    `s.title !~* ${TEST_TITLE}`,
    // Not every trigger uses every base parameter; PostgreSQL still needs a type for each.
    '$1::date IS NOT NULL AND $2::int IS NOT NULL AND $3::int IS NOT NULL AND $4::int IS NOT NULL',
  ];
  if (clientId) where.push(`s.client_id = ${bind(clientId)}::uuid`);
  if (conditions.branchIds?.length)
    where.push(`s.branch_id = ANY(${bind(conditions.branchIds)}::uuid[])`);
  if (conditions.stateCodes?.length)
    where.push(
      `upper(COALESCE(s.state_code, b.statecode, '')) = ANY(${bind(upper(conditions.stateCodes))}::text[])`,
    );
  if (conditions.categories?.length)
    where.push(
      `upper(COALESCE(s.category, '')) = ANY(${bind(upper(conditions.categories))}::text[])`,
    );
  if (conditions.documentTypes?.length)
    where.push(
      `upper(COALESCE(s.document_type, '')) = ANY(${bind(upper(conditions.documentTypes))}::text[])`,
    );
  if (conditions.priorities?.length)
    where.push(
      `upper(COALESCE(s.priority, '')) = ANY(${bind(upper(conditions.priorities))}::text[])`,
    );
  const sql = `SELECT s.*, c.client_name, b.branchname AS branch_name
    FROM (${TRIGGER_SQL[trigger.type]}) s
    JOIN clients c ON c.id = s.client_id
    LEFT JOIN client_branches b ON b.id = s.branch_id AND b.clientid = s.client_id
    WHERE ${where.join(' AND ')}
    ORDER BY s.due_date NULLS LAST, s.subject_key
    LIMIT ${bind(limit)}`;
  return { sql, params };
}
