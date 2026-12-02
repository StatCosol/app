// Uses a new disposable LOCAL database; never reads application credentials or .env.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DataSource, EntitySchema, getMetadataArgsStorage } = require('typeorm');
const { HelpdeskTicketEntity: Ticket } = require('../dist/src/helpdesk/entities/helpdesk-ticket.entity');
const { HelpdeskMessageEntity: Message } = require('../dist/src/helpdesk/entities/helpdesk-message.entity');
const { HelpdeskService } = require('../dist/src/helpdesk/helpdesk.service');
const { HelpdeskAction, HelpdeskCreateAction } = require('../dist/src/assistant/helpdesk-actions');
const { AssistantActions } = require('../dist/src/assistant/assistant-actions');
const { PostgresActionStore } = require('../dist/src/assistant/assistant-action-store');
const { PreferenceAction, readPreferences } = require('../dist/src/assistant/preference-action');

// Production column metadata, without unrelated client/branch relation graphs.
function entity(target, tableName) {
  const meta = getMetadataArgsStorage();
  const columns = Object.fromEntries(meta.columns.filter(c => c.target === target).map(c => {
    const generation = meta.generations.find(g => g.target === target && g.propertyName === c.propertyName);
    return [c.propertyName, { ...c.options, ...(generation ? { generated: generation.strategy } : {}),
      ...(c.mode === 'createDate' ? { createDate: true } : {}), ...(c.mode === 'updateDate' ? { updateDate: true } : {}) }];
  }));
  return new EntitySchema({ name: target.name, target, tableName, columns });
}
const database = 'assistant_helpdesk_test_' + Date.now();
const base = { type: 'postgres', host: '127.0.0.1', port: Number(process.env.AUTOMATION_TEST_PORT || 55439), username: 'postgres', password: process.env.AUTOMATION_TEST_PASSWORD || undefined };
const admin = new DataSource({ ...base, database: 'postgres' });
let db;
async function main() {
  await admin.initialize();
  await admin.query(`CREATE DATABASE "${database}"`);
  try {
    // One connection also proves CRM assignment queries reuse the active transaction.
    db = new DataSource({ ...base, database, uuidExtension: 'pgcrypto', extra: { max: 1, connectionTimeoutMillis: 3000 },
      entities: [entity(Ticket, 'helpdesk_tickets'), entity(Message, 'helpdesk_messages')], synchronize: true });
    await db.initialize();
    await db.query(`CREATE TABLE roles(id uuid PRIMARY KEY, code text);
      CREATE TABLE users(id uuid PRIMARY KEY, role_id uuid, client_id uuid, user_type text, employee_id uuid, is_active boolean, deleted_at timestamptz);
      CREATE TABLE user_branches(user_id uuid, branch_id uuid);
      CREATE TABLE client_branches(id uuid, clientid uuid, isactive boolean, isdeleted boolean);
      CREATE TABLE client_assignments_current(client_id uuid, assigned_to_user_id uuid, assignment_type text);`);
    await db.query(fs.readFileSync(path.join(__dirname, '../migrations/20261202_assistant_action_proposals.sql'), 'utf8'));
    const clientId = randomUUID(), branch = randomUUID(), otherBranch = randomUUID();
    const crm = { userId: randomUUID(), sessionId: 'crm-test' }, client = { userId: randomUUID(), sessionId: 'branch-test' };
    for (const [actor, code] of [[crm, 'CRM'], [client, 'CLIENT']]) {
      const role = randomUUID();
      await db.query('INSERT INTO roles VALUES($1,$2)', [role, code]);
      await db.query('INSERT INTO users VALUES($1,$2,$3,$4,NULL,true,NULL)', [actor.userId, role, clientId, 'BRANCH']);
    }
    await db.query('INSERT INTO client_assignments_current VALUES($1,$2,\'CRM\')', [clientId, crm.userId]);
    await db.query('INSERT INTO client_branches VALUES($1,$3,true,false),($2,$3,true,false)', [branch, otherBranch, clientId]);
    await db.query('INSERT INTO user_branches VALUES($1,$2)', [client.userId, branch]);
    const repo = db.getRepository(Ticket), messages = db.getRepository(Message);
    const service = new HelpdeskService(repo, messages, {}, db);
    const store = new PostgresActionStore(db);
    const engine = new AssistantActions(store, [new HelpdeskAction(service, true), new HelpdeskAction(service, false), new HelpdeskCreateAction(service), new PreferenceAction()]);
    const creation = await engine.prepare(client, 'requests.create', { branchId: branch, isTest: true, category: 'COMPLIANCE', requestType: 'REGISTRATION_APPLY', priority: 'NORMAL', description: 'Isolated test request' });
    assert.equal(await repo.count(), 0);
    const created = await Promise.all([engine.confirm(client, creation.id), engine.confirm(client, creation.id)]);
    assert.equal(await repo.count(), 1);
    assert.equal(created[0].status, 'AWAITING_APPROVAL');
    assert.deepEqual(created[0], created[1]);
    const ticket = await repo.findOneByOrFail({ id: created[0].recordIds[0] });
    assert.equal(ticket.slaDueAt, null);
    const prepare = (actor, action, expectedStatus, extra = {}) => engine.prepare(actor, 'registrations.review-request', {
      ticketId: ticket.id, action, expectedStatus, recordScope: 'TEST', remarks: 'Isolated ' + action, ...extra });
    let p = await prepare(crm, 'REVIEW', 'OPEN');
    assert.equal((await repo.findOneByOrFail({ id: ticket.id })).status, 'OPEN');
    assert.equal(await messages.count(), 0);
    await Promise.all([engine.confirm(crm, p.id), engine.confirm(crm, p.id)]);
    assert.equal(await messages.count(), 1);
    p = await prepare(crm, 'CORRECTION', 'IN_PROGRESS');
    await engine.confirm(crm, p.id);
    await assert.rejects(prepare(client, 'RESUBMIT', 'AWAITING_CLIENT', { recordScope: 'ACTUAL' }));
    await assert.rejects(prepare(client, 'RESUBMIT', 'AWAITING_CLIENT', { remarks: ' ' }));
    await repo.update(ticket.id, { branchId: otherBranch });
    await assert.rejects(prepare(client, 'RESUBMIT', 'AWAITING_CLIENT'), /Branch is outside/);
    await repo.update(ticket.id, { branchId: branch });
    p = await prepare(client, 'RESUBMIT', 'AWAITING_CLIENT');
    const audit = store.audit.bind(store);
    store.audit = async () => { throw new Error('Test log failure'); };
    await assert.rejects(engine.confirm(client, p.id), /Test log failure/);
    assert.equal((await repo.findOneByOrFail({ id: ticket.id })).status, 'AWAITING_CLIENT');
    assert.equal(await messages.count(), 2);
    store.audit = audit;
    await engine.confirm(client, p.id);
    p = await prepare(crm, 'APPROVE', 'IN_PROGRESS');
    await db.query('DELETE FROM client_assignments_current');
    await assert.rejects(engine.confirm(crm, p.id), /Not assigned/);
    await db.query('INSERT INTO client_assignments_current VALUES($1,$2,\'CRM\')', [clientId, crm.userId]);
    await engine.confirm(crm, p.id);
    assert.equal((await repo.findOneByOrFail({ id: ticket.id })).status, 'RESOLVED');
    const saved = await messages.find({ order: { createdAt: 'ASC' } });
    assert.deepEqual(saved.map(m => m.message), ['REVIEW', 'CORRECTION', 'RESUBMIT', 'APPROVE'].map(a => `[${a}] Isolated ${a}`));
    assert.equal((await db.query('SELECT * FROM assistant_action_events')).length, 5);
    const support = await repo.save({ clientId, branchId: branch, isTest: true, category: 'GENERIC', description: 'Test support', status: 'RESOLVED', createdByUserId: client.userId });
    p = await engine.prepare(client, 'support.change-status', { ticketId: support.id, status: 'CLOSED' });
    await engine.confirm(client, p.id);
    assert.equal((await repo.findOneByOrFail({ id: support.id })).status, 'CLOSED');
    assert.equal(await repo.countBy({ isTest: false }), 0);
    p = await engine.prepare(client, 'preferences.set', { key: 'language', value: 'Telugu' });
    assert.deepEqual(await readPreferences(db.manager, client.userId), {});
    await engine.confirm(client, p.id);
    assert.deepEqual(await readPreferences(db.manager, client.userId), { language: 'Telugu' });
    assert.deepEqual(await readPreferences(db.manager, crm.userId), {});
    p = await engine.prepare(client, 'preferences.set', { key: 'detail', value: 'Detailed' });
    await db.query('UPDATE users SET client_id=$1 WHERE id=$2', [randomUUID(), client.userId]);
    assert.deepEqual(await readPreferences(db.manager, client.userId), {});
    await assert.rejects(engine.confirm(client, p.id), /Records changed/);
    await db.query('UPDATE users SET client_id=$1 WHERE id=$2', [clientId, client.userId]);
    p = await engine.prepare(client, 'preferences.set', { key: 'language', value: 'DEFAULT' });
    await engine.confirm(client, p.id);
    assert.deepEqual(await readPreferences(db.manager, client.userId), {});
    console.log('PASS: preferences require confirmation, remain user/client scoped, reject changed client scope and can be forgotten.');
    console.log('PASS: registration review/correction/resubmission/approval, remarks, one-connection scope checks, branch isolation, revoked assignment, concurrent duplicate confirmation, atomic rollback/retry, and support closure.');
  } finally {
    if (db?.isInitialized) await db.destroy();
    if (!/^assistant_helpdesk_test_\d+$/.test(database)) throw new Error('Unsafe cleanup target');
    await admin.query(`DROP DATABASE "${database}"`);
    await admin.destroy();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
