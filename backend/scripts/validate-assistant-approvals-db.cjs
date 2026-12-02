// Disposable loopback database only. No .env, production services, SMTP, or FaceDesk access.
// Leave and nomination decisions through Ask StatCo's confirm protocol, and the
// same decisions through the approvals pages' shared functions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DataSource, EntitySchema, getMetadataArgsStorage } = require('typeorm');
const load = (file, key) => require('../dist/src/' + file)[key];
const Leave = load('ess/entities/leave-application.entity', 'LeaveApplicationEntity');
const Balance = load('ess/entities/leave-balance.entity', 'LeaveBalanceEntity');
const Ledger = load('ess/entities/leave-ledger.entity', 'LeaveLedgerEntity');
const Nomination = load('employees/entities/employee-nomination.entity', 'EmployeeNominationEntity');
const { AssistantActions } = require('../dist/src/assistant/assistant-actions');
const { PostgresActionStore } = require('../dist/src/assistant/assistant-action-store');
const { LeaveDecisionAction, NominationDecisionAction } = require('../dist/src/assistant/approval-actions');
const decisions = require('../dist/src/ess/approval-decisions');

const types = [Leave, Balance, Ledger, Nomination];
function schemaFor(target) {
  const meta = getMetadataArgsStorage();
  return new EntitySchema({ name: target.name, target, tableName: meta.tables.find(t => t.target === target).name,
    columns: Object.fromEntries(meta.columns.filter(c => c.target === target).map(c => {
      const generation = meta.generations.find(g => g.target === target && g.propertyName === c.propertyName);
      return [c.propertyName, { ...c.options, type: c.options.type || Reflect.getMetadata('design:type', target.prototype, c.propertyName),
        ...(generation ? { generated: generation.strategy } : {}), ...(c.mode === 'createDate' ? { createDate: true } : {}), ...(c.mode === 'updateDate' ? { updateDate: true } : {}) }];
    })) });
}
const database = 'assistant_approvals_test_' + Date.now();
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
      CREATE TABLE employees(id uuid PRIMARY KEY,name text,employee_code text);`);
    await db.query(fs.readFileSync(path.join(__dirname, '../migrations/20261202_assistant_action_proposals.sql'), 'utf8'));

    const client = randomUUID(), otherClient = randomUUID(), branch = randomUUID(), otherBranch = randomUUID(), employee = randomUUID();
    await db.query('INSERT INTO employees VALUES($1,$2,$3)', [employee, 'TEST ONLY Employee', 'TEST_ONLY_01']);
    const actors = {};
    const addUser = async (key, role, clientId, branches) => {
      const roleId = randomUUID(), id = randomUUID();
      await db.query('INSERT INTO roles VALUES($1,$2)', [roleId, role]);
      await db.query('INSERT INTO users VALUES($1,$2,$3,$4,NULL,true,NULL,$5,$6)', [id, roleId, clientId, branches.length ? 'BRANCH' : 'MASTER', key + '@example.invalid', 'TEST ONLY ' + key]);
      for (const b of branches) await db.query('INSERT INTO user_branches VALUES($1,$2)', [id, b]);
      actors[key] = { userId: id, sessionId: 'isolated-' + key };
    };
    await addUser('MASTER', 'CLIENT', client, []);
    await addUser('BRANCH', 'CLIENT', client, [branch]);
    await addUser('OTHER_BRANCH', 'CLIENT', client, [otherBranch]);
    await addUser('OTHER_CLIENT', 'CLIENT', otherClient, []);
    await addUser('CRM', 'CRM', client, []);

    const balances = db.getRepository(Balance), leaves = db.getRepository(Leave), ledger = db.getRepository(Ledger), noms = db.getRepository(Nomination);
    await balances.save({ employeeId: employee, clientId: client, year: 2026, leaveType: 'CL', opening: '10', accrued: '0', used: '0', lapsed: '0', available: '10' });
    const available = async () => Number((await balances.findOneByOrFail({ employeeId: employee, year: 2026, leaveType: 'CL' })).available);
    const newLeave = (days = 2) => leaves.save({ employeeId: employee, clientId: client, branchId: branch, leaveType: 'CL', fromDate: '2026-11-10', toDate: '2026-11-11', totalDays: String(days), status: 'SUBMITTED', appliedAt: new Date() });
    const newNomination = () => noms.save({ employeeId: employee, clientId: client, branchId: branch, nominationType: 'PF', status: 'SUBMITTED', submittedAt: new Date() });

    // The module check is a controlled fixture; ServiceEntitlementsService has its own tests.
    let hasModule = true;
    const entitled = async (clientId) => { assert.ok(clientId); return hasModule; };
    const engine = new AssistantActions(new PostgresActionStore(db), [new LeaveDecisionAction(entitled), new NominationDecisionAction(entitled)]);
    const prepare = (who, action, input) => engine.prepare(actors[who], action, input);
    const confirm = (who, proposal) => engine.confirm(actors[who], proposal.id);
    const change = (p, label) => p.preview.changes.find(c => c.label === label);

    // ── Leave: preview names the employee and shows the balance effect; nothing is written.
    let leave = await newLeave();
    let p = await prepare('BRANCH', 'leave.decide', { id: leave.id, decision: 'APPROVE', remarks: '' });
    assert.match(p.preview.summary, /Approve leave: TEST ONLY Employee · TEST_ONLY_01/);
    assert.deepEqual([change(p, 'Leave balance').before, change(p, 'Leave balance').after], ['10', '8']);
    assert.equal((await leaves.findOneByOrFail({ id: leave.id })).status, 'SUBMITTED');
    assert.equal(await available(), 10);

    // Who may decide: wrong role, wrong company, a branch user of another branch.
    await assert.rejects(prepare('CRM', 'leave.decide', { id: leave.id, decision: 'APPROVE', remarks: '' }), /Client approval access/);
    await assert.rejects(prepare('OTHER_CLIENT', 'leave.decide', { id: leave.id, decision: 'APPROVE', remarks: '' }), /client scope/);
    await assert.rejects(prepare('OTHER_BRANCH', 'leave.decide', { id: leave.id, decision: 'APPROVE', remarks: '' }), /branch scope/);
    // Input rules: a rejection needs its reason; nothing extra is accepted.
    await assert.rejects(prepare('BRANCH', 'leave.decide', { id: leave.id, decision: 'REJECT', remarks: '  ' }), /reason/);
    await assert.rejects(prepare('BRANCH', 'leave.decide', { id: leave.id, decision: 'APPROVE', remarks: '', clientId: otherClient }), /extra fields/);
    // The company lost the module after the preview: neither a new preview nor the pending confirmation runs.
    hasModule = false;
    await assert.rejects(prepare('BRANCH', 'leave.decide', { id: leave.id, decision: 'APPROVE', remarks: '' }), /not approved for employee compliance/);
    await assert.rejects(confirm('BRANCH', p), /not approved for employee compliance/);
    assert.equal((await leaves.findOneByOrFail({ id: leave.id })).status, 'SUBMITTED');
    assert.equal(await available(), 10);
    hasModule = true;
    // Another user cannot confirm someone else's proposal.
    await assert.rejects(confirm('MASTER', p), /not found/i);

    // Two confirmations at once: one debit, one ledger row, the same answer twice.
    const results = await Promise.all([confirm('BRANCH', p), confirm('BRANCH', p)]);
    assert.deepEqual(results[0], results[1]);
    assert.equal((await leaves.findOneByOrFail({ id: leave.id })).status, 'APPROVED');
    assert.equal((await leaves.findOneByOrFail({ id: leave.id })).approverUserId, actors.BRANCH.userId);
    assert.equal(await available(), 8);
    assert.equal(await ledger.countBy({ refId: leave.id }), 1);
    // Already decided: no second proposal.
    await assert.rejects(prepare('BRANCH', 'leave.decide', { id: leave.id, decision: 'REJECT', remarks: 'late' }), /SUBMITTED/);

    // Stale preview: the balance changed after the preview was shown.
    leave = await newLeave();
    p = await prepare('MASTER', 'leave.decide', { id: leave.id, decision: 'APPROVE', remarks: '' });
    await balances.update({ employeeId: employee, year: 2026, leaveType: 'CL' }, { available: '5' });
    await assert.rejects(confirm('MASTER', p), /Records changed/);
    assert.equal((await leaves.findOneByOrFail({ id: leave.id })).status, 'SUBMITTED');
    assert.equal(await available(), 5);

    // Decided on the approvals page in the meantime: the proposal can no longer run.
    p = await prepare('MASTER', 'leave.decide', { id: leave.id, decision: 'APPROVE', remarks: '' });
    await db.transaction(mgr => decisions.applyLeaveRejection(mgr, leave.id, actors.BRANCH.userId, 'page decision'));
    await assert.rejects(confirm('MASTER', p), /SUBMITTED/);
    assert.equal(await available(), 5);
    assert.equal(await ledger.countBy({ refId: leave.id }), 0);

    // Reject through the assistant: reason stored, balance untouched.
    leave = await newLeave();
    p = await prepare('MASTER', 'leave.decide', { id: leave.id, decision: 'REJECT', remarks: 'Month-end close' });
    assert.deepEqual([change(p, 'Leave balance').before, change(p, 'Leave balance').after], ['5', '5']);
    await confirm('MASTER', p);
    const rejected = await leaves.findOneByOrFail({ id: leave.id });
    assert.deepEqual([rejected.status, rejected.rejectionReason], ['REJECTED', 'Month-end close']);
    assert.equal(await available(), 5);

    // A failure after the claim rolls everything back, and the same proposal can be retried.
    leave = await newLeave(0);
    p = await prepare('MASTER', 'leave.decide', { id: leave.id, decision: 'APPROVE', remarks: '' });
    await assert.rejects(confirm('MASTER', p), /Invalid leave total days/);
    assert.equal((await leaves.findOneByOrFail({ id: leave.id })).status, 'SUBMITTED');
    assert.equal(await available(), 5);

    // The approvals page path (shared functions): a second approval debits nothing.
    leave = await newLeave(1);
    await db.transaction(mgr => decisions.applyLeaveApproval(mgr, leave, actors.MASTER.userId));
    await assert.rejects(db.transaction(mgr => decisions.applyLeaveApproval(mgr, leave, actors.MASTER.userId)), /SUBMITTED/);
    assert.equal(await available(), 4);

    // ── Nominations
    let nom = await newNomination();
    await assert.rejects(prepare('OTHER_BRANCH', 'nominations.decide', { id: nom.id, decision: 'APPROVE', remarks: '' }), /branch scope/);
    await assert.rejects(prepare('CRM', 'nominations.decide', { id: nom.id, decision: 'APPROVE', remarks: '' }), /Client approval access/);
    hasModule = false;
    await assert.rejects(prepare('BRANCH', 'nominations.decide', { id: nom.id, decision: 'APPROVE', remarks: '' }), /not approved for employee compliance/);
    hasModule = true;
    p = await prepare('BRANCH', 'nominations.decide', { id: nom.id, decision: 'APPROVE', remarks: '' });
    assert.match(p.preview.summary, /Approve PF nomination: TEST ONLY Employee/);
    assert.equal((await noms.findOneByOrFail({ id: nom.id })).status, 'SUBMITTED');
    const twice = await Promise.all([confirm('BRANCH', p), confirm('BRANCH', p)]);
    assert.deepEqual(twice[0], twice[1]);
    let saved = await noms.findOneByOrFail({ id: nom.id });
    assert.deepEqual([saved.status, saved.approvedByUserId, saved.rejectionReason], ['APPROVED', actors.BRANCH.userId, null]);

    nom = await newNomination();
    p = await prepare('MASTER', 'nominations.decide', { id: nom.id, decision: 'REJECT', remarks: 'Witness missing' });
    await confirm('MASTER', p);
    saved = await noms.findOneByOrFail({ id: nom.id });
    assert.deepEqual([saved.status, saved.rejectionReason], ['REJECTED', 'Witness missing']);
    await assert.rejects(db.transaction(mgr => decisions.applyNominationDecision(mgr, nom.id, 'APPROVE', actors.MASTER.userId)), /SUBMITTED/);

    // Every confirmed proposal left exactly one audit event.
    const [{ proposals, events }] = await db.query("SELECT (SELECT count(*) FROM assistant_action_proposals WHERE state='COMPLETED')::int AS proposals, (SELECT count(*) FROM assistant_action_events WHERE event='CONFIRMED')::int AS events");
    assert.equal(proposals, 4); assert.equal(events, 4);

    console.log('PASS: leave and nomination decisions — named previews, role/company/branch scope, service-module gate, single debit under concurrent confirmation, stale preview, decision made elsewhere, rollback, and the shared page path.');
  } finally {
    if (db?.isInitialized) await db.destroy();
    await adminDb.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await adminDb.destroy();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
