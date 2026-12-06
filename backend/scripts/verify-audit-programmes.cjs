// Disposable loopback database, temporary tables and rollback only. No .env.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Client}=require('pg');
const {AuditProgrammeService}=require('../dist/src/audits/audit-programme.service');
const {AUDIT_PROGRAMME_DDL}=require('../dist/src/audits/audit-programme.schema');
async function main(){
  const url=new URL(process.env.AUDIT_TEST_DB_URL || 'postgresql://monthly_close_test@127.0.0.1:55443/postgres');
  assert(['127.0.0.1','localhost'].includes(url.hostname),'Loopback database only');
  const db=new Client({connectionString:url.href});await db.connect();
  const query=async(sql,args)=>(await db.query(sql,args)).rows;
  const service=new AuditProgrammeService({query,transaction:async fn=>{
    await db.query('SAVEPOINT programme_request');
    try{const result=await fn({query});await db.query('RELEASE SAVEPOINT programme_request');return result;}
    catch(e){await db.query('ROLLBACK TO SAVEPOINT programme_request');throw e;}
  }});
  try{
    await db.query('BEGIN');
    await db.query(`CREATE TEMP TABLE clients(id uuid PRIMARY KEY,client_name text,status text,is_deleted boolean);
      CREATE TEMP TABLE users(id uuid PRIMARY KEY,name text);
      CREATE TEMP TABLE client_branches(id uuid PRIMARY KEY,branchname text);
      CREATE TEMP TABLE client_assignments_current(client_id uuid,assignment_type text,assigned_to_user_id uuid);
      CREATE TEMP TABLE audits(id uuid PRIMARY KEY,audit_code text,client_id uuid,branch_id uuid,
        contractor_user_id uuid,assigned_auditor_id uuid,audit_type text,period_code text,status text,score numeric,due_date date,notes text);`);
    for(const sql of AUDIT_PROGRAMME_DDL)await db.query(sql.replace('CREATE TABLE','CREATE TEMP TABLE'));
    for(const sql of AUDIT_PROGRAMME_DDL)await db.query(sql.replace('CREATE TABLE','CREATE TEMP TABLE'));
    const ids=Array.from({length:12},()=>randomUUID()),[client,other,crm,auditor,second,branch,vendor,a,b,c,actual,foreign]=ids;
    await db.query("INSERT INTO clients VALUES($1,'Synthetic client','ACTIVE',false),($2,'Other synthetic client','ACTIVE',false)",[client,other]);
    for(const id of [crm,auditor,second,vendor])await db.query("INSERT INTO users VALUES($1,'Synthetic user')",[id]);
    await db.query("INSERT INTO client_branches VALUES($1,'Test branch')",[branch]);
    await db.query("INSERT INTO client_assignments_current VALUES($1,'CRM',$2)",[client,crm]);
    for(const [id,clientId,type,test,assigned] of [[a,client,'FACTORY',true,auditor],[b,client,'CONTRACTOR',true,auditor],[c,client,'SAFETY',true,second],[actual,client,'FACTORY',false,auditor],[foreign,other,'FACTORY',true,auditor]])
      await db.query("INSERT INTO audits VALUES($1,'TEST-CODE',$2,$3,$4,$5,$6,'2026-11','PLANNED',62,'2026-11-30',$7)",[id,clientId,branch,vendor,assigned,type,test?'TEST ONLY synthetic fixture':'Actual fixture']);
    const actor={userId:crm,roleCode:'CRM'},input={clientId:client,title:'November programme',periodCode:'2026-11',recordScope:'TEST',auditIds:[a,b,c]};
    const result=await service.create(actor,input);assert.equal(result.componentCount,3);
    const own=await service.list({userId:auditor,roleCode:'AUDITOR'},'TEST');assert.equal(own.filter(r=>r.scheduleId===result.id).length,2);assert(!own.some(r=>r.id===c));assert(!own.some(r=>r.id===actual));
    assert.equal((await service.list(actor,'TEST')).length,3);assert.equal((await service.list(actor,'ACTUAL')).length,1);
    await assert.rejects(service.create(actor,input),/already belongs/);
    await assert.rejects(service.create(actor,{...input,auditIds:[foreign]}),/selected client/);
    await assert.rejects(service.create(actor,{...input,auditIds:[actual]}),/record scope/);
    await assert.rejects(service.create({userId:second,roleCode:'CRM'},input),/not assigned/);
    assert.equal((await query('SELECT count(*)::int n FROM audit_programmes'))[0].n,1);
    assert.equal((await query('SELECT sum(score)::int score FROM audits'))[0].score,310);
    await db.query('DELETE FROM audits WHERE id=$1',[a]);
    assert.equal((await query('SELECT count(*)::int n FROM audit_programme_members'))[0].n,2);
    console.log('PASS: explicit membership, mixed audit types, per-auditor visibility, actual/test separation, duplicate/cross-client rejection, rollback and unchanged audit scores.');
  } finally {await db.query('ROLLBACK');await db.end();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
