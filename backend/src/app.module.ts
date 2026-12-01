import { CcoModule } from './cco/cco.module';
import { CeoModule } from './ceo/ceo.module';
import { CrmModule } from './crm/crm.module';
import { AuditorModule } from './auditor/auditor.module';
import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { CleanupModule } from './cleanup/cleanup.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';

import { ClientsModule } from './clients/clients.module';
import { BranchesModule } from './branches/branches.module';
import { CompliancesModule } from './compliances/compliances.module';
import { ChecklistsModule } from './checklists/checklists.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { AssignmentsModule } from './assignments/assignments.module';
import { ContractorModule } from './contractor/contractor.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ComplianceModule } from './compliance/compliance.module';
import { ReportsModule } from './reports/reports.module';
import { EmailModule } from './email/email.module';
import { WhatsAppModule } from './whatsapp/whatsapp.module';
import { AuditsModule } from './audits/audits.module';
import { AuditLogsModule } from './audit-logs/audit-logs.module';
import { envValidationSchema } from './config/env.validation';
import { HealthModule } from './health/health.module';
import { LawTrackerModule } from './law-tracker/law-tracker.module';
import { APP_GUARD } from '@nestjs/core';
import { RequestThrottlerGuard } from './common/guards/request-throttler.guard';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { RolesGuard } from './auth/roles.guard';
import { ScopeGuard } from './auth/guards/scope.guard';
import { AdminModule } from './admin/admin.module';

import { LegitxModule } from './legitx/legitx.module';

import { PayrollModule } from './payroll/payroll.module';
import { EmployeesModule } from './employees/employees.module';
import { HelpdeskModule } from './helpdesk/helpdesk.module';
import { FilesModule } from './files/files.module';
import { ReturnsModule } from './returns/returns.module';
import { NominationsModule } from './nominations/nominations.module';
import { ClientDashboardModule } from './client-dashboard/client-dashboard.module';
import { MonthlyCloseModule } from './monthly-close/monthly-close.module';
import { EssModule } from './ess/ess.module';
import { AiModule } from './ai/ai.module';
import { BranchComplianceModule } from './branch-compliance/branch-compliance.module';
import { SmartUploadModule } from './smart-upload/smart-upload.module';
import { ComplianceDocumentsModule } from './compliance-documents/compliance-documents.module';
import { CalendarModule } from './calendar/calendar.module';
import { RiskModule } from './risk/risk.module';
import { PredictiveRiskModule } from './predictive-risk/predictive-risk.module';
import { SlaModule } from './sla/sla.module';
import { EscalationsModule } from './escalations/escalations.module';
import { MonthlyDocumentsModule } from './monthly-documents/monthly-documents.module';
import { CrmDocumentsModule } from './crm-documents/crm-documents.module';
import { OptionsModule } from './options/options.module';
import { SharedModule } from './common/shared.module';
import { SafetyDocumentsModule } from './safety-documents/safety-documents.module';
import { MastersModule } from './masters/masters.module';
import { UnitsModule } from './units/units.module';
import { ApplicabilityModule } from './applicability/applicability.module';
import { AttendanceModule } from './attendance/attendance.module';
import { BiometricModule } from './biometric/biometric.module';
import { NewsModule } from './news/news.module';
import { AutomationModule } from './automation/automation.module';
import { TaskCenterModule } from './task-center/task-center.module';
import { AssistantModule } from './assistant/assistant.module';
import { NoticesModule } from './notices/notices.module';
import { PerformanceAppraisalModule } from './performance-appraisal/performance-appraisal.module';
import { AccountsBillingModule } from './accounts-billing/accounts-billing.module';
import { GlobalSearchModule } from './search/global-search.module';
import { ClientContactsModule } from './client-contacts/client-contacts.module';
import { MonthlyReportsModule } from './monthly-reports/monthly-reports.module';
import { SalesModule } from './sales/sales.module';
import { MobileAttendanceModule } from './mobile-attendance/mobile-attendance.module';
import { FaceDeskModule } from './facedesk/facedesk.module';
import { AccessModule } from './access/access.module';
import { ListQueriesModule } from './list-queries/list-queries.module';
import { ServiceEntitlementsModule } from './service-entitlements/service-entitlements.module';
import { ServiceEntitlementsGuard } from './service-entitlements/service-entitlements.guard';

/** An env override only counts if it parses to a positive number. */
function positiveIntEnv(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envValidationSchema,
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const env = config.get<string>('NODE_ENV');
        const isProd = env === 'production';
        // Avoid pino-pretty transport in CI / non-TTY environments — the
        // pino transport runs in a Worker thread and silently fails to
        // load pino-pretty in some hosted CI runners (no output, no error,
        // process eventually exits with all logs swallowed). Only enable
        // the pretty transport when stdout is an interactive TTY.
        const useTransport = !isProd && process.stdout.isTTY === true;
        return {
          pinoHttp: {
            level: isProd ? 'info' : 'debug',
            transport: useTransport
              ? {
                  target: 'pino-pretty',
                  options: { colorize: true, singleLine: true },
                }
              : undefined,
            autoLogging: { ignore: (req: any) => req.url === '/api/v1/health' },
            redact: ['req.headers.authorization', 'req.headers.cookie'],
          },
        };
      },
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST'),
        port: config.get<number>('DB_PORT'),
        username: config.get<string>('DB_USER'),
        password: config.get<string>('DB_PASS'),
        database: config.get<string>('DB_NAME'),
        schema: 'public',
        autoLoadEntities: true,
        synchronize: false, // Always false — use SQL migrations for schema changes
        ssl:
          config.get<string>('DB_SSL') === 'true'
            ? (() => {
                // If a CA bundle path is provided, enforce strict cert validation.
                // Otherwise fall back to encrypted-but-not-verified for backwards
                // compatibility (e.g. local dev or pre-CA-bundle deployments).
                const caPath = config.get<string>('DB_SSL_CA_PATH');
                if (caPath) {
                  try {
                    const fsMod = require('fs') as typeof import('fs');
                    if (fsMod.existsSync(caPath)) {
                      return {
                        rejectUnauthorized: true,
                        ca: fsMod.readFileSync(caPath, 'utf8'),
                      };
                    }
                  } catch {
                    /* fall through */
                  }
                }
                return { rejectUnauthorized: false };
              })()
            : false,
        extra: {
          // Pool configuration — prevent first-query hangs
          max: config.get<number>('DB_POOL_MAX', 20),
          min: config.get<number>('DB_POOL_MIN', 2),
          idleTimeoutMillis: 30000, // reclaim idle after 30s
          connectionTimeoutMillis: 5000, // fail fast if DB unreachable (5s)
        },
        retryAttempts: 5,
        retryDelay: 2000,
        logging: ['error', 'warn'],
      }),
    }),
    // Per signed-in user (see RequestThrottlerGuard), not per source address.
    // THROTTLE_LIMIT exists so the ceiling can be raised without a code
    // change if a legitimate heavy user starts seeing 429s.
    ThrottlerModule.forRoot([
      {
        ttl: positiveIntEnv(process.env.THROTTLE_TTL_MS, 60000),
        limit: positiveIntEnv(process.env.THROTTLE_LIMIT, 120),
      },
    ]),
    ScheduleModule.forRoot(),
    ClientsModule,
    BranchesModule,
    CompliancesModule,
    ChecklistsModule,
    UsersModule,
    AuthModule,
    AssignmentsModule,
    ContractorModule,
    NotificationsModule,
    ComplianceModule,
    ReportsModule,
    EmailModule,
    WhatsAppModule,
    AuditsModule,
    AuditLogsModule,
    HealthModule,
    CcoModule,
    CeoModule,
    CrmModule,
    AuditorModule,
    AdminModule,
    PayrollModule,
    EmployeesModule,
    HelpdeskModule,
    FilesModule,
    LegitxModule,
    ReturnsModule,
    NominationsModule,
    ClientDashboardModule,
    MonthlyCloseModule,
    EssModule,
    AiModule,
    BranchComplianceModule,
    SmartUploadModule,
    ComplianceDocumentsModule,
    CalendarModule,
    RiskModule,
    PredictiveRiskModule,
    SlaModule,
    EscalationsModule,
    MonthlyDocumentsModule,
    CrmDocumentsModule,
    OptionsModule,
    SharedModule,
    SafetyDocumentsModule,
    CleanupModule,
    ApplicabilityModule,
    AttendanceModule,
    BiometricModule,
    MastersModule,
    UnitsModule,
    NewsModule,
    AutomationModule,
    TaskCenterModule,
    AssistantModule,
    NoticesModule,
    PerformanceAppraisalModule,
    AccountsBillingModule,
    GlobalSearchModule,
    ClientContactsModule,
    MonthlyReportsModule,
    SalesModule,
    MobileAttendanceModule,
    FaceDeskModule,
    AccessModule,
    ListQueriesModule,
    ServiceEntitlementsModule,
    LawTrackerModule,
  ],
  controllers: [],
  providers: [
    { provide: APP_GUARD, useClass: RequestThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: ScopeGuard },
    { provide: APP_GUARD, useClass: ServiceEntitlementsGuard },
  ],
})
export class AppModule {}
