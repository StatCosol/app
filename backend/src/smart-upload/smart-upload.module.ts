import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AuthModule } from '../auth/auth.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { BranchComplianceModule } from '../branch-compliance/branch-compliance.module';
import { ContractorModule } from '../contractor/contractor.module';
import { SmartUploadController } from './smart-upload.controller';
import { SmartUploadService } from './smart-upload.service';
import { SmartUploadClassifierService } from './smart-upload-classifier.service';
import { SmartUploadStagingService } from './smart-upload-staging.service';

@Module({
  imports: [
    AiModule,
    AuthModule,
    AuditLogsModule,
    BranchComplianceModule,
    ContractorModule,
  ],
  controllers: [SmartUploadController],
  providers: [
    SmartUploadService,
    SmartUploadClassifierService,
    SmartUploadStagingService,
  ],
})
export class SmartUploadModule {}
