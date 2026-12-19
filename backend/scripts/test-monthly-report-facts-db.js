/* Run against the dedicated disposable cluster only:
 * node -r ts-node/register scripts/test-monthly-report-facts-db.js
 * All tables are connection-local TEMP tables; no application data is modified.
 */
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { computeClientFacts, computeCeoFacts } = require('../src/monthly-reports/monthly-report.facts');
const { templateNarrative, allowedNumbers, unsupportedNumbers } = require('../src/monthly-reports/monthly-report.narrative');

async function main() {
  const db = new Client({ host: '127.0.0.1', port: Number(process.env.AUTOMATION_TEST_PORT || 55439), user: process.env.AUTOMATION_TEST_USER || 'postgres', password: process.env.AUTOMATION_TEST_PASSWORD || undefined, database: process.env.AUTOMATION_TEST_DATABASE || 'postgres' });
  await db.connect();
  try {
    await db.query(`
      CREATE TEMP TABLE clients (id uuid, client_name text, is_active boolean DEFAULT true, is_deleted boolean DEFAULT false, assigned_crm_id uuid);
      CREATE TEMP TABLE client_branches (id uuid, clientid uuid, branchname text, isdeleted boolean DEFAULT false);
      CREATE TEMP TABLE users (id uuid, name text);
      CREATE TEMP TABLE client_assignments_current (client_id uuid, assignment_type text, assigned_to_user_id uuid);
      CREATE TEMP TABLE compliance_tasks (id uuid DEFAULT gen_random_uuid(), client_id uuid, branch_id uuid, due_date date, status text, approved_at timestamptz, updated_at timestamptz DEFAULT now());
      CREATE TEMP TABLE audits (id uuid, client_id uuid, branch_id uuid, audit_code text, status text, notes text, submitted_at timestamptz, updated_at timestamptz DEFAULT now(), preliminary_published_at timestamptz);
      CREATE TEMP TABLE audit_reports (id uuid DEFAULT gen_random_uuid(), audit_id uuid, status text, held_at timestamptz, report_type text DEFAULT 'CLIENT', version_no int DEFAULT 1, created_at timestamptz DEFAULT now(), published_date date, selected_observation_ids jsonb);
      CREATE TEMP TABLE audit_report_publications (report_id uuid, archived_at timestamptz DEFAULT now());
      CREATE TEMP TABLE audit_observations (id uuid DEFAULT gen_random_uuid(), audit_id uuid, observation text, risk text, status text, created_at timestamptz);
      CREATE TEMP TABLE branch_registrations (id uuid DEFAULT gen_random_uuid(), client_id uuid, branch_id uuid, type text, registration_number text, remarks text, expiry_date date);
      CREATE TEMP TABLE compliance_returns (id uuid DEFAULT gen_random_uuid(), client_id uuid, period_year int, period_month int, status text, due_date date, filed_date date, is_deleted boolean DEFAULT false);
      CREATE TEMP TABLE helpdesk_tickets (id uuid DEFAULT gen_random_uuid(), client_id uuid, is_test boolean DEFAULT false, status text, sla_due_at timestamptz, created_at timestamptz, updated_at timestamptz);
      CREATE TEMP TABLE payroll_runs (id uuid DEFAULT gen_random_uuid(), client_id uuid, period_year int, period_month int, approved_at timestamptz);
    `);
    const A = '00000000-0000-4000-8000-0000000000a1';
    const B = '00000000-0000-4000-8000-0000000000b1';
    const a1 = '00000000-0000-4000-8000-0000000000a2';
    const a2 = '00000000-0000-4000-8000-0000000000a3';
    const aDel = '00000000-0000-4000-8000-0000000000a4';
    const b1 = '00000000-0000-4000-8000-0000000000b2';
    const crm1 = '00000000-0000-4000-8000-0000000000c1';
    const crm2 = '00000000-0000-4000-8000-0000000000c2';
    const audA = '00000000-0000-4000-8000-0000000000d1';
    const audTest = '00000000-0000-4000-8000-0000000000d2';
    const audB = '00000000-0000-4000-8000-0000000000d3';
    const audDraft = '00000000-0000-4000-8000-0000000000d4';

    await db.query(`INSERT INTO clients (id, client_name, assigned_crm_id) VALUES ($1,'Alpha Ltd',$3),($2,'Beta Ltd',NULL)`, [A, B, crm1]);
    await db.query(`INSERT INTO clients (id, client_name, is_active) VALUES (gen_random_uuid(),'Inactive Co',false)`);
    await db.query(`INSERT INTO users VALUES ($1,'Asha CRM'),($2,'Bala CRM')`, [crm1, crm2]);
    await db.query(`INSERT INTO client_assignments_current VALUES ($1,'CRM',$2)`, [B, crm2]);
    await db.query(`INSERT INTO client_branches VALUES ($1,$4,'Plant 1',false),($2,$4,'Plant 2',false),($3,$4,'Closed unit',true),($5,$6,'Beta HO',false)`, [a1, a2, aDel, A, b1, B]);

    // November 2026 items for A: Plant 1 = 2 on time, 1 late; Plant 2 = 1 missed, 1 N/A (ignored); deleted branch ignored.
    await db.query(`INSERT INTO compliance_tasks (client_id, branch_id, due_date, status, approved_at, updated_at) VALUES
      ($1,$2,'2026-11-10','APPROVED','2026-11-09T10:00:00+05:30','2026-11-09T10:00:00+05:30'),
      ($1,$2,'2026-11-15','SUBMITTED',NULL,'2026-11-15T23:30:00+05:30'),
      ($1,$2,'2026-11-20','APPROVED','2026-11-25T10:00:00+05:30','2026-11-25T10:00:00+05:30'),
      ($1,$3,'2026-11-21','PENDING',NULL,'2026-11-01T00:00:00+05:30'),
      ($1,$3,'2026-11-22','NOT_APPLICABLE',NULL,'2026-11-01T00:00:00+05:30'),
      ($1,$4,'2026-11-22','PENDING',NULL,'2026-11-01T00:00:00+05:30'),
      ($1,$2,'2026-12-01','PENDING',NULL,'2026-11-01T00:00:00+05:30'),
      ($1,$2,'2026-10-10','APPROVED','2026-10-09T10:00:00+05:30','2026-10-09T10:00:00+05:30'),
      ($1,$2,'2026-10-11','PENDING',NULL,'2026-10-01T00:00:00+05:30')`, [A, a1, a2, aDel]);
    // B: one item, on time.
    await db.query(`INSERT INTO compliance_tasks (client_id, branch_id, due_date, status, approved_at) VALUES ($1,$2,'2026-11-05','APPROVED','2026-11-04T10:00:00+05:30')`, [B, b1]);

    await db.query(`INSERT INTO audits (id, client_id, branch_id, audit_code, status, notes, submitted_at) VALUES
      ($1,$4,$5,'AX-1','COMPLETED',NULL,'2026-11-18T12:00:00+05:30'),
      ($2,$4,$5,'AX-T','COMPLETED','TEST ONLY fixture','2026-11-18T12:00:00+05:30'),
      ($3,$6,$7,'AX-B','COMPLETED',NULL,'2026-11-19T12:00:00+05:30')`, [audA, audTest, audB, A, a1, B, b1]);
    // Clients see observations only once the findings are published (preliminary publication or issued report).
    await db.query(`UPDATE audits SET preliminary_published_at = '2026-11-18T13:00:00+05:30'`);
    // An audit still in progress whose findings the auditor has not published.
    await db.query(`INSERT INTO audits (id, client_id, branch_id, audit_code, status) VALUES ($1,$2,$3,'AX-D','IN_PROGRESS')`, [audDraft, A, a1]);
    await db.query(`INSERT INTO audit_observations (audit_id, observation, risk, status, created_at) VALUES
      ($1,'Wage register not maintained','CRITICAL','OPEN','2026-11-18'),
      ($1,'Display board missing','HIGH','OPEN','2026-11-18'),
      ($1,'Closed point','LOW','CLOSED','2026-11-18'),
      ($1,'TEST ONLY synthetic','HIGH','OPEN','2026-11-18'),
      ($1,'Raised after period','HIGH','OPEN','2026-12-05'),
      ($2,'From a test audit','CRITICAL','OPEN','2026-11-18'),
      ($3,'Beta secret finding','CRITICAL','OPEN','2026-11-19'),
      ($4,'Unpublished draft finding','CRITICAL','OPEN','2026-11-20')`, [audA, audTest, audB, audDraft]);

    await db.query(`INSERT INTO branch_registrations (client_id, branch_id, type, registration_number, expiry_date) VALUES
      ($1,$2,'Factory Licence','F-1','2026-12-20'),
      ($1,$2,'CLRA','C-1','2027-01-29'),
      ($1,$2,'Too far','X-1','2027-01-30'),
      ($1,$2,'Already expired','X-2','2026-11-30'),
      ($1,$2,'TEST ONLY reg','X-3','2026-12-10'),
      ($3,$4,'Beta licence','B-1','2026-12-15')`, [A, a1, B, b1]);

    await db.query(`INSERT INTO compliance_returns (client_id, period_year, period_month, status, due_date, filed_date, is_deleted) VALUES
      ($1,2026,11,'APPROVED','2026-12-15','2026-12-01',false),
      ($1,2026,11,'SUBMITTED','2026-11-20','2026-11-25',false),
      ($1,2026,11,'PENDING','2026-12-15',NULL,false),
      ($1,2026,11,'NOT_APPLICABLE',NULL,NULL,false),
      ($1,2026,11,'APPROVED','2026-12-15','2026-12-01',true),
      ($1,2026,10,'APPROVED','2026-11-15','2026-11-01',false),
      ($2,2026,11,'APPROVED','2026-12-15','2026-12-01',false)`, [A, B]);

    await db.query(`INSERT INTO helpdesk_tickets (client_id, is_test, status, sla_due_at, created_at, updated_at) VALUES
      ($1,false,'RESOLVED','2026-11-05T10:00:00Z','2026-11-03T10:00:00Z','2026-11-04T10:00:00Z'),
      ($1,false,'CLOSED','2026-11-05T10:00:00Z','2026-11-03T10:00:00Z','2026-11-06T10:00:00Z'),
      ($1,false,'OPEN','2026-11-10T10:00:00Z','2026-11-08T10:00:00Z','2026-11-08T10:00:00Z'),
      ($1,false,'OPEN',NULL,'2026-11-08T10:00:00Z','2026-11-08T10:00:00Z'),
      ($1,true,'RESOLVED','2026-11-05T10:00:00Z','2026-11-03T10:00:00Z','2026-11-04T10:00:00Z'),
      ($2,false,'RESOLVED','2026-11-05T10:00:00Z','2026-11-03T10:00:00Z','2026-11-04T10:00:00Z')`, [A, B]);

    await db.query(`INSERT INTO payroll_runs (client_id, period_year, period_month, approved_at) VALUES
      ($1,2026,10,'2026-11-06T10:00:00+05:30'),
      ($1,2026,10,'2026-11-12T10:00:00+05:30'),
      ($1,2026,11,NULL),
      ($2,2026,10,'2026-11-03T10:00:00+05:30')`, [A, B]);

    // One connection: run the service's parallel queries one after another.
    let chain = Promise.resolve();
    const q = (sql, params) => (chain = chain.then(() => db.query(sql, params))).then((r) => r.rows);

    /* ---- client A ---- */
    const fa = await computeClientFacts(q, { id: A, name: 'Alpha Ltd' }, '2026-11');
    assert.deepEqual(fa.items, { total: 4, onTime: 2, late: 1, missed: 1 });
    assert.equal(fa.complianceScore, 50);
    assert.equal(fa.previousScore, 50); // October: 1 of 2
    assert.equal(fa.scoreChange, 0);
    assert.deepEqual(fa.byBranch.map((b) => [b.branchName, b.total, b.onTime, b.late, b.missed]), [['Plant 1', 3, 2, 1, 0], ['Plant 2', 1, 0, 0, 1]]);
    assert.deepEqual(fa.openCorrections, { total: 2, critical: 1, high: 1 });
    assert.equal(fa.audits.completed, 1);
    assert.deepEqual(fa.audits.keyFindings.map((f) => f.observation), ['Wage register not maintained', 'Display board missing', 'Raised after period', 'Closed point']);
    assert.equal(fa.expiries.next60Days, 2);
    assert.deepEqual(fa.expiries.items.map((e) => e.type), ['Factory Licence', 'CLRA']);
    assert.deepEqual(fa.returns, { due: 3, filed: 2, filedOnTime: 1 });
    assert.deepEqual(fa.helpdesk, { tickets: 4, withSla: 3, metSla: 1, slaPercent: 33.3, openBreached: 1 });
    assert.deepEqual(fa.payroll, { runs: 2, onTime: 1, onTimePercent: 50 });
    assert.equal(fa.trend.length, 6);
    assert.deepEqual(fa.trend.slice(-2), [{ period: '2026-10', score: 50 }, { period: '2026-11', score: 50 }]);

    // Scope: nothing of Beta's may appear anywhere in Alpha's facts.
    const dump = JSON.stringify(fa);
    assert.ok(!dump.includes('Beta'), 'client A facts must not mention client B data');
    assert.ok(!dump.includes(B) && !dump.includes(b1));
    // An observation whose findings are not published is in no count or finding.
    assert.ok(!dump.includes('Unpublished draft finding'));
    await db.query(`UPDATE audits SET preliminary_published_at = '2026-11-21T10:00:00+05:30' WHERE id = $1`, [audDraft]);
    const published = await computeClientFacts(q, { id: A, name: 'Alpha Ltd' }, '2026-11');
    assert.deepEqual(published.openCorrections, { total: 3, critical: 2, high: 1 });
    // The legacy issue date is an Indian calendar day even on a UTC server.
    await db.query("SET TIME ZONE 'UTC'");
    await db.query(`INSERT INTO audit_reports (audit_id,status,version_no,published_date,selected_observation_ids)
      VALUES ($1,'PUBLISHED',1,'2026-11-20','["excluded"]'),($1,'DRAFT',2,NULL,NULL)`, [audDraft]);
    for (const [when, total] of [['2026-11-20T23:59:00+05:30', 2], ['2026-11-21T00:01:00+05:30', 3]]) {
      await db.query('UPDATE audits SET preliminary_published_at = $2 WHERE id = $1', [audDraft, when]);
      const facts = await computeClientFacts(q, { id: A, name: 'Alpha Ltd' }, '2026-11');
      assert.equal(facts.openCorrections.total, total, when);
    }
    await db.query('RESET TIME ZONE');
    await db.query('DELETE FROM audit_reports WHERE audit_id = $1', [audDraft]);
    await db.query(`UPDATE audits SET preliminary_published_at = NULL WHERE id = $1`, [audDraft]);

    /* ---- client B ---- */
    const fb = await computeClientFacts(q, { id: B, name: 'Beta Ltd' }, '2026-11');
    assert.deepEqual(fb.items, { total: 1, onTime: 1, late: 0, missed: 0 });
    assert.equal(fb.complianceScore, 100);
    assert.equal(fb.previousScore, null);
    assert.deepEqual(fb.audits.keyFindings.map((f) => f.observation), ['Beta secret finding']);
    assert.ok(!JSON.stringify(fb).includes('Alpha') && !JSON.stringify(fb).includes('Wage register'));

    /* ---- CEO ---- */
    const ceo = await computeCeoFacts(q, '2026-11');
    assert.equal(ceo.clients, 2); // inactive client excluded
    assert.deepEqual(ceo.items, { total: 5, onTime: 3, late: 1, missed: 1 });
    assert.equal(ceo.complianceScore, 60);
    assert.deepEqual(ceo.topClients.map((c) => [c.clientName, c.score]), [['Beta Ltd', 100], ['Alpha Ltd', 50]]);
    assert.deepEqual(ceo.bottomClients, []);
    assert.deepEqual(ceo.openCorrections, { total: 3, critical: 2, high: 1 });
    assert.equal(ceo.audits.completed, 2);
    assert.equal(ceo.expiries.next60Days, 3);
    assert.deepEqual(ceo.returns, { due: 4, filed: 3, filedOnTime: 2 });
    assert.deepEqual(ceo.payroll, { runs: 3, onTime: 2, onTimePercent: 66.7 });
    assert.deepEqual(ceo.crmPerformance.map((c) => [c.crmName, c.clients, c.score, c.missed, c.openCorrections]), [['Bala CRM', 1, 100, 0, 1], ['Asha CRM', 1, 50, 1, 2]]);

    // The template narrative only ever uses numbers that are in the facts.
    for (const facts of [fa, fb, ceo]) {
      const allowed = allowedNumbers(facts);
      for (const text of Object.values(templateNarrative(facts))) assert.deepEqual(unsupportedNumbers(text, allowed), []);
    }
    console.log('monthly report facts: OK');
  } finally {
    await db.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
