#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, '..', 'migrations');
loadEnv({ path: join(__dirname, '..', '.env') });

const serviceMigrationFiles = new Set([
  '20261206_audit_programmes.sql',
  // Audit finding -> checklist point link (also a boot patch in main.ts).
  '20261205_audit_observation_checklist_item.sql',
  '20261202_assistant_action_proposals.sql',
  '20261201_law_change_tracker.sql',
  '20261201_ai_document_check_extraction.sql',
  '20261130_minimum_wage_classification.sql',
  '20261216b_minimum_wage_notified_categories.sql',
  '20261129_notification_message_parent_compatibility.sql',
  '20261129_minimum_wage_applications.sql',
  '20261128_audit_report_publications.sql',
  '20261128_recipient_notification_digests.sql',
  // ESI ceiling exclusion marker; must exist before payroll reads employees.
  '20261126_employee_esi_ceiling_exclusion.sql',
  '20261123_registration_request_test_scope.sql',
  '20261122b_time_office_automation.sql',
  '20261122_time_office_roles.sql',
  '20261014_intern_enrollment_period.sql',
  '20261011_licence_manpower_renewal_alerts.sql',
  '20261009_employee_register_details.sql',
  '20261007_password_sessions_sales_counter.sql',
  '20261004_intern_payroll_cycle.sql',
  '20261001_register_generated_at.sql',
  '20261002_seven_state_register_applicability.sql',
  '20260929_invoice_delivery_recovery.sql',
  '20260928_audit_follow_up_jobs.sql',
  '20261011_news_source_change_identity.sql',
  '20260928_compliance_news_source_snapshots.sql',
  '20260928_seed_labour_fssai_news.sql',
  '20261019_compliance_notification_content.sql',
  '20260927_audit_report_hold.sql',
  '20260924_audit_checklist_remarks.sql',
  '20260926_client_communication_policies.sql',
  '20260920_register_jurisdiction.sql',
  '20260921_register_evidence.sql',
  '20260923_state_shops_registers.sql',
  '20260924_social_security_register_applicability.sql',
  '20260925_reviewed_register_applicability.sql',
  '20260914_contract_employee_bank_account.sql',
  '20260627_client_service_entitlements.sql',
  '20260628_client_module_pending_request_unique.sql',
  '20260628b_client_service_entitlement_checks.sql',
  '20260628c_client_service_jsonb_array_checks.sql',
  '20260628d_client_service_jsonb_module_checks.sql',
  '20260628e_client_service_review_state_checks.sql',
  '20260628f_client_service_review_note_checks.sql',
  '20260628g_client_service_approval_metadata_checks.sql',
  '20260628h_client_service_audit_note_checks.sql',
  '20260628i_client_service_nonempty_module_checks.sql',
  '20260629_mobile_attendance_devices_created_at_compat.sql',
  '20260703_mobile_attendance_device_soft_delete_compat.sql',
  '20260704_mobile_attendance_liveness_nonce_compat.sql',
  '20260704_mobile_attendance_enrollment_history_compat.sql',
  '20260704_mobile_attendance_enrollment_history_actor_fk_compat.sql',
  '20260704_mobile_attendance_punch_core_tables_compat.sql',
  '20260704_mobile_attendance_punch_columns_compat.sql',
  '20260704_mobile_attendance_punch_match_audit_compat.sql',
  '20260704z_mobile_attendance_punch_biometric_backfill.sql',
  '20260704_mobile_attendance_enrollment_branch_backfill.sql',
  '20260704_mobile_attendance_enrollment_branch_sync.sql',
  // FnF (PR #382): reason widen must run before the exited-employee backfill,
  // so files are applied in declared order, not alphabetical.
  '20260703_fnf_manual_override.sql',
  '20260703_auto_fnf_on_exit.sql',
  '20260703_button_endpoint_db_alignment.sql',
  // Face kiosk accuracy upgrade: multi-template gallery, punch review
  // workflow columns, per-client threshold overrides. Must run before a
  // backend image that writes the `decision` column deploys.
  '20260704_face_kiosk_accuracy_upgrade.sql',
  // FaceDesk V2 — new kiosk module schema (facedesk_* tables). Separate from
  // V1; must exist before the FaceDesk module handles any request.
  '20260707b_facedesk_v2_module.sql',
  // FaceDesk V2 — per-device admin PIN (single-device mode toggle).
  '20260711_facedesk_device_admin_pin.sql',
  // FaceDesk V2 — web-initiated enrollment tickets.
  '20260711b_facedesk_enroll_tickets.sql',
  // FaceDesk contractor punches: offline idempotency + shared review queue.
  '20260726_facedesk_contractor_punch_review.sql',
  // Accounts billing: invoice number width alignment.
  '20260708_accounts_billing_invoice_number_16.sql',
  // Preserve historical invoice numbers without relaxing new-number rules.
  '20260901_accounts_billing_legacy_invoice_numbers.sql',
  // Contractor attendance payroll generation tables.
  '20260722_contractor_attendance_payroll_generation.sql',
  // Versioned contractor payroll approval and independent verification.
  '20260913_contractor_payroll_authority.sql',
  '20260915_contractor_attendance_approval.sql',
  '20260916_contractor_rate_cards.sql',
  '20260917_payroll_document_checks.sql',
  '20260918_payroll_document_check_profiles.sql',
  // Contractor Sunday work C-off ledger (also a boot patch in main.ts).
  '20260926_contractor_comp_off.sql',
  // FaceDesk PIN-then-face 1:1 verification.
  '20260722b_facedesk_pin_verification.sql',
  // FaceDesk per-branch PIN uniqueness.
  '20260725_facedesk_pin_lookup_unique.sql',
  // FaceDesk contractor subject type on profiles/punches.
  '20260725b_facedesk_contractor_subject.sql',
  // FaceDesk review queue probe embedding column.
  '20260728_facedesk_review_probe_embedding.sql',
  // Accounts billing: linked Proforma -> Tax Invoice conversion columns.
  '20260731_proforma_tax_invoice_conversion.sql',
  // One-off, approved conversion of legacy Proforma STSINV/2627/0006.
  '20260731b_convert_legacy_proforma_0006.sql',
  // ACCOUNTS role for billing module.
  '20260808_accounts_role.sql',
  // CLRA contractor portal user link.
  '20260808_clra_contractor_user_link.sql',
  // FaceDesk kiosk offline queue depth telemetry.
  '20260809_facedesk_offline_queue_depth.sql',
  // FaceDesk per-client shift bounds for late/early reports.
  '20260809_facedesk_shift_settings.sql',
  // ESS/kiosk face re-enrollment approval workflow.
  '20260810_face_reenrollment_requests.sql',
  // Retire ESS Mobile Attendance client module entitlements.
  '20260809_retire_mobile_attendance_module.sql',
  // Deactivate employee mobile ESS enrollments and close pending reviews.
  '20260809b_retire_mobile_attendance_data.sql',
  // Azure Face API columns for FaceDesk duplicate detection.
  '20260811_facedesk_azure_face.sql',
  // Durable reminder receipts and one canonical renewal filing per expiry.
  '20260912_automation_delivery_dedup.sql',
  '20260912b_automation_control_center.sql',
  '20260912c_automation_expansion.sql',
  '20260912d_branch_document_expiry.sql',
  '20261014_unit_document_registration_link.sql',
  '20261023_audit_fieldwork.sql',
  '20261024_cancelled_audit_guard.sql',
  '20261024b_audit_action_approvals.sql',
  '20261104_statutory_audit_entry.sql',
  // CRM queries on single points of a submitted statutory checklist (new table).
  '20261211_statutory_entry_point_queries.sql',
  // Auditor's brief of the onsite artifact. A separate file on purpose: the
  // one above is already applied, and editing it fails the deploy on checksum drift.
  '20261209_statutory_entry_artifact_brief.sql',
  // Stored AI scrutiny drafts per statutory point (new table).
  '20261210_statutory_entry_ai_drafts.sql',
  // Cross-register AI check: one stored result per statutory audit (new table).
  '20261212b_statutory_entry_cross_checks.sql',
  // Submit/report guard: with a statutory checklist, an untouched older
  // workspace point no longer blocks. Replaces the function, not the file.
  '20261210b_fieldwork_guard_statutory_checklist.sql',
  // Indexes for the /uploads download check's stored-path lookups.
  '20261127_uploads_path_indexes.sql',
  // CCO quality reviews of published audit reports (new table).
  '20261210c_audit_report_qa_reviews.sql',
  // Physical audits: capture time/position on artifacts, site check-ins, voice notes.
  '20261212_statutory_entry_field_evidence.sql',
  // Contractor audits use the statutory checklist: widens the unit-type check.
  '20261211b_statutory_entry_contractor_unit_type.sql',
  // A point corrected after a CRM query changes the submitted score. Replaces
  // the function of 20261128_audit_report_publications.sql, not the file.
  '20261217_audit_query_correction_score.sql',
]);

const config = {
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASS || '',
  database: process.env.DB_NAME || 'statcompy',
  ssl:
    String(process.env.DB_SSL || '').toLowerCase() === 'true' ||
    process.env.DB_SSL_CA_PATH
      ? { rejectUnauthorized: false }
      : undefined,
};

const client = new pg.Client(config);

async function ensureMigrationTable() {
  await client.query(`
    CREATE TABLE IF NOT EXISTS sql_migrations (
      filename        TEXT PRIMARY KEY,
      checksum_sha256 TEXT NOT NULL,
      applied_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      execution_mode  VARCHAR(20) NOT NULL DEFAULT 'apply'
    );
  `);
}

async function applyMigration(filename) {
  const filePath = join(migrationsDir, filename);
  const content = await readFile(filePath);
  const checksum = createHash('sha256').update(content).digest('hex');

  const existing = await client.query(
    'SELECT checksum_sha256 FROM sql_migrations WHERE filename = $1',
    [filename],
  );

  if (existing.rows.length > 0) {
    const recorded = String(existing.rows[0].checksum_sha256 || '').trim();
    if (recorded && recorded !== checksum) {
      throw new Error(`checksum drift for ${filename}`);
    }
    console.log(`SKIP: ${filename}`);
    return;
  }

  console.log(`APPLY: ${filename}`);
  await client.query('BEGIN');
  try {
    await client.query(content.toString('utf8'));
    await client.query(
      `INSERT INTO sql_migrations (filename, checksum_sha256, execution_mode)
       VALUES ($1, $2, 'apply')`,
      [filename, checksum],
    );
    await client.query('COMMIT');
    console.log(`OK: ${filename}`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

async function verifyTables() {
  const { rows } = await client.query(`
    SELECT table_name
      FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name IN (
         'client_module_change_requests',
         'client_service_packages',
         'client_module_entitlements',
         'client_module_audit_logs'
       )
     ORDER BY table_name
  `);
  const found = rows.map((row) => row.table_name);
  if (found.length !== 4) {
    throw new Error(`service entitlement tables missing: ${found.join(', ')}`);
  }
  console.log(`Verified tables: ${found.join(', ')}`);
}

async function verifyMobileAttendanceDeviceCompat() {
  const { rows: tableRows } = await client.query(`
    SELECT to_regclass('public.mobile_attendance_devices') AS reg
  `);
  if (!tableRows[0]?.reg) {
    console.log('mobile_attendance_devices not present; device compatibility verification skipped.');
    return;
  }

  const { rows } = await client.query(`
    SELECT column_name
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'mobile_attendance_devices'
       AND column_name IN ('deleted_at', 'deletedAt', 'created_at', 'createdAt', 'registered_at', 'registeredAt')
  `);
  const columns = new Set(rows.map((row) => row.column_name));
  if (!columns.has('deleted_at') && !columns.has('deletedAt')) {
    throw new Error('mobile_attendance_devices missing deleted_at/deletedAt soft-delete column');
  }
  if (
    !columns.has('created_at') &&
    !columns.has('createdAt') &&
    !columns.has('registered_at') &&
    !columns.has('registeredAt')
  ) {
    throw new Error('mobile_attendance_devices missing created/registered timestamp column');
  }
  console.log('Verified mobile_attendance_devices soft-delete compatibility.');
}

async function verifyMobileAttendanceLivenessNonceCompat() {
  const { rows: tableRows } = await client.query(`
    SELECT to_regclass('public.face_liveness_nonces') AS reg
  `);
  if (!tableRows[0]?.reg) {
    console.log('face_liveness_nonces not present; liveness nonce compatibility verification skipped.');
    return;
  }

  const { rows } = await client.query(`
    SELECT column_name
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'face_liveness_nonces'
       AND column_name IN ('employee_id', 'contractor_employee_id', 'subject_id', 'client_id', 'branch_id')
       AND is_nullable = 'NO'
  `);
  if (rows.length > 0) {
    throw new Error(
      `face_liveness_nonces legacy columns still NOT NULL: ${rows
        .map((row) => row.column_name)
        .join(', ')}`,
    );
  }
  console.log('Verified face_liveness_nonces liveness challenge compatibility.');
}

async function verifyMobileAttendanceEnrollmentHistoryCompat() {
  const { rows: tableRows } = await client.query(`
    SELECT to_regclass('public.face_enrollment_history') AS reg
  `);
  if (!tableRows[0]?.reg) {
    console.log('face_enrollment_history not present; enrollment history compatibility verification skipped.');
    return;
  }

  const requiredColumns = [
    'contractor_employee_id',
    'reason',
    'embedding_model',
    'actor_user_id',
    'created_at',
  ];
  const { rows } = await client.query(
    `
    SELECT column_name
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'face_enrollment_history'
       AND column_name = ANY($1::text[])
    `,
    [requiredColumns],
  );
  const found = new Set(rows.map((row) => row.column_name));
  const missing = requiredColumns.filter((column) => !found.has(column));
  if (missing.length > 0) {
    throw new Error(
      `face_enrollment_history missing current columns: ${missing.join(', ')}`,
    );
  }
  const { rows: actorFkRows } = await client.query(`
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      JOIN pg_attribute att
        ON att.attrelid = rel.oid
       AND att.attnum = ANY(con.conkey)
     WHERE nsp.nspname = 'public'
       AND rel.relname = 'face_enrollment_history'
       AND con.contype = 'f'
       AND att.attname = 'actor_user_id'
  `);
  if (actorFkRows.length > 0) {
    throw new Error(
      `face_enrollment_history actor_user_id still has foreign keys: ${actorFkRows
        .map((row) => row.conname)
        .join(', ')}`,
    );
  }
  console.log('Verified face_enrollment_history kiosk enrollment compatibility.');
}

async function verifyMobileAttendancePunchMatchAuditCompat() {
  const requiredByTable = {
    mobile_attendance_punches: [
      'id',
      'client_id',
      'branch_id',
      'device_id',
      'employee_id',
      'direction',
      'punch_time',
      'match_score',
      'match_cosine',
      'match_threshold',
      'match_margin',
      'match_margin_threshold',
      'second_best_subject_type',
      'second_best_subject_id',
      'second_best_cosine',
      'gallery_size',
      'liveness_score',
      'liveness_challenge_type',
      'liveness_challenge_passed_at',
      'liveness_nonce',
      'embedding_model',
      'photo_url',
      'capture_lat',
      'capture_lng',
      'ip',
      'user_agent',
      'is_mock_location',
      'is_rooted',
      'offline_sync',
      'created_at',
    ],
    contractor_biometric_punches: [
      'id',
      'client_id',
      'branch_id',
      'device_id',
      'contractor_employee_id',
      'direction',
      'punch_time',
      'match_score',
      'match_cosine',
      'match_threshold',
      'match_margin',
      'match_margin_threshold',
      'second_best_subject_type',
      'second_best_subject_id',
      'second_best_cosine',
      'gallery_size',
      'liveness_score',
      'liveness_challenge_type',
      'liveness_challenge_passed_at',
      'liveness_nonce',
      'embedding_model',
      'photo_url',
      'capture_lat',
      'capture_lng',
      'ip',
      'user_agent',
      'is_mock_location',
      'is_rooted',
      'offline_sync',
      'created_at',
    ],
  };

  for (const [tableName, requiredColumns] of Object.entries(requiredByTable)) {
    const { rows: tableRows } = await client.query(
      `SELECT to_regclass($1) AS reg`,
      [`public.${tableName}`],
    );
    if (!tableRows[0]?.reg) {
      throw new Error(`${tableName} table is missing`);
    }

    const { rows } = await client.query(
      `
      SELECT column_name
        FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = $1
         AND column_name = ANY($2::text[])
      `,
      [tableName, requiredColumns],
    );
    const found = new Set(rows.map((row) => row.column_name));
    const missing = requiredColumns.filter((column) => !found.has(column));
    if (missing.length > 0) {
      throw new Error(
        `${tableName} missing punch match audit columns: ${missing.join(', ')}`,
      );
    }
  }
  console.log('Verified mobile attendance punch match audit compatibility.');
}

try {
  console.log('=== Apply service entitlement migrations ===');
  console.log(`Database: ${config.database} @ ${config.host}:${config.port}`);
  await client.connect();
  await ensureMigrationTable();

  const presentFiles = new Set(await readdir(migrationsDir));
  const missing = [...serviceMigrationFiles].filter(
    (filename) => !presentFiles.has(filename),
  );
  if (missing.length > 0) {
    throw new Error(`missing migration files: ${missing.join(', ')}`);
  }

  // Apply in declared order (dependencies may not sort alphabetically).
  for (const filename of serviceMigrationFiles) {
    await applyMigration(filename);
  }

  await verifyTables();
  await verifyMobileAttendanceDeviceCompat();
  await verifyMobileAttendanceLivenessNonceCompat();
  await verifyMobileAttendanceEnrollmentHistoryCompat();
  await verifyMobileAttendancePunchMatchAuditCompat();
  console.log('Service entitlement migrations are up to date.');
} catch (err) {
  console.error(err?.stack || err?.message || err);
  process.exit(1);
} finally {
  await client.end();
}
