// Disposable loopback database only. No .env, production services, SMTP, or FaceDesk access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { DataSource, EntitySchema, getMetadataArgsStorage } = require('typeorm');
const load = (file, key) => require('../dist/src/' + file)[key];
const Audit = load('audits/entities/audit.entity', 'AuditEntity');
const { AuditAssignmentAction } = require('../dist/src/assistant/audit-assignment-action');
const { AuditListingService } = require('../dist/src/audits/audit-listing.service');
const { AttendanceApprovalAction } = require('../dist/src/assistant/attendance-approval-action');
const Run = load('payroll/entities/payroll-run.entity', 'PayrollRunEntity');
const RunEmployee = load('payroll/entities/payroll-run-employee.entity', 'PayrollRunEmployeeEntity');
const Assignment = load('payroll/entities/payroll-client-assignment.entity', 'PayrollClientAssignmentEntity');
const Employee = load('employees/entities/employee.entity', 'EmployeeEntity');
const Client = load('clients/entities/client.entity', 'ClientEntity');
const Attendance = load('attendance/entities/attendance.entity', 'AttendanceEntity');
const AttendanceLog = load('attendance/entities/attendance-audit-log.entity', 'AttendanceAuditLogEntity');
const Master = load('masters/entities/unit-compliance-master.entity', 'UnitComplianceMasterEntity');
const Task = load('compliance/entities/compliance-task.entity', 'ComplianceTask');
const Evidence = load('compliance/entities/compliance-evidence.entity', 'ComplianceEvidence');
const Item = load('compliance/entities/compliance-mcd-item.entity', 'ComplianceMcdItem');
const Notification = load('notifications/entities/notification.entity', 'NotificationEntity');
const Message = load('notifications/entities/notification-message.entity', 'NotificationMessageEntity');
const { AssistantActions } = require('../dist/src/assistant/assistant-actions');
const { PostgresActionStore } = require('../dist/src/assistant/assistant-action-store');
const { PayrollDraftAction } = require('../dist/src/assistant/payroll-draft-action');
const { PayrollDecisionAction } = require('../dist/src/assistant/payroll-decision-action');
const { AttendanceAction } = require('../dist/src/assistant/attendance-action');
const { ComplianceAction } = require('../dist/src/assistant/compliance-action');
const { AuditReviewAction, AdminItemAction } = require('../dist/src/assistant/governance-actions');
const { PayrollApprovalService } = require('../dist/src/payroll/payroll-approval.service');
const { AttendanceService } = require('../dist/src/attendance/attendance.service');
const { NotificationDigestService } = require('../dist/src/email/notification-digest.service');

const types = [Audit, Run, RunEmployee, Assignment, Employee, Client, Attendance, AttendanceLog, Master, Task, Evidence, Item, Notification, Message];
function schemaFor(target) {
  const meta = getMetadataArgsStorage();
  return new EntitySchema({ name: target.name, target, tableName: meta.tables.find(t => t.target === target).name,
    columns: Object.fromEntries(meta.columns.filter(c => c.target === target).map(c => {
      const generation = meta.generations.find(g => g.target === target && g.propertyName === c.propertyName);
      return [c.propertyName, { ...c.options, type: c.options.type || Reflect.getMetadata('design:type', target.prototype, c.propertyName),
        ...(generation ? { generated: generation.strategy } : {}), ...(c.mode === 'createDate' ? { createDate: true } : {}), ...(c.mode === 'updateDate' ? { updateDate: true } : {}) }];
    })) });
}
async function fixture(db, target, overrides) {
  const record = {};
  for (const c of db.getMetadata(target).columns) {
    if (c.isGenerated || c.isNullable || c.default !== undefined || c.isCreateDate || c.isUpdateDate) continue;
    record[c.propertyName] = c.enum ? c.enum[0] : c.type === 'uuid' ? randomUUID() : c.type === 'boolean' || c.type === Boolean ? false : ['int', 'integer', 'numeric', 'decimal', 'smallint', 'bigint', 'float', 'double precision'].includes(c.type) || c.type === Number ? 0 : c.type === 'date' ? '2026-11-01' : ['timestamp', 'timestamptz'].includes(c.type) || c.type === Date ? new Date() : ['json', 'jsonb'].includes(c.type) ? {} : 'TEST ONLY';
  }
  return db.getRepository(target).save({ ...record, ...overrides });
}
const database = 'assistant_modules_test_' + Date.now();
const base = { type: 'postgres', host: '127.0.0.1', port: Number(process.env.AUTOMATION_TEST_PORT || 55439), username: 'postgres', password: process.env.AUTOMATION_TEST_PASSWORD || undefined };
const adminDb = new DataSource({ ...base, database: 'postgres' });
let db;
async function main() {
  await adminDb.initialize(); await adminDb.query(`CREATE DATABASE "${database}"`);
  try {
    db = new DataSource({ ...base, database, uuidExtension: 'pgcrypto', entities: types.map(schemaFor), synchronize: true, extra: { max: 8 } });
    await db.initialize();
    await db.query(`CREATE TABLE roles(id uuid PRIMARY KEY,code text);
      CREATE TABLE users(id uuid PRIMARY KEY,role_id uuid,client_id uuid,user_type text,employee_id uuid,is_active boolean,deleted_at timestamptz,email text,name text);
      CREATE TABLE user_branches(user_id uuid,branch_id uuid);
      CREATE TABLE client_branches(id uuid PRIMARY KEY,clientid uuid,branchname text,isactive boolean,isdeleted boolean);
      CREATE TABLE client_assignments_current(client_id uuid,assigned_to_user_id uuid,assignment_type text);
      CREATE TABLE ai_risk_assessments(assessment_type text,input_data jsonb,expires_at timestamptz);
      CREATE TABLE client_monthly_comm_runs(id uuid DEFAULT gen_random_uuid(),status text,sent_at timestamptz NOT NULL DEFAULT now(),failure_reason text);
      CREATE TABLE registration_alerts(id uuid DEFAULT gen_random_uuid(),emailed boolean DEFAULT false,email_lease_until timestamptz);
      CREATE TABLE invoice_email_logs(id uuid DEFAULT gen_random_uuid(),pending_payment_id uuid,sent_status text,sent_at timestamptz,failure_reason text);
      CREATE TABLE pending_payment_followups(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),reminder_count int DEFAULT 0,last_reminder_sent_at timestamptz,last_reminder_status text,last_failure_reason text,amount numeric DEFAULT 0,status text DEFAULT 'PENDING');
      CREATE TABLE admin_digest_runs(status text,summary jsonb,error_message text);`);
    for (const file of ['20261202_assistant_action_proposals.sql', '20261128_recipient_notification_digests.sql']) {
      await db.query(fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8'));
    }
    const client = await fixture(db, Client, { clientName: 'TEST ONLY isolated client', isDeleted: false });
    const branch = randomUUID(), otherBranch = randomUUID();
    await db.query('INSERT INTO client_branches VALUES($1,$3,\'TEST ONLY branch\',true,false),($2,$3,\'TEST ONLY other branch\',true,false)', [branch, otherBranch, client.id]);
    const actors = {};
    for (const role of ['ADMIN', 'PAYROLL', 'CCO', 'CLIENT', 'CRM', 'CONTRACTOR', 'AUDITOR']) {
      const roleId = randomUUID(), id = randomUUID();
      await db.query('INSERT INTO roles VALUES($1,$2)', [roleId, role]);
      await db.query('INSERT INTO users VALUES($1,$2,$3,\'BRANCH\',NULL,true,NULL,$4,$5)', [id, roleId, client.id, role.toLowerCase() + '@example.invalid', 'TEST ONLY ' + role]);
      actors[role] = { userId: id, sessionId: 'isolated-' + role };
      await db.query('INSERT INTO user_branches VALUES($1,$2)', [id, branch]);
    }
    await db.query('INSERT INTO client_assignments_current VALUES($1,$2,\'CRM\')', [client.id, actors.CRM.userId]);
    await fixture(db, Assignment, { clientId: client.id, payrollUserId: actors.PAYROLL.userId, status: 'ACTIVE', endDate: null });
    const employee = await fixture(db, Employee, { clientId: client.id, branchId: branch, employeeCode: 'TEST_ONLY_01', name: 'TEST ONLY Employee', isActive: true, payrollCategory: 'REGULAR' });
    const otherEmployee = await fixture(db, Employee, { clientId: client.id, branchId: otherBranch, employeeCode: 'TEST_ONLY_02', name: 'TEST ONLY Other', isActive: true, payrollCategory: 'REGULAR' });
    let blockedPrecheck = false, leaveMismatch = false;
    // Domain approval service remains real. These two computation gates are controlled fixtures;
    // their full rule/attendance implementations are covered by the payroll regression suite.
    const processing = { leaveValidation: async () => ({ rows: leaveMismatch ? [{ status: 'MISMATCH', empCode: 'TEST_ONLY_01' }] : [] }), otValidation: async () => ({ rows: [] }) };
    const access = { assertClientAllowed: async (u, cid) => { if (cid !== client.id) throw new Error('outside client'); if (u.roleCode === 'PAYROLL' && !(await db.getRepository(Assignment).existsBy({ clientId: cid, payrollUserId: u.id, status: 'ACTIVE' }))) throw new Error('not assigned'); } };
    const precheck = { assertReleasable: async () => { if (blockedPrecheck) throw new Error('blocking HIGH finding'); } };
    const approval = new PayrollApprovalService(db.getRepository(Run), processing, access, db, precheck);
    const attendance = new AttendanceService(db.getRepository(Attendance), db.getRepository(Employee), {}, db.getRepository(AttendanceLog), db, {});
    const store = new PostgresActionStore(db);
    const engine = new AssistantActions(store, [new PayrollDraftAction(), new PayrollDecisionAction(approval), new AttendanceAction(attendance), new AttendanceApprovalAction(attendance), new AuditAssignmentAction(new AuditListingService(db.getRepository(Audit), null, null, null, db)), new ComplianceAction(), new AuditReviewAction(), new AdminItemAction()]);
    const prepare = (role, action, input) => engine.prepare(actors[role], action, input);
    const confirm = (role, proposal) => engine.confirm(actors[role], proposal.id);
    const draftInput = { clientId: client.id, periodYear: 2026, periodMonth: 11, payrollCategory: 'REGULAR', title: 'TEST ONLY November', recordScope: 'TEST', employeeIds: [employee.id] };
    let p = await prepare('PAYROLL', 'payroll.create-draft', draftInput);
    assert.equal(await db.getRepository(Run).count(), 0);
    const drafts = await Promise.all([confirm('PAYROLL', p), confirm('PAYROLL', p)]);
    assert.deepEqual(drafts[0], drafts[1]);
    const runId = drafts[0].recordIds[0];
    assert.equal(await db.getRepository(Run).count(), 1); assert.equal(await db.getRepository(RunEmployee).count(), 1);
    assert.equal((await db.getRepository(Run).findOneByOrFail({ id: runId })).status, 'DRAFT');
    await assert.rejects(prepare('CRM', 'payroll.create-draft', draftInput));
    await assert.rejects(prepare('PAYROLL', 'payroll.create-draft', draftInput), /already exists/);
    const payrollInput = { runId, decision: 'SUBMIT', recordScope: 'TEST', remarks: 'TEST ONLY ready' };
    await assert.rejects(prepare('PAYROLL', 'payroll.review-run', payrollInput), /PROCESSED/);
    // Fixture calculation result only; no engine calculation or salary/leave side effects.
    await db.getRepository(Run).update(runId, { status: 'PROCESSED' });
    leaveMismatch = true; await assert.rejects(prepare('PAYROLL', 'payroll.review-run', payrollInput), /mismatch/); leaveMismatch = false;
    p = await prepare('PAYROLL', 'payroll.review-run', payrollInput);
    await db.getRepository(RunEmployee).update({ runId }, { netPay: '123.00' });
    await assert.rejects(confirm('PAYROLL', p), /Records changed/);
    p = await prepare('PAYROLL', 'payroll.review-run', payrollInput);
    assert(p.preview.changes.some(c => c.label === 'Net pay' && c.after === '123.00'));
    blockedPrecheck = true; await assert.rejects(confirm('PAYROLL', p), /blocking HIGH/); blockedPrecheck = false;
    await confirm('PAYROLL', p);
    await assert.rejects(prepare('PAYROLL', 'payroll.review-run', { ...payrollInput, decision: 'APPROVE' }));
    p = await prepare('CCO', 'payroll.review-run', { ...payrollInput, decision: 'REJECT', remarks: 'TEST ONLY correction' }); await confirm('CCO', p);
    p = await prepare('PAYROLL', 'payroll.review-run', { ...payrollInput, decision: 'REVERT' }); await confirm('PAYROLL', p);
    await db.getRepository(Run).update(runId, { status: 'PROCESSED' });
    p = await prepare('PAYROLL', 'payroll.review-run', payrollInput); await confirm('PAYROLL', p);
    p = await prepare('CCO', 'payroll.review-run', { ...payrollInput, decision: 'APPROVE' }); await confirm('CCO', p);
    assert.equal((await db.getRepository(Run).findOneByOrFail({ id: runId })).status, 'APPROVED');
    const attendanceInput = { employeeId: employee.id, date: '2026-10-20', status: 'PRESENT', workedHours: 8, overtimeHours: 0, remarks: 'TEST ONLY manual entry' };
    p = await prepare('CLIENT', 'attendance.record-manual', attendanceInput);
    assert.equal(await db.getRepository(Attendance).count(), 0);
    let results = await Promise.all([confirm('CLIENT', p), confirm('CLIENT', p)]);
    assert.deepEqual(results[0], results[1]); assert.equal(await db.getRepository(Attendance).count(), 1);
    assert.equal(await db.getRepository(AttendanceLog).count(), 1);
    const attendanceId = results[0].recordIds[0];
    await db.getRepository(Attendance).update(attendanceId, { checkIn: '09:00:00', checkOut: '17:00:00' });
    for (const field of ['checkIn', 'checkOut']) {
      await assert.rejects(prepare('CLIENT', 'attendance.record-manual', { ...attendanceInput, [field]: null }), /valid action details/);
      // Simulate a proposal saved before the stricter validator was deployed.
      const oldProposal = await prepare('CLIENT', 'attendance.record-manual', attendanceInput);
      await db.query('UPDATE assistant_action_proposals SET input=input || $2::jsonb WHERE id=$1', [oldProposal.id, JSON.stringify({ [field]: null })]);
      await assert.rejects(confirm('CLIENT', oldProposal), /valid action details/);
      const unchanged = await db.getRepository(Attendance).findOneByOrFail({ id: attendanceId });
      assert.equal(unchanged.checkIn, '09:00:00'); assert.equal(unchanged.checkOut, '17:00:00');
    }
    p = await prepare('CLIENT', 'attendance.record-manual', attendanceInput);
    assert.equal(p.preview.changes.find(c => c.label === 'Check in').after, '09:00:00');
    await confirm('CLIENT', p);
    assert.equal((await db.getRepository(Attendance).findOneByOrFail({ id: attendanceId })).checkIn, '09:00:00');
    p = await prepare('CLIENT', 'attendance.record-manual', { ...attendanceInput, checkIn: '10:00', checkOut: '18:00' });
    assert.equal(p.preview.changes.find(c => c.label === 'Check in').after, '10:00');
    await confirm('CLIENT', p);
    const changedPunches = await db.getRepository(Attendance).findOneByOrFail({ id: attendanceId });
    assert.equal(changedPunches.checkIn, '10:00:00'); assert.equal(changedPunches.checkOut, '18:00:00');
    await assert.rejects(prepare('CLIENT', 'attendance.record-manual', { ...attendanceInput, employeeId: otherEmployee.id }), /scope/);
    await assert.rejects(prepare('CLIENT', 'attendance.record-manual', { ...attendanceInput, date: '2026-11-20' }), /already submitted or approved/);
    await db.getRepository(Attendance).update(attendanceId, { captureMethod: 'FACE', source: 'BIOMETRIC' });
    await assert.rejects(prepare('CLIENT', 'attendance.record-manual', attendanceInput), /FaceDesk/);
    await db.getRepository(Attendance).update(attendanceId, { captureMethod: 'MANUAL', source: 'MANUAL' });
    p = await prepare('CLIENT', 'attendance.record-manual', { ...attendanceInput, status: 'HALF_DAY', workedHours: 4 });
    const audit = store.audit.bind(store); store.audit = async () => { throw new Error('Test log failure'); };
    await assert.rejects(confirm('CLIENT', p), /Test log failure/);
    assert.equal(Number((await db.getRepository(Attendance).findOneByOrFail({ id: attendanceId })).workedHours), 8);
    store.audit = audit; await confirm('CLIENT', p);
    p = await prepare('CLIENT', 'attendance.approve-manual', { ids: [attendanceId] });
    assert.equal((await db.getRepository(Attendance).findOneByOrFail({ id: attendanceId })).approvalStatus, 'PENDING');
    results = await Promise.all([confirm('CLIENT', p), confirm('CLIENT', p)]); assert.deepEqual(results[0], results[1]);
    assert.equal((await db.getRepository(Attendance).findOneByOrFail({ id: attendanceId })).approvalStatus, 'APPROVED');
    await assert.rejects(prepare('CLIENT', 'attendance.approve-manual', { ids: [attendanceId] }), /pending/);
    await db.getRepository(Attendance).update(attendanceId, { captureMethod: 'FACE', source: 'BIOMETRIC', approvalStatus: 'PENDING' });
    await assert.rejects(prepare('CLIENT', 'attendance.approve-manual', { ids: [attendanceId] }), /manual/);
    const master = await fixture(db, Master, { code: 'TEST_ONLY_MASTER', name: 'TEST ONLY master', frequency: 'MONTHLY', isActive: true });
    const adminInput = { itemId: master.id, name: 'TEST ONLY revised', frequency: 'QUARTERLY', isActive: false };
    await assert.rejects(prepare('CRM', 'admin.configure-compliance-item', adminInput), /Admin/);
    p = await prepare('ADMIN', 'admin.configure-compliance-item', adminInput);
    await db.getRepository(Master).update(master.id, { name: 'TEST ONLY competing change' });
    await assert.rejects(confirm('ADMIN', p), /Records changed/);
    p = await prepare('ADMIN', 'admin.configure-compliance-item', adminInput); await confirm('ADMIN', p);
    assert.equal((await db.getRepository(Master).findOneByOrFail({ id: master.id })).frequency, 'QUARTERLY');
    const task = await fixture(db, Task, { clientId: client.id, branchId: branch, title: 'TEST ONLY compliance', description: '', assignedByUserId: actors.CRM.userId, assignedToUserId: null, status: 'PENDING' });
    const complianceInput = { taskId: task.id, decision: 'SUBMIT', recordScope: 'TEST', remarks: 'TEST ONLY evidence submission' };
    await assert.rejects(prepare('CLIENT', 'compliance.review-task', complianceInput), /Upload evidence/);
    await fixture(db, Evidence, { taskId: task.id, filePath: 'isolated-test.pdf' });
    p = await prepare('CLIENT', 'compliance.review-task', complianceInput); await confirm('CLIENT', p);
    p = await prepare('CRM', 'compliance.review-task', { ...complianceInput, decision: 'CORRECTION', remarks: 'TEST ONLY replace evidence' }); await confirm('CRM', p);
    assert.equal((await db.getRepository(Task).findOneByOrFail({ id: task.id })).remarks, 'TEST ONLY replace evidence');
    p = await prepare('CLIENT', 'compliance.review-task', complianceInput); await confirm('CLIENT', p);
    p = await prepare('CRM', 'compliance.review-task', { ...complianceInput, decision: 'APPROVE' }); await confirm('CRM', p);
    assert.equal((await db.getRepository(Task).findOneByOrFail({ id: task.id })).status, 'APPROVED');
    assert.equal(await db.getRepository(Notification).count(), 0);
    // The next fixture is operational-labelled ONLY inside this disposable database.
    const liveShape = await fixture(db, Task, { clientId: client.id, branchId: branch, title: 'Isolated operational-shape fixture', description: '', assignedByUserId: actors.CRM.userId, assignedToUserId: null, status: 'PENDING' });
    await fixture(db, Evidence, { taskId: liveShape.id, filePath: 'isolated-test.pdf' });
    p = await prepare('CLIENT', 'compliance.review-task', { ...complianceInput, taskId: liveShape.id, recordScope: 'ACTUAL' });
    await confirm('CLIENT', p);
    assert.equal(await db.getRepository(Notification).count(), 1);
    assert.equal(Number((await db.query('SELECT count(*) AS n FROM notification_email_events'))[0].n), 1);
    const digest = new NotificationDigestService(db);
    await digest.enqueue({ to: 'crm@example.invalid', category: 'Test', subject: 'Additional isolated update', title: 'Test', bodyHtml: 'Test only' });
    const due = new Date(Date.now() + 2 * 86400000); due.setUTCHours(5, 0, 0, 0);
    const mails = []; const send = async (to, subject, body) => { mails.push({ to, subject, body }); return { ok: true, messageId: 'isolated-mail' }; };
    await digest.flush(send, due); await digest.flush(send, due);
    assert.equal(mails.length, 1); assert(mails[0].subject.includes('2 updates'));
    const integrityFixture = fs.readFileSync(path.join(__dirname, 'test-audit-issued-integrity.cjs'), 'utf8').match(/await db.query\(`([\s\S]*?)`\);/);
    assert(integrityFixture, 'Issued report fixture schema is required');
    await db.query(integrityFixture[1].replace(/CREATE TABLE (clients|client_branches|users|audits)\([^;]+;/g, ''));

    await db.query(fs.readFileSync(path.join(__dirname, '../migrations/20261128_audit_report_publications.sql'), 'utf8'));
    await db.query(fs.readFileSync(path.join(__dirname, '../migrations/20261210c_audit_report_qa_reviews.sql'), 'utf8'));
    const auditId = randomUUID(), reportId = randomUUID();
    await fixture(db, Audit, { id: auditId, clientId: client.id, branchId: branch, auditCode: 'TEST-ACTION-PDF', auditType: 'FACTORY', periodCode: '2026-11', periodYear: 2026, status: 'SUBMITTED', score: 62, notes: 'TEST ONLY assistant fixture', assignedAuditorId: actors.AUDITOR.userId, createdByUserId: actors.CRM.userId });
    const assignInput = { auditId, assignedAuditorId: actors.AUDITOR.userId, recordScope: 'TEST' };
    await assert.rejects(prepare('ADMIN', 'audits.assign-auditor', assignInput), /CRM/);
    await assert.rejects(prepare('CRM', 'audits.assign-auditor', { ...assignInput, recordScope: 'ACTUAL' }), /scope/);
    await assert.rejects(prepare('CRM', 'audits.assign-auditor', { ...assignInput, assignedAuditorId: actors.CLIENT.userId }), /AUDITOR/);
    p = await prepare('CRM', 'audits.assign-auditor', assignInput); await confirm('CRM', p);
    assert.equal((await db.getRepository(Audit).findOneByOrFail({ id: auditId })).assignedAuditorId, actors.AUDITOR.userId);
    await db.getRepository(Audit).update(auditId, { status: 'CANCELLED' });
    await assert.rejects(prepare('CRM', 'audits.assign-auditor', assignInput), /reassigned/);
    await db.getRepository(Audit).update(auditId, { status: 'SUBMITTED' });
    await db.query("INSERT INTO audit_reports(id,audit_id,status,report_type,version_no,executive_summary,scope,methodology,findings,recommendations) VALUES($1,$2,'SUBMITTED','CLIENT',1,'TEST ONLY assessment','Isolated scope','Isolated method','Test findings','Test recommendations')", [reportId, auditId]);
    const reportInput = { auditId, reportId, decision: 'APPROVE', recordScope: 'TEST', remarks: 'TEST ONLY CRM approval' };
    await assert.rejects(prepare('ADMIN', 'audits.review-report', reportInput), /CRM/);
    p = await prepare('CRM', 'audits.review-report', reportInput);
    await db.query('DELETE FROM client_assignments_current');
    await assert.rejects(confirm('CRM', p), /not assigned/);
    await db.query('INSERT INTO client_assignments_current VALUES($1,$2,\'CRM\')', [client.id, actors.CRM.userId]);
    await confirm('CRM', p);
    p = await prepare('CRM', 'audits.review-report', { ...reportInput, decision: 'PUBLISH', remarks: 'TEST ONLY publication' });
    store.audit = async () => { throw new Error('Test publication log failure'); };
    await assert.rejects(confirm('CRM', p), /Test publication log failure/);
    assert.equal((await db.query('SELECT status FROM audit_reports WHERE id=$1', [reportId]))[0].status, 'APPROVED');
    assert.equal((await db.query('SELECT * FROM audit_report_publications')).length, 0);
    store.audit = audit;
    results = await Promise.all([confirm('CRM', p), confirm('CRM', p)]); assert.deepEqual(results[0], results[1]);
    const [publication] = await db.query('SELECT pdf,sha256,assessment_score FROM audit_report_publications WHERE report_id=$1', [reportId]);
    assert.equal(publication.pdf.subarray(0,4).toString(), '%PDF');
    assert.equal(createHash('sha256').update(publication.pdf).digest('hex'), publication.sha256);
    assert.equal(Number(publication.assessment_score), 62);
    assert.equal((await db.query("SELECT * FROM audit_logs WHERE snapshot->>'remarks'='TEST ONLY publication'")).length, 1);
    console.log('PASS: payroll draft/submission/rejection/reversion/approval gates, manual attendance and FaceDesk exclusion, Admin permission/staleness, compliance correction/resubmission/approval, atomic notifications, archived audit publication, rollback and duplicate confirmation.');
  } finally {
    if (db?.isInitialized) await db.destroy();
    if (!/^assistant_modules_test_\d+$/.test(database)) throw new Error('Unsafe cleanup target');
    await adminDb.query(`DROP DATABASE "${database}"`); await adminDb.destroy();
  }
}
main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
