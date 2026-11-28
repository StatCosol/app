import { operationalDate } from '../common/operational-date';
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { RiskService } from './risk.service';

/**
 * Daily cron (1 AM) to snapshot branch risk scores.
 * Stores one row per branch per day in branch_risk_snapshots.
 */
@Injectable()
export class RiskSnapshotCronService {
  private readonly logger = new Logger(RiskSnapshotCronService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly riskService: RiskService,
  ) {}

  // 06:30 IST (the 01:00 UTC it always ran at).
  @Cron('0 30 6 * * *', { timeZone: 'Asia/Kolkata' })
  async snapshotDaily(): Promise<void> {
    this.logger.log('Starting daily risk snapshot...');

    const snapshotDate = operationalDate();
    const month = snapshotDate.slice(0, 7);

    const tableCheck: Array<{ regclass: string | null }> = await this.ds.query(
      `SELECT to_regclass('public.branch_risk_snapshots') AS regclass`,
    );
    if (!tableCheck[0]?.regclass) {
      this.logger.warn(
        'branch_risk_snapshots table missing; skipping daily risk snapshot. Apply migration 20260226_branch_risk_snapshots.sql.',
      );
      return;
    }

    const branches: { id: string; clientid: string }[] = await this.ds.query(
      `SELECT b.id, b.clientid FROM client_branches b
         JOIN clients c ON c.id = b.clientid
        WHERE b.isdeleted = false AND b.status = 'ACTIVE'
          AND c.is_deleted = false`,
    );

    let count = 0;
    for (const b of branches) {
      try {
        const score = await this.riskService.calculateBranchRisk(b.id, month);

        await this.ds.query(
          `INSERT INTO branch_risk_snapshots (client_id, branch_id, snapshot_date, risk_score)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (branch_id, snapshot_date)
           DO UPDATE SET risk_score = EXCLUDED.risk_score`,
          [b.clientid, b.id, snapshotDate, score],
        );
        count++;
      } catch (err: unknown) {
        this.logger.warn(
          `Snapshot failed for branch ${b.id}: ${(err as Error).message}`,
        );
      }
    }

    this.logger.log(
      `Daily risk snapshot complete: ${count}/${branches.length} branches.`,
    );
  }
}
