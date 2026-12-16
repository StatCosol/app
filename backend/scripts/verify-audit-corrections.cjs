// Build first. Only connects to localhost and creates/drops its own disposable database.
// Minimal audit schemas exercise real TypeORM transactions/locks; delivery hooks are stubbed.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const {
  AdminReportsController,
} = require('../dist/src/admin/admin-reports.controller');
const { DataSource, EntitySchema } = require('typeorm');
const { AuditNcService } = require('../dist/src/audits/audit-nc.service');
const {
  AuditReportService,
} = require('../dist/src/audits/audit-report.service');
const { AuditEntity } = require('../dist/src/audits/entities/audit.entity');
const {
  AuditNonComplianceEntity,
} = require('../dist/src/audits/entities/audit-non-compliance.entity');
const {
  AuditResubmissionEntity,
} = require('../dist/src/audits/entities/audit-resubmission.entity');
const {
  AuditDocumentReviewEntity,
} = require('../dist/src/audits/entities/audit-document-review.entity');

const config = {
  host: '127.0.0.1',
  port: Number(process.env.AUDITXPERT_TEST_PORT || 55439),
  user: process.env.AUDITXPERT_TEST_USER || 'monthly_close_test',
  password: process.env.AUDITXPERT_TEST_PASSWORD,
  database: 'postgres',
};
const database = `auditxpert_regression_${randomUUID().replaceAll('-', '')}`;
const admin = new Client(config);
async function clearSample() {
  await ds.query(`INSERT INTO audit_report_qa_reviews(report_id,audit_id,client_id,version_no,citation_accuracy,evidence_clarity,brief_professionalism,verdict,reviewed_by)
  SELECT r.id,a.id,a.client_id,r.version_no,5,5,5,'BENCHMARK',gen_random_uuid() FROM audit_reports r JOIN audits a ON a.id=r.audit_id WHERE r.status='APPROVED'`);
}
const column = (name, type = 'text', nullable = true) => ({
  name,
  type,
  nullable,
});
const schema = (target, tableName, columns) =>
  new EntitySchema({
    target,
    name: target.name,
    tableName,
    columns: {
      id: { type: 'uuid', primary: true, generated: 'uuid' },
      ...columns,
    },
  });
const ds = new DataSource({
  ...config,
  username: config.user,
  database,
  type: 'postgres',
  synchronize: true,
  entities: [
    schema(AuditEntity, 'audits', {
      assignedAuditorId: column('assigned_auditor_id', 'uuid'),
      clientId: column('client_id', 'uuid'),
      status: column('status'),
    }),
    schema(AuditNonComplianceEntity, 'audit_non_compliances', {
      auditId: column('audit_id', 'uuid'),
      requestedToUserId: column('requested_to_user_id', 'uuid'),
      documentId: column('document_id', 'uuid'),
      sourceTable: column('source_table'),
      status: column('status'),
      remark: column('remark'),
      closedAt: column('closed_at', 'timestamptz'),
    }),
    schema(AuditResubmissionEntity, 'audit_resubmissions', {
      auditId: column('audit_id', 'uuid'),
      nonComplianceId: column('non_compliance_id', 'uuid'),
      documentId: column('document_id', 'uuid'),
      sourceTable: column('source_table'),
      filePath: column('file_path'),
      fileName: column('file_name'),
      mimeType: column('mime_type'),
      fileSize: column('file_size', 'bigint'),
      resubmittedBy: column('resubmitted_by', 'uuid'),
      resubmittedAt: {
        ...column('resubmitted_at', 'timestamptz'),
        default: () => 'CURRENT_TIMESTAMP',
      },
      createdAt: { ...column('created_at', 'timestamptz'), createDate: true },
      updatedAt: { ...column('updated_at', 'timestamptz'), updateDate: true },
      finalMark: column('final_mark'),
      auditorRemark: column('auditor_remark'),
      reviewedBy: column('reviewed_by', 'uuid'),
      reviewedAt: column('reviewed_at', 'timestamptz'),
    }),
    schema(AuditDocumentReviewEntity, 'audit_document_reviews', {
      auditId: column('audit_id', 'uuid'),
      documentId: column('document_id', 'uuid'),
      sourceTable: column('source_table'),
      complianceMark: column('compliance_mark'),
      auditorRemark: column('auditor_remark'),
      version: column('version', 'int'),
      reviewedBy: column('reviewed_by', 'uuid'),
      reviewedAt: column('reviewed_at', 'timestamptz'),
    }),
  ],
});
const auditor = { userId: randomUUID(), roleCode: 'AUDITOR' };
const vendor = { userId: randomUUID(), roleCode: 'CONTRACTOR' };
const crm = { userId: randomUUID(), roleCode: 'CRM' };
const auditId = randomUUID(),
  ncId = randomUUID(),
  documentId = randomUUID();
const file = {
  path: 'fictional-proof.pdf',
  originalname: 'fictional-proof.pdf',
  mimetype: 'application/pdf',
  size: 100,
};
const nc = Object.assign(Object.create(AuditNcService.prototype), {
  dataSource: ds,
  followUps: { enqueue: async () => 'sample-job', run: async () => 'SUCCEEDED' },
});
const auditRepo = () => ds.getRepository(AuditEntity);
const ncRepo = () => ds.getRepository(AuditNonComplianceEntity);
const resubRepo = () => ds.getRepository(AuditResubmissionEntity);
const reportService = (source) =>
  new AuditReportService(
    { findOne: ({ where }) => auditRepo().findOneBy(where) },
    {},
    source,
    { isClientAssignedToCrm: async () => true },
  );
async function reset() {
  await ds.query(
    'TRUNCATE audit_report_publications,clients,audit_observations,audits,audit_non_compliances,audit_resubmissions,audit_document_reviews,contractor_documents,audit_reports,audit_checklist_items,audit_item_reviews,audit_logs',
  );
  await auditRepo().save({
    id: auditId,
    assignedAuditorId: auditor.userId,
    clientId: randomUUID(),
    status: 'CORRECTION_PENDING',
  });
  await ds.query("INSERT INTO clients(id,client_name) SELECT client_id,'Synthetic client' FROM audits WHERE id=$1",[auditId]);
  await ncRepo().save({
    id: ncId,
    auditId,
    requestedToUserId: vendor.userId,
    documentId,
    sourceTable: 'contractor_documents',
    status: 'NC_RAISED',
    remark: 'Missing proof',
  });
  await ds.query(
    "INSERT INTO contractor_documents(id,status) VALUES($1,'REJECTED')",
    [documentId],
  );
}
let passed = 0;
async function test(name, run) {
  await reset();
  await run();
  passed++;
  console.log('PASS: ' + name);
}
async function main() {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${database}"`);
  await ds.initialize();
  await ds.query(
    'CREATE TABLE contractor_documents(id uuid PRIMARY KEY,status text NOT NULL,review_notes text,reviewed_by_user_id uuid,reviewed_at timestamptz)',
  );
  await ds.query(
    'CREATE TABLE audit_reports(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),audit_id uuid,status text,approved_by_user_id uuid,approved_date date,published_date date,updated_at timestamptz DEFAULT NOW(),created_at timestamptz DEFAULT NOW())',
  );
  const migration = readFileSync(
    join(__dirname, '../migrations/20260927_audit_report_hold.sql'),
    'utf8',
  );
  await ds.query(migration);
  await ds.query(migration);
  await ds.query(`CREATE TABLE audit_entry_sessions(audit_id uuid PRIMARY KEY,audit_mode text,submitted_at timestamptz)`);
  await ds.query(`CREATE TABLE audit_checklist_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),audit_id uuid,linked_doc_id uuid,linked_doc_table text,status text,remarks text,automated_remarks text,automation_reviewed boolean DEFAULT false,evidence_revision int DEFAULT 0,reviewed_by uuid,reviewed_at timestamptz,updated_at timestamptz);
    CREATE TABLE audit_item_reviews(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),item_id uuid);
    CREATE TABLE users(id uuid PRIMARY KEY,name text);
    CREATE TABLE audit_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),entity_type text,entity_id uuid,action text,performed_by uuid,snapshot jsonb,created_at timestamptz DEFAULT now());`);

  await ds.query(`
    ALTER TABLE audits ADD COLUMN notes text, ADD COLUMN branch_id uuid, ADD COLUMN contractor_user_id uuid, ADD COLUMN audit_code text, ADD COLUMN audit_type text, ADD COLUMN period_code text, ADD COLUMN score numeric, ADD COLUMN score_calculated_at timestamptz, ADD COLUMN submitted_at timestamptz;
    ALTER TABLE audit_reports ADD COLUMN report_type text DEFAULT 'CLIENT', ADD COLUMN version_no int DEFAULT 1, ADD COLUMN executive_summary text, ADD COLUMN scope text, ADD COLUMN methodology text, ADD COLUMN findings text, ADD COLUMN recommendations text, ADD COLUMN selected_observation_ids jsonb, ADD COLUMN finalized_at timestamptz;
    ALTER TABLE audit_checklist_items ADD COLUMN item_label text, ADD COLUMN sort_order int, ADD COLUMN created_at timestamptz;
    CREATE TABLE clients(id uuid PRIMARY KEY,client_name text,is_deleted boolean DEFAULT false);
    CREATE TABLE client_branches(id uuid PRIMARY KEY,branchname text);
    CREATE TABLE audit_observation_categories(id uuid PRIMARY KEY,name text);
    CREATE TABLE audit_observations(id uuid PRIMARY KEY,audit_id uuid,category_id uuid,sequence_number int,observation text,clause text,risk text,status text,recommendation text,consequences text,compliance_requirements text,elaboration text,evidence_file_paths text,created_at timestamptz);
    CREATE TABLE audit_item_evidence(id uuid,item_id uuid,file_name text,uploaded_role text,revision int,description text,location text,created_at timestamptz);
    CREATE TABLE audit_entry_answers(audit_id uuid,item_id text,answer text,status text,remarks text);
    CREATE TABLE audit_entry_evidence(audit_id uuid,item_id text,filename text,captured_at timestamptz,latitude double precision,longitude double precision,accuracy_m integer);
    CREATE TABLE audit_entry_voice_notes(audit_id uuid,item_id text,duration_s integer);
    CREATE TABLE audit_entry_site_checkins(audit_id uuid,user_id uuid,latitude double precision,longitude double precision,accuracy_m integer,checked_in_at timestamptz);
    CREATE TABLE system_tasks(reference_type text,reference_id uuid,status text,closed_at timestamptz,updated_at timestamptz);
    CREATE TABLE audit_entry_documents(audit_id uuid,item_id text,filename text,revision int,review_status text);
  `);
  await ds.query(readFileSync(join(__dirname,'../migrations/20261210c_audit_report_qa_reviews.sql'),'utf8'));
  await ds.query(readFileSync(join(__dirname,'../migrations/20261128_audit_report_publications.sql'),'utf8'));
  await test('missing upload cannot close an NC or audit', async () => {
    await assert.rejects(
      nc.reviewCorrectedDocument(auditor, ncId, 'COMPLIED'),
      /upload/,
    );
    assert.equal(
      (await auditRepo().findOneBy({ id: auditId })).status,
      'CORRECTION_PENDING',
    );
  });
  await test('simultaneous uploads create exactly one pending correction', async () => {
    const results = await Promise.allSettled([
      nc.uploadCorrectedFile(vendor, ncId, file),
      nc.uploadCorrectedFile(vendor, ncId, file),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(await resubRepo().count(), 1);
    assert.equal(
      (await auditRepo().findOneBy({ id: auditId })).status,
      'REVERIFICATION_PENDING',
    );
  });
  await test('legacy corrections preserve fieldwork decisions and refresh only legacy checkpoints', async () => {
    const legacy = randomUUID(), uploaded = randomUUID(), reviewed = randomUUID();
    for (const [id, revision] of [[legacy, 0], [uploaded, 1], [reviewed, 0]]) {
      await ds.query(`INSERT INTO audit_checklist_items(id,audit_id,linked_doc_id,linked_doc_table,status,remarks,evidence_revision)
        VALUES($1,$2,$3,'contractor_documents','NON_COMPLIED','Auditor site finding',$4)`, [id,auditId,documentId,revision]);
    }
    await ds.query('INSERT INTO audit_item_reviews(item_id) VALUES($1)',[reviewed]);
    await nc.uploadCorrectedFile(vendor, ncId, file);
    await nc.reviewCorrectedDocument(auditor, ncId, 'COMPLIED');
    const rows = await ds.query('SELECT * FROM audit_checklist_items');
    assert.equal(rows.find(r=>r.id===legacy).status,'COMPLIED');
    for(const id of [uploaded,reviewed]) {
      assert.equal(rows.find(r=>r.id===id).status,'NON_COMPLIED');
      assert.equal(rows.find(r=>r.id===id).remarks,'Auditor site finding');
    }
  });
  await test('simultaneous reviews cannot double-review the same upload', async () => {
    await nc.uploadCorrectedFile(vendor, ncId, file);
    const results = await Promise.allSettled([
      nc.reviewCorrectedDocument(auditor, ncId, 'COMPLIED'),
      nc.reviewCorrectedDocument(auditor, ncId, 'COMPLIED'),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(await ds.getRepository(AuditDocumentReviewEntity).count(), 1);
    assert.equal(
      (await auditRepo().findOneBy({ id: auditId })).status,
      'IN_PROGRESS',
    );
  });
  await test('simultaneous acceptance of the last two NCs returns to fieldwork without closing the audit', async () => {
    const second = randomUUID();
    await ncRepo().save({
      id: second,
      auditId,
      requestedToUserId: vendor.userId,
      status: 'NC_RAISED',
    });
    await nc.uploadCorrectedFile(vendor, ncId, file);
    await nc.uploadCorrectedFile(vendor, second, file);
    await Promise.all([
      nc.reviewCorrectedDocument(auditor, ncId, 'COMPLIED'),
      nc.reviewCorrectedDocument(auditor, second, 'COMPLIED'),
    ]);
    assert.equal(
      (await auditRepo().findOneBy({ id: auditId })).status,
      'IN_PROGRESS',
    );
    assert.equal(await ncRepo().countBy({ status: 'ACCEPTED' }), 2);
  });
  await test('rejection persists audit state and allows a new correction', async () => {
    await nc.uploadCorrectedFile(vendor, ncId, file);
    await nc.reviewCorrectedDocument(
      auditor,
      ncId,
      'NON_COMPLIED',
      'Missing signed proof',
    );
    assert.equal(
      (await auditRepo().findOneBy({ id: auditId })).status,
      'CORRECTION_PENDING',
    );
    assert.equal(
      (await resubRepo().findOneBy({ nonComplianceId: ncId })).finalMark,
      'NON_COMPLIED',
    );
    await nc.uploadCorrectedFile(vendor, ncId, file);
    await nc.reviewCorrectedDocument(auditor, ncId, 'COMPLIED');
    assert.equal(await ds.getRepository(AuditDocumentReviewEntity).count(), 2);
  });
  await test('database error rolls back every review write', async () => {
    await nc.uploadCorrectedFile(vendor, ncId, file);
    await ds.query(
      "CREATE FUNCTION fail_sample_review() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'sample history failure'; END $$ LANGUAGE plpgsql",
    );
    await ds.query(
      'CREATE TRIGGER fail_sample_review BEFORE INSERT ON audit_document_reviews FOR EACH ROW EXECUTE FUNCTION fail_sample_review()',
    );
    try {
      await assert.rejects(
        nc.reviewCorrectedDocument(
          auditor,
          ncId,
          'NON_COMPLIED',
          'Missing proof',
        ),
        /sample history failure/,
      );
      assert.equal(
        (await auditRepo().findOneBy({ id: auditId })).status,
        'REVERIFICATION_PENDING',
      );
      assert.equal(
        (await ncRepo().findOneBy({ id: ncId })).status,
        'REUPLOADED',
      );
      assert.equal(
        (await resubRepo().findOneBy({ nonComplianceId: ncId })).finalMark,
        null,
      );
      assert.equal(
        (await ds.query('SELECT status FROM contractor_documents'))[0].status,
        'REJECTED',
      );
    } finally {
      await ds.query(
        'DROP TRIGGER fail_sample_review ON audit_document_reviews',
      );
      await ds.query('DROP FUNCTION fail_sample_review()');
    }
  });
  await test('report hold survives reload and must be released before publishing', async () => {
    await auditRepo().update(auditId, {status:'SUBMITTED'});
    await ds.query(
      "INSERT INTO audit_reports(audit_id,status) VALUES($1,'SUBMITTED')",
      [auditId],
    );
    const reports = reportService(ds);
    await reports.holdReportForCrm(crm, auditId, 'Awaiting signed proof');
    assert.equal(
      (await reports.getReportStatusForCrm(crm, auditId)).held,
      true,
    );
    await assert.rejects(reports.publishReportForCrm(crm, auditId), /hold/);
    await reports.releaseReportHoldForCrm(crm, auditId);
    await reports.approveReportForCrm(crm, auditId);
    await assert.rejects(reports.publishReportForCrm(crm, auditId), /CCO sample/);
    await clearSample();
    await reports.publishReportForCrm(crm, auditId);
    assert.equal(
      (await reports.getReportStatusForCrm(crm, auditId)).status,
      'PUBLISHED',
    );
  });
  await test('a hold placed after approval reads is detected with real TypeORM SQL results', async () => {
    await auditRepo().update(auditId, {status:'SUBMITTED'});
    await ds.query(
      "INSERT INTO audit_reports(audit_id,status) VALUES($1,'SUBMITTED')",
      [auditId],
    );
    const reports = reportService({
      query: ds.query.bind(ds),
      transaction: async fn => {
        await ds.query('UPDATE audit_reports SET held_at=NOW() WHERE audit_id=$1',[auditId]);
        return ds.transaction(fn);
      },
    });
    await assert.rejects(
      reports.approveReportForCrm(crm, auditId),
      /hold/,
    );
    assert.equal(
      (await ds.query('SELECT status FROM audit_reports'))[0].status,
      'SUBMITTED',
    );
  });
  for (const action of ['approve', 'publish']) {
    await test(`admin ${action} rejects a concurrent CRM hold`, async () => {
      const status = action === 'approve' ? 'SUBMITTED' : 'APPROVED';
      const [report] = await ds.query(
        'INSERT INTO audit_reports(audit_id,status) VALUES($1,$2) RETURNING id',
        [auditId, status],
      );
      const controller = new AdminReportsController({
        query: ds.query.bind(ds),
        transaction: async fn => {
          await ds.query('UPDATE audit_reports SET held_at=NOW() WHERE id=$1',[report.id]);
          return ds.transaction(fn);
        },
      }, { notifyUser: async () => {} });
      await assert.rejects(
        action === 'approve'
          ? controller.approveAuditReport(report.id, crm)
          : controller.publishAuditReport(report.id),
        /hold/,
      );
      assert.equal(
        (
          await ds.query('SELECT status FROM audit_reports WHERE id=$1', [
            report.id,
          ])
        )[0].status,
        status,
      );
    });
  }
  await test('HTTP hold/release routing, admin transitions, role guards and corrected-review validation', async () => {
    const { Test } = require('@nestjs/testing');
    const { VersioningType } = require('@nestjs/common');
    const request = require('supertest');
    const { AuditsService } = require('../dist/src/audits/audits.service');
    const {
      CrmAuditsController,
      AuditorAuditsController,
    } = require('../dist/src/audits/audits.controller');
    const { JwtAuthGuard } = require('../dist/src/auth/jwt-auth.guard');
    const {
      BranchAccessService,
    } = require('../dist/src/auth/branch-access.service');
    const {
      AssignmentsService,
    } = require('../dist/src/assignments/assignments.service');
    const {
      AuditOutputEngineService,
    } = require('../dist/src/automation/services/audit-output-engine.service');
    const {
      NotificationsService,
    } = require('../dist/src/notifications/notifications.service');
    const {
      createGlobalValidationPipe,
    } = require('../dist/src/common/validators/global-validation-pipe');
    const facade = Object.assign(Object.create(AuditsService.prototype), {
      reportService: reportService(ds),
      ncService: nc,
      onModuleInit: async () => {},
    });
    const module = await Test.createTestingModule({
      controllers: [
        CrmAuditsController,
        AuditorAuditsController,
        AdminReportsController,
      ],
      providers: [
        { provide: AuditsService, useValue: facade },
        { provide: DataSource, useValue: ds },
        { provide: BranchAccessService, useValue: {} },
        { provide: AuditOutputEngineService, useValue: {} },
        {
          provide: NotificationsService,
          useValue: { notifyUser: async () => {} },
        },
        {
          provide: AssignmentsService,
          useValue: { isClientAssignedToAuditor: async () => true },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context) {
          const req = context.switchToHttp().getRequest();
          req.user =
            req.headers['x-test-role'] === 'AUDITOR'
              ? auditor
              : req.headers['x-test-role'] === 'ADMIN'
                ? { ...crm, roleCode: 'ADMIN' }
                : crm;
          return true;
        },
      })
      .compile();
    const app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(createGlobalValidationPipe());
    try {
      await app.listen(0, '127.0.0.1');
      const server = app.getHttpServer(),
        base = `/api/v1/crm/audits/${auditId}`;
      await ds.query(
        "INSERT INTO audit_reports(audit_id,status) VALUES($1,'SUBMITTED')",
        [auditId],
      );
      await request(server)
        .post(`${base}/report/hold`)
        .send({ remarks: 'Awaiting evidence' })
        .expect(201);
      assert.equal(
        (await request(server).get(`${base}/report-status`).expect(200)).body
          .held,
        true,
      );
      await request(server).post(`${base}/report/approve`).send({}).expect(400);
      const reportId = (await ds.query('SELECT id FROM audit_reports'))[0].id;
      const adminBase = `/api/v1/admin/reports/audit-reports/${reportId}`;
      await request(server)
        .patch(`${adminBase}/approve`)
        .set('x-test-role', 'ADMIN')
        .expect(400);
      await request(server)
        .post(`${base}/report/release-hold`)
        .set('x-test-role', 'AUDITOR')
        .send({})
        .expect(403);
      assert.equal(
        (
          await request(server)
            .post(`${base}/report/release-hold`)
            .send({})
            .expect(201)
        ).body.held,
        false,
      );
      await request(server)
        .patch(`${adminBase}/approve`)
        .set('x-test-role', 'ADMIN')
        .expect(200);
      await request(server)
        .post(`${base}/report/hold`)
        .send({ remarks: 'Hold before publication' })
        .expect(201);
      await request(server)
        .patch(`${adminBase}/publish`)
        .set('x-test-role', 'ADMIN')
        .expect(400);
      await request(server)
        .post(`${base}/report/release-hold`)
        .send({})
        .expect(201);
      await request(server).patch(`${adminBase}/publish`).set('x-test-role','ADMIN').expect(400);
      await clearSample();
      await request(server)
        .patch(`${adminBase}/publish`)
        .set('x-test-role', 'ADMIN')
        .expect(200);
      for (const body of [
        {},
        { decision: 'INVALID' },
        { decision: 'COMPLIED', remark: 42 },
      ]) {
        await request(server)
          .post(`/api/v1/auditor/audits/non-compliances/${ncId}/review`)
          .set('x-test-role', 'AUDITOR')
          .send(body)
          .expect(400);
      }
      assert.equal(
        (await ncRepo().findOneBy({ id: ncId })).status,
        'NC_RAISED',
      );
    } finally {
      await app.close();
    }
  });
  console.log(`RESULT: ${passed} real PostgreSQL/TypeORM checks passed`);
}
main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (ds.isInitialized) await ds.destroy();
    if (!/^auditxpert_regression_[0-9a-f]{32}$/.test(database))
      throw new Error('Unsafe cleanup target');
    await admin.query(`DROP DATABASE IF EXISTS "${database}"`).catch(() => {});
    await admin.end();
  });
