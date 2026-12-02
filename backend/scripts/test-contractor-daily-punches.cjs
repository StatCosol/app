// Disposable loopback schema only; never reads production configuration or sends notifications.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { ContractorDailyPunchesService } = require('../dist/src/contractor/contractor-daily-punches.service');
const url = new URL(process.env.CONTRACTOR_PUNCH_TEST_DB_URL || 'postgresql://postgres@127.0.0.1:55439/postgres');
assert(['127.0.0.1', 'localhost'].includes(url.hostname));
const schema = 'contractor_daily_' + Date.now();
const admin = new DataSource({ type: 'postgres', url: url.href });
let db;
async function main() {
  await admin.initialize(); await admin.query('CREATE SCHEMA ' + schema);
  try {
    db = new DataSource({ type: 'postgres', url: url.href, extra: { options: '-c search_path=' + schema } }); await db.initialize();
    await db.query(`CREATE TABLE roles(id uuid PRIMARY KEY,code text);
      CREATE TABLE users(id uuid PRIMARY KEY,client_id uuid,role_id uuid,is_active boolean DEFAULT true,deleted_at timestamptz);
      CREATE TABLE client_branches(id uuid PRIMARY KEY,clientid uuid,branchname text,isactive boolean DEFAULT true,isdeleted boolean DEFAULT false);
      CREATE TABLE branch_contractor(contractor_user_id uuid,client_id uuid,branch_id uuid);
      CREATE TABLE contractor_employees(id uuid PRIMARY KEY,client_id uuid,branch_id uuid,contractor_user_id uuid,name text,employee_code text,date_of_joining date,date_of_exit date,is_active boolean DEFAULT true,status text DEFAULT 'ACTIVE');
      CREATE TABLE contractor_biometric_punches(id uuid PRIMARY KEY,client_id uuid,branch_id uuid,contractor_employee_id uuid,punch_time timestamptz,direction text,decision text,device_id uuid,match_score numeric,match_cosine numeric,embedding_model text,photo_url text);`);
    const [client, foreignClient, vendor, otherVendor, foreignVendor, role, branch, secondBranch, foreignBranch, worker, noPunchWorker, otherWorker, foreignWorker] = Array.from({ length: 13 }, () => randomUUID());
    await db.query("INSERT INTO roles VALUES($1,'CONTRACTOR')", [role]);
    for (const [id, cid] of [[vendor, client], [otherVendor, client], [foreignVendor, foreignClient]])
      await db.query('INSERT INTO users(id,client_id,role_id) VALUES($1,$2,$3)', [id, cid, role]);
    for (const [id, cid, name] of [[branch, client, 'TEST branch A'], [secondBranch, client, 'TEST branch B'], [foreignBranch, foreignClient, 'TEST foreign']])
      await db.query('INSERT INTO client_branches(id,clientid,branchname) VALUES($1,$2,$3)', [id, cid, name]);
    await db.query('INSERT INTO branch_contractor VALUES($1,$2,$3),($1,$2,$4),($5,$2,$3),($6,$7,$8)', [vendor, client, branch, secondBranch, otherVendor, foreignVendor, foreignClient, foreignBranch]);
    for (const [id, cid, bid, vid, name] of [[worker, client, branch, vendor, 'A TEST worker'], [noPunchWorker, client, secondBranch, vendor, 'B TEST no punches'], [otherWorker, client, branch, otherVendor, 'PRIVATE other vendor'], [foreignWorker, foreignClient, foreignBranch, foreignVendor, 'PRIVATE foreign client']])
      await db.query('INSERT INTO contractor_employees(id,client_id,branch_id,contractor_user_id,name,employee_code,date_of_joining) VALUES($1,$2,$3,$4,$5,$5,\'2026-01-01\')', [id, cid, bid, vid, name]);
    async function punch(wid, cid, bid, time, direction, decision = 'AUTO') {
      await db.query('INSERT INTO contractor_biometric_punches(id,contractor_employee_id,client_id,branch_id,punch_time,direction,decision,device_id,photo_url) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)', [randomUUID(), wid, cid, bid, time, direction, decision, randomUUID(), 'PRIVATE-photo-not-for-response']);
    }
    await punch(worker, client, null, '2026-12-01T18:29:59Z', 'OUT'); // previous IST day
    await punch(worker, client, branch, '2026-12-01T18:30:00Z', 'IN'); // start inclusive
    await punch(worker, client, branch, '2026-12-02T02:30:00Z', 'OUT');
    await punch(worker, client, branch, '2026-12-02T03:30:00Z', 'IN'); // last entry remains open
    await punch(worker, client, branch, '2026-12-02T10:30:00Z', 'OUT', 'REVIEW');
    await punch(worker, client, branch, '2026-12-02T18:30:00Z', 'OUT'); // next IST day excluded
    await punch(worker, foreignClient, branch, '2026-12-02T12:30:00Z', 'OUT'); // mismatched tenant
    await punch(worker, client, secondBranch, '2026-12-02T12:30:00Z', 'OUT'); // mismatched branch
    await punch(otherWorker, client, branch, '2026-12-02T03:30:00Z', 'IN');
    const snapshot = async () => JSON.stringify(await db.query('SELECT * FROM contractor_biometric_punches ORDER BY id'));
    const before = await snapshot();
    const svc = new ContractorDailyPunchesService(db);
    const user = { id: vendor, userId: vendor, clientId: client, roleCode: 'CONTRACTOR' };
    let result = await svc.list(user, '2026-12-02');
    assert.equal(result.total, 2); assert.equal(result.branches.length, 2);
    assert.equal(result.data[0].punches.length, 4);
    assert.equal(result.data[0].punches[0].time, '00:00:00');
    assert.deepEqual(result.data[0].flags, ['Missing OUT']);
    assert.deepEqual(result.data[1].flags, ['No accepted punches']);
    assert(!JSON.stringify(result).includes('PRIVATE')); assert(!JSON.stringify(result).includes('photo_url'));
    const activeRoster = result;
    // An unapproved deletion request must not hide an active worker or their evidence.
    await db.query("UPDATE contractor_employees SET status='PENDING_DELETE' WHERE id=$1", [worker]);
    assert.deepEqual(await svc.list(user, '2026-12-02'), activeRoster);
    const pendingBranch = await svc.list(user, '2026-12-02', branch);
    assert.equal(pendingBranch.total, 1);
    assert.deepEqual(pendingBranch.data[0], activeRoster.data[0]);
    assert.equal((await svc.list({ ...user, id: otherVendor, userId: otherVendor }, '2026-12-02')).data.some(r => r.id === worker), false);
    await db.query('UPDATE contractor_employees SET is_active=false WHERE id=$1', [worker]);
    assert.equal((await svc.list(user, '2026-12-02')).total, 1, 'Inactive pending-deletion workers stay excluded');
    await db.query("UPDATE contractor_employees SET status='ACTIVE',is_active=true WHERE id=$1", [worker]);
    assert.deepEqual(await svc.list(user, '2026-12-02'), activeRoster, 'Rejected deletion restores the same visible evidence');
    result = await svc.list(user, '2026-12-02', secondBranch); assert.equal(result.total, 1); assert.equal(result.data[0].id, noPunchWorker);
    await assert.rejects(svc.list(user, '2026-12-02', foreignBranch), /outside/);
    assert.equal((await svc.list({ ...user, clientId: foreignClient }, '2026-12-02')).total, 0);
    assert.equal((await svc.list({ ...user, id: otherVendor, userId: otherVendor }, '2026-12-02')).data[0].id, otherWorker);
    assert.equal(await snapshot(), before, 'Reads must not change source punches');
    await db.query('DELETE FROM branch_contractor WHERE contractor_user_id=$1 AND branch_id=$2', [vendor, secondBranch]);
    await assert.rejects(svc.list(user, '2026-12-02', secondBranch), /outside/);
    assert.equal((await svc.list(user, '2026-12-02')).total, 1);
    for (let n = 0; n < 52; n++) await db.query('INSERT INTO contractor_employees(id,client_id,branch_id,contractor_user_id,name,date_of_joining) VALUES($1,$2,$3,$4,$5,\'2026-01-01\')', [randomUUID(), client, branch, vendor, 'TEST pagination ' + String(n).padStart(2,'0')]);
    result = await svc.list(user, '2026-12-02'); assert.equal(result.total, 53); assert.equal(result.data.length, 50); assert(result.hasMore);
    const next = await svc.list(user, '2026-12-02', undefined, 50); assert.equal(next.data.length, 3); assert(!next.hasMore);
    assert(!next.data.some(r => result.data.some(p => r.id === p.id)));
    await db.query("UPDATE contractor_employees SET status='LEFT',is_active=false,date_of_exit='2026-12-01' WHERE id=$1", [worker]);
    assert.equal((await svc.list(user, '2026-12-02')).total, 52);
    assert.equal((await svc.list(user, '2026-12-01')).total, 53);
    await db.query('UPDATE users SET is_active=false WHERE id=$1', [vendor]);
    assert.equal((await svc.list(user, '2026-12-02')).total, 0);
    console.log('PASS: contractor/client/branch isolation, pending-deletion visibility, inactive-worker exclusion, rejected deletion, revoked assignments, inactive users, IST boundaries, missing punches, sensitive-data exclusion, no writes, employment dates and pagination.');
  } finally { if (db?.isInitialized) await db.destroy(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.destroy(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
