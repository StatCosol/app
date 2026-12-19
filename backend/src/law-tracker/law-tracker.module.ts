import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { EmailModule } from '../email/email.module';
import { MinimumWageEntity } from '../contractor/contractor-employees/entities/minimum-wage.entity';
import { MinimumWageService } from '../contractor/contractor-employees/minimum-wage.service';
import { LawTrackerController } from './law-tracker.controller';
import { LawTrackerService } from './law-tracker.service';

/**
 * Law-change tracker (Phase 3 item 9): official sources → AI triage →
 * Admin approval queue. MinimumWageService is stateless over its repository,
 * so it is provided here rather than exported from the contractor module.
 */
@Module({
  imports: [
    AiModule,
    EmailModule,
    TypeOrmModule.forFeature([MinimumWageEntity]),
  ],
  controllers: [LawTrackerController],
  providers: [LawTrackerService, MinimumWageService],
})
export class LawTrackerModule {}
