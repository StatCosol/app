import { currentFilingTaskSql } from '../returns/filing-task-owner';
import { WorkQueryDto } from './work-query.dto';
import { actualAuditSql } from '../common/actual-records';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { operationalDate, addCalendarDays } from '../common/operational-date';
const active = (row: TaskRow) => !['CLOSED', 'CANCELLED'].includes(row.status);
const due = (row: TaskRow) =>
  row.due_date ? String(row.due_date).slice(0, 10) : null;

export interface TaskRow {
  id: string;
  module: string;
  title: string;
  description: string | null;
  reference_id: string | null;
  reference_type: string | null;
  priority: string;
  assigned_role: string;
  assigned_user_id: string | null;
  client_id: string | null;
  branch_id: string | null;
  contractor_id: string | null;
  due_date: string | null;
  status: string;
  created_at: string;
}

@Injectable()
export class TaskCenterService {
  constructor(private readonly dataSource: DataSource) {}

  async getMySummary(params: {
    role:
      | 'ADMIN'
      | 'CCO'
      | 'PAYROLL'
      | 'CRM'
      | 'AUDITOR'
      | 'CLIENT'
      | 'BRANCH'
      | 'CONTRACTOR';
    userId?: string | null;
    clientId?: string | null;
    branchId?: string | null;
    branchIds?: string[];
    clientIds?: string[];
    assignedRoles?: string[];
    taskModules?: string[];
    contractorId?: string | null;
  }) {
    const rows = await this.getMyItems(params);

    const total = rows.length;
    const open = rows.filter((x) => x.status === 'OPEN').length;
    const inProgress = rows.filter((x) => x.status === 'IN_PROGRESS').length;
    const today = operationalDate();
    const overdue = rows.filter(
      (x) => active(x) && due(x) && due(x)! < today,
    ).length;
    const dueSoon = rows.filter(
      (x) =>
        active(x) &&
        due(x) &&
        due(x)! >= today &&
        due(x)! <= addCalendarDays(today, 7),
    ).length;
    const closed = rows.filter((x) => x.status === 'CLOSED').length;

    return {
      total,
      open,
      inProgress,
      overdue,
      dueSoon,
      closed,
    };
  }

  async getMyItems(params: {
    role:
      | 'ADMIN'
      | 'CCO'
      | 'PAYROLL'
      | 'CRM'
      | 'AUDITOR'
      | 'CLIENT'
      | 'BRANCH'
      | 'CONTRACTOR';
    userId?: string | null;
    clientId?: string | null;
    branchId?: string | null;
    branchIds?: string[];
    clientIds?: string[];
    assignedRoles?: string[];
    taskModules?: string[];
    contractorId?: string | null;
    status?: string | null;
  }) {
    const { sql, values } = this.itemsQuery(params);
    return this.dataSource.query(sql, values);
  }

  async getOverdueItems(params: {
    role:
      | 'ADMIN'
      | 'CCO'
      | 'PAYROLL'
      | 'CRM'
      | 'AUDITOR'
      | 'CLIENT'
      | 'BRANCH'
      | 'CONTRACTOR';
    userId?: string | null;
    clientId?: string | null;
    branchId?: string | null;
    branchIds?: string[];
    clientIds?: string[];
    assignedRoles?: string[];
    taskModules?: string[];
    contractorId?: string | null;
  }) {
    const rows = await this.getMyItems(params);
    const today = operationalDate();
    return rows.filter((x) => active(x) && due(x) && due(x)! < today);
  }

  async getExpiringItems(params: {
    role:
      | 'ADMIN'
      | 'CCO'
      | 'PAYROLL'
      | 'CRM'
      | 'AUDITOR'
      | 'CLIENT'
      | 'BRANCH'
      | 'CONTRACTOR';
    userId?: string | null;
    clientId?: string | null;
    branchId?: string | null;
    branchIds?: string[];
    clientIds?: string[];
    assignedRoles?: string[];
    taskModules?: string[];
    contractorId?: string | null;
    withinDays?: number;
  }) {
    const withinDays = params.withinDays ?? 7;
    const rows = await this.getMyItems(params);
    if (!Number.isInteger(withinDays) || withinDays < 0 || withinDays > 365)
      throw new BadRequestException('withinDays must be between 0 and 365');
    const today = operationalDate();
    const future = addCalendarDays(today, withinDays);
    return rows.filter(
      (x) => active(x) && due(x) && due(x)! >= today && due(x)! <= future,
    );
  }
  private itemsQuery(params: Parameters<TaskCenterService['getMyItems']>[0]) {
    const where: string[] = [
      currentFilingTaskSql,
      params.assignedRoles !== undefined
        ? 't.assigned_role = ANY($1::text[])'
        : 't.assigned_role = $1',
      `NOT EXISTS (
        SELECT 1 FROM audit_non_compliances test_nc
        JOIN audits test_audit ON test_audit.id = test_nc.audit_id
        WHERE t.reference_type = 'AUDIT_NON_COMPLIANCE' AND test_nc.id = t.reference_id
          AND (NOT ${actualAuditSql('test_audit')}
            OR COALESCE(test_nc.document_name, '') ~* '^(TEST ONLY|SYNTHETIC TEST ONLY)([ _-]|$)')
      )`,
    ];
    const values: unknown[] = [params.assignedRoles ?? params.role];
    let idx = 2;

    if (params.taskModules !== undefined) {
      where.push(`t.module = ANY($${idx}::text[])`);
      values.push(params.taskModules);
      idx += 1;
    }
    if (params.userId) {
      where.push(
        `(t.assigned_user_id = $${idx} OR t.assigned_user_id IS NULL)`,
      );
      values.push(params.userId);
      idx += 1;
    }

    if (params.clientId) {
      where.push(`t.client_id = $${idx}`);
      values.push(params.clientId);
      idx += 1;
    }

    if (params.clientIds !== undefined) {
      where.push(`t.client_id = ANY($${idx}::uuid[])`);
      values.push(params.clientIds);
      idx += 1;
    }

    if (params.branchId) {
      where.push(`t.branch_id = $${idx}`);
      values.push(params.branchId);
      idx += 1;
    } else if (params.branchIds !== undefined) {
      where.push(`t.branch_id = ANY($${idx}::uuid[])`);
      values.push(params.branchIds);
      idx += 1;
    }

    if (params.contractorId) {
      where.push(`t.contractor_id = $${idx}`);
      values.push(params.contractorId);
      idx += 1;
    }

    if (params.status) {
      where.push(`t.status = $${idx}`);
      values.push(params.status);
      idx += 1;
    }

    const sql = `
      SELECT
        t.id,
        t.module,
        t.title,
        t.description,
        t.reference_id,
        t.reference_type,
        t.priority,
        t.assigned_role,
        t.assigned_user_id,
        t.client_id,
        t.branch_id,
        t.contractor_id,
        t.due_date::text AS due_date,
        t.status,
        t.created_at
      FROM system_tasks t
      WHERE ${where.join(' AND ')}
      ORDER BY
        CASE t.priority
          WHEN 'CRITICAL' THEN 1
          WHEN 'HIGH' THEN 2
          WHEN 'MEDIUM' THEN 3
          ELSE 4
        END,
        t.due_date ASC NULLS LAST,
        t.created_at DESC
    `;

    return { sql, values };
  }

  /**
   * Work an auditor owns that no stored task represents. Every row is tied to
   * the signed-in auditor by the record itself (assigned auditor, assignee),
   * so it cannot reach another auditor's audit or query.
   */
  private auditorDerivedSql(me: string, today: string): string {
    const testMarker = "'^(TEST ONLY|SYNTHETIC TEST ONLY)([ _-]|$)'";
    return `
      SELECT a.id, 'AUDIT'::varchar AS module,
        ((CASE WHEN a.status::text = 'PLANNED' THEN 'Start audit ' ELSE 'Continue audit ' END)
          || COALESCE(a.audit_code, ''))::varchar AS title,
        (INITCAP(REPLACE(a.audit_type::text, '_', ' ')) || ' audit, period ' || a.period_code)::text AS description,
        a.id AS reference_id, 'AUDIT'::varchar AS reference_type, 'MEDIUM'::varchar AS priority,
        'AUDITOR'::varchar AS assigned_role, a.assigned_auditor_id AS assigned_user_id,
        a.client_id, a.branch_id, a.contractor_user_id AS contractor_id,
        a.due_date::text AS due_date,
        (CASE WHEN a.status::text = 'PLANNED' THEN 'OPEN' ELSE 'IN_PROGRESS' END)::varchar AS status,
        a.created_at, a.id AS audit_id
      FROM audits a
      WHERE a.assigned_auditor_id = ${me}::uuid
        AND a.status::text IN ('PLANNED', 'IN_PROGRESS')
        AND ${actualAuditSql('a')}
      UNION ALL
      SELECT nc.id, 'AUDIT'::varchar,
        ('Overdue correction: ' || COALESCE(NULLIF(nc.document_name, ''), 'audit document'))::varchar,
        nc.remark::text,
        nc.id, 'AUDIT_OVERDUE_NC'::varchar, 'HIGH'::varchar,
        'AUDITOR'::varchar, a.assigned_auditor_id,
        a.client_id, a.branch_id, a.contractor_user_id,
        nc.vendor_window_until::text,
        'OPEN'::varchar, nc.created_at, a.id
      FROM audit_non_compliances nc
      JOIN audits a ON a.id = nc.audit_id
      WHERE a.assigned_auditor_id = ${me}::uuid
        AND nc.status IN ('NC_RAISED', 'AWAITING_REUPLOAD')
        AND nc.vendor_window_until IS NOT NULL
        AND nc.vendor_window_until < ${today}::text::date
        AND nc.closed_at IS NULL
        AND a.status::text <> 'CANCELLED'
        AND ${actualAuditSql('a')}
        AND COALESCE(nc.document_name, '') !~* ${testMarker}
        AND NOT EXISTS (
          SELECT 1 FROM system_tasks own
          WHERE own.reference_type = 'AUDIT_NON_COMPLIANCE' AND own.reference_id = nc.id
            AND own.assigned_role = 'AUDITOR' AND own.status NOT IN ('CLOSED', 'CANCELLED'))
      UNION ALL
      SELECT a.id, 'AUDIT'::varchar,
        ('Verify corrected evidence ' || COALESCE(a.audit_code, ''))::varchar,
        (p.count || ' audit point(s) have new evidence. Check it and record your decision.')::text,
        a.id, 'AUDIT_CHECKPOINTS'::varchar, 'HIGH'::varchar,
        'AUDITOR'::varchar, a.assigned_auditor_id,
        a.client_id, a.branch_id, a.contractor_user_id,
        NULL::text,
        'REUPLOADED'::varchar, p.since, a.id
      FROM audits a
      JOIN LATERAL (
        SELECT count(*)::int AS count, max(i.updated_at)::timestamp AS since
        FROM audit_checklist_items i
        WHERE i.audit_id = a.id AND i.status = 'UPLOADED' AND i.evidence_revision > 0) p ON p.count > 0
      WHERE a.assigned_auditor_id = ${me}::uuid
        AND a.status::text IN ('CORRECTION_PENDING', 'REVERIFICATION_PENDING')
        AND ${actualAuditSql('a')}
      UNION ALL
      SELECT n.id, 'QUERY'::varchar,
        ('Reply to query: ' || n.subject)::varchar,
        NULL::text,
        n.id, 'NOTIFICATION_THREAD'::varchar, 'MEDIUM'::varchar,
        'AUDITOR'::varchar, n.assigned_to_user_id,
        n.client_id, n.branch_id, NULL::uuid,
        NULL::text,
        'OPEN'::varchar, n.created_at, NULL::uuid
      FROM notifications n
      WHERE n.assigned_to_user_id = ${me}::uuid
        AND n.created_by_user_id <> ${me}::uuid
        AND n.status NOT IN ('CLOSED', 'RESOLVED')
        AND n.is_archived = false
        AND n.source_key IS NULL
        AND (SELECT m.sender_user_id FROM notification_messages m
              WHERE m.notification_id = n.id
              ORDER BY m.created_at DESC LIMIT 1) IS DISTINCT FROM ${me}::uuid`;
  }

  async getWorkspace(
    scope: Parameters<TaskCenterService['getMyItems']>[0],
    q: WorkQueryDto,
  ) {
    const source = this.itemsQuery(scope);
    const values = [...source.values];
    const bind = (value: unknown) => {
      values.push(value);
      return '$' + values.length;
    };
    const today = bind(operationalDate());
    const filters: string[] = ['TRUE'];
    if (q.unassigned === 'client') filters.push('client_id IS NULL');
    if (q.unassigned === 'branch') filters.push('branch_id IS NULL');
    if (q.clientId) filters.push('client_id = ' + bind(q.clientId) + '::uuid');
    if (q.branchId) filters.push('branch_id = ' + bind(q.branchId) + '::uuid');
    if (q.month) filters.push('LEFT(due_date,7) = ' + bind(q.month));
    if (q.module) filters.push('module = ' + bind(q.module));
    if (q.q?.trim())
      filters.push(
        'POSITION(LOWER(' + bind(q.q.trim()) + ') IN LOWER(title)) > 0',
      );
    const views: Record<string, string> = {
      active: 'active',
      overdue: 'overdue',
      soon: 'soon',
      returned: "active AND status = 'AWAITING_REUPLOAD'",
      closed: "status = 'CLOSED'",
      all: 'TRUE',
    };
    const view = views[q.view || 'active'];
    if (!view) throw new BadRequestException('Invalid work view');
    const requestedPage = Number(q.page ?? 1),
      pageSize = Number(q.limit ?? 25);
    if (
      !Number.isInteger(requestedPage) ||
      requestedPage < 1 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 200
    )
      throw new BadRequestException('Invalid page or page size');
    const limit = bind(pageSize),
      page = bind(requestedPage);
    // An auditor's work is mostly not stored as tasks: the audits to carry
    // out, corrections that are late and queries waiting for a reply are read
    // from their own records and listed beside the stored tasks.
    // The record naming the auditor is not enough: an audit or query keeps
    // the auditor's id after the company assignment is removed or rotated.
    // The same current company and branch scope as stored tasks applies.
    // Bound only for an auditor: PostgreSQL refuses a query that is handed
    // a value its text never uses, which is every other role's query here.
    const forAuditor = scope.role === 'AUDITOR' && !!scope.userId;
    const derivedScope: string[] = ['TRUE'];
    if (forAuditor && scope.clientId)
      derivedScope.push(
        'derived.client_id = ' + bind(scope.clientId) + '::uuid',
      );
    if (forAuditor && scope.clientIds !== undefined)
      derivedScope.push(
        'derived.client_id = ANY(' + bind(scope.clientIds) + '::uuid[])',
      );
    if (forAuditor && scope.branchId)
      derivedScope.push(
        'derived.branch_id = ' + bind(scope.branchId) + '::uuid',
      );
    else if (forAuditor && scope.branchIds !== undefined)
      derivedScope.push(
        'derived.branch_id = ANY(' + bind(scope.branchIds) + '::uuid[])',
      );
    const scopedSql = forAuditor
      ? `SELECT stored.*, NULL::uuid AS audit_id FROM (${source.sql}) stored
           UNION ALL SELECT derived.* FROM (${this.auditorDerivedSql(bind(scope.userId), today)}) derived
           WHERE ${derivedScope.join(' AND ')}`
      : source.sql;
    const sql = `WITH scoped AS (${scopedSql}),
    named AS (SELECT t.*, c.client_name AS company_name, b.branchname AS branch_name,
      t.status NOT IN ('CLOSED','CANCELLED') AS active,
      t.status NOT IN ('CLOSED','CANCELLED') AND t.due_date < ${today} AS overdue,
      t.status NOT IN ('CLOSED','CANCELLED') AND t.due_date BETWEEN ${today} AND (${today}::date + 7)::text AS soon
      FROM scoped t LEFT JOIN clients c ON c.id=t.client_id LEFT JOIN client_branches b ON b.id=t.branch_id),
    filtered AS (SELECT * FROM named WHERE ${filters.join(' AND ')}),
    selected AS (SELECT * FROM filtered WHERE ${view}),
    bounds AS (SELECT COUNT(*)::int AS total, LEAST(${page}::int,GREATEST(1,CEIL(COUNT(*)::numeric/${limit}::int)::int)) AS page FROM selected),
    paged AS (SELECT * FROM selected ORDER BY overdue DESC NULLS LAST,
      CASE priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END,
      due_date ASC NULLS LAST,id ASC LIMIT ${limit} OFFSET ((SELECT page FROM bounds)-1)*${limit}::int)
    SELECT (SELECT row_to_json(bounds) FROM bounds) AS pagination,
      (SELECT json_build_object('all',COUNT(*),'active',COUNT(*) FILTER(WHERE active),'overdue',COUNT(*) FILTER(WHERE overdue),
       'soon',COUNT(*) FILTER(WHERE soon),'returned',COUNT(*) FILTER(WHERE active AND status='AWAITING_REUPLOAD'),'closed',COUNT(*) FILTER(WHERE status='CLOSED')) FROM filtered) AS summary,
      COALESCE((SELECT json_agg(paged) FROM paged),'[]'::json) AS items,
      COALESCE((SELECT json_agg(g ORDER BY g.overdue DESC, g.name) FROM (
        SELECT client_id AS id, COALESCE(company_name,'General work') AS name,
          COUNT(*)::int AS total, COUNT(*) FILTER(WHERE overdue)::int AS overdue,
          COUNT(*) FILTER(WHERE active AND status='AWAITING_REUPLOAD')::int AS returned,
          MIN(due_date) AS due_date
        FROM selected GROUP BY client_id,company_name
      ) g),'[]'::json) AS "clientGroups",
      COALESCE((SELECT json_agg(g ORDER BY g.overdue DESC, g.name) FROM (
        SELECT branch_id AS id, COALESCE(branch_name,'Company-level work') AS name,
          COUNT(*)::int AS total, COUNT(*) FILTER(WHERE overdue)::int AS overdue,
          COUNT(*) FILTER(WHERE active AND status='AWAITING_REUPLOAD')::int AS returned,
          MIN(due_date) AS due_date
        FROM selected GROUP BY branch_id,branch_name
      ) g),'[]'::json) AS "branchGroups",
      COALESCE((SELECT json_agg(x ORDER BY x.name) FROM (SELECT DISTINCT client_id AS id,company_name AS name FROM named WHERE client_id IS NOT NULL) x),'[]'::json) AS companies,
      COALESCE((SELECT json_agg(x ORDER BY x.name) FROM (SELECT DISTINCT branch_id AS id,branch_name AS name,client_id AS "clientId" FROM named WHERE branch_id IS NOT NULL) x),'[]'::json) AS branches,
      COALESCE((SELECT json_agg(x.module ORDER BY x.module) FROM (SELECT DISTINCT module FROM named) x),'[]'::json) AS modules`;
    const [result] = await this.dataSource.query(sql, values);
    const auditTasks = (result?.items || []).filter(
      (item) => item.reference_type === 'AUDIT_NON_COMPLIANCE',
    );
    for (const item of result?.items || [])
      if (item.reference_type === 'AUDIT_CHECKPOINTS')
        item.audit_id = item.reference_id;
    if (auditTasks.length) {
      const contexts = await this.dataSource.query(
        `SELECT t.id, a.id AS audit_id
        FROM system_tasks t JOIN audit_non_compliances nc ON nc.id=t.reference_id
        JOIN audits a ON a.id=nc.audit_id AND a.client_id=t.client_id
          AND (t.branch_id IS NULL OR a.branch_id=t.branch_id)
        WHERE t.id=ANY($1::uuid[]) AND ($2::text <> 'AUDITOR' OR a.assigned_auditor_id=$3::uuid)`,
        [auditTasks.map((item) => item.id), scope.role, scope.userId || null],
      );
      for (const item of auditTasks)
        item.audit_id =
          contexts.find((row) => row.id === item.id)?.audit_id || null;
    }
    return {
      ...result,
      limit: pageSize,
      asOf: operationalDate(),
      generatedAt: new Date().toISOString(),
    };
  }
}
