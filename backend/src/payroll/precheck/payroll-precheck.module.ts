import { Module } from '@nestjs/common';
import { AccessModule } from '../../access/access.module';
import { AiModule } from '../../ai/ai.module';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { PayrollPrecheckController } from './payroll-precheck.controller';
import { PayrollPrecheckService } from './payroll-precheck.service';

/**
 * Standalone so both PayrollModule (employee runs) and ContractorModule
 * (contractor payroll versions) can gate release on it without importing
 * each other.
 */
@Module({
  imports: [AccessModule, AiModule, AuditLogsModule],
  controllers: [PayrollPrecheckController],
  providers: [PayrollPrecheckService],
  exports: [PayrollPrecheckService],
})
export class PayrollPrecheckModule {}
