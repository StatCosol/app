// Disposable PostgreSQL check: every Ask StatCo lookup runs as real SQL and
// returns only rows inside the caller's scope. Build the backend first.
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { AssistantToolsService, CitationCollector } = require('../dist/src/assistant/assistant-tools.service');
const { AssistantScopeService } = require('../dist/src/assistant/assistant-scope.service');

const db = new Client({
  host: '127.0.0.1',
  port: Number(process.env.AUTOMATION_TEST_PORT || 55439),
  user: process.env.AUTOMATION_TEST_USER || 'postgres',
  password: process.env.AUTOMATION_TEST_PASSWORD || undefined,
  database: process.env.AUTOMATION_TEST_DATABASE || 'postgres',
});
const schema = `ask_statco_test_${Date.now()}`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(10), B = id(20), BR1 = id(1), BR2 = id(2), BRB = id(3), ME = id(99), EMP = id(77), EMP_B = id(78), AUD = id(55), CON = id(66);

async function main() {
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET search_path TO "${schema}"`);
    await db.query(`
      CREATE TABLE clients(id uuid PRIMARY KEY, client_name text);
      CREATE TABLE client_branches(id uuid PRIMARY KEY, clientid uuid, branchname text, isdeleted boolean DEFAULT false);
      CREATE TABLE user_branches(user_id uuid, branch_id uuid);
      CREATE TABLE compliance_returns(id uuid PRIMARY KEY, client_id uuid, branch_id uuid, return_type text, is_deleted boolean DEFAULT false);
    CREATE TABLE compliance_return_master(return_code text PRIMARY KEY, category text, return_name text);
    CREATE TABLE system_tasks(id uuid DEFAULT gen_random_uuid(), reference_type text, reference_id uuid, module text, title text, priority text, assigned_role text, assigned_user_id uuid, client_id uuid, branch_id uuid, contractor_id uuid, due_date date, status text, created_at timestamptz DEFAULT now());
      CREATE TABLE compliance_tasks(id serial, client_id uuid, branch_id uuid, title text, status text, due_date date);
      CREATE TABLE branch_registrations(id uuid DEFAULT gen_random_uuid(), client_id uuid, branch_id uuid, type text, registration_number text, authority text, status text, expiry_date date);
      CREATE TABLE branch_documents(id uuid DEFAULT gen_random_uuid(), client_id uuid, branch_id uuid, category text, doc_type text, file_name text, status text, period_year int, period_month int, created_at timestamptz DEFAULT now());
      CREATE TABLE audits(id uuid DEFAULT gen_random_uuid(), audit_code text, client_id uuid, branch_id uuid, contractor_user_id uuid, audit_type text, period_code text, assigned_auditor_id uuid, status text, due_date date, score numeric, notes text, created_at timestamptz DEFAULT now());
      CREATE TABLE audit_non_compliances(id uuid DEFAULT gen_random_uuid(), audit_id uuid, document_name text, remark text, status text, due_date date, raised_at timestamptz DEFAULT now(), published_at timestamptz);
      CREATE TABLE payroll_runs(id uuid DEFAULT gen_random_uuid(), client_id uuid, branch_id uuid, period_year int, period_month int, status text, payroll_category text, title text, rejection_reason text, created_at timestamptz DEFAULT now());
      CREATE TABLE payroll_run_employees(run_id uuid);
      CREATE TABLE leave_balances(employee_id uuid, client_id uuid, year int, leave_type text, opening numeric, accrued numeric, used numeric, available numeric);
      CREATE TABLE leave_applications(id uuid DEFAULT gen_random_uuid(), employee_id uuid, client_id uuid, leave_type text, from_date date, to_date date, total_days numeric, status text, rejection_reason text);
      CREATE TABLE attendance_records(id uuid DEFAULT gen_random_uuid(), employee_id uuid, client_id uuid, date date, status text, check_in text, check_out text, worked_hours numeric, approval_status text);
      CREATE TABLE employees(id uuid, client_id uuid, employee_code text);
      CREATE TABLE payroll_payslip_archives(id uuid DEFAULT gen_random_uuid(), client_id uuid, employee_code text, period_year int, period_month int, generated_at timestamptz DEFAULT now());
    `);
    const q = (sql, p) => db.query(sql, p);
    await q(`INSERT INTO clients VALUES($1,'Company A'),($2,'Company B')`, [A, B]);
    await q(`INSERT INTO client_branches VALUES($1,$4,'A-One',false),($2,$4,'A-Two',false),($3,$5,'B-One',false)`, [BR1, BR2, BRB, A, B]);
    await q(`INSERT INTO user_branches VALUES($1,$2),($1,$3)`, [ME, BR1, BRB]); // BRB is another company's: must be ignored
    for (const [c, b, tag] of [[A, BR1, 'A1'], [A, BR2, 'A2'], [B, BRB, 'B']]) {
      await q(`INSERT INTO system_tasks(module,title,priority,assigned_role,client_id,branch_id,status,due_date) VALUES('COMPLIANCE',$3,'HIGH','CLIENT',$1,$2,'OPEN',CURRENT_DATE-1),('COMPLIANCE',$3,'HIGH','BRANCH',$1,$2,'OPEN',CURRENT_DATE-1)`, [c, b, `task ${tag}`]);
      await q(`INSERT INTO compliance_tasks(client_id,branch_id,title,status,due_date) VALUES($1,$2,$3,'OVERDUE',CURRENT_DATE-3),($1,$2,$3,'APPROVED',CURRENT_DATE)`, [c, b, `ct ${tag}`]);
      await q(`INSERT INTO branch_registrations(client_id,branch_id,type,registration_number,status,expiry_date) VALUES($1,$2,$3,'N1','ACTIVE',CURRENT_DATE+10)`, [c, b, `Factory licence ${tag}`]);
      await q(`INSERT INTO branch_documents(client_id,branch_id,category,doc_type,file_name,status) VALUES($1,$2,'LICENSE','Factory licence',$3,'APPROVED')`, [c, b, `factory ${tag}.pdf`]);
      const { rows: [a] } = await q(`INSERT INTO audits(audit_code,client_id,branch_id,contractor_user_id,audit_type,period_code,assigned_auditor_id,status,score) VALUES($3,$1,$2,$4,'CONTRACTOR','2026-11',$5,'CORRECTION_PENDING',80) RETURNING id`, [c, b, `AUD-${tag}`, tag === 'A1' ? CON : null, tag === 'A1' ? AUD : null]);
      await q(`INSERT INTO audit_non_compliances(audit_id,document_name,status,published_at) VALUES($1,$2,'NC_RAISED',now()),($1,'draft finding','NC_RAISED',NULL)`, [a.id, `nc ${tag}`]);
      await q(`INSERT INTO payroll_runs(client_id,branch_id,period_year,period_month,status,payroll_category) VALUES($1,$2,2026,11,'DRAFT','REGULAR')`, [c, b]);
    }
    await q(`INSERT INTO employees VALUES($1,$3,'E1'),($2,$4,'E1')`, [EMP, EMP_B, A, B]);
    for (const [e, c] of [[EMP, A], [EMP_B, B]]) {
      await q(`INSERT INTO leave_balances VALUES($1,$2,EXTRACT(YEAR FROM CURRENT_DATE)::int,'CL',12,0,2,10)`, [e, c]);
      await q(`INSERT INTO leave_applications(employee_id,client_id,leave_type,from_date,to_date,total_days,status) VALUES($1,$2,'CL',CURRENT_DATE-5,CURRENT_DATE-5,1,'APPROVED')`, [e, c]);
      await q(`INSERT INTO attendance_records(employee_id,client_id,date,status) VALUES($1,$2,CURRENT_DATE-1,'PRESENT')`, [e, c]);
      await q(`INSERT INTO payroll_payslip_archives(client_id,employee_code,period_year,period_month) VALUES($1,'E1',2026,10)`, [c]);
    }

    const source = { query: async (sql, p) => (await db.query(sql, p)).rows };
    // Company lookups follow the company's service modules. These scope checks run
    // for a company with every module; the module-off case is asserted below.
    const modulesOff = new Set();
    const entitlements = { hasModule: async (_clientId, module) => !modulesOff.has(module) };
    const tools = new AssistantToolsService(source, entitlements);
    const run = (name, scope, args = {}) => tools.run(name, args, scope, new CitationCollector());
    const text = (o) => JSON.stringify(o);

    // CLIENT of A: every company lookup returns A rows only.
    const clientA = { kind: 'CLIENT', role: 'CLIENT', userId: ME, clientId: A };
    for (const name of ['my_work', 'compliance_due', 'expiring_registrations', 'audit_status', 'open_corrections', 'compliance_score', 'find_document']) {
      const out = await run(name, clientA, { text: 'factory licence', open_only: false });
      assert.ok(!/\bB\b|Company B|B-One|AUD-B|nc B|ct B|task B/.test(text(out)), `${name} leaked B: ${text(out)}`);
    }
    assert.equal((await run('compliance_due', clientA)).total, 2);
    assert.equal((await run('expiring_registrations', clientA)).total, 2);
    assert.equal((await run('open_corrections', clientA)).total, 2, 'unpublished findings hidden from the client');
    const { rows: [m] } = await q("SELECT EXTRACT(MONTH FROM CURRENT_DATE-3)::int AS month, EXTRACT(YEAR FROM CURRENT_DATE-3)::int AS year");
    const score = await run('compliance_score', clientA, m);
    assert.equal(score.overdue, 2); assert.equal(score.biggestGaps.length, 2);
    assert.equal((await run('find_document', clientA, { text: 'factory' })).registrations.length, 2);

    // A company without a module gets nothing from that module's lookups; the rest still answer.
    modulesOff.add('EMPLOYEE_COMPLIANCE');
    for (const name of ['compliance_due', 'expiring_registrations', 'compliance_score', 'find_document'])
      assert.ok((await run(name, clientA, { text: 'factory' })).unavailable, `${name} ignored the module`);
    assert.equal((await run('open_corrections', clientA)).total, 2, 'audit lookups need a different module');
    assert.ok(!(await run('my_work', clientA)).unavailable, 'the work queue has no module gate');
    modulesOff.add('CONTRACTOR_AUDIT');
    assert.ok((await run('open_corrections', clientA)).unavailable);
    assert.ok((await run('audit_status', clientA)).unavailable);
    modulesOff.clear();

    // Branch user: mapping to another company's branch is dropped; only A-One.
    const scopes = new AssistantScopeService({ getScope: async () => ({}) }, source);
    const branch = await scopes.resolve({ id: ME, userId: ME, roleCode: 'CLIENT', userType: 'BRANCH', clientId: A });
    assert.deepEqual(branch.branchIds, [BR1]);
    for (const name of ['my_work', 'compliance_due', 'expiring_registrations', 'audit_status', 'open_corrections', 'find_document']) {
      const out = text(await run(name, branch, { text: 'factory', open_only: false }));
      assert.ok(!/A-Two|A2|B-One|AUD-B/.test(out), `${name} leaked beyond branch: ${out}`);
    }
    assert.equal((await run('compliance_due', branch)).total, 1);

    // CRM assigned to B only.
    const crm = { kind: 'CLIENTS', role: 'CRM', userId: ME, clientIds: [B] };
    assert.equal((await run('compliance_due', crm)).total, 1);
    assert.ok(!/A-One|A-Two/.test(text(await run('expiring_registrations', crm))));

    // Auditor: only the audit assigned to them; contractor: only their own.
    const auditor = { kind: 'CLIENTS', role: 'AUDITOR', userId: AUD, clientIds: [A, B] };
    assert.equal((await run('audit_status', auditor)).total, 1);
    assert.equal((await run('open_corrections', auditor)).total, 2, 'staff see drafts of their own audit');
    const contractor = { kind: 'CONTRACTOR', role: 'CONTRACTOR', userId: CON, clientId: A, contractorUserId: CON };
    assert.equal((await run('open_corrections', contractor)).total, 1);

    // Payroll user on A only.
    const payroll = { kind: 'CLIENTS', role: 'PAYROLL', userId: ME, clientIds: [A] };
    assert.equal((await run('payroll_runs', payroll, { month: 11, year: 2026 })).total, 2);

    // ESS: own records only, even though another company has the same employee code.
    const ess = { kind: 'EMPLOYEE', role: 'EMPLOYEE', userId: ME, clientId: A, employeeId: EMP };
    assert.equal((await run('my_leave', ess)).applications.length, 1);
    assert.equal((await run('my_attendance', ess)).daysRecorded, 1);
    assert.equal((await run('my_payslips', ess)).items.length, 1);
    console.log('Ask StatCo scope checks passed');
  } finally {
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    await db.end();
  }
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
