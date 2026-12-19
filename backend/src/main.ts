import { ThrottlerStorage } from '@nestjs/throttler';
import { uploadsAuthorization } from './files/uploads-authorization';
import { ensureMonthlyReportSchema } from './monthly-reports/monthly-report.schema';
import { JwtStrategy } from './auth/jwt.strategy';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import { VersioningType, Logger, RequestMethod } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import compression from 'compression';
import * as bodyParser from 'body-parser';
import { UsersService } from './users/users.service';
import { DataSource } from 'typeorm';
import { Request, Response, NextFunction } from 'express';
import { JwtService } from '@nestjs/jwt';
import { FilesService } from './files/files.service';
import { ConfigService } from '@nestjs/config';
import { GlobalExceptionFilter } from './common/filters/http-exception.filter';
import { createGlobalValidationPipe } from './common/validators/global-validation-pipe';
import { CacheHeaderInterceptor } from './common/interceptors/cache-header.interceptor';
import {
  actualAuditNcDocumentSql,
  actualAuditSql,
} from './common/actual-records';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AUDIT_COPILOT_SUGGESTIONS_DDL } from './audits/copilot/audit-copilot-suggestion.entity';
import { AUDIT_PROGRAMME_DDL } from './audits/audit-programme.schema';
import { PREDICTIVE_RISK_DDL } from './predictive-risk/predictive-risk.schema';
import { AUTOMATION_RULES_SCHEMA_SQL } from './automation/rules/rule-schema';
import { LAW_TRACKER_SCHEMA_SQL } from './law-tracker/law-tracker.schema';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  // bufferLogs:true swallows all Nest framework logs (and any startup
  // errors) until useLogger() is called and flushes them. In production
  // we keep buffering on so pino owns formatting; everywhere else (dev,
  // CI, test) keep logs going straight to stdout so failures are visible.
  const useBufferedLogs = process.env.NODE_ENV === 'production';
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: useBufferedLogs,
  });

  // Wire pino as the application logger
  app.useLogger(app.get(PinoLogger));

  // Requests arrive through the Azure ingress and the nginx container, both of
  // which append to X-Forwarded-For. Without this, req.ip is the nginx
  // container's private address for every caller, so rate limiting and the
  // login audit trail saw one client. Trusting only private/loopback hops
  // walks the chain from the right and stops at the first public address —
  // the real client — without hard-coding how many proxies are in front.
  app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);

  const config = app.get(ConfigService);

  // Global validation
  app.useGlobalPipes(createGlobalValidationPipe());

  // Global exception filter — standardises all error responses
  app.useGlobalFilters(new GlobalExceptionFilter());

  // Global cache-control interceptor — defaults no-cache; use @CacheControl() to opt-in
  const reflector = app.get('Reflector');
  app.useGlobalInterceptors(new CacheHeaderInterceptor(reflector));

  // Secure headers — defaults plus explicit HSTS preload, no-referrer, and a
  // restrictive CSP appropriate for a JSON API (no inline scripts/styles served
  // from this origin; uploads are same-origin via /uploads with auth).
  app.use(
    helmet({
      xXssProtection: false,
      hsts: {
        maxAge: 60 * 60 * 24 * 365, // 1 year
        includeSubDomains: true,
        preload: true,
      },
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginResourcePolicy: { policy: 'same-site' },
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'", "'unsafe-inline'"], // Swagger UI uses inline
          'img-src': ["'self'", 'data:', 'blob:'],
          'connect-src': ["'self'"],
          'object-src': ["'none'"],
          'frame-ancestors': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
        },
      },
    }),
  );

  // Response compression
  app.use(compression());

  // Swagger / OpenAPI documentation (disabled in production)
  if (config.get<string>('NODE_ENV') !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('StatCo API')
      .setDescription('Compliance Management Platform — REST API documentation')
      .setVersion('1.0')
      .addBearerAuth(
        { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        'JWT',
      )
      .addServer(
        `http://localhost:${config.get<number>('PORT', 3000)}`,
        'Local dev',
      )
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api-docs', app, document, {
      swaggerOptions: { persistAuthorization: true },
    });
    logger.log('Swagger docs available at /api-docs');
  }

  // CORS configuration for Angular dev server
  // NOTE:
  // - In development you may access the backend from multiple devices on the same Wi-Fi.
  // - IPs change frequently, so we allow all origins in non-production.
  // - In production, restrict origins via CORS_ORIGINS (comma-separated).
  const isProd = config.get<string>('NODE_ENV') === 'production';
  const prodAllowedOrigins = config
    .get<string>('CORS_ORIGINS', 'https://statcosol.com')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.enableCors({
    origin: (origin, cb) => {
      // Allow server-to-server / curl / same-origin requests
      if (!origin) return cb(null, true);

      if (!isProd) {
        // Dev mode: allow any origin (LAN/mobile testing)
        return cb(null, true);
      }

      // Prod: allow only configured origins
      if (prodAllowedOrigins.includes(origin)) return cb(null, true);
      return cb(new Error(`CORS blocked for origin: ${origin}`), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'X-Encrypted',
      'Accept',
      'Origin',
    ],
  });

  // Global prefix for REST APIs; versioning adds /v1, /v2, ... on top.
  // /iclock/* is reserved for eSSL/ZKTeco device push (no prefix, no version).
  app.setGlobalPrefix('api', {
    exclude: [
      { path: 'iclock', method: RequestMethod.ALL },
      { path: 'iclock/*path', method: RequestMethod.ALL },
    ],
  });

  // Nest versioning (URI based) with default v1; controllers without explicit versions remain accessible
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });

  app.use((req, _res, next) => {
    logger.debug(`${req.method} ${req.url}`);
    next();
  });

  // Payload limits
  // The WhatsApp webhook's HMAC signature covers the exact bytes Meta sent, so
  // keep them for that one path; everywhere else parses as before.
  app.use(
    bodyParser.json({
      limit: '2mb',
      verify: (req: any, _res, buf) => {
        if (
          String(req.originalUrl || req.url || '').includes('/whatsapp/webhook')
        )
          req.rawBody = buf;
      },
    }),
  );
  // eSSL/ZKTeco devices POST attendance logs as plain text (TSV) to /iclock/cdata
  app.use('/iclock', bodyParser.text({ type: '*/*', limit: '2mb' }));

  // Serve uploaded files behind JWT authentication.
  // Previously: app.useStaticAssets('uploads/') — unauthenticated (SECURITY FIX)
  const jwtService = app.get(JwtService);
  const filesService = app.get(FilesService);

  app.use(
    '/uploads',
    uploadsAuthorization(
      jwtService,
      app.get(JwtStrategy),
      filesService,
      app.get<ThrottlerStorage>(ThrottlerStorage),
    ),
  );

  app.useStaticAssets(join(process.cwd(), 'uploads'), {
    prefix: '/uploads/',
  });

  // Seed roles/admin before starting the server unless explicitly disabled (CI/bootstrap flows).
  const usersService = app.get(UsersService);
  if (config.get<string>('SKIP_BOOTSTRAP_SEED') === 'true') {
    logger.warn('Skipping bootstrap seed due to SKIP_BOOTSTRAP_SEED=true');
  } else {
    await usersService.seedRolesIfEmpty();
    await usersService.seedAdminIfMissing();
  }

  const ds = app.get(DataSource);

  // ── Critical schema validation ──────────────────────────────────
  // Verify that essential tables exist before the server accepts traffic.
  // Exits with a clear error message so missing migrations are caught early.
  {
    // ── Idempotent incremental migrations (run on every boot, safe to re-run) ──
    // These use ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS so they are
    // no-ops if the schema is already up to date.
    try {
      await ds.query(`
        ALTER TABLE payroll_run_employees
          ADD COLUMN IF NOT EXISTS pf_employee  numeric(14,2) DEFAULT NULL,
          ADD COLUMN IF NOT EXISTS esi_employee numeric(14,2) DEFAULT NULL,
          ADD COLUMN IF NOT EXISTS pt           numeric(14,2) DEFAULT NULL,
          ADD COLUMN IF NOT EXISTS pf_employer  numeric(14,2) DEFAULT NULL,
          ADD COLUMN IF NOT EXISTS esi_employer numeric(14,2) DEFAULT NULL,
          ADD COLUMN IF NOT EXISTS bonus        numeric(14,2) DEFAULT NULL
      `);
      logger.log('Schema patch: payroll_run_employees component columns OK');
    } catch (e: any) {
      logger.warn(`Schema patch payroll_run_employees skipped: ${e?.message}`);
    }

    // ESS multi check-in/out with per-punch location (field/sales staff visiting
    // multiple sites). Each check-in/out is a row here; attendance_records keeps
    // the daily summary (first in / last out / summed worked hours).
    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS ess_attendance_punches (
          id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          client_id      uuid,
          employee_id    uuid NOT NULL,
          employee_code  varchar(50),
          date           date NOT NULL,
          punch_type     varchar(3) NOT NULL,
          punch_time     timestamptz NOT NULL DEFAULT now(),
          latitude       double precision,
          longitude      double precision,
          accuracy       double precision,
          capture_method varchar(20),
          device_info    text,
          created_at     timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_ess_punches_emp_date
          ON ess_attendance_punches (employee_id, date);
      `);
      logger.log('Schema patch: ess_attendance_punches OK');
    } catch (e: any) {
      logger.warn(`Schema patch ess_attendance_punches skipped: ${e?.message}`);
    }

    // WhatsApp notification channel (ships OFF): per-client enablement, per-user
    // consent, STOP opt-outs and the delivery log. Mirrors
    // migrations/20261201_whatsapp_notifications.sql.
    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_client_settings (
          client_id  uuid PRIMARY KEY,
          enabled    boolean NOT NULL DEFAULT false,
          updated_by uuid,
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS whatsapp_user_preferences (
          user_id    uuid PRIMARY KEY,
          opted_in   boolean NOT NULL,
          source     varchar(20) NOT NULL DEFAULT 'APP',
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS whatsapp_phone_opt_outs (
          phone_e164   varchar(16) PRIMARY KEY,
          opted_out_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS whatsapp_delivery_log (
          id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          created_at          timestamptz NOT NULL DEFAULT now(),
          updated_at          timestamptz NOT NULL DEFAULT now(),
          alert_type          varchar(40) NOT NULL,
          template_name       varchar(120) NOT NULL,
          user_id             uuid,
          client_id           uuid,
          phone_last4         varchar(4),
          delivery_key        varchar(64),
          status              varchar(20) NOT NULL,
          provider_message_id varchar(160),
          error               text
        );
        CREATE INDEX IF NOT EXISTS idx_whatsapp_delivery_log_created
          ON whatsapp_delivery_log (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_whatsapp_delivery_log_provider_id
          ON whatsapp_delivery_log (provider_message_id) WHERE provider_message_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS automation_delivery_receipts (
          delivery_key text PRIMARY KEY,
          created_at timestamptz NOT NULL DEFAULT now()
        );
      `);
      logger.log('Schema patch: whatsapp notification tables OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch whatsapp notification tables skipped: ${e?.message}`,
      );
    }

    // FaceDesk short-day reviews: a branch user's decision on a day that worked
    // fewer than the full-day hours. One row per (client, employee, work_date).
    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS facedesk_day_reviews (
          id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          client_id      uuid NOT NULL,
          employee_id    uuid NOT NULL,
          branch_id      uuid,
          work_date      date NOT NULL,
          worked_minutes int NOT NULL DEFAULT 0,
          decision       varchar(20) NOT NULL,
          reviewed_by    uuid,
          reviewed_at    timestamptz,
          remarks        text,
          created_at     timestamptz NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_facedesk_day_reviews_emp_date
          ON facedesk_day_reviews (client_id, employee_id, work_date);
        CREATE INDEX IF NOT EXISTS idx_facedesk_day_reviews_client_date
          ON facedesk_day_reviews (client_id, work_date);
      `);
      logger.log('Schema patch: facedesk_day_reviews OK');
    } catch (e: any) {
      logger.warn(`Schema patch facedesk_day_reviews skipped: ${e?.message}`);
    }

    // Contractor employee codes must be unique within a client — they identify
    // a worker on payroll. The pre-existing index on
    // (client_id, contractor_user_id, employee_code) is NOT unique, so nothing
    // stopped two workers sharing a code.
    //
    // Deliberately left to warn rather than block the boot: if historical
    // hand-entered codes already contain duplicates this will fail, and
    // refusing to start the API over it would be far worse than running one
    // more day without the constraint. It is self-healing — once the duplicates
    // are resolved the next boot creates the index. Find them with:
    //
    //   SELECT client_id, employee_code, count(*)
    //     FROM contractor_employees
    //    WHERE employee_code IS NOT NULL
    //    GROUP BY 1, 2 HAVING count(*) > 1;
    try {
      await ds.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_contractor_employee_code
          ON contractor_employees (client_id, employee_code)
          WHERE employee_code IS NOT NULL
      `);
      logger.log('Schema patch: contractor employee_code uniqueness OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch contractor employee_code uniqueness skipped — ` +
          `likely duplicate codes already present: ${e?.message}`,
      );
    }

    // Contractor Sunday work C-off ledger (migration 20260926_contractor_comp_off).
    // Branch approval of contractor attendance writes to these tables.
    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS contractor_comp_off_lots (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          client_id uuid NOT NULL,
          branch_id uuid NOT NULL,
          contractor_user_id uuid NOT NULL,
          employee_code varchar(50) NOT NULL,
          earned_period_month varchar(7) NOT NULL
            CHECK (earned_period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
          earned_on date NOT NULL,
          expires_on date NOT NULL,
          days numeric(5,2) NOT NULL CHECK (days > 0),
          source_batch_id uuid NOT NULL,
          created_by uuid NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_contractor_comp_off_lots_worker
          ON contractor_comp_off_lots (client_id, contractor_user_id, branch_id, employee_code, expires_on);
        CREATE TABLE IF NOT EXISTS contractor_comp_off_usages (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          lot_id uuid NOT NULL REFERENCES contractor_comp_off_lots(id) ON DELETE CASCADE,
          period_month varchar(7) NOT NULL
            CHECK (period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
          kind varchar(10) NOT NULL CHECK (kind IN ('AVAILED', 'CONVERTED')),
          days numeric(5,2) NOT NULL CHECK (days > 0),
          source_batch_id uuid NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_contractor_comp_off_usages_lot
          ON contractor_comp_off_usages (lot_id);
        CREATE INDEX IF NOT EXISTS idx_contractor_comp_off_usages_period
          ON contractor_comp_off_usages (period_month);
      `);
      logger.log('Schema patch: contractor C-off ledger OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch contractor C-off ledger skipped: ${e?.message}`,
      );
    }

    // Per-client kiosk capture thresholds. Null means "use the APK defaults",
    // which are the values the app already shipped with — so adding this column
    // changes nothing until somebody configures a client.
    //
    // The table is facedesk_face_settings (see the entity and
    // 20260707b_facedesk_v2_module.sql). Getting this name wrong is not a
    // no-op: a wrong name fails, the entity still maps capture_tuning, and
    // every FaceDeskSettingsEntity read then asks for a column that does not
    // exist — taking getEffective(), and with it device config for every
    // kiosk, down.
    //
    // So unlike the other patches here, this one must NOT be allowed to fail
    // quietly. If the column cannot be added, the entity mapping is a liability
    // and we want the deploy to stop rather than serve a broken config endpoint.
    await ds.query(`
      ALTER TABLE facedesk_face_settings
        ADD COLUMN IF NOT EXISTS capture_tuning jsonb
    `);
    logger.log('Schema patch: facedesk_face_settings.capture_tuning OK');

    // Link from an audit finding to the checklist point it was raised from
    // (migrations/20261205_audit_observation_checklist_item.sql). Nullable, so
    // existing findings and every other writer are unaffected.
    //
    // AuditObservationEntity maps this column, so every read of a finding asks
    // for it. Like capture_tuning above, this must not fail quietly: without
    // the column the auditor, CRM and client finding screens would all error.
    await ds.query(`
      ALTER TABLE audit_observations
        ADD COLUMN IF NOT EXISTS checklist_item_id uuid
    `);
    logger.log('Schema patch: audit_observations.checklist_item_id OK');

    // Attendance audit trail. Defined in migrations/20260617_attendance_fixes.sql
    // but that migration never reached production, so approve/reject/edit on a
    // punch returned a 500 (42P01 relation does not exist). The write is not
    // optional — it is the audit record for a manual attendance change, so the
    // whole request failed. Mirrored here so a deploy self-heals it, matching
    // how every other table in this file is kept in step.
    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS attendance_audit_logs (
          id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          attendance_id    uuid NOT NULL,
          client_id        uuid NOT NULL,
          employee_id      uuid NOT NULL,
          date             date NOT NULL,
          action           varchar(30) NOT NULL
            CHECK (action IN ('EDIT','APPROVE','REJECT','DELETE','CREATE')),
          actor_user_id    uuid,
          before_snapshot  jsonb,
          after_snapshot   jsonb,
          note             text,
          created_at       timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_attendance_audit_logs_attendance_id
          ON attendance_audit_logs (attendance_id);
        CREATE INDEX IF NOT EXISTS idx_attendance_audit_logs_client_id
          ON attendance_audit_logs (client_id);
      `);
      logger.log('Schema patch: attendance_audit_logs OK');
    } catch (e: any) {
      logger.warn(`Schema patch attendance_audit_logs skipped: ${e?.message}`);
    }

    // Duplicate threshold: 90/93 → 97.
    //
    // Raising the code fallback alone fixes nothing for a client that already
    // has a settings row, because the fallback is only consulted when the row
    // is missing — those clients would keep the old value and stay blocked.
    // The column default was also still 93, so new rows regressed to it.
    //
    // The column default doubles as the one-shot marker: once it reads 97 the
    // whole block is skipped, so this can never re-run and overwrite a value an
    // administrator deliberately chooses later.
    //
    // Only rows still holding a FORMER DEFAULT (90 or 93) are moved. A row set
    // to anything else is an intentional override and is left alone. The
    // residual risk is a client who deliberately chose exactly 90 or 93 — they
    // are moved too, and can set it back; at those values enrollment is
    // currently blocked outright, so leaving them there is the worse failure.
    try {
      await ds.query(`
        DO $$
        BEGIN
          IF COALESCE((
            SELECT column_default
              FROM information_schema.columns
             WHERE table_name = 'facedesk_face_settings'
               AND column_name = 'duplicate_threshold'
          ), '') NOT LIKE '97%' THEN
            UPDATE facedesk_face_settings
               SET duplicate_threshold = 97
             WHERE duplicate_threshold IN (90, 93);
            ALTER TABLE facedesk_face_settings
              ALTER COLUMN duplicate_threshold SET DEFAULT 97;
          END IF;
        END $$;
      `);
      logger.log('Schema patch: facedesk duplicate_threshold default OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch facedesk duplicate_threshold skipped: ${e?.message}`,
      );
    }

    // Holiday calendar: uploadable per-branch / per-state holiday list applied
    // onto attendance_records and used for holiday-work double-wage approval.
    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS holiday_calendar (
          id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          client_id    uuid NOT NULL,
          branch_id    uuid,
          state_code   varchar(10),
          holiday_date date NOT NULL,
          name         varchar(120) NOT NULL,
          is_paid      boolean NOT NULL DEFAULT true,
          created_at   timestamptz NOT NULL DEFAULT now(),
          updated_at   timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_holiday_calendar_client_date
          ON holiday_calendar (client_id, holiday_date);
      `);
      logger.log('Schema patch: holiday_calendar OK');
    } catch (e: any) {
      logger.warn(`Schema patch holiday_calendar skipped: ${e?.message}`);
    }

    // Holiday-work double-wage approval flag on attendance (NULL = not a holiday
    // work day / not reviewed; 'APPROVED' = pay double; 'DECLINED' = normal pay).
    try {
      await ds.query(`
        ALTER TABLE attendance_records
          ADD COLUMN IF NOT EXISTS holiday_double_wage varchar(10);
        UPDATE attendance_records SET holiday_double_wage = 'DOUBLE'
          WHERE holiday_double_wage = 'APPROVED';
        UPDATE attendance_records SET holiday_double_wage = 'SINGLE'
          WHERE holiday_double_wage = 'DECLINED';
      `);
      logger.log('Schema patch: attendance_records.holiday_double_wage OK');
    } catch (e: any) {
      logger.warn(`Schema patch holiday_double_wage skipped: ${e?.message}`);
    }

    // ACCOUNTS / Billing role (migration 20260808_accounts_role). The deploy
    // migration job runs only the service-entitlement script, so seed it here
    // too, otherwise ACCOUNTS users can't be created.
    try {
      await ds.query(`
        INSERT INTO roles (code, name, is_system)
        VALUES ('ACCOUNTS', 'Accounts / Billing', true)
        ON CONFLICT (code) DO NOTHING;
      `);
      logger.log('Schema patch: ACCOUNTS role OK');
    } catch (e: any) {
      logger.warn(`Schema patch ACCOUNTS role skipped: ${e?.message}`);
    }

    // CLRA contractor → portal user link (migration
    // 20260808_clra_contractor_user_link). Needed by the CLRA contractor portal.
    try {
      await ds.query(`
        ALTER TABLE clra_contractors
          ADD COLUMN IF NOT EXISTS contractor_user_id uuid;
        CREATE INDEX IF NOT EXISTS idx_clra_contractors_user
          ON clra_contractors (contractor_user_id)
          WHERE contractor_user_id IS NOT NULL;
      `);
      logger.log('Schema patch: clra_contractors.contractor_user_id OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch clra_contractors.contractor_user_id skipped: ${e?.message}`,
      );
    }

    // FaceDesk PIN-then-face verification (migration 20260722b). The deploy
    // migration job runs only the service-entitlement script, so these columns
    // must be patched here or the settings/profile entities 500 on a SELECT.
    try {
      await ds.query(`
        ALTER TABLE facedesk_employee_face_profiles
          ADD COLUMN IF NOT EXISTS attendance_pin_hash text,
          ADD COLUMN IF NOT EXISTS attendance_pin_lookup text,
          ADD COLUMN IF NOT EXISTS attendance_pin_set_at timestamptz,
          ADD COLUMN IF NOT EXISTS subject_type varchar(20) NOT NULL DEFAULT 'EMPLOYEE'
      `);
      // Guarantees no two employees in a client share a PIN (the lookup hash is
      // deterministic per client+PIN). Partial index so un-PINned profiles don't
      // collide on NULL.
      await ds.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS ux_facedesk_pin_lookup
          ON facedesk_employee_face_profiles (client_id, attendance_pin_lookup)
          WHERE attendance_pin_lookup IS NOT NULL
      `);
      // Contractor enrollment: the enroll ticket records which roster the
      // subject came from so the kiosk enrols them under the right subject_type.
      await ds.query(`
        ALTER TABLE facedesk_enroll_tickets
          ADD COLUMN IF NOT EXISTS subject_type varchar(20) NOT NULL DEFAULT 'EMPLOYEE'
      `);
      // Adaptive gallery: the flagged punch's embedding is kept so an HR
      // approval can add that face to the subject's gallery.
      await ds.query(`
        ALTER TABLE facedesk_attendance_review_queue
          ADD COLUMN IF NOT EXISTS probe_embedding bytea
      `);
      // Which path raised a duplicate alert. BLOCK (enrollment refused, no
      // template) and REVIEW (already enrolled, near-miss) need opposite
      // resolutions. Defaults to BLOCK so pre-existing alerts keep their
      // original meaning.
      await ds.query(`
        ALTER TABLE facedesk_face_duplicate_alerts
          ADD COLUMN IF NOT EXISTS detection_band varchar(10) NOT NULL DEFAULT 'BLOCK'
      `);
      await ds.query(`
        ALTER TABLE contractor_biometric_punches
          ADD COLUMN IF NOT EXISTS offline_ref varchar(80)
      `);
      await ds.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_contractor_punch_offline_ref
          ON contractor_biometric_punches (client_id, offline_ref)
          WHERE offline_ref IS NOT NULL
      `);
      await ds.query(`
        ALTER TABLE facedesk_attendance_review_queue
          ADD COLUMN IF NOT EXISTS contractor_punch_id uuid
      `);
      await ds.query(`
        CREATE INDEX IF NOT EXISTS idx_fd_review_contractor_punch
          ON facedesk_attendance_review_queue (contractor_punch_id)
          WHERE contractor_punch_id IS NOT NULL
      `);
      await ds.query(`
        ALTER TABLE facedesk_attendance_review_queue
          DROP CONSTRAINT IF EXISTS facedesk_attendance_review_queue_issue_type_check;
        ALTER TABLE facedesk_attendance_review_queue
          DROP CONSTRAINT IF EXISTS chk_facedesk_review_issue_type;
        ALTER TABLE facedesk_attendance_review_queue
          ADD CONSTRAINT chk_facedesk_review_issue_type
          CHECK (
            issue_type IN (
              'DUPLICATE_ENROLLMENT',
              'LOW_CONFIDENCE',
              'MULTIPLE_MATCH',
              'FACE_MISMATCH',
              'REPEATED_FAILURE',
              'MANUAL_CORRECTION'
            )
          )
      `);
      await ds.query(`
        ALTER TABLE facedesk_face_settings
          ADD COLUMN IF NOT EXISTS identification_mode varchar(20) NOT NULL DEFAULT 'PIN_THEN_FACE'
      `);
      await ds.query(`
        ALTER TABLE facedesk_face_settings
          ALTER COLUMN identification_mode SET DEFAULT 'PIN_THEN_FACE'
      `);
      await ds.query(`
        ALTER TABLE facedesk_face_settings
          ADD COLUMN IF NOT EXISTS shift_start_time varchar(5),
          ADD COLUMN IF NOT EXISTS shift_end_time varchar(5),
          ADD COLUMN IF NOT EXISTS azure_face_list_id varchar(64)
      `);
      await ds.query(`
        ALTER TABLE facedesk_employee_face_profiles
          ADD COLUMN IF NOT EXISTS azure_persisted_face_id varchar(64)
      `);
      logger.log('Schema patch: facedesk PIN verification columns OK');
    } catch (e: any) {
      logger.warn(`Schema patch facedesk PIN columns skipped: ${e?.message}`);
    }

    // Kiosk admin PINs are bcrypt hashes as of #593 — 60 chars into a column
    // created varchar(12) by 20260711_facedesk_device_admin_pin.sql. Nothing
    // applies that directory automatically (no workflow runs db:migrate:sql,
    // and synchronize is false), and facedesk_kiosk_devices is patched nowhere
    // else here, so without this a deploy leaves device provisioning failing on
    // Postgres 22001 with no other symptom. Idempotent: re-running on a column
    // that is already varchar(72) is a no-op.
    try {
      await ds.query(`
        ALTER TABLE facedesk_kiosk_devices
          ADD COLUMN IF NOT EXISTS admin_pin varchar(72)
      `);
      await ds.query(`
        ALTER TABLE facedesk_kiosk_devices
          ALTER COLUMN admin_pin TYPE varchar(72)
      `);
      logger.log('Schema patch: facedesk_kiosk_devices.admin_pin width OK');
    } catch (e: any) {
      logger.warn(`Schema patch facedesk admin_pin skipped: ${e?.message}`);
    }

    // Face re-enrollment approval queues (migration 20260810). Deploy jobs may
    // not run the SQL file; without these tables ESS re-enroll queues 500.
    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS face_reenrollment_requests (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          client_id UUID NOT NULL,
          branch_id UUID,
          employee_id UUID NOT NULL,
          requested_by UUID,
          requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          reason TEXT,
          photo_url TEXT,
          pending_embedding BYTEA NOT NULL,
          embedding_model VARCHAR(40),
          source VARCHAR(10) NOT NULL DEFAULT 'ESS',
          status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
          reviewed_by UUID,
          reviewed_at TIMESTAMPTZ,
          review_notes TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          CONSTRAINT face_reenroll_status_chk CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
          CONSTRAINT face_reenroll_source_chk CHECK (source IN ('ADMIN','ESS','KIOSK'))
        )
      `);
      await ds.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS face_reenroll_one_pending_per_employee
          ON face_reenrollment_requests (employee_id)
          WHERE status = 'PENDING'
      `);
      await ds.query(`
        CREATE INDEX IF NOT EXISTS face_reenroll_client_status_idx
          ON face_reenrollment_requests (client_id, status, requested_at DESC)
      `);
      await ds.query(`
        CREATE TABLE IF NOT EXISTS contractor_face_reenrollment_requests (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          client_id UUID NOT NULL,
          branch_id UUID,
          contractor_employee_id UUID NOT NULL,
          requested_by UUID,
          requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          reason TEXT,
          photo_url TEXT,
          pending_embedding BYTEA NOT NULL,
          embedding_model VARCHAR(40),
          source VARCHAR(10) NOT NULL DEFAULT 'ESS',
          status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
          reviewed_by UUID,
          reviewed_at TIMESTAMPTZ,
          review_notes TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          CONSTRAINT contractor_face_reenroll_status_chk CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
          CONSTRAINT contractor_face_reenroll_source_chk CHECK (source IN ('ADMIN','ESS','KIOSK'))
        )
      `);
      await ds.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS contractor_face_reenroll_one_pending
          ON contractor_face_reenrollment_requests (contractor_employee_id)
          WHERE status = 'PENDING'
      `);
      await ds.query(`
        CREATE INDEX IF NOT EXISTS contractor_face_reenroll_client_status_idx
          ON contractor_face_reenrollment_requests (client_id, status, requested_at DESC)
      `);
      logger.log('Schema patch: face re-enrollment request tables OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch face re-enrollment tables skipped: ${e?.message}`,
      );
    }

    // Contractor attendance/payroll schema (migration 20260722). The deploy
    // migration job runs only a subset, so this never reached production —
    // leaving contractor_employees.employee_code and the contractor payroll
    // computation columns missing (which 500'd FaceDesk punches and blocks the
    // contractor portal/payroll). Patch here so contractor data flows through.
    try {
      await ds.query(`
        ALTER TABLE contractor_employees
          ADD COLUMN IF NOT EXISTS employee_code varchar(80) NULL
      `);
      await ds.query(`
        CREATE INDEX IF NOT EXISTS idx_ce_employee_code
          ON contractor_employees(client_id, contractor_user_id, employee_code)
          WHERE employee_code IS NOT NULL
      `);
      await ds.query(`
        ALTER TABLE contractor_mcd_computations
          ADD COLUMN IF NOT EXISTS minimum_daily_wage numeric(12,2) NULL,
          ADD COLUMN IF NOT EXISTS employee_daily_wage numeric(12,2) NULL,
          ADD COLUMN IF NOT EXISTS payable_daily_wage numeric(12,2) NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS esi_employer_contribution numeric(12,2) NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS lwf_employee_deduction numeric(12,2) NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS lwf_employer_contribution numeric(12,2) NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS total_employer_contribution numeric(12,2) NOT NULL DEFAULT 0
      `);
      await ds.query(`
        UPDATE contractor_mcd_computations
           SET payable_daily_wage = COALESCE(quotation_daily_wage, mcd_daily_wage, 0)
         WHERE payable_daily_wage = 0
      `);
      await ds.query(`
        CREATE INDEX IF NOT EXISTS idx_cmcd_branch_period
          ON contractor_mcd_computations(branch_id, period_month)
      `);
      logger.log('Schema patch: contractor attendance/payroll columns OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch contractor payroll columns skipped: ${e?.message}`,
      );
    }

    try {
      await ds.query(`
        ALTER TABLE clients
          ADD COLUMN IF NOT EXISTS crm_on_behalf_enabled BOOLEAN NOT NULL DEFAULT true
      `);
      // No backfill UPDATE here. One ran on every boot and switched the
      // setting back on for any client an Admin had turned it off for; the
      // ADD COLUMN default above already enables it for existing rows.
      logger.log('Schema patch: clients.crm_on_behalf_enabled OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch clients.crm_on_behalf_enabled skipped: ${e?.message}`,
      );
    }

    try {
      await ds.query(`
        ALTER TABLE compliance_documents
          ADD COLUMN IF NOT EXISTS uploaded_by_role    VARCHAR(20)  DEFAULT NULL,
          ADD COLUMN IF NOT EXISTS acting_on_behalf    BOOLEAN      NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS original_owner_role VARCHAR(20)  DEFAULT NULL
      `);
      logger.log('Schema patch: compliance_documents CRM on-behalf columns OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch compliance_documents on-behalf columns skipped: ${e?.message}`,
      );
    }

    try {
      await ds.query(`
        ALTER TABLE employee_nominations
          ADD COLUMN IF NOT EXISTS client_id           UUID,
          ADD COLUMN IF NOT EXISTS branch_id           UUID,
          ADD COLUMN IF NOT EXISTS submitted_at        TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS approved_at         TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS approved_by_user_id UUID,
          ADD COLUMN IF NOT EXISTS rejection_reason    TEXT
      `);
      await ds.query(`
        UPDATE employee_nominations en
        SET client_id = e.client_id,
            branch_id = e.branch_id
        FROM employees e
        WHERE en.employee_id = e.id
          AND en.client_id IS NULL
      `);
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_emp_nom_client   ON employee_nominations (client_id)`,
      );
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_emp_nom_branch   ON employee_nominations (branch_id)`,
      );
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_emp_nom_status   ON employee_nominations (status)`,
      );
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_emp_nom_approver ON employee_nominations (approved_by_user_id)`,
      );
      logger.log('Schema patch: employee_nominations workflow columns OK');
    } catch (e: any) {
      logger.warn(`Schema patch employee_nominations skipped: ${e?.message}`);
    }

    try {
      await ds.query(`
        ALTER TABLE employee_nomination_members
          ADD COLUMN IF NOT EXISTS guardian_relationship VARCHAR(60)  DEFAULT NULL,
          ADD COLUMN IF NOT EXISTS guardian_address      TEXT         DEFAULT NULL
      `);
      logger.log(
        'Schema patch: employee_nomination_members guardian columns OK',
      );
    } catch (e: any) {
      logger.warn(
        `Schema patch employee_nomination_members guardian columns skipped: ${e?.message}`,
      );
    }

    try {
      await ds.query(`
        ALTER TABLE employees
          ADD COLUMN IF NOT EXISTS marital_status VARCHAR(20) DEFAULT NULL
      `);
      logger.log('Schema patch: employees.marital_status OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch employees.marital_status skipped: ${e?.message}`,
      );
    }

    try {
      await ds.query(`
        ALTER TABLE employees
          ADD COLUMN IF NOT EXISTS pf_service_start_date DATE         DEFAULT NULL,
          ADD COLUMN IF NOT EXISTS basic_at_pf_start     NUMERIC(12,2) DEFAULT NULL
      `);
      logger.log('Schema patch: employees PF service columns OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch employees PF service columns skipped: ${e?.message}`,
      );
    }

    try {
      await ds.query(`
        ALTER TABLE employees
          ADD COLUMN IF NOT EXISTS esi_ceiling_excluded_on DATE DEFAULT NULL
      `);
      logger.log('Schema patch: employees.esi_ceiling_excluded_on OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch employees.esi_ceiling_excluded_on skipped: ${e?.message}`,
      );
    }

    try {
      await ds.query(`
        ALTER TABLE employees
          ADD COLUMN IF NOT EXISTS bulk_import_batch_id UUID DEFAULT NULL
      `);
      await ds.query(`
        CREATE INDEX IF NOT EXISTS idx_employees_bulk_import_batch_id
          ON employees(client_id, bulk_import_batch_id)
          WHERE bulk_import_batch_id IS NOT NULL
      `);
      logger.log('Schema patch: employees.bulk_import_batch_id OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch employees.bulk_import_batch_id skipped: ${e?.message}`,
      );
    }

    try {
      await ds.query(`
        ALTER TABLE contractor_employees
          ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
      `);
      await ds.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1
              FROM pg_constraint
             WHERE conname = 'chk_ce_status'
               AND conrelid = 'contractor_employees'::regclass
          ) THEN
            ALTER TABLE contractor_employees DROP CONSTRAINT chk_ce_status;
          END IF;

          ALTER TABLE contractor_employees
            ADD CONSTRAINT chk_ce_status
            CHECK (status IN ('ACTIVE','LEFT','INACTIVE','PENDING_DELETE'));
        END $$;
      `);
      logger.log('Schema patch: contractor_employees.status values OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch contractor_employees.status skipped: ${e?.message}`,
      );
    }

    // PT/LWF slabs had no period columns, so a state's table could hold only
    // one version of its rates: revising one mid-year meant reprocessing an
    // earlier month produced a figure that never applied to it.
    //
    // effective_from is backfilled from created_at — the only honest date an
    // existing row has. It is when the rate entered the system, not necessarily
    // when the statute took effect, which matches how those rows have actually
    // been used. Mirrors migrations/20260910_statutory_slab_effective_dates.sql;
    // nothing here runs migrations automatically.
    try {
      await ds.query(`
        ALTER TABLE payroll_statutory_slabs
          ADD COLUMN IF NOT EXISTS effective_from DATE
      `);
      await ds.query(`
        ALTER TABLE payroll_statutory_slabs
          ADD COLUMN IF NOT EXISTS effective_to DATE
      `);
      await ds.query(`
        UPDATE payroll_statutory_slabs
           SET effective_from = created_at::date
         WHERE effective_from IS NULL
      `);
      // A row without a created_at must still be selectable rather than
      // dropping out of every lookup once the filter is applied.
      await ds.query(`
        UPDATE payroll_statutory_slabs
           SET effective_from = DATE '1970-01-01'
         WHERE effective_from IS NULL
      `);
      await ds.query(`
        ALTER TABLE payroll_statutory_slabs
          ALTER COLUMN effective_from SET NOT NULL
      `);
      await ds.query(`
        CREATE INDEX IF NOT EXISTS IDX_PSS_EFFECTIVE
          ON payroll_statutory_slabs (client_id, state_code, component_code, effective_from)
      `);
      logger.log('Schema patch: payroll_statutory_slabs effective dates OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch payroll_statutory_slabs effective dates skipped: ${e?.message}`,
      );
    }

    // eSSL/ZKTeco devices serving contractor workforces. A device now declares
    // which population its User IDs belong to, and — for contractors — which
    // contractor, because contractor_employees.employee_code is only scoped
    // per contractor and is not unique.
    try {
      await ds.query(`
        ALTER TABLE biometric_devices
          ADD COLUMN IF NOT EXISTS contractor_user_id uuid NULL
      `);
      // The machine allocates its own User ID at enrolment, so the operator
      // records that number against the person here. It is the identity the
      // device actually transmits, and it is what decides which contractor a
      // punch belongs to. Kept separate from employee_code, which is the HR
      // code and is not what the device sends.
      await ds.query(`
        ALTER TABLE contractor_employees
          ADD COLUMN IF NOT EXISTS punch_code varchar(50) NULL
      `);
      await ds.query(`
        ALTER TABLE employees
          ADD COLUMN IF NOT EXISTS punch_code varchar(50) NULL
      `);
      // Unique per client, not per contractor: a punch carries only the code,
      // so if two people share one the punch cannot be attributed. Enforcing
      // it here stops the collision being discovered as a wage error.
      await ds.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_ce_punch_code
          ON contractor_employees(client_id, punch_code)
          WHERE punch_code IS NOT NULL
      `);
      await ds.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_emp_punch_code
          ON employees(client_id, punch_code)
          WHERE punch_code IS NOT NULL
      `);
      await ds.query(`
        ALTER TABLE biometric_punches
          ADD COLUMN IF NOT EXISTS contractor_employee_id uuid NULL
      `);
      await ds.query(`
        CREATE INDEX IF NOT EXISTS idx_biometric_punches_contractor
          ON biometric_punches(client_id, contractor_employee_id, punch_time)
          WHERE contractor_employee_id IS NOT NULL
      `);
      // eSSL machines re-push their buffered log on reconnect, so contractor
      // punches need the same replay guard the employee table already has.
      // Without it a reconnect after an outage inflates days worked, which
      // becomes an overpayment once the muster sheet is generated.
      await ds.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_contractor_punches_device_dedupe
          ON contractor_biometric_punches(
            client_id, contractor_employee_id, punch_time, device_id
          )
      `);
      logger.log('Schema patch: biometric contractor device support OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch biometric contractor device support skipped: ${e?.message}`,
      );
    }

    try {
      await ds.query(`
        ALTER TABLE payroll_client_setup
          ADD COLUMN IF NOT EXISTS wage_basis_days VARCHAR(20) NOT NULL DEFAULT 'FIXED_26'
      `);
      await ds.query(`
        ALTER TABLE payroll_client_setup
          ADD COLUMN IF NOT EXISTS ot_multiplier NUMERIC(4,2) NOT NULL DEFAULT 2.0
      `);
      logger.log(
        'Schema patch: payroll_client_setup.wage_basis_days/ot_multiplier OK',
      );
    } catch (e: any) {
      logger.warn(
        `Schema patch payroll_client_setup wage/OT skipped: ${e?.message}`,
      );
    }

    // ── ESS Leave tables (created here so they exist even if the
    //    20260320_schema_reconciliation_v2 migration was not manually run) ──
    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS leave_policies (
          id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          client_id             UUID NOT NULL,
          branch_id             UUID,
          leave_type            VARCHAR(30) NOT NULL,
          leave_name            VARCHAR(100) NOT NULL,
          accrual_method        VARCHAR(20) NOT NULL DEFAULT 'MONTHLY',
          accrual_rate          NUMERIC(5,2) NOT NULL DEFAULT 0,
          carry_forward_limit   NUMERIC(5,2) NOT NULL DEFAULT 0,
          yearly_limit          NUMERIC(5,2) NOT NULL DEFAULT 0,
          allow_negative        BOOLEAN NOT NULL DEFAULT FALSE,
          min_notice_days       INT NOT NULL DEFAULT 0,
          max_days_per_request  NUMERIC(5,2) NOT NULL DEFAULT 0,
          requires_document     BOOLEAN NOT NULL DEFAULT FALSE,
          is_active             BOOLEAN NOT NULL DEFAULT TRUE,
          created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_lp_client      ON leave_policies (client_id)`,
      );
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_lp_client_type ON leave_policies (client_id, leave_type)`,
      );
      logger.log('Schema patch: leave_policies table OK');
    } catch (e: any) {
      logger.warn(`Schema patch leave_policies skipped: ${e?.message}`);
    }

    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS leave_balances (
          id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          employee_id     UUID NOT NULL,
          client_id       UUID NOT NULL,
          year            INT NOT NULL,
          leave_type      VARCHAR(30) NOT NULL,
          opening         NUMERIC(5,2) NOT NULL DEFAULT 0,
          accrued         NUMERIC(5,2) NOT NULL DEFAULT 0,
          used            NUMERIC(5,2) NOT NULL DEFAULT 0,
          lapsed          NUMERIC(5,2) NOT NULL DEFAULT 0,
          available       NUMERIC(5,2) NOT NULL DEFAULT 0,
          last_updated_at TIMESTAMPTZ,
          created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (employee_id, year, leave_type)
        )
      `);
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_lb_employee ON leave_balances (employee_id)`,
      );
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_lb_client   ON leave_balances (client_id)`,
      );
      logger.log('Schema patch: leave_balances table OK');
    } catch (e: any) {
      logger.warn(`Schema patch leave_balances skipped: ${e?.message}`);
    }

    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS leave_applications (
          id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          employee_id      UUID NOT NULL,
          client_id        UUID NOT NULL,
          branch_id        UUID,
          leave_type       VARCHAR(30) NOT NULL,
          from_date        DATE NOT NULL,
          to_date          DATE NOT NULL,
          total_days       NUMERIC(5,2) NOT NULL,
          reason           TEXT,
          status           VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
          approver_user_id UUID,
          applied_at       TIMESTAMPTZ,
          actioned_at      TIMESTAMPTZ,
          rejection_reason TEXT,
          attachment_path  TEXT,
          created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_la_employee ON leave_applications (employee_id)`,
      );
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_la_client   ON leave_applications (client_id)`,
      );
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_la_branch   ON leave_applications (branch_id)`,
      );
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_la_approver ON leave_applications (approver_user_id)`,
      );
      logger.log('Schema patch: leave_applications table OK');
    } catch (e: any) {
      logger.warn(`Schema patch leave_applications skipped: ${e?.message}`);
    }

    try {
      await ds.query(`
        CREATE TABLE IF NOT EXISTS leave_ledger (
          id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          employee_id UUID NOT NULL,
          client_id   UUID NOT NULL,
          leave_type  VARCHAR(30) NOT NULL,
          entry_date  DATE NOT NULL,
          qty         NUMERIC(5,2) NOT NULL,
          ref_type    VARCHAR(30) NOT NULL,
          ref_id      UUID,
          remarks     TEXT,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_ll_employee ON leave_ledger (employee_id)`,
      );
      await ds.query(
        `CREATE INDEX IF NOT EXISTS idx_ll_client   ON leave_ledger (client_id)`,
      );
      logger.log('Schema patch: leave_ledger table OK');
    } catch (e: any) {
      logger.warn(`Schema patch leave_ledger skipped: ${e?.message}`);
    }

    // ── Accounts & Billing schema (idempotent) ──
    // Creates ENUM types and tables if they don't exist so the Accounts &
    // Billing module's API endpoints don't 500 with "relation does not exist".
    try {
      const billingStmts: string[] = [
        `DO $$ BEGIN CREATE TYPE billing_frequency AS ENUM ('ONE_TIME','MONTHLY','QUARTERLY','HALF_YEARLY','YEARLY'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `DO $$ BEGIN CREATE TYPE invoice_type AS ENUM ('PROFORMA','TAX_INVOICE','CREDIT_NOTE','DEBIT_NOTE','REIMBURSEMENT'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `DO $$ BEGIN CREATE TYPE invoice_status AS ENUM ('DRAFT','APPROVED','GENERATED','EMAILED','PARTIALLY_PAID','PAID','OVERDUE','CANCELLED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `DO $$ BEGIN CREATE TYPE payment_status AS ENUM ('UNPAID','PARTIALLY_PAID','PAID','WRITTEN_OFF'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `DO $$ BEGIN CREATE TYPE mail_status AS ENUM ('NOT_SENT','SENT','DELIVERED','FAILED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `DO $$ BEGIN CREATE TYPE payment_mode AS ENUM ('CASH','BANK_TRANSFER','UPI','CHEQUE','DD','NEFT','RTGS','IMPS'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `CREATE TABLE IF NOT EXISTS billing_settings (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id UUID NOT NULL,legal_name VARCHAR(250) NOT NULL,trade_name VARCHAR(250),gstin VARCHAR(20) NOT NULL,pan VARCHAR(20) NOT NULL,address TEXT NOT NULL,state_code VARCHAR(10) NOT NULL,state_name VARCHAR(100) NOT NULL,email VARCHAR(200),phone VARCHAR(30),bank_account_name VARCHAR(200),bank_name VARCHAR(150),account_number VARCHAR(50),ifsc_code VARCHAR(20),branch_name VARCHAR(150),invoice_prefix VARCHAR(20) DEFAULT 'STS/INV',proforma_prefix VARCHAR(20) DEFAULT 'STS/PI',credit_note_prefix VARCHAR(20) DEFAULT 'STS/CN',financial_year_format VARCHAR(30) DEFAULT 'YYYY-YY',default_gst_rate NUMERIC(5,2) DEFAULT 18,default_payment_terms_days INT DEFAULT 30,default_sac_code VARCHAR(20),authorized_signatory_name VARCHAR(150),authorized_signatory_designation VARCHAR(100),terms_and_conditions TEXT,notes_footer TEXT,updated_at TIMESTAMP DEFAULT NOW())`,
        `CREATE TABLE IF NOT EXISTS billing_clients (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id UUID NOT NULL,client_id UUID,billing_code VARCHAR(50) NOT NULL UNIQUE,legal_name VARCHAR(200) NOT NULL,trade_name VARCHAR(200),contact_person VARCHAR(150),billing_email VARCHAR(200) NOT NULL,cc_email TEXT,bcc_email TEXT,mobile VARCHAR(20),gst_applicable BOOLEAN DEFAULT TRUE,gstin VARCHAR(20),pan VARCHAR(20),place_of_supply VARCHAR(100),state_name VARCHAR(100) NOT NULL,state_code VARCHAR(10) NOT NULL,default_gst_rate NUMERIC(5,2) DEFAULT 18,default_sac_code VARCHAR(20),payment_terms_days INT DEFAULT 30,billing_frequency billing_frequency DEFAULT 'MONTHLY',billing_address TEXT NOT NULL,status VARCHAR(30) DEFAULT 'ACTIVE',created_at TIMESTAMP DEFAULT NOW(),updated_at TIMESTAMP DEFAULT NOW())`,
        `CREATE INDEX IF NOT EXISTS idx_billing_clients_tenant ON billing_clients(tenant_id)`,
        `CREATE INDEX IF NOT EXISTS idx_billing_clients_status ON billing_clients(status)`,
        `CREATE TABLE IF NOT EXISTS invoices (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id UUID NOT NULL,billing_client_id UUID NOT NULL REFERENCES billing_clients(id),invoice_type invoice_type NOT NULL,invoice_number VARCHAR(64) NOT NULL UNIQUE,invoice_date DATE NOT NULL,due_date DATE NOT NULL,financial_year VARCHAR(20) NOT NULL,place_of_supply VARCHAR(100),state_code VARCHAR(10),gstin VARCHAR(20),sub_total NUMERIC(14,2) DEFAULT 0,discount_total NUMERIC(14,2) DEFAULT 0,taxable_value NUMERIC(14,2) DEFAULT 0,cgst_rate NUMERIC(5,2) DEFAULT 0,cgst_amount NUMERIC(14,2) DEFAULT 0,sgst_rate NUMERIC(5,2) DEFAULT 0,sgst_amount NUMERIC(14,2) DEFAULT 0,igst_rate NUMERIC(5,2) DEFAULT 0,igst_amount NUMERIC(14,2) DEFAULT 0,total_gst NUMERIC(14,2) DEFAULT 0,round_off NUMERIC(14,2) DEFAULT 0,grand_total NUMERIC(14,2) DEFAULT 0,amount_received NUMERIC(14,2) DEFAULT 0,balance_outstanding NUMERIC(14,2) DEFAULT 0,invoice_status invoice_status DEFAULT 'DRAFT',payment_status payment_status DEFAULT 'UNPAID',mail_status mail_status DEFAULT 'NOT_SENT',remarks TEXT,pdf_path TEXT,created_by UUID NOT NULL,approved_by UUID,approved_at TIMESTAMP,created_at TIMESTAMP DEFAULT NOW(),updated_at TIMESTAMP DEFAULT NOW())`,
        `ALTER TABLE invoices DROP CONSTRAINT IF EXISTS chk_invoices_invoice_number_max_16`,
        `ALTER TABLE invoices ALTER COLUMN invoice_number TYPE varchar(64)`,
        `DO $$ BEGIN ALTER TABLE invoices ADD CONSTRAINT chk_invoices_invoice_number_max_64 CHECK (char_length(invoice_number) <= 64) NOT VALID; EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `CREATE INDEX IF NOT EXISTS idx_invoices_tenant ON invoices(tenant_id)`,
        `CREATE INDEX IF NOT EXISTS idx_invoices_client ON invoices(billing_client_id)`,
        `CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(invoice_status)`,
        `CREATE INDEX IF NOT EXISTS idx_invoices_payment ON invoices(payment_status)`,
        `CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(invoice_date)`,
        `CREATE INDEX IF NOT EXISTS idx_invoices_fy ON invoices(financial_year)`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS proforma_reference_number VARCHAR(16)`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS purchase_order_number VARCHAR(100)`,
        `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS converted_from_proforma_id UUID`,
        `DO $$ BEGIN ALTER TABLE invoices ADD CONSTRAINT fk_invoices_converted_from_proforma FOREIGN KEY (converted_from_proforma_id) REFERENCES invoices(id) ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_converted_from_proforma ON invoices(converted_from_proforma_id) WHERE converted_from_proforma_id IS NOT NULL`,
        `CREATE TABLE IF NOT EXISTS invoice_items (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,service_code VARCHAR(50),service_description TEXT NOT NULL,sac_code VARCHAR(20),period_from DATE,period_to DATE,quantity NUMERIC(10,2) DEFAULT 1,rate NUMERIC(14,2) DEFAULT 0,amount NUMERIC(14,2) DEFAULT 0,discount_amount NUMERIC(14,2) DEFAULT 0,taxable_amount NUMERIC(14,2) DEFAULT 0,gst_rate NUMERIC(5,2) DEFAULT 0,gst_amount NUMERIC(14,2) DEFAULT 0,line_total NUMERIC(14,2) DEFAULT 0,is_reimbursement BOOLEAN DEFAULT FALSE,sequence INT DEFAULT 1)`,
        `CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id)`,
        `CREATE TABLE IF NOT EXISTS invoice_payments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,receipt_number VARCHAR(50) NOT NULL,payment_date DATE NOT NULL,amount_received NUMERIC(14,2) DEFAULT 0,tds_amount NUMERIC(14,2) DEFAULT 0,other_deduction NUMERIC(14,2) DEFAULT 0,net_received NUMERIC(14,2) DEFAULT 0,payment_mode payment_mode NOT NULL,reference_number VARCHAR(100),bank_name VARCHAR(100),remarks TEXT,created_by UUID NOT NULL,created_at TIMESTAMP DEFAULT NOW())`,
        `CREATE INDEX IF NOT EXISTS idx_invoice_payments_invoice ON invoice_payments(invoice_id)`,
        `CREATE TABLE IF NOT EXISTS invoice_email_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,to_email TEXT NOT NULL,cc_email TEXT,bcc_email TEXT,subject VARCHAR(250) NOT NULL,body TEXT,sent_status VARCHAR(30) NOT NULL DEFAULT 'NOT_SENT',sent_at TIMESTAMP,sent_by UUID,failure_reason TEXT,created_at TIMESTAMP NOT NULL DEFAULT NOW())`,
        `CREATE INDEX IF NOT EXISTS idx_email_logs_invoice ON invoice_email_logs(invoice_id)`,
        `CREATE TABLE IF NOT EXISTS recurring_invoice_configs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),billing_client_id UUID NOT NULL REFERENCES billing_clients(id),invoice_name VARCHAR(150) NOT NULL,frequency billing_frequency NOT NULL DEFAULT 'MONTHLY',service_description TEXT NOT NULL,default_amount NUMERIC(14,2) NOT NULL,default_gst_rate NUMERIC(5,2) DEFAULT 18,start_date DATE NOT NULL,end_date DATE,next_run_date DATE NOT NULL,is_active BOOLEAN DEFAULT TRUE,created_by UUID NOT NULL,created_at TIMESTAMP DEFAULT NOW(),updated_at TIMESTAMP DEFAULT NOW())`,
        `CREATE TABLE IF NOT EXISTS invoice_audit_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,action VARCHAR(50) NOT NULL,old_status VARCHAR(30),new_status VARCHAR(30),changed_by UUID,payload JSONB,changed_at TIMESTAMP NOT NULL DEFAULT NOW())`,
        `CREATE INDEX IF NOT EXISTS idx_audit_logs_invoice ON invoice_audit_logs(invoice_id)`,
        `ALTER TABLE invoices ALTER COLUMN due_date DROP NOT NULL`,
        // BCC for invoice email. In this list rather than a block of its own:
        // a standalone patch ran before these tables were created, so on a
        // fresh database the first ALTER failed, its shared catch skipped the
        // second, and the CREATEs above then made both tables without the
        // column. Here the order is guaranteed and each statement is caught on
        // its own. Mirrors migrations/20260911_invoice_bcc_email.sql.
        `ALTER TABLE billing_clients ADD COLUMN IF NOT EXISTS bcc_email TEXT`,
        `ALTER TABLE invoice_email_logs ADD COLUMN IF NOT EXISTS bcc_email TEXT`,
      ];
      for (const s of billingStmts) {
        try {
          await ds.query(s);
        } catch (e: any) {
          logger.warn(`Billing schema stmt skipped: ${e?.message}`);
        }
      }
      // Optional env-driven initial billing_settings seed for fresh databases.
      // Existing live databases already hold billing_settings and are never
      // modified; proprietor GSTIN/PAN/bank details are no longer hardcoded in
      // source control.
      const seedGstin = process.env.BILLING_SEED_GSTIN?.trim();
      const seedPan = process.env.BILLING_SEED_PAN?.trim();
      if (seedGstin && seedPan) {
        try {
          await ds.query(
            `INSERT INTO billing_settings (tenant_id,legal_name,trade_name,gstin,pan,address,state_code,state_name,email,phone,bank_account_name,bank_name,account_number,ifsc_code,branch_name,invoice_prefix,proforma_prefix,credit_note_prefix,default_gst_rate,default_payment_terms_days,authorized_signatory_name,authorized_signatory_designation,terms_and_conditions)
             SELECT '00000000-0000-0000-0000-000000000000',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'STS/INV','STS/PI','STS/CN',18,30,$15,$16,$17
             WHERE NOT EXISTS (SELECT 1 FROM billing_settings LIMIT 1)`,
            [
              process.env.BILLING_SEED_LEGAL_NAME || 'StatCo Solutions',
              process.env.BILLING_SEED_TRADE_NAME || 'StatCo Solutions',
              seedGstin,
              seedPan,
              process.env.BILLING_SEED_ADDRESS || '',
              process.env.BILLING_SEED_STATE_CODE || '36',
              process.env.BILLING_SEED_STATE_NAME || 'Telangana',
              process.env.BILLING_SEED_EMAIL || 'Compliance@statcosol.com',
              process.env.BILLING_SEED_PHONE || '',
              process.env.BILLING_SEED_BANK_ACCOUNT_NAME || '',
              process.env.BILLING_SEED_BANK_NAME || '',
              process.env.BILLING_SEED_ACCOUNT_NUMBER || '',
              process.env.BILLING_SEED_IFSC_CODE || '',
              process.env.BILLING_SEED_BRANCH_NAME || '',
              process.env.BILLING_SEED_SIGNATORY_NAME || '',
              process.env.BILLING_SEED_SIGNATORY_DESIGNATION || 'Proprietor',
              'We declare that this invoice shows the actual price of the services provided and that all particulars are true and correct.',
            ],
          );
        } catch (e: any) {
          logger.warn(`Billing settings env seed skipped: ${e?.message}`);
        }
      }
      logger.log('Schema patch: accounts & billing tables OK');
    } catch (e: any) {
      logger.warn(`Schema patch accounts & billing skipped: ${e?.message}`);
    }

    // ── Client department contacts (idempotent) ──
    // Used by admin UI to maintain per-client department mailing lists
    // (ACCOUNTS, COMPLIANCE, CONTRACTOR_COMPLIANCE, HR, PAYROLL) and by
    // monthly cron jobs (1st = payroll input request, 16th = MCD request).
    try {
      const cdcStmts: string[] = [
        `DO $$ BEGIN CREATE TYPE client_contact_department AS ENUM ('ACCOUNTS','COMPLIANCE','CONTRACTOR_COMPLIANCE','HR','PAYROLL'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
        `CREATE TABLE IF NOT EXISTS client_department_contacts (
           id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
           client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
           department client_contact_department NOT NULL,
           name VARCHAR(160) NOT NULL,
           email VARCHAR(160) NOT NULL,
           phone VARCHAR(40),
           designation VARCHAR(120),
           is_active BOOLEAN NOT NULL DEFAULT TRUE,
           notes TEXT,
           created_by UUID,
           updated_by UUID,
           created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
           updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
         )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_cdc_client_dept_email ON client_department_contacts (client_id, department, lower(email))`,
        `CREATE INDEX IF NOT EXISTS idx_cdc_client_dept_active ON client_department_contacts (client_id, department) WHERE is_active = TRUE`,
        `CREATE INDEX IF NOT EXISTS idx_cdc_dept_active ON client_department_contacts (department) WHERE is_active = TRUE`,
        `CREATE TABLE IF NOT EXISTS client_monthly_comm_runs (
           id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
           client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
           comm_type VARCHAR(40) NOT NULL,
           run_month DATE NOT NULL,
           recipients TEXT NOT NULL,
           cc_emails TEXT,
           status VARCHAR(20) NOT NULL,
           failure_reason TEXT,
           triggered_by VARCHAR(40) NOT NULL DEFAULT 'CRON',
           sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
         )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_cmcr_client_type_month ON client_monthly_comm_runs (client_id, comm_type, run_month)`,
        `CREATE TABLE IF NOT EXISTS client_comm_templates (
           id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
           comm_type VARCHAR(40) NOT NULL UNIQUE,
           subject_template TEXT NOT NULL,
           body_template TEXT NOT NULL,
           updated_by UUID,
           updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
         )`,
      ];
      for (const s of cdcStmts) {
        try {
          await ds.query(s);
        } catch (e: any) {
          logger.warn(`client_department_contacts stmt skipped: ${e?.message}`);
        }
      }
      logger.log('Schema patch: client_department_contacts OK');
    } catch (e: any) {
      logger.warn(
        `Schema patch client_department_contacts skipped: ${e?.message}`,
      );
    }

    const CRITICAL_TABLES = [
      'users',
      'roles',
      'clients',
      'client_branches',
      'compliance_master',
      'compliance_tasks',
      'compliance_doc_library',
      'compliance_returns',
      'compliance_documents',
      'audits',
      'audit_observations',
      'branch_documents',
      'safety_documents',
      'notifications',
    ];

    const result = await ds.query(
      `SELECT unnest($1::text[]) AS tbl,
              to_regclass('public.' || unnest($1::text[])) AS reg`,
      [CRITICAL_TABLES],
    );

    const missing = result
      .filter((r: { tbl: string; reg: string | null }) => !r.reg)
      .map((r: { tbl: string }) => r.tbl);

    if (missing.length > 0) {
      logger.error(
        `FATAL: ${missing.length} critical table(s) missing: ${missing.join(', ')}. ` +
          'Run "npm run db:migrate:sql" to apply pending migrations.',
      );
      if (config.get<string>('ALLOW_MISSING_TABLES') !== 'true') {
        process.exit(1);
      }
      logger.warn(
        'Continuing despite missing tables (ALLOW_MISSING_TABLES=true)',
      );
    } else {
      logger.log(
        `Schema OK — all ${CRITICAL_TABLES.length} critical tables verified.`,
      );
    }

    // Extended diagnostics (dev only)
    if (config.get<string>('NODE_ENV') !== 'production') {
      try {
        const r = await ds.query(`
          select current_database() as db,
                 current_schema() as schema,
                 current_user as db_user,
                 current_setting('search_path') as search_path
        `);
        logger.log('[DB CHECK]', r);
      } catch (err) {
        logger.warn('[DB CHECK] failed', err);
      }
    }
  }

  // ── Contractor payroll tables ──────────────────────────────────
  try {
    await ds.query(
      `ALTER TABLE contractor_employees ADD COLUMN IF NOT EXISTS basic_da_pct SMALLINT NOT NULL DEFAULT 50`,
    );
    await ds.query(`CREATE TABLE IF NOT EXISTS contractor_attendance_uploads (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      client_id UUID NOT NULL, branch_id UUID, contractor_user_id UUID NOT NULL,
      month SMALLINT NOT NULL CHECK (month BETWEEN 1 AND 12),
      year SMALLINT NOT NULL CHECK (year BETWEEN 2020 AND 2100),
      file_url TEXT, status VARCHAR(20) NOT NULL DEFAULT 'DONE'
        CHECK (status IN ('PROCESSING','DONE','FAILED')),
      rows_processed INTEGER NOT NULL DEFAULT 0, error_summary TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await ds.query(
      `CREATE INDEX IF NOT EXISTS IDX_CAU_CLIENT_MONTH ON contractor_attendance_uploads (client_id, year, month)`,
    );
    await ds.query(`CREATE TABLE IF NOT EXISTS contractor_attendance_records (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      upload_id UUID REFERENCES contractor_attendance_uploads(id) ON DELETE CASCADE,
      contractor_employee_id UUID NOT NULL, client_id UUID NOT NULL, branch_id UUID,
      attendance_date DATE NOT NULL,
      status VARCHAR(10) NOT NULL DEFAULT 'PRESENT' CHECK (status IN ('PRESENT','ABSENT','HALF_DAY')),
      source VARCHAR(10) NOT NULL DEFAULT 'UPLOAD' CHECK (source IN ('UPLOAD','KIOSK')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (contractor_employee_id, attendance_date, source))`);
    await ds.query(
      `CREATE INDEX IF NOT EXISTS IDX_CAR_EMP_DATE ON contractor_attendance_records (contractor_employee_id, attendance_date)`,
    );
    await ds.query(
      // Plain composite, NOT date_trunc('month', attendance_date). attendance_date
      // is DATE and there is no date_trunc(text, date) overload, so Postgres
      // resolved it to date_trunc(text, timestamptz) — STABLE, not IMMUTABLE,
      // because it depends on the session TimeZone. Postgres refuses to index
      // that, so this statement threw on every boot since at least revision
      // 0001018 and the index has never existed in production. Nothing queries
      // the table through date_trunc anyway; a plain (client_id, attendance_date)
      // serves month ranges via BETWEEN and arbitrary ranges besides.
      `CREATE INDEX IF NOT EXISTS IDX_CAR_CLIENT_MONTH ON contractor_attendance_records (client_id, attendance_date)`,
    );
    logger.log('Schema patch: contractor attendance tables OK');
  } catch (e: any) {
    logger.warn(`Schema patch contractor attendance skipped: ${e?.message}`);
  }

  // Retire the guide-oval position gate for clients who already saved settings.
  //
  // Changing the default in facedesk-capture-tuning.ts is not enough on its own.
  // getEffective() returns a FULLY populated captureTuning (defaults merged in),
  // the settings form posts that whole object straight back, and upsert() stores
  // it — so every client who has ever pressed Save has the old 0.28/0.32 sitting
  // in capture_tuning. resolveCaptureTuning() then overlays those stored values
  // on top of the new zero defaults and the oval requirement survives the
  // deploy, on exactly the configured clients most likely to be running kiosks.
  //
  // Only the old generated defaults are cleared. A site that deliberately chose
  // some other offset keeps it. A site that deliberately chose 0.28 is
  // indistinguishable from a generated one and gets reset — accepted, because
  // the value was almost certainly never chosen at all, and 0 is now the
  // intended behaviour everywhere.
  try {
    const res = await ds.query(
      `UPDATE facedesk_face_settings
          SET capture_tuning = capture_tuning
                || jsonb_build_object('maxFaceOffsetX', 0, 'maxFaceOffsetY', 0)
        WHERE capture_tuning ? 'maxFaceOffsetX'
          AND (capture_tuning ->> 'maxFaceOffsetX')::numeric = 0.28
          AND (capture_tuning ->> 'maxFaceOffsetY')::numeric = 0.32`,
    );
    const n = Array.isArray(res) ? res.length : (res?.[1] ?? 0);
    logger.log(`Schema patch: cleared guide-oval offsets on ${n} client(s)`);
  } catch (e: any) {
    logger.warn(`Schema patch facedesk oval offsets skipped: ${e?.message}`);
  }

  // Retire registers that were seeded twice under different codes.
  //
  // The February branch-compliance migration created generic factory registers
  // (ACCIDENT_REGISTER, OVERTIME_REGISTER); the March factory-compliance
  // migration created FACT_-prefixed rows for the same registers without
  // removing the originals. return_code is the primary key, so nothing
  // deduplicated them, and a factory branch matches BOTH — which is why the
  // monthly workbench lists two Accident registers and two Overtime registers.
  //
  // Written as a rule rather than a list of four codes, because the same
  // re-seed may have produced pairs nobody has noticed yet: any two ACTIVE rows
  // sharing name, applies_to and frequency collide the same way.
  //
  // The safety property that makes this runnable without inspecting production
  // first: a row is only ever deactivated when it has NO documents attached.
  // compliance_documents references registers by return_code, so retiring a code
  // that carries history would orphan real uploads. Where both twins hold
  // documents, both are left active and reported — that needs a human to decide
  // which is canonical and to repoint the history, which is not a boot patch's
  // job. Deactivated rather than deleted, so the row is still there to explain
  // an old document if one turns up.
  // An explicit list of verified aliases, NOT a rule.
  //
  // A rule was tried and was wrong in both directions. Grouping by
  // (return_name, applies_to, frequency) treats PT_AP / PT_TS / PT_KA / PT_MH as
  // duplicates of each other — they share all three and differ only by
  // state_code — so it would have deactivated Professional Tax for three states,
  // and Labour Welfare Fund for four. In a compliance product, silently removing
  // a statutory item for a whole state is the worst thing this patch could do.
  //
  // It also would not have fixed the reported bug: the legacy rows predate the
  // applies_to column (added 2026-03-21 with DEFAULT 'BRANCH'), so they are
  // BRANCH while the FACT_ rows are FACTORY, and the two never group.
  //
  // No grouping key separates the real aliases from the state variants reliably,
  // so this does not try. These four codes were read out of the migrations and
  // confirmed by hand; anything else is left alone and merely reported.
  const REGISTER_ALIASES: Array<{ retire: string; keep: string }> = [
    { retire: 'ACCIDENT_REGISTER', keep: 'FACT_ACCIDENT_REGISTER' },
    { retire: 'OVERTIME_REGISTER', keep: 'FACT_OT_REGISTER' },
  ];
  try {
    const retired: string[] = [];
    for (const { retire, keep } of REGISTER_ALIASES) {
      // Retire only when the replacement is really there and really active, and
      // only when nothing points at the old code — compliance_documents
      // references registers by return_code, so retiring one that carries
      // history would orphan real uploads.
      const res = await ds.query(
        `UPDATE compliance_return_master t
            SET is_active = false
          WHERE t.return_code = $1
            AND t.is_active = true
            AND EXISTS (
              SELECT 1 FROM compliance_return_master k
               WHERE k.return_code = $2 AND k.is_active = true
            )
            AND NOT EXISTS (
              SELECT 1 FROM compliance_documents d WHERE d.return_code = $1
            )
          RETURNING t.return_code`,
        [retire, keep],
      );
      if ((Array.isArray(res) ? res.length : 0) > 0) retired.push(retire);
    }
    if (retired.length) {
      logger.log(
        `Schema patch: retired duplicate register(s) ${retired.join(', ')}`,
      );
    }

    // Report-only, and never acted on. state_code is in the grouping so the
    // per-state PT and LWF rows are not reported as duplicates of each other.
    const stuck = await ds.query(
      `SELECT return_name, applies_to, frequency, state_code,
              string_agg(return_code, ', ' ORDER BY return_code) AS codes
         FROM compliance_return_master
        WHERE is_active = true
        GROUP BY return_name, applies_to, frequency, state_code
       HAVING COUNT(*) > 1`,
    );
    for (const s of Array.isArray(stuck) ? stuck : []) {
      logger.warn(
        `Duplicate register active, needs a manual decision: ` +
          `"${s.return_name}" [${s.applies_to}/${s.frequency}/${s.state_code}] → ${s.codes}`,
      );
    }
  } catch (e: any) {
    logger.warn(`Schema patch duplicate registers skipped: ${e?.message}`);
  }

  // Separate block — payroll sheet tables must not be blocked by attendance index failures
  try {
    await ds.query(`CREATE TABLE IF NOT EXISTS contractor_payroll_sheets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      client_id UUID NOT NULL, branch_id UUID,
      month SMALLINT NOT NULL CHECK (month BETWEEN 1 AND 12),
      year SMALLINT NOT NULL CHECK (year BETWEEN 2020 AND 2100),
      status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED')),
      submitted_by UUID, submitted_at TIMESTAMPTZ,
      reviewed_by UUID, reviewed_at TIMESTAMPTZ, review_note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await ds.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS UQ_CPS_CLIENT_BRANCH_MONTH ON contractor_payroll_sheets (client_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), month, year)`,
    );
    await ds.query(
      `CREATE INDEX IF NOT EXISTS IDX_CPS_CLIENT_MONTH ON contractor_payroll_sheets (client_id, year, month)`,
    );
    await ds.query(`CREATE TABLE IF NOT EXISTS contractor_payroll_sheet_rows (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      sheet_id UUID NOT NULL REFERENCES contractor_payroll_sheets(id) ON DELETE CASCADE,
      contractor_employee_id UUID NOT NULL, employee_name VARCHAR(250) NOT NULL,
      designation VARCHAR(120), monthly_gross NUMERIC(12,2) NOT NULL DEFAULT 0,
      basic_da_pct SMALLINT NOT NULL DEFAULT 50, worked_days NUMERIC(6,2) NOT NULL DEFAULT 0,
      daily_rate NUMERIC(12,4) NOT NULL DEFAULT 0, earned_gross NUMERIC(12,2) NOT NULL DEFAULT 0,
      pf_basis NUMERIC(12,2) NOT NULL DEFAULT 0, pf_employee NUMERIC(12,2) NOT NULL DEFAULT 0,
      pf_employer NUMERIC(12,2) NOT NULL DEFAULT 0, esi_employee NUMERIC(12,2) NOT NULL DEFAULT 0,
      esi_employer NUMERIC(12,2) NOT NULL DEFAULT 0, net_pay NUMERIC(12,2) NOT NULL DEFAULT 0,
      ctc NUMERIC(12,2) NOT NULL DEFAULT 0,
      attendance_source VARCHAR(10) NOT NULL DEFAULT 'UPLOAD' CHECK (attendance_source IN ('UPLOAD','KIOSK','MIXED','NONE')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (sheet_id, contractor_employee_id))`);
    logger.log('Schema patch: contractor payroll sheet tables OK');
  } catch (e: any) {
    logger.warn(
      `Schema patch contractor payroll sheets skipped: ${e?.message}`,
    );
  }

  // Separate block — wage breakup tables independent of payroll sheet failures
  try {
    await ds.query(`CREATE TABLE IF NOT EXISTS contractor_wage_breakup_uploads (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      client_id UUID NOT NULL, branch_id UUID, uploaded_by UUID NOT NULL,
      month SMALLINT NOT NULL CHECK (month BETWEEN 1 AND 12),
      year SMALLINT NOT NULL CHECK (year BETWEEN 2020 AND 2100),
      rows_processed INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await ds.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS UQ_CWBU_CLIENT_BRANCH_MONTH ON contractor_wage_breakup_uploads (client_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), month, year)`,
    );
    await ds.query(`CREATE TABLE IF NOT EXISTS contractor_wage_breakup_rows (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      upload_id UUID NOT NULL REFERENCES contractor_wage_breakup_uploads(id) ON DELETE CASCADE,
      contractor_employee_id UUID NOT NULL, employee_name VARCHAR(250) NOT NULL,
      client_id UUID NOT NULL, month SMALLINT NOT NULL, year SMALLINT NOT NULL,
      basic NUMERIC(12,2) NOT NULL DEFAULT 0, da NUMERIC(12,2) NOT NULL DEFAULT 0,
      hra NUMERIC(12,2) NOT NULL DEFAULT 0, special_allowance NUMERIC(12,2) NOT NULL DEFAULT 0,
      other_allowances NUMERIC(12,2) NOT NULL DEFAULT 0, monthly_gross NUMERIC(12,2) NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (client_id, contractor_employee_id, month, year))`);
    logger.log('Schema patch: contractor wage breakup tables OK');
  } catch (e: any) {
    logger.warn(`Schema patch contractor wage breakup skipped: ${e?.message}`);
  }

  // AI document check reads the file: store what it read
  // (migrations/20261201_ai_document_check_extraction.sql).
  try {
    await ds.query(`ALTER TABLE ai_document_checks
      ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'CONTRACTOR',
      ADD COLUMN IF NOT EXISTS extracted_fields JSONB NULL,
      ADD COLUMN IF NOT EXISTS extraction_mode VARCHAR(20) NULL,
      ADD COLUMN IF NOT EXISTS summary TEXT NULL,
      ADD COLUMN IF NOT EXISTS file_sha256 VARCHAR(64) NULL,
      ADD COLUMN IF NOT EXISTS ai_model VARCHAR(100) NULL,
      ADD COLUMN IF NOT EXISTS created_by UUID NULL`);
    await ds.query(`CREATE INDEX IF NOT EXISTS idx_ai_doc_checks_source_doc
      ON ai_document_checks (source, document_id, created_at DESC)`);
    await ds.query(`CREATE INDEX IF NOT EXISTS idx_ai_doc_checks_pending_sha
      ON ai_document_checks (file_sha256, created_by)
      WHERE document_id IS NULL`);
    logger.log('Schema patch: ai_document_checks extraction columns OK');
  } catch (e: any) {
    logger.warn(`Schema patch ai_document_checks skipped: ${e?.message}`);
  }

  // Corrections re-uploaded before verification tasks existed: give the
  // assigned auditor a "Verify corrected audit document" task and close the
  // vendor's finished one. Idempotent: only NCs with no open auditor task.
  try {
    await ds.query(`
      WITH pending AS (
        SELECT nc.id AS nc_id, nc.document_name, a.assigned_auditor_id,
               a.client_id, a.branch_id
        FROM audit_non_compliances nc
        JOIN audits a ON a.id = nc.audit_id
        WHERE nc.status IN ('REUPLOADED', 'REVERIFICATION_PENDING')
          AND nc.closed_at IS NULL
          AND a.status NOT IN ('CANCELLED', 'CLOSED', 'COMPLETED')
          AND a.assigned_auditor_id IS NOT NULL
          AND ${actualAuditSql('a')}
          AND ${actualAuditNcDocumentSql('nc')}
          AND NOT EXISTS (
            SELECT 1 FROM system_tasks t
            WHERE t.reference_type = 'AUDIT_NON_COMPLIANCE'
              AND t.reference_id = nc.id AND t.assigned_role = 'AUDITOR'
              AND t.status NOT IN ('CLOSED', 'CANCELLED'))
      ), closed AS (
        UPDATE system_tasks t SET status = 'CLOSED', updated_at = NOW()
        FROM pending p
        WHERE t.reference_type = 'AUDIT_NON_COMPLIANCE'
          AND t.reference_id = p.nc_id AND t.assigned_role <> 'AUDITOR'
          AND t.status NOT IN ('CLOSED', 'CANCELLED')
        RETURNING t.id
      )
      INSERT INTO system_tasks (task_type, module, title, description,
        reference_id, reference_type, priority, assigned_role, assigned_user_id,
        client_id, branch_id, due_date, status, created_at, updated_at)
      SELECT 'AUDIT', 'AUDIT', 'Verify corrected audit document',
        'Review the corrected ' || COALESCE(p.document_name, 'document') || ' and accept or return it.',
        p.nc_id, 'AUDIT_NON_COMPLIANCE', 'HIGH', 'AUDITOR', p.assigned_auditor_id,
        p.client_id, p.branch_id, CURRENT_DATE + 3, 'OPEN', NOW(), NOW()
      FROM pending p
    `);
    logger.log('Schema patch: auditor verification tasks OK');
  } catch (e: any) {
    logger.warn(
      `Schema patch auditor verification tasks skipped: ${e?.message}`,
    );
  }

  // Payroll pre-release check tables. Mirrors
  // migrations/20261201_payroll_precheck.sql. Without them the release gate
  // fails closed (approvals refused), so this patch must run.
  try {
    await ds.query(`
      CREATE TABLE IF NOT EXISTS payroll_precheck_settings (
        client_id uuid PRIMARY KEY,
        settings jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_by uuid,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS payroll_precheck_results (
        run_kind varchar(20) NOT NULL CHECK (run_kind IN ('EMPLOYEE_RUN','CONTRACTOR_VERSION')),
        run_id uuid NOT NULL,
        client_id uuid NOT NULL,
        checked_at timestamptz NOT NULL DEFAULT now(),
        checked_by uuid,
        trigger varchar(20) NOT NULL,
        ai_status varchar(20),
        ai_message text,
        employees_checked integer NOT NULL DEFAULT 0,
        PRIMARY KEY (run_kind, run_id)
      );
      CREATE TABLE IF NOT EXISTS payroll_precheck_findings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        run_kind varchar(20) NOT NULL CHECK (run_kind IN ('EMPLOYEE_RUN','CONTRACTOR_VERSION')),
        run_id uuid NOT NULL,
        client_id uuid NOT NULL,
        fingerprint varchar(300) NOT NULL,
        signature varchar(300) NOT NULL,
        rule_code varchar(80) NOT NULL,
        severity varchar(10) NOT NULL CHECK (severity IN ('HIGH','MEDIUM','LOW')),
        source varchar(10) NOT NULL CHECK (source IN ('RULE','AI')),
        employee_code varchar(80),
        employee_name varchar(250),
        message text NOT NULL,
        explanation text,
        details jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_payroll_precheck_findings_run
        ON payroll_precheck_findings (run_kind, run_id);
      CREATE TABLE IF NOT EXISTS payroll_precheck_acks (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        run_kind varchar(20) NOT NULL CHECK (run_kind IN ('EMPLOYEE_RUN','CONTRACTOR_VERSION')),
        run_id uuid NOT NULL,
        client_id uuid NOT NULL,
        fingerprint varchar(300) NOT NULL,
        signature varchar(300) NOT NULL,
        rule_code varchar(80) NOT NULL,
        severity varchar(10) NOT NULL,
        employee_code varchar(80),
        reason text NOT NULL CHECK (length(trim(reason)) >= 10),
        acknowledged_by uuid NOT NULL,
        acknowledged_by_role varchar(30),
        acknowledged_by_name varchar(250),
        acknowledged_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (run_kind, run_id, fingerprint)
      );
    `);
    logger.log('Schema patch: payroll pre-release check OK');
  } catch (e: any) {
    logger.warn(
      `Schema patch payroll pre-release check skipped: ${e?.message}`,
    );
  }

  // Auditor AI co-pilot suggestion log (migrations/20261201_audit_copilot_suggestions.sql).
  try {
    for (const sql of AUDIT_PROGRAMME_DDL) await ds.query(sql);
    for (const sql of AUDIT_COPILOT_SUGGESTIONS_DDL) await ds.query(sql);
    logger.log('Schema patch: audit co-pilot suggestions OK');
  } catch (e: any) {
    logger.warn(
      `Schema patch audit co-pilot suggestions skipped: ${e?.message}`,
    );
  }

  try {
    await ensureMonthlyReportSchema(ds);
    logger.log('Schema patch: monthly reports OK');
  } catch (e: any) {
    logger.warn(`Schema patch monthly reports skipped: ${e?.message}`);
  }

  // Predictive "at risk next month" storage (migration 20261201_predictive_risk.sql).
  try {
    await ds.query(PREDICTIVE_RISK_DDL);
    logger.log('Schema patch: predictive risk tables OK');
  } catch (e: any) {
    logger.warn(`Schema patch predictive risk skipped: ${e?.message}`);
  }

  // No-code automation rules (migrations/20261201_automation_rules.sql).
  try {
    await ds.query(AUTOMATION_RULES_SCHEMA_SQL);
    logger.log('Schema patch: automation rules OK');
  } catch (e: any) {
    logger.warn(`Schema patch automation rules skipped: ${e?.message}`);
  }

  // Law-change tracker tables (also migrations/20261201_law_change_tracker.sql).
  try {
    for (const sql of LAW_TRACKER_SCHEMA_SQL) await ds.query(sql);
    logger.log('Schema patch: law-change tracker tables OK');
  } catch (e: any) {
    logger.warn(`Schema patch law-change tracker skipped: ${e?.message}`);
  }

  // ── Production env-var validation (fail-fast) ───────────────
  if (isProd) {
    if (!config.get<string>('JWT_SECRET')) {
      logger.error('✗ JWT_SECRET is required in production');
      throw new Error('JWT_SECRET is required in production');
    }
    if (!config.get<string>('AI_ENCRYPTION_KEY'))
      logger.warn(
        '⚠ AI_ENCRYPTION_KEY not set — AI features will use dev fallback key',
      );
    if (
      config.get<string>('EMAIL_ENABLED', '').toLowerCase() === 'true' &&
      !config.get<string>('SMTP_PASS')
    ) {
      logger.warn(
        '⚠ EMAIL_ENABLED=true but SMTP_PASS not set — emails will fail',
      );
    }
  }

  const port = config.get<number>('PORT', 3000);
  await app.listen(port, '0.0.0.0');
  logger.log(`Server running on http://0.0.0.0:${port}`);
}

// Surface bootstrap failures to stderr so CI/Docker logs capture them even
// when bufferLogs:true is enabled and the pino logger never gets wired up.
bootstrap().catch((err) => {
  console.error('[Bootstrap] FATAL:', err && (err.stack || err.message || err));
  process.exit(1);
});

// Catch silent killers: unhandled promise rejections and uncaught exceptions
// that occur during early bootstrap before Nest's logger is ready.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});
process.on('uncaughtException', (err) => {
  console.error(
    '[uncaughtException]',
    err && (err.stack || err.message || err),
  );
});
