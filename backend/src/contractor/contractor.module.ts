import { InvoiceVerificationController } from './invoice-verification.controller';
import { InvoiceVerificationService } from './invoice-verification.service';
import { ContractorDailyPunchesController } from './contractor-daily-punches.controller';
import { ContractorDailyPunchesService } from './contractor-daily-punches.service';
import { PayrollPrecheckModule } from '../payroll/precheck/payroll-precheck.module';
import { PayrollDocumentReconciliationModule } from '../payroll-reconciliation/payroll-document-reconciliation.module';
import { BiometricModule } from '../biometric/biometric.module';
import { ContractorPayrollWorkflowService } from './contractor-payroll-workflow.service';
import { ContractorPayrollWorkflowController } from './contractor-payroll-workflow.controller';
import { Module } from '@nestjs/common';
import { StateSlabModule } from '../payroll/state-slab.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  ContractorController,
  AdminContractorsController,
  CrmContractorsController,
} from './contractor.controller';
import { ClientContractorsController } from './client-contractors.controller';
import { CrmContractorRegistrationController } from './crm-contractor-registration.controller';
import { CrmContractorRegistrationService } from './crm-contractor-registration.service';
import {
  CrmContractorRequiredDocumentsController,
  ClientContractorRequiredDocumentsController,
} from './contractor-required-documents.controller';
import { ContractorRequiredDocumentsService } from './contractor-required-documents.service';
import { BranchesModule } from '../branches/branches.module';
import { ContractorService } from './contractor.service';
import { ContractorDocumentsController } from './contractor-documents.controller';
import { ContractorDocumentsService } from './contractor-documents.service';
import { BranchContractorEntity } from '../branches/entities/branch-contractor.entity';
import { BranchEntity } from '../branches/entities/branch.entity';
import { BranchComplianceEntity } from '../checklists/entities/branch-compliance.entity';
import { ComplianceMasterEntity } from '../compliances/entities/compliance-master.entity';
import { ClientEntity } from '../clients/entities/client.entity';
import { UserEntity } from '../users/entities/user.entity';
import { RoleEntity } from '../users/entities/role.entity';
import { ContractorDocumentEntity } from './entities/contractor-document.entity';
import { ContractorRequiredDocumentEntity } from './entities/contractor-required-document.entity';
import { ContractorDashboardService } from './contractor-dashboard.service';
import { UsersModule } from '../users/users.module';
import { AssignmentsModule } from '../assignments/assignments.module';
import { AuditEntity } from '../audits/entities/audit.entity';
import { AuditObservationEntity } from '../audits/entities/audit-observation.entity';
import { AuditsModule } from '../audits/audits.module';
import { AuthModule } from '../auth/auth.module';
import { AiModule } from '../ai/ai.module';
import { ContractorListController } from './contractor-list.controller';
import { ListQueriesModule } from '../list-queries/list-queries.module';
import { ComplianceModule } from '../compliance/compliance.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ContractorEmployeeEntity } from './contractor-employees/entities/contractor-employee.entity';
import {
  ContractorEmployeesController,
  ClientContractorEmployeesController,
} from './contractor-employees/contractor-employees.controller';
import { ContractorEmployeesService } from './contractor-employees/contractor-employees.service';
import { MinimumWageEntity } from './contractor-employees/entities/minimum-wage.entity';
import { MinimumWageService } from './contractor-employees/minimum-wage.service';
import { MinimumWageController } from './contractor-employees/minimum-wage.controller';
import { MinimumWageApplicationsController } from './contractor-employees/minimum-wage-applications.controller';
import { MinimumWageApplicationsService } from './contractor-employees/minimum-wage-applications.service';
import { ClraAssignmentsController } from './clra-assignments.controller';
import { ClraContractorPortalController } from './clra-contractor-portal.controller';
import { ClraAssignmentsService } from './clra-assignments.service';
import { ClraAccessService } from './clra-access.service';
import { ClraPeEstablishment } from './entities/clra-pe-establishment.entity';
import { ClraContractor } from './entities/clra-contractor.entity';
import { ClraContractorAssignment } from './entities/clra-contractor-assignment.entity';
import { ClraContractorWorker } from './entities/clra-contractor-worker.entity';
import { ClraWorkerDeployment } from './entities/clra-worker-deployment.entity';
import { ClraWagePeriod } from './entities/clra-wage-period.entity';
import { ClraAttendance } from './entities/clra-attendance.entity';
import { ClraWage } from './entities/clra-wage.entity';
import { ClraRegisterRun } from './entities/clra-register-run.entity';
import { ContractorQuotationWageEntity } from './entities/contractor-quotation-wage.entity';
import { ContractorMcdComputationEntity } from './entities/contractor-mcd-computation.entity';
import {
  ContractorAttendanceController,
  ClientContractorComputationController,
  ContractorComputationController,
  CrmContractorComputationController,
} from './contractor-computation.controller';
import { ContractorComputationService } from './contractor-computation.service';
import { AccessModule } from '../access/access.module';
import { ServiceEntitlementsModule } from '../service-entitlements/service-entitlements.module';
import { PayrollClientSetupEntity } from '../payroll/entities/payroll-client-setup.entity';

@Module({
  imports: [
    PayrollPrecheckModule,
    PayrollDocumentReconciliationModule,
    BiometricModule,
    // Same PT/LWF resolution employee payroll uses — see StateSlabModule.
    StateSlabModule,
    TypeOrmModule.forFeature([
      BranchContractorEntity,
      BranchEntity,
      BranchComplianceEntity,
      ComplianceMasterEntity,
      ClientEntity,
      UserEntity,
      RoleEntity,
      ContractorDocumentEntity,
      ContractorRequiredDocumentEntity,
      ContractorEmployeeEntity,
      MinimumWageEntity,
      AuditEntity,
      AuditObservationEntity,
      ClraPeEstablishment,
      ClraContractor,
      ClraContractorAssignment,
      ClraContractorWorker,
      ClraWorkerDeployment,
      ClraWagePeriod,
      ClraAttendance,
      ClraWage,
      ClraRegisterRun,
      ContractorQuotationWageEntity,
      ContractorMcdComputationEntity,
      PayrollClientSetupEntity,
    ]),
    AuthModule, // ✅ required (ClientContractorsController uses BranchAccessService)
    UsersModule,
    AssignmentsModule,
    AuditsModule,
    BranchesModule, // ✅ required (ClientContractorsController uses BranchesService)
    AiModule,
    ListQueriesModule,
    ComplianceModule,
    NotificationsModule,
    AccessModule,
    ServiceEntitlementsModule,
  ],
  controllers: [
    ContractorDailyPunchesController,
    ContractorAttendanceController,
    InvoiceVerificationController,
    ContractorPayrollWorkflowController,
    ContractorController,
    AdminContractorsController,
    CrmContractorsController,
    CrmContractorRegistrationController,
    ClientContractorsController,
    ContractorDocumentsController,
    CrmContractorRequiredDocumentsController,
    ClientContractorRequiredDocumentsController,
    ContractorListController,
    ContractorEmployeesController,
    ClientContractorEmployeesController,
    MinimumWageController,
    MinimumWageApplicationsController,
    ClraAssignmentsController,
    ClraContractorPortalController,
    ContractorComputationController,
    CrmContractorComputationController,
    ClientContractorComputationController,
  ],
  providers: [
    ContractorDailyPunchesService,
    InvoiceVerificationService,
    ContractorPayrollWorkflowService,
    ContractorService,
    ContractorDocumentsService,
    CrmContractorRegistrationService,
    ContractorDashboardService,
    ContractorRequiredDocumentsService,
    ContractorEmployeesService,
    MinimumWageService,
    MinimumWageApplicationsService,
    ClraAssignmentsService,
    ClraAccessService,
    ContractorComputationService,
  ],
  exports: [
    ContractorDocumentsService,
    ContractorRequiredDocumentsService,
    // Ask StatCo's confirmed attendance review calls the same service the page does.
    ContractorComputationService,
  ],
})
export class ContractorModule {}
