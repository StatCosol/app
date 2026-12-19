import { operationalDate } from '../common/operational-date';
import { actualRegistrationSql } from '../common/actual-records';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { EscalationEntity } from './entities/escalation.entity';
import { RiskService } from '../risk/risk.service';
import { CronLockService } from '../common/services/cron-lock.service';

/**
 * Daily cron (3 AM) — auto-escalation engine.
 * Triggers escalation if: riskScore >= 75 AND
 * (overdue SLA >= 1 OR expired registrations exist)
 */
@Injectable()
export class EscalationCronService {
  private readonly logger = new Logger(EscalationCronService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly riskService: RiskService,
    @InjectRepository(EscalationEntity)
    private readonly escRepo: Repository<EscalationEntity>,
    @Optional() private readonly cronLock?: CronLockService,
  ) {}

  // 08:30 IST (the 03:00 UTC it always ran at).
  @Cron('0 30 8 * * *', { timeZone: 'Asia/Kolkata' })
  async run(): Promise<void> {
    if (this.cronLock) {
      await this.cronLock.runExclusive('escalation-check-daily', () =>
        this.executeRun(),
      );
      return;
    }
    await this.executeRun();
  }

  private async executeRun(): Promise<void> {
    this.logger.log('Starting auto-escalation check...');

    const month = operationalDate().slice(0, 7);

    const branches: { id: string; clientid: string; branchname: string }[] =
      await this.ds.query(
        `SELECT b.id, b.clientid, b.branchname
           FROM client_branches b
           JOIN clients c ON c.id = b.clientid
          WHERE b.isdeleted = false AND b.status = 'ACTIVE'
            AND c.is_deleted = false`,
      );

    let escalated = 0;

    for (const b of branches) {
      try {
        const risk = await this.riskService.calculateBranchRisk(b.id, month);
        if (risk < 75) continue;

        // Count overdue SLA tasks
        const overdueRows: { cnt: number }[] = await this.ds.query(
          `SELECT COUNT(*)::int AS cnt FROM sla_tasks
           WHERE branch_id = $1 AND deleted_at IS NULL AND status <> 'CLOSED'
           AND due_date < NOW()`,
          [b.id],
        );
        const overdue = overdueRows[0]?.cnt || 0;

        // Count expired registrations
        const expiredRows: { cnt: number }[] = await this.ds.query(
          `SELECT COUNT(*)::int AS cnt FROM branch_registrations
           WHERE ${actualRegistrationSql()} AND branch_id = $1 AND status <> 'DELETED'
           AND expiry_date IS NOT NULL AND expiry_date < NOW()`,
          [b.id],
        );
        const expiredRegs = expiredRows[0]?.cnt || 0;

        const shouldEscalate = overdue > 0 || expiredRegs > 0;
        if (!shouldEscalate) continue;

        // An acknowledged escalation is still being handled until it is closed
        const existing = await this.escRepo.findOne({
          where: {
            clientId: b.clientid,
            branchId: b.id,
            status: In(['OPEN', 'ACK']),
          },
        });
        if (existing) continue;

        const reason = `High Risk (${risk}%) + Overdue SLA(${overdue}) + ExpiredRegs(${expiredRegs})`;

        await this.escRepo.save({
          clientId: b.clientid,
          branchId: b.id,
          reason,
          riskScore: risk,
          slaOverdueCount: overdue,
          status: 'OPEN',
        });

        escalated++;
        this.logger.log(
          `Escalation created for branch ${b.branchname || b.id}: ${reason}`,
        );
      } catch (err: unknown) {
        this.logger.warn(
          `Escalation check failed for branch ${b.id}: ${(err as Error).message}`,
        );
      }
    }

    this.logger.log(
      `Auto-escalation complete: ${escalated} new escalations from ${branches.length} branches.`,
    );
  }
}
