import {
  actualAuditSql,
  actualAuditNcDocumentSql,
} from '../../common/actual-records';
import { operationalDate } from '../../common/operational-date';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditNonComplianceEntity } from '../entities/audit-non-compliance.entity';
import { AuditEntity } from '../entities/audit.entity';
import { NotificationsService } from '../../notifications/notifications.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { NonComplianceEngineService } from '../../automation/services/non-compliance-engine.service';

const branchRemoved = (column: string) =>
  `EXISTS (SELECT 1 FROM client_branches rb WHERE rb.id = ${column} AND (rb.isactive = false OR rb.deletedat IS NOT NULL))`;

/**
 * Phase 5: daily escalator that finds NCs whose vendor closure window has
 * elapsed without acceptance and notifies the auditor + CRM.
 *
 * One log entry + one ticket per NC per day (idempotent via meta probe).
 */
@Injectable()
export class AuditNcEscalationJob {
  private readonly logger = new Logger(AuditNcEscalationJob.name);

  constructor(
    @InjectRepository(AuditNonComplianceEntity)
    private readonly ncRepo: Repository<AuditNonComplianceEntity>,
    @InjectRepository(AuditEntity)
    private readonly auditRepo: Repository<AuditEntity>,
    private readonly notifications: NotificationsService,
    private readonly auditLogs: AuditLogsService,
    private readonly dataSource: DataSource,
    @Optional() private readonly ncEngine?: NonComplianceEngineService,
  ) {}

  // Daily at 07:30 IST
  @Cron('0 30 7 * * *', { timeZone: 'Asia/Kolkata' })
  async handle(): Promise<void> {
    this.logger.log('Audit NC escalation scan starting');
    try {
      await this.addMissingTasks();
      const result = await this.scan();
      this.logger.log(
        `NC escalation: scanned=${result.scanned} escalated=${result.escalated}`,
      );
    } catch (err) {
      this.logger.error(
        `NC escalation failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Findings sent by a statutory checklist used to raise no task, so the person
   * asked to correct them was never told. Adds the missing one, without sending
   * a message; a finding that already has an open task is left alone.
   */
  async addMissingTasks(): Promise<number> {
    const engine = this.ncEngine;
    if (!engine) return 0;
    const eligible = `FROM audit_non_compliances nc
         JOIN audits a ON a.id = nc.audit_id
         JOIN clients c ON c.id = a.client_id
        WHERE nc.entry_item_id IS NOT NULL
          AND ${actualAuditSql('a')}
          AND ${actualAuditNcDocumentSql('nc')}
          AND nc.status IN ('NC_RAISED','AWAITING_REUPLOAD')
          AND nc.published_at IS NOT NULL
          AND a.status NOT IN ('COMPLETED','CLOSED','CANCELLED')
          AND COALESCE(c.is_deleted, false) = false
          AND NOT ${branchRemoved('a.branch_id')}
          AND NOT EXISTS (
            SELECT 1 FROM system_tasks t
             WHERE t.reference_type = 'AUDIT_NON_COMPLIANCE'
               AND t.reference_id = nc.id
               AND t.status NOT IN ('CLOSED','CANCELLED'))`;
    const missing: Array<{ id: string; audit_id: string }> =
      await this.dataSource.query(
        `SELECT nc.id, nc.audit_id ${eligible} ORDER BY nc.raised_at, nc.id LIMIT 500`,
      );
    let added = 0;
    for (const { id, audit_id: auditId } of missing) {
      try {
        const created = await this.dataSource.transaction(async (manager) => {
          // Use the correction workflow's audit-before-finding lock order.
          // Re-read task existence in a fresh statement after any lock wait.
          const [audit] = await manager.query(
            'SELECT id FROM audits WHERE id = $1 FOR UPDATE',
            [auditId],
          );
          if (!audit) return false;
          const [finding] = await manager.query(
            'SELECT id FROM audit_non_compliances WHERE id = $1 AND audit_id = $2 FOR UPDATE',
            [id, auditId],
          );
          if (!finding) return false;
          const [current] = await manager.query(
            `SELECT nc.id ${eligible} AND nc.id = $1 AND nc.audit_id = $2`,
            [id, auditId],
          );
          if (!current) return false;
          await engine.createTaskForNc(id, manager);
          return true;
        });
        if (created) added++;
      } catch (err) {
        this.logger.warn(
          `Missing task for NC ${id} could not be added: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return added;
  }

  async scan(): Promise<{ scanned: number; escalated: number }> {
    const today = operationalDate();
    const overdue: AuditNonComplianceEntity[] = await this.ncRepo
      .createQueryBuilder('nc')
      .where('nc.status IN (:...st)', {
        st: ['NC_RAISED', 'AWAITING_REUPLOAD'],
      })
      .andWhere('nc.vendorWindowUntil IS NOT NULL')
      .andWhere('nc.vendorWindowUntil < :today', { today })
      // Skip NCs whose client or branch was removed, and those of an audit that
      // is over: finishing one needs every correction resolved and it accepts
      // none afterwards, so a leftover row (older data) has nobody to act on it.
      .andWhere(
        `nc.auditId NOT IN (
           SELECT a.id FROM audits a
           JOIN clients c ON c.id = a.client_id
           WHERE COALESCE(c.is_deleted, false) = true
              OR a.status IN ('COMPLETED','CLOSED','CANCELLED')
              OR ${branchRemoved('a.branch_id')}
         )`,
      )
      .getMany();

    let escalated = 0;
    for (const nc of overdue) {
      try {
        // Skip if we already escalated today (probe last log entry)
        const recent = await this.dataSource.query(
          `SELECT id FROM audit_logs
            WHERE entity_type = 'AUDIT_NC'
              AND entity_id = $1
              AND action = 'NC_OVERDUE_ESCALATED'
              AND created_at >= NOW() - INTERVAL '20 hours'
            LIMIT 1`,
          [nc.id],
        );
        if (recent.length) continue;

        const audit = await this.auditRepo.findOne({
          where: { id: nc.auditId },
        });
        if (!audit) continue;
        const auditCode = audit.auditCode || audit.id.slice(0, 8);
        const subject = `Overdue audit NC \u2014 ${auditCode}`;
        const message =
          `Vendor closure window has elapsed without an acceptable correction.\n\n` +
          `Audit: ${auditCode}\n` +
          `Document: ${nc.documentName || 'N/A'}\n` +
          `Finding: ${nc.remark || 'N/A'}\n` +
          `Deadline was: ${nc.vendorWindowUntil}\n` +
          `Status: ${nc.status}`;

        // Remind the audit's auditor directly. Their My Work queue already
        // lists the overdue correction; this is the dated notice of it.
        if (audit.assignedAuditorId) {
          await this.notifications.notifyUser(audit.assignedAuditorId, {
            subject,
            message,
            queryType: 'AUDIT',
            clientId: audit.clientId,
            branchId: audit.branchId || undefined,
          });
        }

        await this.auditLogs.log({
          entityType: 'AUDIT_NC',
          entityId: nc.id,
          action: 'NC_OVERDUE_ESCALATED',
          performedBy: null,
          performedRole: 'SYSTEM',
          meta: {
            auditId: nc.auditId,
            deadline: nc.vendorWindowUntil,
            documentName: nc.documentName,
          },
        });
        escalated++;
      } catch (err) {
        this.logger.warn(
          `Escalation failed for NC ${nc.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return { scanned: overdue.length, escalated };
  }
}
