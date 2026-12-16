import { AuditsModule } from '../audits/audits.module';
import { ServiceEntitlementsModule } from '../service-entitlements/service-entitlements.module';
import { ContractorModule } from '../contractor/contractor.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { Module } from '@nestjs/common';
import { PayrollModule } from '../payroll/payroll.module';
import { AttendanceModule } from '../attendance/attendance.module';
import { HelpdeskModule } from '../helpdesk/helpdesk.module';
import { AccountsBillingModule } from '../accounts-billing/accounts-billing.module';
import { AssistantWorkflowsService } from './assistant-workflows.service';
import { AssistantWorkflowsController } from './assistant-workflows.controller';
import { AccessModule } from '../access/access.module';
import { AiModule } from '../ai/ai.module';
import { AssistantController } from './assistant.controller';
import { AssistantScopeService } from './assistant-scope.service';
import { AssistantToolsService } from './assistant-tools.service';
import { AssistantService } from './assistant.service';

@Module({
  imports: [
    AccessModule,
    AiModule,
    AccountsBillingModule,
    HelpdeskModule,
    PayrollModule,
    AttendanceModule,
    AuditsModule,
    ServiceEntitlementsModule,
    ContractorModule,
    NotificationsModule,
  ],
  controllers: [AssistantController, AssistantWorkflowsController],
  providers: [
    AssistantService,
    AssistantScopeService,
    AssistantToolsService,
    AssistantWorkflowsService,
  ],
})
export class AssistantModule {}
