/* Local/CI synthetic database only; no application environment files are loaded.
 * Checks the predictive-risk feature SQL on fixtures: point-in-time windows,
 * IST date boundaries, test-record exclusion and branch filtering. */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
require('ts-node/register/transpile-only');
const { createSchema } = require('./predictive-risk-fixtures.cjs');
const F = require('../src/predictive-risk/predictive-risk.features');

async function main() {
  const url = process.env.PREDICTIVE_RISK_TEST_URL;
  if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
    throw new Error('PREDICTIVE_RISK_TEST_URL must identify an isolated local PostgreSQL instance');
  const db = new Client({ connectionString: url });
  await db.connect();
  await db.query(`SET TIME ZONE 'UTC'`);
  const q = (sql, params) => db.query(sql, params).then((r) => r.rows);
  try {
    await createSchema(db);
    const [cA, cB, A, B, K] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await db.query(`INSERT INTO clients(id, client_name) VALUES ($1,'Alpha'),($2,'Beta')`, [cA, cB]);
    await db.query(`INSERT INTO client_branches(id, clientid, branchname) VALUES ($1,$2,'Alpha Pune'),($3,$4,'Beta Chennai')`, [A, cA, B, cB]);
    await db.query(`INSERT INTO users(id, name) VALUES ($1,'Kumar Contractors')`, [K]);
    const task = async (branch, title, due, created, evidence) => {
      const { rows } = await db.query(
        `INSERT INTO compliance_tasks(client_id, branch_id, title, due_date, created_at) VALUES($1,$2,$3,$4,$5) RETURNING id`,
        [branch === A ? cA : cB, branch, title, due, created],
      );
      if (evidence) await db.query('INSERT INTO compliance_evidence(task_id, created_at) VALUES($1,$2)', [rows[0].id, evidence]);
    };
    await task(A, 'PF challan', '2026-11-10', '2026-11-01', '2026-11-08 06:00:00');
    // 19:00 UTC on 31 Oct is 00:30 IST on 1 Nov: one day late in India.
    await task(A, 'ESI challan', '2026-10-31', '2026-10-01', '2026-10-31 19:00:00');
    await task(A, 'PT return', '2026-11-15', '2026-11-01', null);
    await task(A, 'TEST ONLY synthetic task', '2026-11-12', '2026-11-01', null);
    await task(A, 'Wage register', '2026-12-10', '2026-11-20', '2026-12-09 06:00:00');
    await task(A, 'Created after as-of', '2026-12-12', '2026-12-02', null);
    // Uploaded after the as-of date: not done yet "as of" 30 Nov.
    await task(A, 'LWF', '2026-11-20', '2026-11-01', '2026-12-03 06:00:00');
    await task(B, 'Other company item', '2026-11-05', '2026-11-01', null);
    await db.query(
      `INSERT INTO compliance_returns(client_id, branch_id, return_type, due_date, filed_date) VALUES
       ($1,$2,'ECR','2026-11-20','2026-11-19'), ($1,$2,'TEST ONLY GSTR','2026-11-01',NULL)`,
      [cA, A],
    );
    await db.query(
      `INSERT INTO branch_registrations(branch_id, type, registration_number, remarks, expiry_date) VALUES
       ($1,'Factory licence','FL-1',NULL,'2026-12-21'), ($1,'TEST ONLY licence','T-1',NULL,'2026-12-10'),
       ($1,'Shops licence','S-1',NULL,'2027-03-01')`,
      [A],
    );
    await db.query(
      `INSERT INTO document_reupload_requests(unit_id, status, created_at, updated_at, submitted_at) VALUES
       ($1,'OPEN','2026-11-01 05:00','2026-11-01 05:00',NULL),
       ($1,'SUBMITTED','2026-10-01 05:00','2026-11-05 05:00','2026-11-05T05:00:00Z')`,
      [A],
    );
    const [realAudit, testAudit] = [randomUUID(), randomUUID()];
    await db.query(`INSERT INTO audits(id, client_id, branch_id, notes) VALUES ($1,$2,$3,'Annual audit'),($4,$2,$3,'TEST ONLY synthetic audit')`, [realAudit, cA, A, testAudit]);
    await db.query(
      `INSERT INTO audit_non_compliances(audit_id, document_name, raised_at, created_at, updated_at, is_recurring) VALUES
       ($1,'Muster roll','2026-10-10T05:00:00Z','2026-10-10T05:00:00Z','2026-10-10T05:00:00Z',true),
       ($2,'Muster roll','2026-10-10T05:00:00Z','2026-10-10T05:00:00Z','2026-10-10T05:00:00Z',true)`,
      [realAudit, testAudit],
    );
    await db.query(
      `INSERT INTO helpdesk_tickets(client_id, branch_id, status, is_test, created_at, updated_at) VALUES
       ($1,$2,'OPEN',false,'2026-11-20T05:00:00Z','2026-11-20T05:00:00Z'),
       ($1,$2,'OPEN',true,'2026-11-20T05:00:00Z','2026-11-20T05:00:00Z'),
       ($1,$2,'OPEN',false,'2026-11-29T05:00:00Z','2026-11-29T05:00:00Z'),
       ($1,$2,'RESOLVED',false,'2026-11-10T05:00:00Z','2026-12-01T05:00:00Z'),
       ($1,$2,'RESOLVED',false,'2026-11-10T05:00:00Z','2026-11-20T05:00:00Z')`,
      [cA, A],
    );
    await db.query(
      `INSERT INTO payroll_runs(client_id, branch_id, period_year, period_month, title, approved_at) VALUES
       ($1,NULL,2026,9,'Sep','2026-10-12T06:00:00Z'), ($1,NULL,2026,10,'Oct','2026-11-07T06:00:00Z'),
       ($1,NULL,2026,10,'TEST ONLY run',NULL)`,
      [cA],
    );
    await db.query(`INSERT INTO branch_risk_snapshots VALUES ($1,'2026-11-28',60),($1,'2026-10-25',40)`, [A]);
    await db.query(
      `INSERT INTO contractor_documents(branch_id, contractor_user_id, doc_type, title, file_name, expiry_date, created_at) VALUES
       ($1,$2,'LABOUR_LICENCE','Labour licence','ll.pdf','2026-12-10','2026-06-01'),
       ($1,$2,'WC_POLICY','Synthetic','TEST_wc.pdf','2026-12-05','2026-06-01')`,
      [A, K],
    );
    await db.query(
      `INSERT INTO document_reupload_requests(unit_id, contractor_user_id, status, deadline_date, created_at, updated_at) VALUES
       ($1,$2,'OPEN','2026-12-05','2026-11-25 05:00','2026-11-25 05:00')`,
      [A, K],
    );

    const w = { asOf: '2026-11-30', targetStart: '2026-12-01', targetEnd: '2026-12-31', branchIds: null };
    const tables = await F.existingTables(q);
    const features = await F.loadBranchFeatures(q, w, tables);
    const a = features.get(A);
    assert.deepEqual(
      { due3: a.due3, onTime3: a.onTime3, dueNext: a.dueNextMonth },
      { due3: 5, onTime3: 2, dueNext: 1 },
      'tasks+returns, IST lateness, test exclusion, as-of uploads',
    );
    assert.ok(Math.abs(a.avgDaysLate - 26 / 3) < 1e-6, `avgDaysLate ${a.avgDaysLate}`);
    assert.equal(a.corrections6, 2);
    assert.equal(a.ncRaised6, 1, 'test audit NC excluded');
    assert.equal(a.ncRepeat6, 1);
    assert.equal(a.openCorrections, 2, 'one open re-upload + one open NC');
    assert.deepEqual(a.expiring.map((e) => [e.name, e.daysLeft]), [['Factory licence', 21]]);
    assert.equal(a.unansweredQueries, 2, 'test, too-recent and resolved-before-as-of tickets excluded');
    assert.equal(a.payrollDelayDays, 2.5);
    assert.equal(a.latestRiskScore, 60);
    assert.equal(a.riskScoreDelta, 20);
    assert.equal(features.get(B).due3, 1, 'Beta keeps its own item only');

    const scoped = await F.loadBranchFeatures(q, { ...w, branchIds: [B] }, tables);
    assert.deepEqual([...scoped.keys()], [B], 'branch filter');

    const outcomes = await F.loadBranchOutcomes(q, w, tables);
    assert.deepEqual(outcomes.get(A), { due: 2, missed: 1 });

    const cf = await F.loadContractorFeatures(q, w, tables);
    const k = cf.get(F.contractorKey(A, K));
    assert.deepEqual(k.expiring.map((e) => [e.name, e.daysLeft]), [['Labour licence', 10]], 'TEST_ file excluded');
    assert.equal(k.openCorrections, 1);
    const subjects = await F.loadContractorSubjects(q, w, tables);
    assert.equal(subjects[0].contractorName, 'Kumar Contractors');
    const co = await F.loadContractorOutcomes(q, w, tables);
    assert.deepEqual(co.get(F.contractorKey(A, K)), { due: 2, missed: 2 });

    // IST boundary on the as-of side: an upload at 18:29 UTC on 30 Nov is still 30 Nov in India.
    await task(B, 'Boundary item', '2026-11-30', '2026-11-01', '2026-11-30 18:29:00');
    const b2 = (await F.loadBranchFeatures(q, { ...w, asOf: '2026-12-01' }, tables)).get(B);
    assert.equal(b2.onTime3, 1, '23:59 IST upload counts as on time');
    console.log('Predictive risk PostgreSQL checks passed');
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
