import { publicationQa } from './audit-report-qa';
import { archiveIssuedReport } from './issued-report';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';

type ReportAction = 'approve' | 'publishAdmin' | 'publishCrm';
type ReportState = { id: string; status: string; held_at?: unknown };

export function normalizeReportRemarks(remarks?: unknown): string | null {
  if (remarks == null) return null;
  if (typeof remarks !== 'string' || remarks.length > 2000)
    throw new BadRequestException(
      'Review remarks must be at most 2000 characters',
    );
  return remarks.trim() || null;
}

/**
 * The decision must be about the report the CRM read: the auditor can reopen,
 * change and submit it again while the review page is open. `seen` is the
 * updatedAt the page was given. Pages opened before this check existed send
 * nothing and keep the status check only.
 */
export function assertReportAsSeen(seen: unknown, updatedAt: unknown): void {
  if (seen == null || seen === '') return;
  const read = typeof seen === 'string' ? Date.parse(seen) : NaN;
  if (Number.isNaN(read))
    throw new BadRequestException('Reload the report before deciding');
  if (read !== new Date(updatedAt as string | Date).getTime())
    throw new ConflictException(
      'This report changed after you opened it. Read the new version, then decide again.',
    );
}

// Access checks belong to the caller. Every approval/publication shares this
// conditional write so a concurrent hold cannot bypass governance.
export async function transitionGovernedReport(
  dataSource: DataSource,
  report: ReportState,
  action: ReportAction,
  actorId: string | null = null,
  remarks?: string | null,
  transactionManager?: EntityManager,
  seenUpdatedAt?: unknown,
): Promise<void> {
  const savedRemarks = normalizeReportRemarks(remarks);
  if (
    transactionManager &&
    !transactionManager.queryRunner?.isTransactionActive
  )
    throw new BadRequestException('An active transaction is required');
  const perform = async (manager: EntityManager) => {
    const [identity] = await manager.query(
      'SELECT audit_id FROM audit_reports WHERE id=$1',
      [report.id],
    );
    if (!identity) throw new BadRequestException('Report not found');
    await manager.query('SELECT id FROM audits WHERE id=$1 FOR UPDATE', [
      identity.audit_id,
    ]);
    const [locked] = await manager.query(
      'SELECT id,status,held_at,updated_at FROM audit_reports WHERE id=$1 FOR UPDATE',
      [report.id],
    );
    if (!locked) throw new BadRequestException('Report not found');
    assertReportAsSeen(seenUpdatedAt, locked.updated_at);
    await assertNoPointQueriesPending(manager, identity.audit_id);
    if (
      action !== 'approve' &&
      locked.status === 'APPROVED' &&
      !locked.held_at
    ) {
      const qa = await publicationQa(manager, report.id);
      if (qa?.blocked)
        throw new BadRequestException(
          qa.verdict === 'RECALL_REQUESTED'
            ? 'CCO requested corrections. Return the report to the auditor.'
            : 'CCO sample review is required before publication.',
        );
    }
    await transitionReportState(manager, locked, action, actorId);
    if (action !== 'approve')
      await archiveIssuedReport(manager, report.id, actorId);
    await manager.query(
      `INSERT INTO audit_logs(entity_type,entity_id,action,performed_by,snapshot)
       SELECT 'AUDIT',audit_id,'STATUS_CHANGE',$2,
         jsonb_build_object('kind','REPORT_REVIEW','reportId',id,'revision',version_no,
           'decision',status,'remarks',$3::text)
       FROM audit_reports WHERE id=$1`,
      [report.id, actorId, savedRemarks],
    );
  };
  return transactionManager
    ? perform(transactionManager)
    : dataSource.transaction(perform);
}

/**
 * A CRM query on a statutory point holds the report: the auditor's correction
 * reaches the client (a non-compliance raised or withdrawn) only when the CRM
 * accepts it, and that cannot happen once the report is approved. Runs under
 * the audit lock the caller already holds, the same lock raising, answering
 * and accepting a query take.
 *
 * The table check is its own statement because PostgreSQL resolves relations
 * while parsing: approval must keep working where the table is not yet there.
 */
async function assertNoPointQueriesPending(
  manager: EntityManager,
  auditId: string,
): Promise<void> {
  const [table] = await manager.query(
    "SELECT to_regclass('public.audit_entry_point_queries') IS NOT NULL AS present",
  );
  if (!table?.present) return;
  const [pending] = await manager.query(
    "SELECT count(*)::int AS total FROM audit_entry_point_queries WHERE audit_id=$1 AND status <> 'RESOLVED'",
    [auditId],
  );
  if (pending?.total > 0)
    throw new BadRequestException(
      pending.total === 1
        ? 'A query on a statutory point is still open. Resolve it from the statutory points before approving or publishing the report'
        : `${pending.total} queries on statutory points are still open. Resolve them from the statutory points before approving or publishing the report`,
    );
}

/** Conditional state/date write; publication callers must also archive in their transaction. */
export async function transitionReportState(
  manager: Pick<DataSource, 'query'>,
  report: ReportState,
  action: ReportAction,
  actorId: string | null = null,
): Promise<void> {
  if (report.held_at)
    throw new BadRequestException('Release the report hold first');
  // These columns are calendar dates, not timestamps. Match the report's India
  // timezone before truncating so UTC deployments do not store yesterday.
  const rules = {
    approve: {
      allowed: ['SUBMITTED'],
      condition: "status = 'SUBMITTED'",
      assignment:
        "status = 'APPROVED', approved_by_user_id = $2, approved_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date",
      verb: 'approved',
    },
    publishAdmin: {
      allowed: ['APPROVED'],
      condition: "status = 'APPROVED'",
      assignment:
        "status = 'PUBLISHED', published_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date",
      verb: 'published',
    },
    publishCrm: {
      allowed: ['APPROVED'],
      condition: "status = 'APPROVED'",
      assignment:
        "status = 'PUBLISHED', published_date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date",
      verb: 'published',
    },
  }[action];
  if (!rules.allowed.includes(report.status)) {
    throw new BadRequestException(
      `Only ${rules.allowed.join('/')} reports can be ${rules.verb}. Current status: ${report.status}`,
    );
  }
  const changed = await manager.query(
    `WITH changed AS (UPDATE audit_reports
     SET ${rules.assignment}, updated_at = NOW()
     WHERE id = $1 AND held_at IS NULL AND ${rules.condition}
     RETURNING id) SELECT id FROM changed`,
    action === 'approve' ? [report.id, actorId] : [report.id],
  );
  if (!changed.length)
    throw new BadRequestException('Report changed; reload before continuing');
}
