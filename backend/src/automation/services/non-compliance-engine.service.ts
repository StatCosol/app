import { operationalDate } from '../../common/operational-date';
import { AutomationScope, scopedRows } from '../automation-scope';
import {
  actualAuditSql,
  actualAuditNcDocumentSql,
  isTestAudit,
  isTestContractorDocument,
} from '../../common/actual-records';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import {
  AuditNonComplianceEntity,
  NcStatus,
} from '../../audits/entities/audit-non-compliance.entity';
import { AuditEntity } from '../../audits/entities/audit.entity';
import { TaskEngineService } from './task-engine.service';
import { AutomationNotificationService } from './automation-notification.service';

/** Statuses where the corrected document is back and the auditor acts next. */
const CORRECTION_WITH_AUDITOR: string[] = [
  'REUPLOADED',
  'REVERIFICATION_PENDING',
];

@Injectable()
export class NonComplianceEngineService {
  private readonly logger = new Logger(NonComplianceEngineService.name);

  constructor(
    @InjectRepository(AuditNonComplianceEntity)
    private readonly ncRepo: Repository<AuditNonComplianceEntity>,
    @InjectRepository(AuditEntity)
    private readonly auditRepo: Repository<AuditEntity>,
    private readonly taskEngine: TaskEngineService,
    private readonly notificationsService: AutomationNotificationService,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Create a system task when an NC is raised.
   * Call this AFTER the NC record has already been created by AuditsService.
   */
  async createTaskForNc(ncId: string, manager?: EntityManager): Promise<void> {
    const nc = await (
      manager?.getRepository(AuditNonComplianceEntity) ?? this.ncRepo
    ).findOne({ where: { id: ncId } });
    if (!nc) return;

    const audit = await (
      manager?.getRepository(AuditEntity) ?? this.auditRepo
    ).findOne({ where: { id: nc.auditId } });
    if (!audit) return;

    // Synthetic corrections stay in the audit's Test view, not operational work.
    if (isTestAudit(audit) || isTestContractorDocument(null, nc.documentName))
      return;

    // Returned again inside its correction window: that window still applies.
    const dueDate =
      nc.vendorWindowUntil && nc.vendorWindowUntil >= operationalDate()
        ? new Date(nc.vendorWindowUntil)
        : new Date(Date.now() + 3 * 24 * 60 * 60 * 1000); // 3 days

    await this.taskEngine.createAuditNcTask(
      {
        auditId: nc.auditId,
        ncId: nc.id,
        assignedRole:
          nc.requestedToRole === 'CONTRACTOR'
            ? ('CONTRACTOR' as const)
            : ('BRANCH' as const),
        assignedUserId: nc.requestedToUserId,
        clientId: audit.clientId,
        branchId: audit.branchId || null,
        contractorId:
          nc.requestedToRole === 'CONTRACTOR' ? nc.requestedToUserId : null,
        dueDate,
        description:
          nc.remark || `Non-complied document: ${nc.documentName || 'Unknown'}`,
      },
      manager,
    );
    // Outside a caller's transaction only: a rolled-back raise must not have
    // texted anyone. Transactional re-raises are covered by the weekly reminder.
    if (!manager)
      await this.notificationsService.sendNcCorrectionRequest({
        ncId: nc.id,
        userId: nc.requestedToUserId,
        role: nc.requestedToRole || 'BRANCH',
        clientId: audit.clientId,
        branchId: audit.branchId,
        documentName: nc.documentName,
        auditCode: audit.auditCode || audit.id.slice(0, 8),
      });
  }

  /** Close every open task (vendor or auditor) attached to this NC. */
  async closeTasksForNc(ncId: string, manager?: EntityManager): Promise<void> {
    await this.taskEngine.closeTasksByReference(
      'AUDIT_NON_COMPLIANCE',
      ncId,
      manager,
    );
  }

  /**
   * A corrected document was uploaded: the vendor's task is done and the
   * audit's assigned auditor now has to verify it (their My Work queue).
   */
  async createVerificationTaskForNc(
    ncId: string,
    manager?: EntityManager,
  ): Promise<void> {
    const nc = await (
      manager?.getRepository(AuditNonComplianceEntity) ?? this.ncRepo
    ).findOne({ where: { id: ncId } });
    if (!nc) return;
    const audit = await (
      manager?.getRepository(AuditEntity) ?? this.auditRepo
    ).findOne({ where: { id: nc.auditId } });
    if (!audit) return;
    if (isTestAudit(audit) || isTestContractorDocument(null, nc.documentName))
      return;

    await this.closeTasksForNc(nc.id, manager);
    if (!audit.assignedAuditorId) return;
    await this.taskEngine.createTask(
      {
        module: 'AUDIT',
        title: 'Verify corrected audit document',
        description: `Review the corrected ${nc.documentName || 'document'} and accept or return it.`,
        referenceId: nc.id,
        referenceType: 'AUDIT_NON_COMPLIANCE',
        priority: 'HIGH',
        assignedRole: 'AUDITOR',
        assignedUserId: audit.assignedAuditorId,
        clientId: audit.clientId,
        branchId: audit.branchId || null,
        contractorId: null,
        dueDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
      },
      manager,
    );
  }

  /** Mark an NC as reuploaded (contractor/branch uploaded corrected doc). */
  async markReuploaded(ncId: string): Promise<AuditNonComplianceEntity> {
    const nc = await this.ncRepo.findOne({ where: { id: ncId } });
    if (!nc) throw new NotFoundException('Non-compliance not found');
    nc.status = 'REUPLOADED' as NcStatus;
    return this.ncRepo.save(nc);
  }

  /** Mark as reverification pending (auditor is reviewing). */
  async markReverificationPending(
    ncId: string,
  ): Promise<AuditNonComplianceEntity> {
    const nc = await this.ncRepo.findOne({ where: { id: ncId } });
    if (!nc) throw new NotFoundException('Non-compliance not found');
    nc.status = 'REVERIFICATION_PENDING' as NcStatus;
    return this.ncRepo.save(nc);
  }

  /** Close an NC + its system task. Also try closing the parent schedule. */
  async closeNc(
    ncId: string,
    manager?: EntityManager,
  ): Promise<AuditNonComplianceEntity> {
    const repo =
      manager?.getRepository(AuditNonComplianceEntity) ?? this.ncRepo;
    const nc = await repo.findOne({ where: { id: ncId } });
    if (!nc) throw new NotFoundException('Non-compliance not found');
    nc.status = 'CLOSED' as NcStatus;
    nc.closedAt = nc.closedAt ?? new Date();
    const saved = await repo.save(nc);

    // Close associated system task
    await this.taskEngine.closeTasksByReference(
      'AUDIT_NON_COMPLIANCE',
      ncId,
      manager,
    );

    // Try to close the audit schedule if all NCs are resolved
    await this.tryCloseAuditSchedule(nc.auditId, manager);

    return saved;
  }

  /**
   * After an NC is closed, check if ALL NCs for this audit are closed.
   * If so, mark the audit_schedules row as COMPLETED.
   */
  private async tryCloseAuditSchedule(
    auditId: string,
    manager?: EntityManager,
  ): Promise<void> {
    try {
      // Check for any open NCs remaining
      const openCount = await (
        manager?.getRepository(AuditNonComplianceEntity) ?? this.ncRepo
      ).count({
        where: [
          { auditId, closedAt: IsNull(), status: 'NC_RAISED' as NcStatus },
          {
            auditId,
            closedAt: IsNull(),
            status: 'AWAITING_REUPLOAD' as NcStatus,
          },
          { auditId, closedAt: IsNull(), status: 'REUPLOADED' as NcStatus },
          {
            auditId,
            closedAt: IsNull(),
            status: 'REVERIFICATION_PENDING' as NcStatus,
          },
        ],
      });

      if (openCount > 0) return;

      // All NCs closed — find + close linked schedule
      const schedRows = await (manager ?? this.dataSource).query(
        `SELECT id FROM audit_schedules
         WHERE id = (SELECT schedule_id FROM audits WHERE id = $1 AND schedule_id IS NOT NULL
           AND status IN ('COMPLETED', 'CLOSED'))
           AND status NOT IN ('COMPLETED', 'CANCELLED')
         LIMIT 1`,
        [auditId],
      );
      if (!schedRows.length) return;

      await (manager ?? this.dataSource).query(
        `UPDATE audit_schedules SET status = 'COMPLETED', updated_at = NOW()
         WHERE id = $1 AND status NOT IN ('COMPLETED', 'CANCELLED')`,
        [schedRows[0].id],
      );

      this.logger.log(
        `Auto-closed audit schedule ${schedRows[0].id} — all NCs resolved for audit ${auditId}`,
      );
    } catch (err) {
      this.logger.warn(`tryCloseAuditSchedule failed for audit ${auditId}`);
      throw err;
    }
  }

  /** Get all open NCs (for daily reminders). */
  async getOpenNcForDailyReminder(
    scope: AutomationScope = {},
  ): Promise<AuditNonComplianceEntity[]> {
    const ids = await scopedRows(
      this.dataSource,
      `SELECT nc.id, a.client_id, a.branch_id FROM audit_non_compliances nc
      JOIN audits a ON a.id=nc.audit_id WHERE nc.closed_at IS NULL
      AND a.status NOT IN ('COMPLETED','CLOSED','CANCELLED')
      AND NOT EXISTS (SELECT 1 FROM client_branches b WHERE b.id=a.branch_id
        AND (b.isactive=false OR b.deletedat IS NOT NULL))
      AND ${actualAuditSql('a')}
      AND ${actualAuditNcDocumentSql('nc')}
      AND nc.status IN ('NC_RAISED','AWAITING_REUPLOAD','REUPLOADED','REVERIFICATION_PENDING')`,
      [],
      scope,
    );
    if (!ids.length) return [];
    return this.ncRepo.find({
      where: { id: In(ids.map((x) => x.id)) },
      order: { raisedAt: 'ASC' },
    });
  }

  /**
   * Daily reminder for open audit corrections, to whoever has to act next.
   *
   * - A corrected document has come back: the auditor is told it is waiting
   *   for re-verification.
   * - Still waiting for the correction: the branch or contractor asked to
   *   upload it already has a task for it and gets the phone nudge. The
   *   auditor is not told "please upload", which was never theirs to do; the
   *   07:30 overdue notice tells them when the deadline has passed.
   * - Nobody is named to upload it: the auditor is told that, since the
   *   correction cannot move otherwise.
   */
  async sendDailyReminders(scope: AutomationScope = {}): Promise<{
    failures: number;
    totalOpenNc: number;
    remindersSent: number;
    waitingOnAuditee: number;
  }> {
    const rows = await this.getOpenNcForDailyReminder(scope);
    let sent = 0,
      waitingOnAuditee = 0,
      failures = 0;

    for (const nc of rows) {
      try {
        const audit = await this.auditRepo.findOne({
          where: { id: nc.auditId },
        });
        if (!audit) continue;

        const auditCode = audit.auditCode || audit.id.slice(0, 8);
        const details =
          `Audit: ${auditCode}\n` +
          `Document: ${nc.documentName || 'N/A'}\n` +
          `Remark: ${nc.remark || 'N/A'}\n` +
          `Raised: ${nc.raisedAt ? new Date(nc.raisedAt).toDateString() : 'N/A'}`;
        const toAuditor = async (subject: string, lead: string) => {
          if (
            await this.notificationsService.sendNcReminder({
              ncId: nc.id,
              userId: audit.assignedAuditorId ?? audit.createdByUserId,
              clientId: audit.clientId,
              branchId: audit.branchId,
              subject,
              message: `${lead}\n\n${details}`,
              documentName: nc.documentName,
              auditCode,
            })
          )
            sent++;
        };

        if (CORRECTION_WITH_AUDITOR.includes(nc.status)) {
          await toAuditor(
            `Corrected document to verify — ${auditCode}`,
            'A corrected document has been uploaded for this audit correction. Please verify it and accept or return it.',
          );
        } else if (nc.requestedToUserId) {
          // Their task already lists it; this is the weekly phone nudge.
          waitingOnAuditee++;
          await this.notificationsService.sendNcCorrectionRequest({
            ncId: nc.id,
            userId: nc.requestedToUserId,
            role: nc.requestedToRole || 'BRANCH',
            clientId: audit.clientId,
            branchId: audit.branchId,
            documentName: nc.documentName,
            auditCode,
          });
        } else {
          await toAuditor(
            `Audit correction with nobody to upload it — ${auditCode}`,
            'This correction is waiting for a corrected document, but no branch or contractor user is named to upload it, so nobody is being reminded.',
          );
        }
      } catch (err) {
        failures++;
        this.logger.error(
          `NC reminder failed for ${nc.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.logger.log(
      `NC reminders: ${sent} to auditors, ${waitingOnAuditee} waiting on the auditee, of ${rows.length} open`,
    );
    return {
      totalOpenNc: rows.length,
      remindersSent: sent,
      waitingOnAuditee,
      failures,
    };
  }
}
