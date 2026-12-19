import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { AiModule } from '../ai/ai.module';
import { PredictiveRiskController } from './predictive-risk.controller';
import { PredictiveRiskCronService } from './predictive-risk-cron.service';
import { PredictiveRiskService } from './predictive-risk.service';

@Module({
  imports: [AccessModule, AiModule],
  controllers: [PredictiveRiskController],
  providers: [PredictiveRiskService, PredictiveRiskCronService],
  exports: [PredictiveRiskService],
})
export class PredictiveRiskModule {}
