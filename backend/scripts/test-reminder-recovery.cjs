// Disposable loopback PostgreSQL only. No email transport or application startup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DataSource } = require('typeorm');
const {
  AdminDashboardController,
} = require('../dist/src/dashboard/admin-dashboard.controller');
const url = new URL(
  process.env.DIGEST_TEST_DB_URL ||
    'postgresql://reminder_test@127.0.0.1:55439/postgres',
);
assert(['localhost', '127.0.0.1'].includes(url.hostname));
const schema = `reminder_recovery_${Date.now()}`;
const admin = new DataSource({ type: 'postgres', url: url.href, entities: [] });
const migration = fs.readFileSync(
  path.join(
    __dirname,
    '../migrations/20261129_notification_message_parent_compatibility.sql',
  ),
  'utf8',
);
let db;
async function main() {
  await admin.initialize();
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    db = new DataSource({
      type: 'postgres',
      url: url.href,
      entities: [],
      extra: { options: `-c search_path=${schema}` },
    });
    await db.initialize();
    await db.query(`CREATE TABLE users(id int, is_active bool, deleted_at timestamptz, last_login_at timestamptz);
      CREATE TABLE clients(id int,is_deleted bool,is_active bool,assigned_crm_id int,assigned_auditor_id int);
      CREATE TABLE notification_threads(id int PRIMARY KEY);
      CREATE TABLE notifications(id int PRIMARY KEY,status text,created_at timestamptz);
      CREATE TABLE notification_messages(id int PRIMARY KEY,thread_id int NOT NULL REFERENCES notification_threads(id),notification_id int REFERENCES notifications(id),message text);
      INSERT INTO notification_threads VALUES(1);
      INSERT INTO notifications VALUES(2,'OPEN',now());
      INSERT INTO notification_messages VALUES(1,1,NULL,'Historical message remains unchanged');
      CREATE TABLE protected_records(kind text PRIMARY KEY,value text);
      INSERT INTO protected_records VALUES('payroll','unchanged'),('balance','100.00'),('facedesk','unchanged');`);
    const before = await db.query('SELECT * FROM notification_messages');
    const protectedBefore = await db.query(
      'SELECT * FROM protected_records ORDER BY kind',
    );
    await assert.rejects(
      db.query(
        "INSERT INTO notification_messages(id,notification_id,message) VALUES(2,2,'Current reminder')",
      ),
      /thread_id.*not-null/,
    );
    await db.query(migration);
    await db.query(migration);
    assert.deepEqual(
      await db.query('SELECT * FROM notification_messages'),
      before,
    );
    await db.query(
      "INSERT INTO notification_messages(id,notification_id,message) VALUES(2,2,'Current reminder')",
    );
    await db.query(
      "INSERT INTO notification_messages(id,thread_id,message) VALUES(3,1,'Legacy reply')",
    );
    await assert.rejects(
      db.query(
        "INSERT INTO notification_messages(id,message) VALUES(4,'Orphan')",
      ),
      /notification_message_has_parent/,
    );
    await assert.rejects(
      db.query(
        'INSERT INTO notification_messages(id,notification_id) VALUES(5,999)',
      ),
      /foreign key/,
    );
    await assert.rejects(
      db.query('INSERT INTO notification_messages(id,thread_id) VALUES(6,999)'),
      /foreign key/,
    );
    assert.deepEqual(
      await db.query('SELECT * FROM protected_records ORDER BY kind'),
      protectedBefore,
    );
    // Entity-only fresh databases have no legacy thread column.
    await db.query(
      'ALTER TABLE notification_messages RENAME TO legacy_messages',
    );
    await db.query(
      'CREATE TABLE notification_messages(id int PRIMARY KEY,notification_id int NOT NULL REFERENCES notifications(id),message text)',
    );
    await db.query(migration);
    await db.query(
      "INSERT INTO notification_messages VALUES(1,2,'Fresh schema reminder')",
    );
    await db.query(`CREATE TABLE background_jobs(status text,created_at timestamptz);
      CREATE TABLE automation_runs(status text,started_at timestamptz,finished_at timestamptz,result jsonb);
      CREATE TABLE audit_follow_up_jobs(status text,updated_at timestamptz);
      INSERT INTO background_jobs VALUES('FAILED',now()),('SUCCEEDED',now()),('FAILED',now()-interval '2 days');
      INSERT INTO automation_runs VALUES
        ('PARTIAL',now(),now(),'{"failures":1656}'),('PARTIAL',now(),now(),'{"failures":1639}'),('FAILED',now(),NULL,'{}'),
        ('SUCCEEDED',now(),now(),'{}'),('RUNNING',now(),NULL,'{}'),('PARTIAL',now()-interval '2 days',now()-interval '2 days','{}');
      INSERT INTO audit_follow_up_jobs VALUES('FAILED',now()),('RETRY',now()),('SUCCEEDED',now()),('FAILED',now()-interval '2 days');`);
    const controller = new AdminDashboardController(db);
    const health = await controller.getSystemHealth();
    assert.equal(health.available, true);
    assert.equal(
      health.failedJobs24h,
      5,
      'Count executions, not failed items; exclude old/successful/retrying runs',
    );
    await db.query('DROP TABLE background_jobs');
    assert.equal((await controller.getSystemHealth()).failedJobs24h, 4);
    await db.query('DROP TABLE users');
    const unavailable = await controller.getSystemHealth();
    assert.equal(unavailable.available, false);
    assert.equal(unavailable.failedJobs24h, null);
    console.log(
      'PASS: reproduced legacy failure; migration idempotence; historical messages unchanged; both parent FKs retained; orphan guard; fresh schema; protected payroll/balance/FaceDesk sentinels unchanged; real health SQL counts executions and distinguishes unavailable.',
    );
  } finally {
    if (db?.isInitialized) await db.destroy();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.destroy();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
