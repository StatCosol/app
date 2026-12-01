// After backend build; disposable local database only. Never reads production credentials.
//
// Global search (GET /api/v1/search) against real Postgres. The unit spec
// captures SQL text; this runs it. Two companies with matching records
// everywhere ("Zeta …"); every role must find exactly its own rows, and a
// wildcard query must match literally.
const assert = require('node:assert/strict');
const { Client } = require('pg');
const {
  GlobalSearchService,
} = require('../dist/src/search/global-search.service');

const connection = {
  host: '127.0.0.1',
  port: Number(process.env.AUTOMATION_TEST_PORT || 55439),
  user: process.env.AUTOMATION_TEST_USER || 'monthly_close_test',
  password: process.env.AUTOMATION_TEST_PASSWORD || undefined,
  database: process.env.AUTOMATION_TEST_DATABASE || 'postgres',
};

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = id(1);
const B = id(2);
const A1 = id(11);
const A2 = id(12);
const B1 = id(21);
const ROLE = { CONTRACTOR: id(901), CLIENT: id(902) };
const U = {
  crm: id(101),
  payroll: id(102),
  branchUser: id(103),
  master: id(104),
  contractorA: id(105),
  contractorB: id(106),
  auditor: id(107),
  ess: id(108),
  pf: id(109),
  accounts: id(110),
  admin: id(111),
};

const schemaSql = `
CREATE TABLE roles (id uuid PRIMARY KEY, code text NOT NULL);
CREATE TABLE clients (id uuid PRIMARY KEY, client_code text, client_name text, is_deleted boolean DEFAULT false,
  assigned_crm_id uuid);
CREATE TABLE client_branches (id uuid PRIMARY KEY, clientid uuid, branchname text, branch_code text,
  isactive boolean DEFAULT true, isdeleted boolean DEFAULT false);
CREATE TABLE users (id uuid PRIMARY KEY, role_id uuid, user_code text, name text, client_id uuid,
  deleted_at timestamptz, owner_cco_id uuid);
CREATE TABLE user_branches (user_id uuid, branch_id uuid);
CREATE TABLE client_assignments_current (client_id uuid, assigned_to_user_id uuid);
CREATE TABLE payroll_client_assignments (payroll_user_id uuid, client_id uuid, status text, end_date date);
CREATE TABLE employees (id uuid PRIMARY KEY, client_id uuid, branch_id uuid, employee_code text, name text,
  is_active boolean DEFAULT true);
CREATE TABLE contractor_employees (id uuid PRIMARY KEY, client_id uuid, branch_id uuid, contractor_user_id uuid,
  employee_code text, name text, designation text);
CREATE TABLE compliance_documents (id uuid PRIMARY KEY, company_id uuid, branch_id uuid, return_code text,
  return_name text, uploaded_file_name text, period_year int);
CREATE TABLE audits (id uuid PRIMARY KEY, audit_code text, client_id uuid, branch_id uuid, contractor_user_id uuid,
  audit_type text, period_code text, assigned_auditor_id uuid, status text);
CREATE TABLE helpdesk_tickets (id uuid PRIMARY KEY, is_test boolean DEFAULT false, category text, sub_category text,
  client_id uuid, branch_id uuid, employee_ref text, status text, description text, created_by_user_id uuid,
  assigned_to_user_id uuid, created_at timestamptz DEFAULT now());
CREATE TABLE billing_clients (id uuid PRIMARY KEY, client_id uuid, billing_code text, legal_name text, trade_name text);
CREATE TABLE invoices (id uuid PRIMARY KEY, billing_client_id uuid, invoice_number text, invoice_date date,
  invoice_status text);
`;

const seedSql = `
INSERT INTO roles VALUES ('${ROLE.CONTRACTOR}','CONTRACTOR'),('${ROLE.CLIENT}','CLIENT');
INSERT INTO clients (id, client_code, client_name) VALUES ('${A}','ZA1','Zeta Alpha Ltd'),('${B}','ZB1','Zeta Beta Ltd');
INSERT INTO client_branches (id, clientid, branchname, branch_code) VALUES
  ('${A1}','${A}','Zeta A One','ZA-01'),('${A2}','${A}','Zeta A Two','ZA-02'),('${B1}','${B}','Zeta B One','ZB-01');
INSERT INTO users (id, role_id, user_code, name, client_id) VALUES
  ('${U.contractorA}','${ROLE.CONTRACTOR}','CA','Zeta Contract A','${A}'),
  ('${U.contractorB}','${ROLE.CONTRACTOR}','CB','Zeta Contract B','${B}');
INSERT INTO user_branches VALUES ('${U.branchUser}','${A1}');
INSERT INTO client_assignments_current VALUES ('${A}','${U.crm}'),('${A}','${U.auditor}');
INSERT INTO payroll_client_assignments VALUES ('${U.payroll}','${B}','ACTIVE',NULL),('${U.payroll}','${A}','ACTIVE','2025-01-01');
INSERT INTO employees (id, client_id, branch_id, employee_code, name) VALUES
  ('${id(201)}','${A}','${A1}','E-A1','Zeta Worker A1'),('${id(202)}','${A}','${A2}','E-A2','Zeta Worker A2'),
  ('${id(203)}','${B}','${B1}','E-B1','Zeta Worker B1'),('${id(204)}','${A}',NULL,'E-AN','Zeta Worker A none');
INSERT INTO contractor_employees VALUES
  ('${id(301)}','${A}','${A1}','${U.contractorA}','CE-A','Zeta Labour A','Helper'),
  ('${id(302)}','${B}','${B1}','${U.contractorB}','CE-B','Zeta Labour B','Helper');
INSERT INTO compliance_documents VALUES
  ('${id(401)}','${A}','${A1}','PF','Zeta PF A1','zeta-a1.pdf',2026),('${id(402)}','${A}','${A2}','PF','Zeta PF A2','zeta-a2.pdf',2026),
  ('${id(403)}','${B}','${B1}','PF','Zeta PF B1','zeta-b1.pdf',2026),('${id(404)}','${A}',NULL,'PF','Zeta PF A company','zeta-a.pdf',2026);
INSERT INTO audits VALUES
  ('${id(501)}','ZETA-A1','${A}','${A1}','${U.contractorA}','CONTRACTOR','2026-01','${U.auditor}','PLANNED'),
  ('${id(502)}','ZETA-B1','${B}','${B1}','${U.contractorB}','CONTRACTOR','2026-01','${U.auditor}','PLANNED'),
  ('${id(503)}','ZETA-A2','${A}','${A2}',NULL,'BRANCH','2026-01','${id(999)}','PLANNED'),
  ('${id(504)}','ZETA_100%','${A}','${A1}',NULL,'BRANCH','2026-01','${id(999)}','PLANNED'),
  ('${id(505)}','ZETAX1000','${A}','${A1}',NULL,'BRANCH','2026-01','${id(999)}','PLANNED');
INSERT INTO helpdesk_tickets (id, category, client_id, branch_id, status, description, created_by_user_id, assigned_to_user_id, is_test) VALUES
  ('${id(601)}','PF','${A}','${A1}','OPEN','Zeta query A1','${U.ess}',NULL,false),
  ('${id(602)}','ESI','${B}','${B1}','OPEN','Zeta query B1','${id(998)}','${id(997)}',false),
  ('${id(603)}','GENERAL','${A}','${A2}','OPEN','Zeta query A2','${id(998)}',NULL,false),
  ('${id(604)}','PF','${A}','${A1}','OPEN','Zeta query test','${U.ess}',NULL,true);
INSERT INTO billing_clients VALUES ('${id(701)}','${A}','BZA','Zeta Alpha Billing',NULL);
INSERT INTO invoices VALUES ('${id(801)}','${id(701)}','INV-ZETA-1','2026-04-01','DRAFT');
`;

const reqUser = (roleCode, uid, extra = {}) => ({
  id: uid,
  userId: uid,
  roleCode,
  email: 'test@example.test',
  clientId: null,
  userType: null,
  employeeId: null,
  branchIds: [],
  assignedClientIds: [],
  ...extra,
});

async function main() {
  const schema = `global_search_${Date.now()}`;
  const admin = new Client(connection);
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.query(`SET search_path TO "${schema}"`);
    await admin.query(schemaSql);
    await admin.query(seedSql);
    const ds = {
      query: (sql, params) => admin.query(sql, params).then((r) => r.rows),
    };
    const service = new GlobalSearchService(ds);
    // Surface SQL errors instead of the service's per-type swallow.
    service.logger = {
      warn: (m) => {
        throw new Error(m);
      },
    };
    const find = async (u, q = 'zeta') =>
      (await service.search(u, q, 10)).results
        .map((r) => `${r.type}:${r.title}`)
        .sort();

    assert.deepEqual(
      await find(reqUser('CLIENT', U.master, { clientId: A, userType: 'MASTER' })),
      [
        'audit:ZETA-A1',
        'audit:ZETA-A2',
        'audit:ZETAX1000',
        'audit:ZETA_100%',
        'branch:Zeta A One',
        'branch:Zeta A Two',
        'contractor:Zeta Contract A',
        'document:Zeta PF A company',
        'document:Zeta PF A1',
        'document:Zeta PF A2',
        'employee:Zeta Worker A none',
        'employee:Zeta Worker A1',
        'employee:Zeta Worker A2',
        'ticket:Zeta query A1',
        'ticket:Zeta query A2',
      ],
      'client master sees only company A',
    );

    assert.deepEqual(
      await find(
        reqUser('CLIENT', U.branchUser, {
          clientId: A,
          userType: 'BRANCH',
          branchIds: [A2, B1],
        }),
      ),
      [
        'audit:ZETA-A1',
        'audit:ZETAX1000',
        'audit:ZETA_100%',
        'contractor:Zeta Contract A',
        'document:Zeta PF A1',
        'employee:Zeta Worker A1',
        'ticket:Zeta query A1',
      ],
      'branch user sees only mapped branch A1 (token claims ignored)',
    );

    const crm = await find(reqUser('CRM', U.crm));
    assert.ok(crm.includes('client:Zeta Alpha Ltd'));
    assert.ok(!crm.some((r) => /Beta|B1|Contract B/.test(r)), crm.join());

    assert.deepEqual(
      await find(reqUser('PAYROLL', U.payroll)),
      ['client:Zeta Beta Ltd', 'employee:Zeta Worker B1'],
      'payroll: active assignments only (ended A excluded)',
    );

    assert.deepEqual(
      await find(reqUser('AUDITOR', U.auditor)),
      ['audit:ZETA-A1'],
      'auditor: own audits in assigned clients',
    );

    assert.deepEqual(
      await find(reqUser('CONTRACTOR', U.contractorA, { clientId: A })),
      ['audit:ZETA-A1', 'employee:Zeta Labour A'],
      'contractor: own workers and audits only',
    );

    assert.deepEqual(
      await find(reqUser('EMPLOYEE', U.ess, { clientId: A })),
      ['ticket:Zeta query A1'],
      'ESS: own non-test tickets only',
    );

    assert.deepEqual(
      await find(reqUser('PF_TEAM', U.pf)),
      ['ticket:Zeta query A1'],
      'PF team: PF/ESI queue unassigned or own',
    );

    assert.deepEqual(
      await find(reqUser('ACCOUNTS', U.accounts)),
      ['client:Zeta Alpha Billing', 'invoice:INV-ZETA-1'],
    );
    const adminRes = await find(reqUser('ADMIN', U.admin));
    assert.ok(!adminRes.some((r) => r.startsWith('invoice:')));
    assert.equal(
      (await find(reqUser('CCO', id(555)))).length,
      0,
      'CCO: page shortcuts only',
    );

    // Wildcards are literal: "_1" must not match "X1", "%" must not match all.
    assert.deepEqual(
      await find(
        reqUser('CLIENT', U.master, { clientId: A, userType: 'MASTER' }),
        'ZETA_1',
      ),
      ['audit:ZETA_100%'],
    );
    assert.deepEqual(
      await find(
        reqUser('CLIENT', U.master, { clientId: A, userType: 'MASTER' }),
        '0%',
      ),
      ['audit:ZETA_100%'],
    );

    // Exact code ranks first.
    const ranked = (
      await service.search(
        reqUser('CLIENT', U.master, { clientId: A, userType: 'MASTER' }),
        'za-02',
      )
    ).results;
    assert.equal(ranked[0].title, 'Zeta A Two');
    assert.equal(ranked[0].route, `/client/branches/${A2}`);

    console.log('global search scope: all roles isolated');
  } finally {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
