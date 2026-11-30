import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLockService } from '../common/services/cron-lock.service';
import { previousClosedPeriod } from './monthly-report.facts';
import { MonthlyReportsService } from './monthly-reports.service';

/**
 * 07:00 IST on the 2nd: create DRAFT reports for the month that just closed.
 * Drafts are never sent from here — a CRM/CCO approves and sends explicitly.
 */
@Injectable()
export class MonthlyReportsCron {
  private readonly log = new Logger(MonthlyReportsCron.name);
  constructor(
    private readonly reports: MonthlyReportsService,
    private readonly locks: CronLockService,
  ) {}

  @Cron('0 0 7 2 * *', { timeZone: 'Asia/Kolkata' })
  async generateDrafts() {
    const period = previousClosedPeriod();
    try {
      const r = await this.locks.runExclusive('monthly-reports:drafts', () =>
        this.reports.generateAllDrafts(period),
      );
      if (r)
        this.log.log(
          `[monthly-reports] ${period} drafts created=${r.created} failed=${r.failed}`,
        );
    } catch (e) {
      this.log.error(
        `[monthly-reports] draft generation failed: ${(e as Error).message}`,
      );
    }
  }
}
