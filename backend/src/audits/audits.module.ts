import { AuditActionDashboardController } from './audit-action-dashboard.controller';
import { AuditActionDashboardService } from './audit-action-dashboard.service';
import { AuditProgrammeService } from './audit-programme.service';
import { AuditProgrammeController } from './audit-programme.controller';
import { ClientAuditAssignmentService } from './client-audit-assignment.service';
import { ClientAuditAssignmentController } from './client-audit-assignment.controller';
import {
  StatutoryAuditEntryController,
  AuditeeStatutoryAuditEntryController,
} from './statutory-audit-entry.controller';
import { StatutoryAuditEntryService } from './statutory-audit-entry.service';
import { StatutoryEntryPointQueriesService } from './statutory-entry-point-queries.service';
import { StatutoryEntryCrossCheckService } from './statutory-entry-cross-check.service';
import { StatutoryEntryCrossCheckController } from './statutory-entry-cross-check.controller';
import {
  AuditorStatutoryEntryQueriesController,
  CrmStatutoryEntryPointsController,
} from './statutory-entry-point-queries.controller';
import { AuditFieldworkController } from './audit-fieldwork.controller';
import { AuditActionApprovalController } from './audit-action-approval.controller';
import { AuditReportQaController } from './audit-report-qa.controller';
import { AuditFieldworkService } from './audit-fieldwork.service';
import { PayrollDocumentReconciliationModule } from '../payroll-reconciliation/payroll-document-reconciliation.module';
import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditEntity } from './entities/audit.entity';
import { AuditObservationCategoryEntity } from './entities/audit-observation-category.entity';
import { AuditObservationEntity } from './entities/audit-observation.entity';
import { AuditChecklistItemEntity } from './entities/audit-checklist-item.entity';
import { AuditDocumentReviewEntity } from './entities/audit-document-review.entity';
import { AuditNonComplianceEntity } from './entities/audit-non-compliance.entity';
import { AuditResubmissionEntity } from './entities/audit-resubmission.entity';
import { AuditsService } from './audits.service';
import { AuditNcService } from './audit-nc.service';
import { AuditFollowUpsService } from './audit-follow-ups.service';
import { AuditFollowUpsController } from './audit-follow-ups.controller';
import { AuditFollowUpsJob } from './jobs/audit-follow-ups.job';
import { AuditNcUploadCleanupInterceptor } from './audit-nc-upload-cleanup.interceptor';
import { AuditChecklistService } from './audit-checklist.service';
import { AuditAuditorDashboardService } from './audit-auditor-dashboard.service';
import { AuditReportService } from './audit-report.service';
import { AuditListingService } from './audit-listing.service';
import { AuditDocumentReviewService } from './audit-document-review.service';
import { AuditNcEscalationJob } from './jobs/audit-nc-escalation.job';
import {
  AuditorAuditsController,
  AuditorAuditsLegacyController,
  CrmAuditsController,
  ClientAuditsController,
  AuditKpiController,
  ContractorAuditsController,
  ContractorAuditNcController,
  BranchAuditNcController,
} from './audits.controller';
import { AuditorObservationsController } from './auditor-observations.controller';
import { AuditorObservationsService } from './auditor-observations.service';
import { ClientsModule } from '../clients/clients.module';
import { UsersModule } from '../users/users.module';
import { AssignmentsModule } from '../assignments/assignments.module';
import { AuthModule } from '../auth/auth.module';
import { AiModule } from '../ai/ai.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AutomationModule } from '../automation/automation.module';
import { EmailModule } from '../email/email.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AccessModule } from '../access/access.module';
import { AuditEntryController } from './audit-entry.controller';
import { AuditEntryService } from './audit-entry.service';
import { AuditCopilotSuggestionEntity } from './copilot/audit-copilot-suggestion.entity';
import { AuditCopilotService } from './copilot/audit-copilot.service';
import {
  AuditCopilotController,
  AuditCopilotStatsController,
} from './copilot/audit-copilot.controller';

@Module({
  imports: [
    PayrollDocumentReconciliationModule,
    TypeOrmModule.forFeature([
      AuditEntity,
      AuditObservationCategoryEntity,
      AuditObservationEntity,
      AuditChecklistItemEntity,
      AuditDocumentReviewEntity,
      AuditNonComplianceEntity,
      AuditResubmissionEntity,
      AuditCopilotSuggestionEntity,
    ]),
    ClientsModule,
    UsersModule,
    AssignmentsModule,
    AuthModule,
    AiModule,
    NotificationsModule,
    EmailModule,
    AuditLogsModule,
    AccessModule,
    forwardRef(() => AutomationModule),
  ],
  controllers: [
    AuditActionDashboardController,
    AuditProgrammeController,
    ClientAuditAssignmentController,
    StatutoryAuditEntryController,
    StatutoryEntryCrossCheckController,
    AuditeeStatutoryAuditEntryController,
    CrmStatutoryEntryPointsController,
    AuditorStatutoryEntryQueriesController,
    AuditActionApprovalController,
    AuditReportQaController,
    AuditFieldworkController,
    AuditFollowUpsController,
    AuditEntryController,
    // Register the static KPI routes before the legacy /audits/:id alias.
    AuditKpiController,
    CrmAuditsController,
    AuditorAuditsController,
    AuditorAuditsLegacyController,
    ClientAuditsController,
    ContractorAuditsController,
    ContractorAuditNcController,
    BranchAuditNcController,
    AuditorObservationsController,
    AuditCopilotController,
    AuditCopilotStatsController,
  ],
  providers: [
    AuditActionDashboardService,
    AuditProgrammeService,
    ClientAuditAssignmentService,
    StatutoryAuditEntryService,
    StatutoryEntryPointQueriesService,
    StatutoryEntryCrossCheckService,
    AuditFieldworkService,
    AuditFollowUpsService,
    AuditFollowUpsJob,
    AuditEntryService,
    AuditsService,
    AuditorObservationsService,
    AuditNcService,
    AuditNcUploadCleanupInterceptor,
    AuditChecklistService,
    AuditAuditorDashboardService,
    AuditReportService,
    AuditListingService,
    AuditDocumentReviewService,
    AuditNcEscalationJob,
    AuditCopilotService,
  ],
  exports: [TypeOrmModule, AuditsService, AuditListingService],
})
export class AuditsModule {}
