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
      CREATE TEMP TABLE compliance_returns(id uuid PRIMARY KEY, client_id uuid, branch_id uuid, return_type text, is_deleted boolean DEFAULT false);
      CREATE TEMP TABLE compliance_return_master(return_code text PRIMARY KEY, category text, return_name text);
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
    // Before scheduled cleanup, legacy register filings must not crowd real work
    // out of either branch's first page or trigger a second reminder stream.
    const { TaskEngineService } = require('../dist/src/automation/services/task-engine.service');
    const { TRIGGER_SQL } = require('../dist/src/automation/rules/rule-triggers');
    const { operationalDate } = require('../dist/src/common/operational-date');
    const engine = new TaskEngineService({query:async (sql,values)=>(await db.query(sql,values)).rows}, {});
    const today = operationalDate();
    await db.query(`
      ALTER TABLE compliance_returns ADD status text DEFAULT 'PENDING', ADD due_date date,
        ADD law_type text, ADD period_label text;
      CREATE TEMP TABLE compliance_tasks(id uuid,client_id uuid,branch_id uuid,frequency text,
        title text,due_date date,assigned_to_user_id uuid,status text);
      INSERT INTO compliance_return_master VALUES ('ROLL','FACTORY','Muster roll'),
        ('ANNUAL','FACTORY','Annual return');
    `);
    for (const branchId of [uuid(3),uuid(4)]) {
      await db.query(`WITH generated AS (
        INSERT INTO compliance_returns(id,client_id,branch_id,return_type,due_date)
        SELECT gen_random_uuid(), $1, $2, CASE WHEN i <= 301 THEN 'ROLL' ELSE 'ANNUAL' END,
          $3::date + CASE WHEN i%2=0 THEN 1 ELSE -1 END
        FROM generate_series(1,303) i RETURNING *)
        INSERT INTO system_tasks
        SELECT gen_random_uuid(),'RETURNS',return_type,NULL,id,'COMPLIANCE_RETURN','HIGH',
          'BRANCH',NULL,client_id,branch_id,NULL,due_date,'OPEN',now() FROM generated`,
        [uuid(1),branchId,today]);
      const assigned={role:'BRANCH',clientId:uuid(1),branchIds:[branchId]};
      const result=await service.getWorkspace(assigned,{limit:1});
      assert.equal(result.pagination.total,2);
      assert.equal(result.items[0].title,'ANNUAL');
      assert.equal(result.items[0].branch_id,branchId);
      assert.equal((await service.getMySummary(assigned)).open,2);
      const returns=rows=>rows.filter(t=>t.reference_type==='COMPLIANCE_RETURN').map(t=>t.title);
      assert.deepEqual(returns(await engine.getOverdueTasks({branchId})),['ANNUAL']);
      assert.deepEqual(returns(await engine.getTasksDueSoon(3,{branchId})),['ANNUAL']);
    }
    assert.equal((await engine.getUserTaskSummary(uuid(6),'BRANCH')).open,4);
    assert.equal((await engine.getUserTasks(uuid(6),'BRANCH')).length,4);
    for (const type of ['COMPLIANCE_DUE','COMPLIANCE_OVERDUE','TASK_OVERDUE']) {
      const hits=(await db.query(TRIGGER_SQL[type],[today,1])).rows.filter(r=>r.title==='ROLL'||r.title==='ANNUAL');
      assert.deepEqual(hits.map(r=>r.title),['ANNUAL','ANNUAL'],type);
    }
    // Only generated return tasks are obsolete. Explicit assignments, the new
    // review workflow, and the stored historical rows remain intact.
    await db.query(`UPDATE system_tasks SET assigned_user_id=$1 WHERE id=(
      SELECT id FROM system_tasks WHERE title='ROLL' LIMIT 1)`,[uuid(6)]);
    await db.query(`UPDATE system_tasks SET assigned_role='CRM',reference_type='REGISTER_REVIEW'
      WHERE id=(SELECT id FROM system_tasks WHERE title='ROLL' AND assigned_user_id IS NULL LIMIT 1)`);
    assert.equal((await engine.getUserTasks(uuid(6),'BRANCH')).length,5);
    assert.equal((await service.getMyItems(scope)).filter(t=>t.reference_type==='REGISTER_REVIEW').length,1);
    assert.equal((await db.query("SELECT count(*)::int n FROM system_tasks WHERE title='ROLL' AND status='OPEN'")).rows[0].n,602);
    await db.query(`UPDATE system_tasks SET status='CANCELLED'
      WHERE reference_type='COMPLIANCE_RETURN' AND assigned_user_id IS NULL AND title='ROLL'`);
    const afterCleanup = await service.getWorkspace({role:'BRANCH',clientId:uuid(1),userId:uuid(6)}, {view:'all'});
    assert.equal(afterCleanup.pagination.total,5,'cancelled prompts stay out of All tasks');
    assert.equal(afterCleanup.items.filter(t=>t.title==='ROLL')[0].assigned_user_id,uuid(6));
    console.log('PASS: two branch queues, register exclusions, real returns, task reminders and rules.');
    console.log('PASS: database integration; full-queue counts, pagination, scope, synthetic exclusion and general work.');
  } finally { await db.query('ROLLBACK'); await db.end(); }
})().catch(error=>{ console.error(error.message); process.exitCode=1; });
