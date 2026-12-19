// Run with node -r ts-node/register/transpile-only on a disposable localhost instance.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const {
  PayrollReportsService,
} = require('../src/payroll/payroll-reports.service');
const {
  PayrollRunEntity,
} = require('../src/payroll/entities/payroll-run.entity');
const {
  PayrollRunEmployeeEntity,
} = require('../src/payroll/entities/payroll-run-employee.entity');

async function verify() {
  assert(
    process.env.AUDITXPERT_TEST_PASSWORD && process.env.AUDITXPERT_TEST_PORT,
  );
  const db = new DataSource({
    type: 'postgres',
    host: '127.0.0.1',
    port: Number(process.env.AUDITXPERT_TEST_PORT),
    database: 'postgres',
    username: 'monthly_close_test',
    password: process.env.AUDITXPERT_TEST_PASSWORD,
    entities: [PayrollRunEntity, PayrollRunEmployeeEntity],
  });
  await db.initialize();
  try {
    const tx = db.createQueryRunner();
    await tx.startTransaction();
    try {
      await tx.query(`
        CREATE TEMP TABLE payroll_runs(id uuid, client_id uuid, branch_id uuid, period_year int, period_month int, status text, title text, approval_comments text);
        CREATE TEMP TABLE payroll_run_employees(id uuid, run_id uuid, client_id uuid, branch_id uuid, employee_id uuid, employee_code text, employee_name text, designation text, gross_earnings numeric, net_pay numeric, total_days numeric, days_present numeric, lop_days numeric, ot_hours numeric);
        CREATE TEMP TABLE payroll_run_component_values(run_employee_id uuid,run_id uuid,component_code text,amount numeric,source text);
        CREATE TEMP TABLE attendance_records(client_id uuid,branch_id uuid,employee_id uuid,date date,status text,approval_status text);
      `);
      const [client, branch, emp, run, row] = Array.from({ length: 5 }, () =>
        randomUUID(),
      );
      await tx.query(
        "INSERT INTO payroll_runs VALUES ($1,$2,NULL,2026,11,'APPROVED','Payroll',NULL)",
        [run, client],
      );
      await tx.query(
        "INSERT INTO payroll_run_employees VALUES ($1,$2,$3,$4,$5,'E1','Fixture','Role',0,0,30,30,3,0)",
        [row, run, client, branch, emp],
      );
      await tx.query(
        "INSERT INTO payroll_run_component_values VALUES ($1,$2,'PAYABLE_DAYS',0,'UPLOADED'),($1,gen_random_uuid(),'PAYABLE_DAYS',30,'CALCULATED'),($1,$2,'WORKED_DAYS',25,'UPLOADED'),($1,$2,'EL_PAID_LEAVE_DAYS',0.5,'UPLOADED')",
        [row, run],
      );
      const service = new PayrollReportsService(
        null,
        tx.manager.getRepository(PayrollRunEmployeeEntity),
        null,
        null,
        null,
        null,
        { find: async () => [{ clientId: client }] },
      );
      const read = async () =>
        (
          await service.generateMusterRoll(
            { id: 'staff', roleCode: 'PAYROLL' },
            client,
            2026,
            11,
          )
        ).csv
          .trim()
          .split('\n');
      const add = (
        day,
        status,
        approval = 'APPROVED',
        c = client,
        b = branch,
        e = emp,
      ) =>
        tx.query('INSERT INTO attendance_records VALUES ($1,$2,$3,$4,$5,$6)', [
          c,
          b,
          e,
          day,
          status,
          approval,
        ]);
      await add('2026-10-31', 'PRESENT');
      await add('2026-12-01', 'PRESENT');
      await add('2026-11-11', 'PRESENT', 'PENDING');
      await add('2026-11-12', 'PRESENT', 'APPROVED', randomUUID());
      await add('2026-11-13', 'PRESENT', 'APPROVED', client, randomUUID());
      await add(
        '2026-11-14',
        'PRESENT',
        'APPROVED',
        client,
        branch,
        randomUUID(),
      );
      assert.deepEqual((await read())[1].split(',').slice(5, 7), [
        'Unavailable',
        'Unavailable',
      ]);
      for (const [i, status] of [
        'PRESENT',
        'HALF_DAY',
        'ON_LEAVE',
        'WEEK_OFF',
        'HOLIDAY',
        'ABSENT',
      ].entries())
        await add('2026-11-0' + (i + 1), status);
      const result = await read();
      assert.equal(result.length, 2);
      const cells = result[1].split(',');
      assert.deepEqual(cells.slice(5, 7), ['1.5', '1']);
      assert.deepEqual(cells.slice(10), [
        '1',
        '1',
        '1',
        '6',
        '0',
        '3',
        '25',
        '0.5',
        '"UPLOADED"',
      ]);
      await tx.query("UPDATE payroll_runs SET status='PROCESSED'");
      assert.equal((await read()).length, 1);
      await tx.query(
        "UPDATE payroll_runs SET status='APPROVED',title='TEST ONLY payroll'",
      );
      assert.equal((await read()).length, 1);
      console.log(
        'PASS muster CSV, tenant/branch/employee/month boundaries, pending exclusion, half-days, absence, leave, weekly offs, holidays, explicit zero, missing records, run scope and test isolation',
      );
    } finally {
      await tx.rollbackTransaction();
      await tx.release();
    }
  } finally {
    await db.destroy();
  }
}
verify().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
