import { Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { actualAuditSql, isTestAudit } from '../common/actual-records';
import { NotificationsService } from '../notifications/notifications.service';
import { publicationQa } from './audit-report-qa';

type Source = DataSource | EntityManager;
type Notifier = Pick<NotificationsService, 'notifyUser'>;
type Sender = { userId: string | null; roleCode: string };
type Notice = {
  to: string | null;
  clientId: string;
  branchId: string | null;
  subject: string;
  message: string;
};

const logger = new Logger('CcoAuditNotices');

// Who may review is decided by AccessScopeService.getCcoClientIds: the CCO who
// owns the client's CRM. The same person is told.
const CCO_JOIN = `LEFT JOIN users crm ON crm.id = c.assigned_crm_id AND crm.deleted_at IS NULL
       LEFT JOIN users cco ON cco.id = crm.owner_cco_id AND cco.is_active = true AND cco.deleted_at IS NULL`;

/**
 * Send one notice without ever undoing the decision it is about. The nested
 * transaction is a savepoint when the caller already holds one, so a failed
 * notice leaves the caller's transaction usable.
 */
async function tell(
  db: Source,
  notifications: Notifier | undefined,
  from: Sender,
  build: (manager: EntityManager) => Promise<Notice | null>,
): Promise<void> {
  if (!notifications) return;
  try {
    await db.transaction(async (manager) => {
      const notice = await build(manager);
      if (!notice?.to) return;
      await notifications.notifyUser(
        notice.to,
        {
          queryType: 'AUDIT',
          subject: notice.subject,
          message: notice.message,
          clientId: notice.clientId,
          branchId: notice.branchId || undefined,
        },
        {
          fromUserId: from.userId || undefined,
          fromRole: from.roleCode,
          manager,
        },
      );
    });
  } catch (error) {
    logger.warn(`Notice not sent: ${(error as Error)?.message}`);
  }
}

/** An approved report in the CCO's sample cannot be published until reviewed. */
export function tellCcoReportWaiting(
  db: Source,
  notifications: Notifier | undefined,
  reportId: string,
  from: Sender,
) {
  return tell(db, notifications, from, async (manager) => {
    const qa = await publicationQa(manager, reportId);
    if (!qa?.blocked) return null;
    const [row] = await manager.query(
      `SELECT a.audit_code, a.client_id, a.branch_id, c.client_name, cco.id AS cco_id
         FROM audit_reports r JOIN audits a ON a.id = r.audit_id
         JOIN clients c ON c.id = a.client_id ${CCO_JOIN}
        WHERE r.id = $1`,
      [reportId],
    );
    return (
      row && {
        to: row.cco_id,
        clientId: row.client_id,
        branchId: row.branch_id,
        subject: `Report waiting for your review: ${row.audit_code || 'audit'}`,
        message: `The report for ${row.audit_code || 'an audit'} (${row.client_name}) is approved and in your review sample. It cannot be published until you review it. Open Report Quality Review.`,
      }
    );
  });
}

/** A CRM or Admin asked to cancel or delete an audit. */
export function tellCcoActionRequested(
  db: Source,
  notifications: Notifier | undefined,
  requestId: string,
  from: Sender,
) {
  return tell(db, notifications, from, async (manager) => {
    const [row] = await manager.query(
      `SELECT r.action, r.reason, a.audit_code, a.client_id, a.branch_id, c.client_name, cco.id AS cco_id
         FROM audit_action_requests r JOIN audits a ON a.id = r.audit_id
         JOIN clients c ON c.id = a.client_id ${CCO_JOIN}
        WHERE r.id = $1 AND ${actualAuditSql('a')}`,
      [requestId],
    );
    const verb = row?.action === 'DELETE' ? 'delete' : 'cancel';
    return (
      row && {
        to: row.cco_id,
        clientId: row.client_id,
        branchId: row.branch_id,
        subject: `Request to ${verb} audit ${row.audit_code || ''}`.trim(),
        message: `Approval is needed to ${verb} audit ${row.audit_code || ''} (${row.client_name}). The audit is unchanged until you decide. Open Audit Action Approvals.\n\nReason: ${row.reason}`,
      }
    );
  });
}

/** The person who asked is told the CCO's decision. */
export function tellRequesterActionDecided(
  db: Source,
  notifications: Notifier | undefined,
  requestId: string,
  from: Sender,
) {
  return tell(db, notifications, from, async (manager) => {
    // An approved deletion has removed the audit, so read the saved snapshot.
    const [row] = await manager.query(
      `SELECT action, status, review_note, requested_by, client_id, audit_snapshot
         FROM audit_action_requests WHERE id = $1`,
      [requestId],
    );
    const audit = row?.audit_snapshot || {};
    if (
      !row ||
      isTestAudit({
        notes: audit.notes,
        branchId: audit.branch_id,
        auditCode: audit.audit_code,
      })
    )
      return null;
    const what = row.action === 'DELETE' ? 'Deletion' : 'Cancellation';
    const decided = row.status === 'APPROVED' ? 'approved' : 'rejected';
    return {
      to: row.requested_by,
      clientId: row.client_id,
      branchId: audit.branch_id,
      subject: `${what} ${decided} for audit ${audit.audit_code || ''}`.trim(),
      message: `The CCO ${decided} your request.${decided === 'rejected' ? ' The audit is unchanged.' : ''}\n\nNote: ${row.review_note}`,
    };
  });
}
