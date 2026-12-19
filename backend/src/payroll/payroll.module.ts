import { RegisterEvidenceService } from './register-library/register-evidence.service';
import { RegisterBuilderService } from './register-library/register-builder.service';
import { RegisterLibraryController } from './register-library/register-library.controller';
import { RegisterLibraryService } from './register-library/register-library.service';
import { PayrollConfigurationScopeGuard } from './payroll-configuration-scope.guard';
import { PayrollReconciliationController } from './reconciliation/payroll-reconciliation.controller';
import { PayrollReconciliationService } from './reconciliation/payroll-reconciliation.service';
import { ServiceEntitlementsModule } from '../service-entitlements/service-entitlements.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PayrollClientAssignmentEntity } from './entities/payroll-client-assignment.entity';
import { PayrollInputEntity } from './entities/payroll-input.entity';
import { PayrollInputFileEntity } from './entities/payroll-input-file.entity';
import { RegistersRecordEntity } from './entities/registers-record.entity';
import { PayrollRunEntity } from './entities/payroll-run.entity';
import { PayrollRunEmployeeEntity } from './entities/payroll-run-employee.entity';
import { PayrollRunItemEntity } from './entities/payroll-run-item.entity';
import { PayrollPayslipArchiveEntity } from './entities/payroll-payslip-archive.entity';
import { PayrollComponentMasterEntity } from './entities/payroll-component-master.entity';
import { PayrollClientComponentOverrideEntity } from './entities/payroll-client-component-override.entity';
import { PayrollClientPayslipLayoutEntity } from './entities/payroll-client-payslip-layout.entity';
import { PayrollInputStatusHistoryEntity } from './entities/payroll-input-status-history.entity';
import { PayrollTemplate } from './entities/payroll-template.entity';
import { PayrollTemplateComponent } from './entities/payroll-template-component.entity';
import { PayrollClientTemplate } from './entities/payroll-client-template.entity';
import { PayrollClientSettings } from './entities/payroll-client-settings.entity';
// New entities
import { PayrollClientSetupEntity } from './entities/payroll-client-setup.entity';
import { PayrollComponentEntity } from './entities/payroll-component.entity';
import { PayrollComponentRuleEntity } from './entities/payroll-component-rule.entity';
import { PayrollComponentSlabEntity } from './entities/payroll-component-slab.entity';
import { PayrollRunComponentValueEntity } from './entities/payroll-run-component-value.entity';
import { RegisterTemplateEntity } from './entities/register-template.entity';
import { PayrollStatutorySlabEntity } from './entities/payroll-statutory-slab.entity';
import { PayrollQueryEntity } from './entities/payroll-query.entity';
import { PayrollQueryMessageEntity } from './entities/payroll-query-message.entity';
import { PayrollFnfEntity } from './entities/payroll-fnf.entity';
import { PayrollFnfEventEntity } from './entities/payroll-fnf-event.entity';
import { PayrollFnfDocumentEntity } from './entities/payroll-fnf-document.entity';
// Engine entities
import { PayRuleSetEntity } from './entities/pay-rule-set.entity';
import { PayRuleParameterEntity } from './entities/pay-rule-parameter.entity';
import { PaySalaryStructureEntity } from './entities/pay-salary-structure.entity';
import { PaySalaryStructureItemEntity } from './entities/pay-salary-structure-item.entity';
import { PayFormulaTemplateEntity } from './entities/pay-formula-template.entity';
import { PaySalaryStructureVersionEntity } from './entities/pay-salary-structure-version.entity';
import { PayCalcTraceEntity } from './entities/pay-calc-trace.entity';

import { ClientEntity } from '../clients/entities/client.entity';
import { EmployeeEntity } from '../employees/entities/employee.entity';
import { BranchEntity } from '../branches/entities/branch.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditsModule } from '../audits/audits.module';
import { AttendanceModule } from '../attendance/attendance.module';

import { PayrollService } from './payroll.service';
import { PayrollClientScopeService } from './payroll-client-scope.service';
import { PayrollFnfService } from './payroll-fnf.service';
import { PayrollRegistersService } from './payroll-registers.service';
import { PayrollInputService } from './payroll-input.service';
import { PayrollRunsService } from './payroll-runs.service';
import { PayrollPayslipsService } from './payroll-payslips.service';
import { ClientPayrollDocumentsService } from './client-payroll-documents.service';
import { PayrollQueryService } from './payroll-query.service';
import { PayrollSetupService } from './payroll-setup.service';
import { PayrollProcessingService } from './payroll-processing.service';
import { StatutoryCalculatorService } from './services/statutory-calculator.service';
import { StateSlabModule } from './state-slab.module';
import { StateStatutoryService } from './services/state-statutory.service';
import { PfEcrGenerator } from './generators/pf-ecr.generator';
import { EsiGenerator } from './generators/esi.generator';
import { RegisterGenerator } from './generators/register.generator';
// Engine services
import { RoundingService } from './engine/rounding.service';
import { StructureResolverService } from './engine/structure-resolver.service';
import { RulesetResolverService } from './engine/ruleset-resolver.service';
import { WageBaseService } from './engine/wage-base.service';
import { PayrollEngineService } from './engine/payroll-engine.service';

import {
  ClientPayrollInputsController,
  ClientPayrollMonitoringController,
  PayrollController,
  ClientRegistersRecordsController,
  ClientPayrollSettingsController,
  ClientComponentsEffectiveController,
  ClientPayslipLayoutController,
  ClientPayrollTemplateController,
  AuditorRegistersController,
} from './payroll.controller';
import { PayrollConfigController } from './payroll.config.controller';
import { PayrollAssignmentsAdminController } from './payroll-assignments.admin.controller';
import {
  PayrollSetupController,
  ClientPayrollSetupController,
} from './payroll-setup.controller';
import { PayrollProcessingController } from './payroll-processing.controller';
import { PaydekListController } from './paydek-list.controller';
import { PayrollReportsController } from './payroll-reports.controller';
import { PayrollReportsService } from './payroll-reports.service';
import { ListQueriesModule } from '../list-queries/list-queries.module';
// Engine controller
import { PayrollEngineController } from './engine/payroll-engine.controller';
// TDS
import { TdsCalculatorService } from './services/tds-calculator.service';
import { TdsController } from './tds.controller';
// Payslip generation
import { PayslipGeneratorService } from './services/payslip-generator.service';
import { PayslipController } from './payslip.controller';
// Approval workflow
import { PayrollApprovalService } from './payroll-approval.service';
import { PayrollRunWriteLockInterceptor } from './payroll-run-write-lock.interceptor';
import { PayrollApprovalController } from './payroll-approval.controller';
// Config audit trail
import { PayrollConfigAuditEntity } from './entities/payroll-config-audit.entity';
import { PayrollClientConfigService } from './payroll-client-config.service';
import { PayrollConfigAuditService } from './payroll-config-audit.service';
// Gratuity
import { GratuityCalculatorService } from './services/gratuity-calculator.service';
import { GratuityController } from './gratuity.controller';
import { ClientPayrollToggleGuard } from '../auth/policies/client-payroll-toggle.guard';
// Client-structures engine
import { PayrollClientStructureEntity } from './entities/payroll-client-structure.entity';
import { PayrollStructureComponentEntity } from './entities/payroll-structure-component.entity';
import { PayrollComponentConditionEntity } from './entities/payroll-component-condition.entity';
import { PayrollStatutoryConfigEntity } from './entities/payroll-statutory-config.entity';
import { LeaveLedgerEntity } from '../ess/entities/leave-ledger.entity';
import { LeaveBalanceEntity } from '../ess/entities/leave-balance.entity';
import { LeaveApplicationEntity } from '../ess/entities/leave-application.entity';
import { LeavePolicyEntity } from '../ess/entities/leave-policy.entity';
import { AttendanceEntity } from '../attendance/entities/attendance.entity';
import { ClientStructuresService } from './client-structures.service';
import { ClientPayrollCalculationService } from './client-payroll-calculation.service';
import { ClientStructuresController } from './client-structures.controller';
import { CtcSummaryService } from './ctc-summary.service';
import {
  ClientCtcSummaryController,
  BranchCtcController,
} from './ctc-summary.controller';
import { AccessModule } from '../access/access.module';
import { PayrollPrecheckModule } from './precheck/payroll-precheck.module';

@Module({
  imports: [
    AccessModule,
    PayrollPrecheckModule,
    ServiceEntitlementsModule,
    StateSlabModule,
    TypeOrmModule.forFeature([
      PayrollClientAssignmentEntity,
      PayrollInputEntity,
      PayrollInputFileEntity,
      RegistersRecordEntity,
      PayrollRunEntity,
      PayrollRunEmployeeEntity,
      PayrollRunItemEntity,
      PayrollPayslipArchiveEntity,
      PayrollComponentMasterEntity,
      PayrollClientComponentOverrideEntity,
      PayrollClientPayslipLayoutEntity,
      ClientEntity,
      PayrollInputStatusHistoryEntity,
      PayrollTemplate,
      PayrollTemplateComponent,
      PayrollClientTemplate,
      PayrollClientSettings,
      // New entities
      PayrollClientSetupEntity,
      PayrollComponentEntity,
      PayrollComponentRuleEntity,
      PayrollComponentSlabEntity,
      PayrollRunComponentValueEntity,
      RegisterTemplateEntity,
      PayrollStatutorySlabEntity,
      PayrollQueryEntity,
      PayrollQueryMessageEntity,
      PayrollFnfEntity,
      PayrollFnfEventEntity,
      PayrollFnfDocumentEntity,
      EmployeeEntity,
      BranchEntity,
      PayRuleSetEntity,
      PayRuleParameterEntity,
      PaySalaryStructureEntity,
      PaySalaryStructureItemEntity,
      PayFormulaTemplateEntity,
      PaySalaryStructureVersionEntity,
      PayCalcTraceEntity,
      PayrollConfigAuditEntity,
      // Client-structures engine entities
      PayrollClientStructureEntity,
      PayrollStructureComponentEntity,
      PayrollComponentConditionEntity,
      PayrollStatutoryConfigEntity,
      LeaveLedgerEntity,
      LeaveBalanceEntity,
      LeaveApplicationEntity,
      LeavePolicyEntity,
      AttendanceEntity,
    ]),
    NotificationsModule,
    AuditsModule,
    ListQueriesModule,
    AttendanceModule,
  ],
  controllers: [
    RegisterLibraryController,
    PayrollReconciliationController,
    PayrollAssignmentsAdminController,
    ClientPayrollInputsController,
    ClientPayrollMonitoringController,
    PayrollController,
    ClientRegistersRecordsController,
    ClientPayrollSettingsController,
    ClientComponentsEffectiveController,
    ClientPayslipLayoutController,
    ClientPayrollTemplateController,
    PayrollConfigController,
    // New controllers
    PayrollSetupController,
    ClientPayrollSetupController,
    PayrollProcessingController,
    AuditorRegistersController,
    PaydekListController,
    PayrollReportsController,
    // Engine controller
    PayrollEngineController,
    // TDS
    TdsController,
    // Payslip
    PayslipController,
    // Approval
    PayrollApprovalController,
    // Gratuity
    GratuityController,
    // Client-structures engine
    ClientStructuresController,
    // CTC Summary
    ClientCtcSummaryController,
    BranchCtcController,
  ],
  providers: [
    RegisterEvidenceService,
    RegisterBuilderService,
    RegisterLibraryService,
    PayrollConfigurationScopeGuard,
    PayrollReconciliationService,
    PayrollService,
    PayrollClientScopeService,
    PayrollClientConfigService,
    PayrollQueryService,
    PayrollFnfService,
    PayrollRegistersService,
    PayrollInputService,
    PayrollRunsService,
    PayrollPayslipsService,
    ClientPayrollDocumentsService,
    ClientPayrollToggleGuard,
    PayrollSetupService,
    PayrollProcessingService,
    StatutoryCalculatorService,
    StateStatutoryService,
    PfEcrGenerator,
    EsiGenerator,
    RegisterGenerator,
    PayrollReportsService,
    // Engine services
    RoundingService,
    StructureResolverService,
    RulesetResolverService,
    WageBaseService,
    PayrollEngineService,
    TdsCalculatorService,
    PayslipGeneratorService,
    PayrollApprovalService,
    PayrollRunWriteLockInterceptor,
    PayrollConfigAuditService,
    GratuityCalculatorService,
    // Client-structures engine
    ClientStructuresService,
    ClientPayrollCalculationService,
    CtcSummaryService,
  ],
  exports: [
    PayrollApprovalService,
    ClientPayrollDocumentsService,
    PayrollService,
    PayrollSetupService,
    PayrollProcessingService,
    PayrollEngineService,
    TdsCalculatorService,
  ],
})
export class PayrollModule {}
