import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { AiModule } from '../ai/ai.module';
import { EmailModule } from '../email/email.module';
import {
  ClientMonthlyReportsController,
  MonthlyReportsController,
} from './monthly-reports.controller';
import { MonthlyReportsCron } from './monthly-reports.cron';
import { MonthlyReportsService } from './monthly-reports.service';

@Module({
  imports: [AccessModule, AiModule, EmailModule],
  controllers: [MonthlyReportsController, ClientMonthlyReportsController],
  providers: [MonthlyReportsService, MonthlyReportsCron],
  exports: [MonthlyReportsService],
})
export class MonthlyReportsModule {}
