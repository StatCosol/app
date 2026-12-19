/* Shared TEMP-table schema + seeders for the predictive-risk PostgreSQL checks.
 * Local/CI synthetic database only; tables are TEMP and vanish with the session. */
const { randomUUID } = require('node:crypto');

const DDL = `
CREATE TEMP TABLE clients(id uuid PRIMARY KEY, client_name text, is_deleted boolean DEFAULT false);
CREATE TEMP TABLE client_branches(id uuid PRIMARY KEY, clientid uuid, branchname text, isdeleted boolean DEFAULT false, status text DEFAULT 'ACTIVE');
CREATE TEMP TABLE users(id uuid PRIMARY KEY, name text);
CREATE TEMP TABLE compliance_tasks(id serial PRIMARY KEY, client_id uuid, branch_id uuid, title text, due_date date, status text DEFAULT 'PENDING',
  approved_at timestamptz, created_at timestamp DEFAULT '2025-01-01', updated_at timestamp DEFAULT '2025-01-01');
CREATE TEMP TABLE compliance_evidence(id serial PRIMARY KEY, task_id int, created_at timestamp);
CREATE TEMP TABLE compliance_returns(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_id uuid, branch_id uuid, return_type text, due_date date,
  filed_date date, status text DEFAULT 'PENDING', is_deleted boolean DEFAULT false, deleted_at timestamptz, created_at timestamptz DEFAULT '2025-01-01');
CREATE TEMP TABLE document_reupload_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_id uuid, unit_id uuid, contractor_user_id uuid,
  status text DEFAULT 'OPEN', deadline_date date, submitted_at timestamptz, created_at timestamp, updated_at timestamp);
CREATE TEMP TABLE audits(id uuid PRIMARY KEY, client_id uuid, branch_id uuid, notes text, audit_code text);
CREATE TEMP TABLE audit_observations(id uuid PRIMARY KEY, audit_id uuid, observation text);
CREATE TEMP TABLE audit_non_compliances(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), audit_id uuid, document_name text, status text DEFAULT 'NC_RAISED',
  raised_at timestamptz, closed_at timestamptz, created_at timestamptz, updated_at timestamptz, is_recurring boolean DEFAULT false,
  recurrence_count int DEFAULT 0, requested_to_user_id uuid);
CREATE TEMP TABLE branch_registrations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), branch_id uuid, type text, registration_number text, remarks text,
  status text DEFAULT 'ACTIVE', expiry_date date, renewed_on date, created_at timestamptz DEFAULT '2025-01-01');
CREATE TEMP TABLE helpdesk_tickets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_id uuid, branch_id uuid, category text DEFAULT 'GENERAL',
  sub_category text, description text, status text DEFAULT 'OPEN', is_test boolean DEFAULT false, created_at timestamptz, updated_at timestamptz);
CREATE TEMP TABLE payroll_runs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), client_id uuid, branch_id uuid, period_year int, period_month int,
  status text DEFAULT 'APPROVED', title text, approved_at timestamptz);
CREATE TEMP TABLE branch_risk_snapshots(branch_id uuid, snapshot_date date, risk_score int);
CREATE TEMP TABLE contractor_documents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), branch_id uuid, contractor_user_id uuid, doc_type text, title text,
  file_name text, status text DEFAULT 'APPROVED', expiry_date date, created_at timestamp, reviewed_at timestamp);
`;

async function createSchema(db) {
  await db.query(DDL);
}

/** Deterministic PRNG so the demo backtest numbers are reproducible. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (date, n) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};

/**
 * Synthetic demo history (fictional "Demo" companies): branches with a hidden,
 * slowly drifting discipline level. Lateness, corrections, repeat findings,
 * slow payroll and open queries all follow that level with noise, so a useful
 * model must recover it from history. 2025-01 … 2026-11.
 */
async function seedDemoHistory(db, { branches = 36, seed = 20261201 } = {}) {
  const rand = rng(seed);
  const clients = [randomUUID(), randomUUID(), randomUUID()];
  for (const [i, id] of clients.entries())
    await db.query('INSERT INTO clients(id, client_name) VALUES($1,$2)', [id, `Demo Company ${i + 1}`]);
  const months = [];
  for (let y = 2025, m = 1; y < 2026 || m <= 11; m === 12 ? (y++, (m = 1)) : m++)
    months.push(`${y}-${String(m).padStart(2, '0')}`);
  for (let b = 0; b < branches; b++) {
    const id = randomUUID();
    const client = clients[b % clients.length];
    await db.query('INSERT INTO client_branches(id, clientid, branchname) VALUES($1,$2,$3)', [id, client, `Demo Branch ${b + 1}`]);
    const audit = randomUUID();
    await db.query('INSERT INTO audits(id, client_id, branch_id, notes) VALUES($1,$2,$3,$4)', [audit, client, id, 'Demo audit']);
    let discipline = rand(); // 0 = chaotic, 1 = punctual
    for (const month of months) {
      discipline = Math.min(1, Math.max(0, discipline + (rand() - 0.5) * 0.25));
      const pLate = 0.02 + 0.45 * (1 - discipline) ** 2;
      const items = 4 + Math.floor(rand() * 5);
      for (let k = 0; k < items; k++) {
        const due = `${month}-${String(5 + Math.floor(rand() * 20)).padStart(2, '0')}`;
        const late = rand() < pLate;
        const doneDay = late ? addDays(due, 1 + Math.floor(rand() * 20)) : addDays(due, -Math.floor(rand() * 5));
        const created = `${month}-01`;
        if (rand() < 0.6) {
          const { rows } = await db.query(
            `INSERT INTO compliance_tasks(client_id, branch_id, title, due_date, status, created_at, updated_at)
             VALUES($1,$2,$3,$4,'APPROVED',$5,$5) RETURNING id`,
            [client, id, `Monthly item ${k}`, due, created],
          );
          await db.query('INSERT INTO compliance_evidence(task_id, created_at) VALUES($1,$2)', [rows[0].id, `${doneDay} 06:00:00`]);
        } else {
          await db.query(
            `INSERT INTO compliance_returns(client_id, branch_id, return_type, due_date, filed_date, status, created_at)
             VALUES($1,$2,'Demo return',$3,$4,'SUBMITTED',$5)`,
            [client, id, due, doneDay, created],
          );
        }
        if (rand() < pLate * 0.8)
          await db.query(
            `INSERT INTO document_reupload_requests(client_id, unit_id, status, created_at, updated_at, submitted_at)
             VALUES($1,$2,'SUBMITTED',$3,$3,$4)`,
            [client, id, `${due} 08:00:00`, `${addDays(due, 3 + Math.floor(rand() * 30))}T08:00:00Z`],
          );
      }
      if (rand() < pLate * 0.6)
        await db.query(
          `INSERT INTO audit_non_compliances(audit_id, document_name, status, raised_at, closed_at, created_at, updated_at, is_recurring)
           VALUES($1,'Demo finding','CLOSED',$2,$3,$2,$3,$4)`,
          [audit, `${month}-15T05:00:00Z`, `${addDays(`${month}-15`, 10 + Math.floor(rand() * 40))}T05:00:00Z`, rand() < 0.5],
        );
      const [y, m] = month.split('-').map(Number);
      const deadline = addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, 6);
      await db.query(
        `INSERT INTO payroll_runs(client_id, branch_id, period_year, period_month, status, title, approved_at) VALUES($1,$2,$3,$4,'APPROVED','Demo payroll',$5)`,
        [client, id, y, m, `${addDays(deadline, Math.round((rand() < pLate ? 1 : 0) * rand() * 12) - 3)}T06:00:00Z`],
      );
      if (rand() < pLate * 0.5)
        await db.query(
          `INSERT INTO helpdesk_tickets(client_id, branch_id, status, created_at, updated_at) VALUES($1,$2,'RESOLVED',$3,$4)`,
          [client, id, `${month}-20T05:00:00Z`, `${addDays(`${month}-20`, 5 + Math.floor(rand() * 20))}T05:00:00Z`],
        );
      if (rand() < 0.08) {
        const exp = addDays(`${month}-10`, 30 + Math.floor(rand() * 40));
        await db.query(
          `INSERT INTO branch_registrations(branch_id, type, registration_number, expiry_date, renewed_on, created_at) VALUES($1,'Demo licence',$2,$3,$4,$5)`,
          [id, `DL-${b}-${month}`, exp, rand() < discipline ? addDays(exp, -15) : null, `${month}-01T00:00:00Z`],
        );
      }
    }
  }
  return { months };
}

module.exports = { createSchema, seedDemoHistory };
