import { actualContractorDocumentSql } from '../common/actual-records';
import { operationalDate } from '../common/operational-date';
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, LessThan, Raw, Repository } from 'typeorm';
import { ComplianceTask, TaskStatus } from './entities/compliance-task.entity';
import { ComplianceMcdItem } from './entities/compliance-mcd-item.entity';
import { DocumentReuploadRequest } from './entities/document-reupload-request.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { EmailService } from '../email/email.service';
import { UserEntity } from '../users/entities/user.entity';
import { CronLoggerService } from '../common/services/cron-logger.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';

/** Start of today in India, on the database clock. */
const IST_DAY_START = `(date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')`;
const NOT_NOTIFIED_TODAY = `(t.last_notified_at IS NULL OR t.last_notified_at < ${IST_DAY_START})`;

/** A removed branch has nobody left to act, so it gets no reminders. */
const branchLive = (column: string) =>
  `(${column} IS NULL OR EXISTS (SELECT 1 FROM client_branches lb WHERE lb.id = ${column} AND lb.isactive = true AND lb.deletedat IS NULL))`;

type ReminderTask = {
  id: number;
  clientId: string | null;
  branchId: string | null;
  assignedByUserId: string | null;
  assignedToUserId: string | null;
  dueDate: string;
};

@Injectable()
export class ComplianceCronService {
  private readonly logger = new Logger(ComplianceCronService.name);

  constructor(
    @InjectRepository(ComplianceTask)
    private readonly _tasks: Repository<ComplianceTask>,
    @InjectRepository(ComplianceMcdItem)
    private readonly _mcdItems: Repository<ComplianceMcdItem>,
    @InjectRepository(DocumentReuploadRequest)
    private readonly reuploadReqRepo: Repository<DocumentReuploadRequest>,
    @InjectRepository(UserEntity)
    private readonly users: Repository<UserEntity>,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly dataSource: DataSource,
    private readonly cronLogger: CronLoggerService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  private toDateOnly(d: Date): string {
    return operationalDate(d);
  }

  private async findAdminUserId(): Promise<string | null> {
    const admin = await this.users
      .createQueryBuilder('u')
      .innerJoin('roles', 'r', 'r.id = u.role_id')
      .where('r.code = :code', { code: 'ADMIN' })
      .andWhere('u.isActive = true')
      .andWhere('u.deletedAt IS NULL')
      .orderBy('u.createdAt', 'ASC')
      .getOne();
    return admin?.id ?? null;
  }

  /**
   * Sends one reminder per task and IST day. Each task is marked and notified in
   * one transaction: a failed send leaves it unmarked for a rerun, and a second
   * instance waits on the row and then finds it already marked.
   */
  private async remindOnce(
    dueDate: string,
    statuses: TaskStatus[],
    notNotified: string,
    send: (task: ReminderTask, manager: EntityManager) => Promise<void>,
  ): Promise<number> {
    const where = `t.due_date = $1::date AND t.status::text = ANY($2::text[])
            AND ${notNotified}
            AND ${branchLive('t.branch_id')}
            AND t.client_id NOT IN (SELECT id FROM clients WHERE COALESCE(is_deleted,false)=true)`;
    const candidates: Array<{ id: number }> = await this.dataSource.query(
      `SELECT t.id FROM compliance_tasks t WHERE ${where} ORDER BY t.id`,
      [dueDate, statuses],
    );
    let sent = 0;
    for (const { id } of candidates) {
      try {
        await this.dataSource.transaction(async (manager) => {
          const [task]: ReminderTask[] = await manager.query(
            // Plain rows: a bare UPDATE ... RETURNING comes back as [rows, count].
            `WITH claimed AS (
              UPDATE compliance_tasks t SET last_notified_at = now()
              WHERE t.id = $3 AND ${where}
              RETURNING t.id, t.client_id AS "clientId", t.branch_id AS "branchId",
                t.assigned_by_user_id AS "assignedByUserId",
                t.assigned_to_user_id AS "assignedToUserId",
                to_char(t.due_date,'YYYY-MM-DD') AS "dueDate")
            SELECT * FROM claimed`,
            [dueDate, statuses, id],
          );
          if (!task) return;
          await send(task, manager);
          sent++;
        });
      } catch (e: any) {
        this.logger.warn(
          `Reminder for task #${id} was not sent; the next run retries it: ${e.message}`,
        );
      }
    }
    return sent;
  }

  /** Same-day protection for the monthly notices, as the audit correction job has. */
  private async alreadySentToday(
    branchId: string,
    action: 'REMINDER_SENT' | 'NOTIFICATION_SENT',
  ): Promise<boolean> {
    const recent = await this.dataSource.query(
      `SELECT id FROM audit_logs
        WHERE entity_type = 'MCD' AND entity_id = $1 AND action = $2
          AND created_at >= ${IST_DAY_START}
        LIMIT 1`,
      [branchId, action],
    );
    return recent.length > 0;
  }

  private async recordSent(
    branchId: string,
    action: 'REMINDER_SENT' | 'NOTIFICATION_SENT',
    period: string,
  ): Promise<void> {
    await this.auditLogs.log({
      entityType: 'MCD',
      entityId: branchId,
      action,
      performedBy: null,
      performedRole: 'SYSTEM',
      meta: { period },
    });
  }

  @Cron('0 30 1 * * *', { timeZone: 'Asia/Kolkata' })
  async markOverdueAndNotify() {
    const logId = await this.cronLogger.start(
      'compliance:markOverdueAndNotify',
    );
    try {
      const today = this.toDateOnly(new Date());

      // One atomic transition: concurrent workers cannot claim the same tasks,
      // and an approval committed meanwhile is never overwritten.
      const due: Array<
        ComplianceTask & { clientName: string; branchName: string | null }
      > = await this.dataSource.query(
        `WITH claimed AS (
          UPDATE compliance_tasks SET status='OVERDUE',updated_at=now()
          WHERE due_date < $1::date AND status IN ('PENDING','IN_PROGRESS','REJECTED')
          AND client_id NOT IN (SELECT id FROM clients WHERE COALESCE(is_deleted,false)=true)
          AND ${branchLive('compliance_tasks.branch_id')}
          RETURNING *
        ) SELECT t.id,t.client_id AS "clientId",t.branch_id AS "branchId",
          t.assigned_by_user_id AS "assignedByUserId",t.assigned_to_user_id AS "assignedToUserId",
          t.title,to_char(t.due_date,'YYYY-MM-DD') AS "dueDate",t.period_label AS "periodLabel",
          c.client_name AS "clientName",b.branchname AS "branchName"
          FROM claimed t JOIN clients c ON c.id=t.client_id LEFT JOIN client_branches b ON b.id=t.branch_id`,
        [today],
      );
      if (!due.length) {
        await this.cronLogger.succeed(logId, 0);
        return;
      }

      for (const t of due) {
        const taskId = t.id;
        const clientId = t.clientId;
        const branchId = t.branchId;

        // Notify CRM via notification ticket
        if (t.assignedByUserId) {
          try {
            await this.notifications.notifyUser(t.assignedByUserId, {
              queryType: 'COMPLIANCE',
              subject: `Task Overdue #${taskId}`,
              message: `Compliance task #${taskId} is overdue as of ${today}. Please follow up with the contractor.`,
              clientId: clientId ? String(clientId) : undefined,
              branchId: branchId ? String(branchId) : undefined,
            });
          } catch (e: any) {
            this.logger.warn(
              `Failed to create overdue notification for CRM on task #${taskId}: ${e.message}`,
            );
          }
        }

        // Notify contractor via notification ticket
        if (t.assignedToUserId) {
          try {
            await this.notifications.notifyUser(t.assignedToUserId, {
              queryType: 'COMPLIANCE',
              subject: `Task Overdue #${taskId}`,
              message: `Compliance task #${taskId} is overdue. Please upload evidence and submit immediately.`,
              clientId: clientId ? String(clientId) : undefined,
              branchId: branchId ? String(branchId) : undefined,
            });
          } catch (e: any) {
            this.logger.warn(
              `Failed to create overdue notification for contractor on task #${taskId}: ${e.message}`,
            );
          }
        }

        const escape = (value: string | null | undefined) =>
          String(value || '—')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        const summaryItem = `<p><strong>${escape(t.title)}</strong> (task #${taskId})</p>
          <p>Client: ${escape(t.clientName)}<br>Branch: ${escape(t.branchName)}<br>
          Period: ${escape(t.periodLabel)}<br>Due date: ${escape(t.dueDate)}</p>
          <p>Overdue as of ${today}. Review the task and arrange submission of the required evidence.</p>`;
        // Both roles add to the same daily summary; repeated recipients deduplicate.
        if (t.assignedByUserId) {
          const crm = await this.users.findOne({
            where: { id: t.assignedByUserId },
          });
          if (crm?.email) {
            await this.email.sendAuditMail(
              crm.email,
              `Task Overdue #${taskId}`,
              'Compliance Task Overdue',
              summaryItem,
            );
          }
        }
        if (t.assignedToUserId) {
          const contractor = await this.users.findOne({
            where: { id: t.assignedToUserId },
          });
          if (contractor?.email) {
            await this.email.sendAuditMail(
              contractor.email,
              `Task Overdue #${taskId}`,
              'Compliance Task Overdue',
              summaryItem,
            );
          }
        }
      }

      this.logger.log(`Marked overdue + notified for ${due.length} tasks`);
      await this.cronLogger.succeed(logId, due.length);
    } catch (err: any) {
      await this.cronLogger.fail(logId, err);
      this.logger.error(
        `markOverdueAndNotify failed: ${(err as Error).message}`,
      );
    }
  }

  @Cron('0 0 1 * * *', { timeZone: 'Asia/Kolkata' })
  async sendSlaReminders() {
    const today = new Date();
    const todayStr = this.toDateOnly(today);

    const threeDaysAhead = new Date(today.getTime());
    threeDaysAhead.setUTCDate(threeDaysAhead.getUTCDate() + 3);
    const threeDaysAheadStr = this.toDateOnly(threeDaysAhead);

    const threeDaysAgo = new Date(today.getTime());
    threeDaysAgo.setUTCDate(threeDaysAgo.getUTCDate() - 3);
    const threeDaysAgoStr = this.toDateOnly(threeDaysAgo);

    // 1) Three days before due date -> notify contractor, once per task
    const dueSoon = await this.remindOnce(
      threeDaysAheadStr,
      ['PENDING', 'IN_PROGRESS'],
      't.last_notified_at IS NULL AND t.assigned_to_user_id IS NOT NULL',
      async (t, manager) => {
        await this.notifications.notifyUser(
          t.assignedToUserId!,
          {
            queryType: 'COMPLIANCE',
            subject: `Task Due Soon #${t.id}`,
            message: `Compliance task #${t.id} is due on ${threeDaysAheadStr}. Please upload evidence and submit before the deadline.`,
            clientId: t.clientId ? String(t.clientId) : undefined,
            branchId: t.branchId ? String(t.branchId) : undefined,
          },
          { manager },
        );
      },
    );

    // 2) On due date -> notify contractor + CRM
    const dueToday = await this.remindOnce(
      todayStr,
      ['PENDING', 'IN_PROGRESS'],
      NOT_NOTIFIED_TODAY,
      async (t, manager) => {
        const notice = (to: string, lead: string) =>
          this.notifications.notifyUser(
            to,
            {
              queryType: 'COMPLIANCE',
              subject: `Task Due Today #${t.id}`,
              message: `Compliance task #${t.id} is due today (${todayStr}). ${lead}`,
              clientId: t.clientId ? String(t.clientId) : undefined,
              branchId: t.branchId ? String(t.branchId) : undefined,
            },
            { manager },
          );
        if (t.assignedToUserId)
          await notice(t.assignedToUserId, 'Please submit before end of day.');
        if (t.assignedByUserId)
          await notice(
            t.assignedByUserId,
            'Please follow up with the contractor.',
          );
      },
    );

    // 3) Three days overdue -> escalate to ADMIN
    const adminId = await this.findAdminUserId();
    await this.remindOnce(
      threeDaysAgoStr,
      ['OVERDUE'],
      NOT_NOTIFIED_TODAY,
      async (t, manager) => {
        if (!adminId) return;
        await this.notifications.notifyUser(
          adminId,
          {
            queryType: 'COMPLIANCE',
            subject: `Escalation: Task Overdue 3+ Days #${t.id}`,
            message: `Compliance task #${t.id} has been overdue for 3+ days (due ${t.dueDate}). Requires immediate admin attention.`,
            clientId: t.clientId ? String(t.clientId) : undefined,
            branchId: t.branchId ? String(t.branchId) : undefined,
          },
          { manager },
        );
      },
    );

    this.logger.log(
      `SLA reminders processed: ${dueSoon} due-soon, ${dueToday} due-today tasks`,
    );
  }

  /* ═══════ Reupload Reminders (daily 09:30) ═══════ */

  @Cron('0 30 9 * * *', { timeZone: 'Asia/Kolkata' })
  async sendReuploadReminders() {
    const now = new Date();
    const adminId = await this.findAdminUserId();

    // OPEN requests older than 2 days → remind target + CRM
    const openCutoff = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    const openOld = await this.reuploadReqRepo.find({
      where: {
        status: 'OPEN',
        updatedAt: LessThan(openCutoff),
        unitId: Raw(branchLive),
      },
      take: 200,
      order: { updatedAt: 'ASC' },
    });

    for (const r of openOld) {
      // Notify CRM
      try {
        await this.notifications.createTicket(
          adminId || r.requestedByUserId,
          'CRM',
          {
            queryType: 'COMPLIANCE',
            subject: `Reminder: Reupload Pending — Doc #${r.documentId}`,
            message: `Pending reupload (${r.targetRole}) for ${r.documentType || 'document'} since ${r.updatedAt?.toISOString().slice(0, 10)}.`,
            clientId: r.clientId ? String(r.clientId) : undefined,
          },
        );
      } catch (e: any) {
        this.logger.warn(
          `Reupload reminder (CRM) failed for ${r.id}: ${e.message}`,
        );
      }

      // Notify target user (contractor gets direct notification)
      if (r.targetRole === 'CONTRACTOR' && r.contractorUserId) {
        try {
          await this.notifications.notifyUser(r.contractorUserId, {
            queryType: 'COMPLIANCE',
            subject: `Reminder: Reupload Pending — Doc #${r.documentId}`,
            message: `You have a pending reupload for ${r.documentType || 'document'}. Please upload and submit before the deadline.`,
            clientId: r.clientId ? String(r.clientId) : undefined,
          });
        } catch (e: any) {
          this.logger.warn(
            `Reupload reminder (CONTRACTOR) failed for ${r.id}: ${(e as Error)?.message}`,
          );
        }
      }
    }

    // SUBMITTED requests older than 1 day → remind auditor + CRM
    const submittedCutoff = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
    const submittedOld = await this.reuploadReqRepo.find({
      where: {
        status: 'SUBMITTED',
        updatedAt: LessThan(submittedCutoff),
        unitId: Raw(branchLive),
      },
      take: 200,
      order: { updatedAt: 'ASC' },
    });

    for (const r of submittedOld) {
      // Notify CRM
      try {
        await this.notifications.createTicket(
          adminId || r.requestedByUserId,
          'CRM',
          {
            queryType: 'COMPLIANCE',
            subject: `Reminder: Verification Pending — Doc #${r.documentId}`,
            message: `Reupload submitted for ${r.documentType || 'document'} (${r.targetRole}). Please ensure auditor verifies.`,
            clientId: r.clientId ? String(r.clientId) : undefined,
          },
        );
      } catch (e: any) {
        this.logger.warn(
          `Reupload verification reminder (CRM) failed for ${r.id}: ${e.message}`,
        );
      }

      // Notify auditor who requested it
      if (r.requestedByUserId) {
        try {
          await this.notifications.notifyUser(r.requestedByUserId, {
            queryType: 'COMPLIANCE',
            subject: `Reminder: Verification Pending — Doc #${r.documentId}`,
            message: `Reupload submitted for ${r.documentType || 'document'} — please verify.`,
            clientId: r.clientId ? String(r.clientId) : undefined,
          });
        } catch {
          /* non-blocking */
        }
      }
    }

    this.logger.log(
      `Reupload reminders sent: OPEN=${openOld.length}, SUBMITTED=${submittedOld.length}`,
    );
  }

  /* ═══════ MCD Reminders (daily 10:00) ═══════ */

  @Cron('0 0 10 * * *', { timeZone: 'Asia/Kolkata' })
  async sendMcdReminders() {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1;
    const dayOfMonth = now.getUTCDate();
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const daysLeft = daysInMonth - dayOfMonth;

    // Only send reminders when <= 5 days left in the month
    if (daysLeft > 5) return;

    try {
      // Find branches with PENDING MCD items for this month
      const pendingBranches: Array<{
        branchId: string;
        branchName: string;
        clientId: string;
        pendingCount: number;
        crmUserId: string | null;
      }> = await this.dataSource.query(
        `SELECT
           ct.branch_id   AS "branchId",
           b.branchname   AS "branchName",
           ct.client_id   AS "clientId",
           COUNT(mci.id)  AS "pendingCount",
           cac.assigned_to_user_id AS "crmUserId"
         FROM compliance_tasks ct
         JOIN compliance_mcd_items mci ON mci.task_id = ct.id
         JOIN client_branches b ON b.id = ct.branch_id
           AND b.isactive = true AND b.deletedat IS NULL
         LEFT JOIN client_assignments_current cac
           ON cac.client_id = ct.client_id
           AND cac.assignment_type = 'CRM'
         WHERE ct.period_year = $1
           AND ct.period_month = $2
           AND ct.status NOT IN ('APPROVED', 'NOT_APPLICABLE')
           AND mci.status IN ('PENDING', 'RETURNED')
         GROUP BY ct.branch_id, b.branchname, ct.client_id, cac.assigned_to_user_id`,
        [year, month],
      );

      for (const row of pendingBranches) {
        if (!row.crmUserId) continue;

        try {
          if (await this.alreadySentToday(row.branchId, 'REMINDER_SENT'))
            continue;
          await this.notifications.notifyUser(row.crmUserId, {
            queryType: 'COMPLIANCE',
            subject: `MCD Reminder: ${row.branchName}`,
            message: `Branch "${row.branchName}" has ${row.pendingCount} pending MCD items for ${year}-${String(month).padStart(2, '0')}. ${daysLeft} days left in the month.`,
            clientId: String(row.clientId),
            branchId: String(row.branchId),
          });
          await this.recordSent(
            row.branchId,
            'REMINDER_SENT',
            `${year}-${String(month).padStart(2, '0')}`,
          );
        } catch (e: any) {
          this.logger.warn(
            `MCD reminder failed for branch ${row.branchId}: ${e.message}`,
          );
        }
      }

      this.logger.log(
        `MCD reminders sent for ${pendingBranches.length} branches`,
      );
    } catch (e: any) {
      this.logger.error(`MCD reminders cron error: ${e.message}`);
    }
  }

  /* ═══════ MCD Escalation (1st of month at 08:00) ═══════ */

  @Cron('0 0 8 1 * *', { timeZone: 'Asia/Kolkata' })
  async escalateOverdueMcd() {
    const now = new Date();
    // Escalate previous month's incomplete MCD
    let prevMonth = now.getUTCMonth(); // 0-based, so this is previous month (1-based)
    let prevYear = now.getUTCFullYear();
    if (prevMonth === 0) {
      prevMonth = 12;
      prevYear -= 1;
    }

    try {
      const adminId = await this.findAdminUserId();
      if (!adminId) return;

      const incompleteBranches: Array<{
        branchId: string;
        branchName: string;
        clientId: string;
        pendingCount: number;
        crmUserId: string | null;
      }> = await this.dataSource.query(
        `SELECT
           ct.branch_id   AS "branchId",
           b.branchname   AS "branchName",
           ct.client_id   AS "clientId",
           COUNT(mci.id)  AS "pendingCount",
           cac.assigned_to_user_id AS "crmUserId"
         FROM compliance_tasks ct
         JOIN compliance_mcd_items mci ON mci.task_id = ct.id
         JOIN client_branches b ON b.id = ct.branch_id
           AND b.isactive = true AND b.deletedat IS NULL
         LEFT JOIN client_assignments_current cac
           ON cac.client_id = ct.client_id
           AND cac.assignment_type = 'CRM'
         WHERE ct.period_year = $1
           AND ct.period_month = $2
           AND ct.status NOT IN ('APPROVED', 'NOT_APPLICABLE')
           AND mci.status IN ('PENDING', 'RETURNED', 'REJECTED')
         GROUP BY ct.branch_id, b.branchname, ct.client_id, cac.assigned_to_user_id`,
        [prevYear, prevMonth],
      );

      for (const row of incompleteBranches) {
        const period = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
        // Each recipient commits with its own checkpoint. A retry can deliver
        // a missed notice without repeating one that was already delivered.
        for (const recipient of new Set([adminId, row.crmUserId])) {
          if (!recipient) continue;
          const admin = recipient === adminId;
          try {
            await this.dataSource.transaction(async (manager) => {
              await manager.query(
                'SELECT pg_advisory_xact_lock(hashtext($1))',
                [`mcd-escalation:${row.branchId}:${recipient}`],
              );
              // Older branch-only checkpoints were written after the admin notice.
              const prior = await manager.query(
                `SELECT id FROM audit_logs
                   WHERE entity_type = 'MCD' AND entity_id = $1 AND action = 'NOTIFICATION_SENT'
                     AND created_at >= ${IST_DAY_START}
                     AND (snapshot->'meta'->>'recipientId' = $2
                       OR ($3::boolean AND snapshot->'meta'->>'recipientId' IS NULL))
                   LIMIT 1`,
                [row.branchId, recipient, admin],
              );
              if (prior.length) return;
              await this.notifications.notifyUser(
                recipient,
                {
                  queryType: 'COMPLIANCE',
                  subject: admin
                    ? `MCD Escalation: ${row.branchName} (${period})`
                    : `MCD Overdue Escalation: ${row.branchName}`,
                  message: `Branch "${row.branchName}" has ${row.pendingCount} incomplete MCD items from ${period}. ${admin ? 'Requires admin intervention.' : 'Please follow up with the branch.'}`,
                  clientId: String(row.clientId),
                  branchId: String(row.branchId),
                },
                { manager },
              );
              await this.auditLogs.log(
                {
                  entityType: 'MCD',
                  entityId: row.branchId,
                  action: 'NOTIFICATION_SENT',
                  performedBy: null,
                  performedRole: 'SYSTEM',
                  meta: { period, recipientId: recipient },
                },
                manager,
              );
            });
          } catch (e: any) {
            this.logger.warn(
              `MCD escalation failed for branch ${row.branchId} (${admin ? 'admin' : 'CRM'}): ${e.message}`,
            );
          }
        }
      }

      this.logger.log(
        `MCD escalation: ${incompleteBranches.length} branches escalated`,
      );
    } catch (e: any) {
      this.logger.error(`MCD escalation cron error: ${e.message}`);
    }
  }

  /**
   * Daily at 2:00 AM: Notify contractors about non-compliant audit documents.
   * Sends notification + email for each contractor that has REJECTED documents
   * on any active (non-completed, non-cancelled) audit.
   */
  @Cron('0 0 2 * * *', { timeZone: 'Asia/Kolkata' })
  async notifyNonCompliantAuditDocuments() {
    const logId = await this.cronLogger.start(
      'audit:notifyNonCompliantDocuments',
    );
    try {
      // Find all contractors with non-complied (REJECTED) documents tied to active audits
      const rows: Array<{
        contractorUserId: string;
        contractorName: string;
        contractorEmail: string;
        auditCode: string;
        auditId: string;
        nonCompliedCount: number;
        clientName: string;
        auditorEmail: string | null;
      }> = await this.dataSource.query(
        `SELECT
           cd.contractor_user_id AS "contractorUserId",
           u.name AS "contractorName",
           u.email AS "contractorEmail",
           a.audit_code AS "auditCode",
           a.id AS "auditId",
           COUNT(*)::int AS "nonCompliedCount",
           c.client_name AS "clientName",
           au.email AS "auditorEmail"
         FROM contractor_documents cd
         JOIN audits a ON a.id = cd.audit_id
         JOIN users u ON u.id = cd.contractor_user_id
         LEFT JOIN clients c ON c.id = a.client_id
         LEFT JOIN users au ON au.id = a.assigned_auditor_id AND au.deleted_at IS NULL
         WHERE ${actualContractorDocumentSql('cd')} AND cd.status = 'REJECTED'
           AND a.status IN ('PLANNED', 'IN_PROGRESS')
           AND ${branchLive('a.branch_id')}
         GROUP BY cd.contractor_user_id, u.name, u.email, a.audit_code, a.id, c.client_name, au.email`,
      );

      if (!rows.length) {
        await this.cronLogger.succeed(logId, 0);
        return;
      }

      let notified = 0;
      for (const row of rows) {
        // Create in-app notification
        try {
          await this.notifications.notifyUser(row.contractorUserId, {
            queryType: 'COMPLIANCE',
            subject: `Non-Compliant Documents: Audit ${row.auditCode}`,
            message: `You have ${row.nonCompliedCount} non-compliant document(s) for audit ${row.auditCode} (${row.clientName}). Please upload corrected documents to resolve the findings.`,
          });
        } catch (e: any) {
          this.logger.warn(
            `Failed to notify contractor ${row.contractorUserId} for audit ${row.auditId}: ${e.message}`,
          );
        }

        // Send email
        if (row.contractorEmail) {
          try {
            const cc =
              row.auditorEmail &&
              row.auditorEmail.toLowerCase() !==
                row.contractorEmail.toLowerCase()
                ? [row.auditorEmail]
                : undefined;
            await this.email.sendAuditMail(
              row.contractorEmail,
              `Action Required: ${row.nonCompliedCount} Non-Compliant Documents`,
              'Audit Non-Compliance Notice',
              `Dear ${row.contractorName || 'Contractor'},\n\nYou have ${row.nonCompliedCount} non-compliant document(s) for audit ${row.auditCode} (${row.clientName}). Please log in to the portal and upload corrected documents as soon as possible.\n\nThis is a daily reminder until all non-compliant items are resolved.`,
              cc ? { cc } : undefined,
            );
          } catch (e: any) {
            this.logger.warn(
              `Failed to email ${row.contractorEmail} for audit ${row.auditId}: ${e.message}`,
            );
          }
        }
        notified++;
      }

      this.logger.log(
        `Non-compliant audit doc notifications: ${notified} contractor-audit pairs notified`,
      );
      await this.cronLogger.succeed(logId, notified);
    } catch (err: any) {
      await this.cronLogger.fail(logId, err);
      this.logger.error(
        `notifyNonCompliantAuditDocuments failed: ${(err as Error).message}`,
      );
    }
  }
}
