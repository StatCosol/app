// Local-only PostgreSQL check. All fixtures are temporary tables, rolled back.
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { TaskCenterService } = require('../dist/src/task-center/task-center.service');
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
(async () => {
  const db = new Client({ host: '127.0.0.1', port: Number(process.env.AUTOMATION_TEST_PORT || 55439),
    user: process.env.AUTOMATION_TEST_USER || 'monthly_close_test',
    password: process.env.AUTOMATION_TEST_PASSWORD || '', database: process.env.AUTOMATION_TEST_DATABASE || 'postgres' });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query(`SET LOCAL search_path = pg_temp;
      CREATE TEMP TABLE clients(id uuid, client_name text);
      CREATE TEMP TABLE client_branches(id uuid, branchname text);
      CREATE TEMP TABLE audits(id uuid, notes text, branch_id uuid, audit_code text);
      CREATE TEMP TABLE audit_non_compliances(id uuid, audit_id uuid, document_name text);
      CREATE TEMP TABLE system_tasks(id uuid, module text, title text, description text, reference_id uuid,
        reference_type text, priority text, assigned_role text, assigned_user_id uuid, client_id uuid,
        branch_id uuid, contractor_id uuid, due_date date, status text, created_at timestamp);
    `);
    await db.query('INSERT INTO clients VALUES ($1,$2),($3,$4)', [uuid(1),'Client One',uuid(2),'Client Two']);
    await db.query('INSERT INTO client_branches VALUES ($1,$2),($3,$4)', [uuid(3),'North',uuid(4),'South']);
    for (let i=0;i<80;i++) {
      await db.query(`INSERT INTO system_tasks VALUES ($1,'COMPLIANCE','Review evidence',NULL,NULL,NULL,'HIGH','CRM',$2,$3,$4,NULL,'2020-01-01',$5,NOW())`,
        [uuid(100+i),uuid(5),uuid(1),i<40?uuid(3):uuid(4),i<3?'AWAITING_REUPLOAD':'OPEN']);
    }
    await db.query(`INSERT INTO system_tasks VALUES ($1,'ADMIN','General task',NULL,NULL,NULL,'LOW','ADMIN',NULL,NULL,NULL,NULL,NULL,'OPEN',NOW())`,[uuid(200)]);
    await db.query(`INSERT INTO system_tasks VALUES ($1,'COMPLIANCE','Foreign task',NULL,NULL,NULL,'HIGH','CRM',$2,$3,$4,NULL,'2020-01-01','OPEN',NOW())`,[uuid(201),uuid(5),uuid(2),uuid(4)]);
    // A test NC on an actual audit must not enter operational group totals.
    await db.query('INSERT INTO audits VALUES ($1,NULL,$2,$3)',[uuid(210),uuid(3),'ACTUAL']);
    await db.query('INSERT INTO audit_non_compliances VALUES ($1,$2,$3)',[uuid(211),uuid(210),'TEST ONLY synthetic evidence']);
    await db.query(`INSERT INTO system_tasks VALUES ($1,'AUDIT','Synthetic task',NULL,$2,'AUDIT_NON_COMPLIANCE','HIGH','CRM',$3,$4,$5,NULL,'2020-01-01','OPEN',NOW())`,[uuid(212),uuid(211),uuid(5),uuid(1),uuid(3)]);
    const service = new TaskCenterService({query:async (sql,values)=>(await db.query(sql,values)).rows});
    const scope={role:'CRM',userId:uuid(5),clientIds:[uuid(1)]};
    const all=await service.getWorkspace(scope,{});
    assert.equal(all.items.length,25);
    assert.equal(all.pagination.total,80);
    assert.equal(all.clientGroups.length,1);
    assert.equal(all.clientGroups[0].total,80);
    assert.equal(all.clientGroups[0].returned,3);
    assert.equal(all.clientGroups[0].overdue,80);
    assert.deepEqual(all.branchGroups.map(x=>x.total),[40,40]);
    const later=await service.getWorkspace(scope,{page:3});
    assert.deepEqual(later.clientGroups,all.clientGroups);
    const branch=await service.getWorkspace(scope,{branchId:uuid(3)});
    assert.equal(branch.pagination.total,40);
    assert.equal(branch.branchGroups.length,1);
    const returned=await service.getWorkspace(scope,{view:'returned'});
    assert.equal(returned.clientGroups[0].total,3);
    const empty=await service.getWorkspace(scope,{clientId:uuid(2)});
    assert.equal(empty.clientGroups.length,0);
    const general=await service.getWorkspace({role:'ADMIN'},{unassigned:'client'});
    assert.equal(general.pagination.total,1);
    assert.equal(general.items[0].title,'General task');
    const none=await service.getWorkspace(scope,{unassigned:'branch'});
    assert.equal(none.pagination.total,0);
    console.log('PASS: database integration; full-queue counts, pagination, scope, synthetic exclusion and general work.');
  } finally { await db.query('ROLLBACK'); await db.end(); }
})().catch(error=>{ console.error(error.message); process.exitCode=1; });
