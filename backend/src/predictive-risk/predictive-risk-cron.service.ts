import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PredictiveRiskService } from './predictive-risk.service';

/** Daily "at risk next month" predictions, after the 06:30 IST risk snapshot. */
@Injectable()
export class PredictiveRiskCronService {
  private readonly logger = new Logger(PredictiveRiskCronService.name);
  private running = false;

  constructor(private readonly service: PredictiveRiskService) {}

  @Cron('0 15 7 * * *', { timeZone: 'Asia/Kolkata' })
  async daily(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const r = await this.service.runDaily();
      this.logger.log(
        `Predictive risk ${r.asOf} → ${r.targetMonth}: ${r.stored} predictions stored`,
      );
    } catch (err) {
      this.logger.error(
        `Predictive risk job failed: ${(err as Error).message}`,
      );
    } finally {
      this.running = false;
    }
  }
}
