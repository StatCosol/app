/* Disposable loopback PostgreSQL only. No client records or delivery integrations. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { transitionGovernedReport } = require('../dist/src/audits/report-governance');
const { readIssuedReport } = require('../dist/src/audits/issued-report');
const { AuditsService } = require('../dist/src/audits/audits.service');
const { AuditReportService } = require('../dist/src/audits/audit-report.service');
const { AuditOutputEngineService } = require('../dist/src/automation/services/audit-output-engine.service');
const { AuditFollowUpsService } = require('../dist/src/audits/audit-follow-ups.service');
const { PDFParse } = require('pdf-parse');
const url = new URL(process.env.AUDIT_TEST_DB_URL || 'postgresql://digest_test@127.0.0.1:55438/postgres');
assert(['localhost','127.0.0.1'].includes(url.hostname), 'Loopback test database required');
const schema = 'audit_integrity_' + Date.now();
const admin = new DataSource({type:'postgres',url:url.href,entities:[]});
let db;
async function main() {
  await admin.initialize(); await admin.query('CREATE SCHEMA '+schema);
  db = new DataSource({type:'postgres',url:url.href,entities:[],extra:{max:4,options:'-c search_path='+schema}});
  await db.initialize();
  await db.query(`
    CREATE TABLE clients(id uuid PRIMARY KEY,assigned_crm_id uuid,client_name text,is_deleted boolean DEFAULT false);
    CREATE TABLE client_branches(id uuid PRIMARY KEY,branchname text);
    CREATE TABLE users(id uuid PRIMARY KEY,name text);
    CREATE TABLE audit_non_compliances(id uuid PRIMARY KEY,audit_id uuid,status text);
    CREATE TABLE audits(id uuid PRIMARY KEY,notes text,client_id uuid,branch_id uuid,contractor_user_id uuid,audit_code text,audit_type text,period_code text,status text,score numeric,score_calculated_at timestamptz,submitted_at timestamptz,assigned_auditor_id uuid,schedule_id uuid,updated_at timestamptz DEFAULT now());
    CREATE TABLE audit_schedules(id uuid PRIMARY KEY,status text,updated_at timestamptz);
    CREATE TABLE audit_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),entity_type text,entity_id uuid,action text,performed_by uuid,snapshot jsonb,created_at timestamptz DEFAULT now());
    CREATE TABLE audit_reports(id uuid PRIMARY KEY,held_by_user_id uuid,hold_remarks text,blended_score numeric,audit_id uuid,status text,held_at timestamptz,report_type text,version_no int,executive_summary text,scope text,methodology text,findings text,recommendations text,selected_observation_ids jsonb,finalized_at timestamptz,approved_by_user_id uuid,approved_date date,published_date date,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE audit_observation_categories(id uuid PRIMARY KEY,name text);
    CREATE TABLE audit_observations(id uuid PRIMARY KEY,audit_id uuid,category_id uuid,sequence_number int,observation text,clause text,risk text,status text,recommendation text,consequences text,compliance_requirements text,elaboration text,evidence_file_paths text,created_at timestamptz DEFAULT now());
    CREATE TABLE audit_checklist_items(id uuid PRIMARY KEY,audit_id uuid,item_label text,status text,remarks text,sort_order int,created_at timestamptz DEFAULT now());
    CREATE TABLE audit_entry_sessions(audit_id uuid PRIMARY KEY,submitted_at timestamptz,updated_at timestamptz,audit_mode text);
    CREATE TABLE system_tasks(reference_type text,reference_id uuid,status text,closed_at timestamptz,updated_at timestamptz);
    CREATE TABLE audit_item_evidence(id uuid,item_id uuid,file_name text,uploaded_role text,revision int,description text,location text,created_at timestamptz);
    CREATE TABLE audit_entry_answers(audit_id uuid,item_id text,answer text,status text,remarks text);
    CREATE TABLE audit_entry_evidence(audit_id uuid,item_id text,filename text,captured_at timestamptz,latitude double precision,longitude double precision,accuracy_m integer);
    CREATE TABLE audit_entry_voice_notes(audit_id uuid,item_id text,duration_s integer);
    CREATE TABLE audit_entry_site_checkins(audit_id uuid,user_id uuid,latitude double precision,longitude double precision,accuracy_m integer,checked_in_at timestamptz);
    CREATE TABLE audit_entry_documents(audit_id uuid,item_id text,filename text,revision int,review_status text);
  `);
  await db.query(fs.readFileSync(path.join(__dirname,'../migrations/20261210c_audit_report_qa_reviews.sql'),'utf8'));
  const {recordReportQa,reportQaQueue,publicationQa}=require('../dist/src/audits/audit-report-qa');
  const migration = fs.readFileSync(path.join(__dirname,'../migrations/20261128_audit_report_publications.sql'),'utf8');
  const queryScore = fs.readFileSync(path.join(__dirname,'../migrations/20261217_audit_query_correction_score.sql'),'utf8');
  await db.query(migration); await db.query(migration);
  await db.query(queryScore); await db.query(queryScore);
  const client = randomUUID(), audit = randomUUID(), report = randomUUID(), observation = randomUUID();
  await db.query('INSERT INTO clients(id,client_name) VALUES ($1,$2)',[client,'TEST ONLY — isolated client']);
  await db.query("INSERT INTO audits(id,client_id,audit_code,audit_type,period_code,status,score) VALUES($1,$2,'TEST-ISSUED-PDF','FACTORY','2026-11','IN_PROGRESS',NULL)",[audit,client]);
  await db.query("INSERT INTO audit_observations(id,audit_id,sequence_number,observation,risk,status,evidence_file_paths) VALUES($1,$2,1,'Original finding for issued report',$3,'OPEN','[\"test-only.pdf\"]')",[observation,audit,process.argv.includes('--high-risk') ? 'HIGH' : 'CRITICAL']);
  await db.query("INSERT INTO audit_reports(id,audit_id,status,report_type,version_no,executive_summary,scope,methodology,findings,recommendations) VALUES($1,$2,'DRAFT','CLIENT',1,'Synthetic assessment summary','Scope of the isolated fixture','Document and site review','A detailed synthetic finding','Corrective action recommendations')",[report,audit]);
  // Submission locks its assessment, even if a stale worker attempts a new score.
  await db.query("UPDATE audits SET status='SUBMITTED',score=62,score_calculated_at=now(),submitted_at=now() WHERE id=$1",[audit]);
  await db.query("UPDATE audit_reports SET status='SUBMITTED' WHERE id=$1",[report]);
  await db.query("UPDATE audits SET score=100 WHERE id=$1",[audit]);
  assert.equal(Number((await db.query('SELECT score FROM audits WHERE id=$1',[audit]))[0].score),62);
  // Only the transaction correcting a point the CRM queried may change it, for that audit alone.
  const correct = async (named, set) => {
    await db.transaction(async (em) => {
      await em.query("SELECT set_config('statco.audit_query_correction',$1,true)",[named]);
      await em.query(`UPDATE audits SET ${set} WHERE id=$1`,[audit]);
    });
    const [row] = await db.query('SELECT score,status,submitted_at FROM audits WHERE id=$1',[audit]);
    return { score: Number(row.score), status: row.status, submitted: !!row.submitted_at };
  };
  const locked = { score: 62, status: 'SUBMITTED', submitted: true };
  assert.deepEqual(await correct(audit,'score=55.5,submitted_at=NULL'),{ ...locked, score: 55.5 });
  assert.deepEqual(await correct(audit,'score=62'),locked);
  assert.deepEqual(await correct(randomUUID(),'score=90'),locked,'another audit was named');
  await db.query('UPDATE audits SET score=100 WHERE id=$1',[audit]);
  assert.equal(Number((await db.query('SELECT score FROM audits WHERE id=$1',[audit]))[0].score),62,'the permission ends with its transaction');
  for (const sql of ["UPDATE audit_observations SET observation='forbidden' WHERE id=$1",'DELETE FROM audit_observations WHERE id=$1'])
    await assert.rejects(db.query(sql,[observation]),/read-only/);
  await assert.rejects(db.query("INSERT INTO audit_observations(id,audit_id,status) VALUES($1,$2,'OPEN')",[randomUUID(),audit]),/read-only/);
  const reviewer = randomUUID();
  await db.query("INSERT INTO users VALUES($1,'Synthetic CRM reviewer')",[reviewer]);
  const reportService = new AuditReportService(
    {findOne:async()=>({id:audit,clientId:client,status:'SUBMITTED'})}, {}, db,
    {isClientAssignedToCrm:async()=>true},
  );
  const crm={userId:reviewer,roleCode:'CRM'};
  await assert.rejects(reportService.approveReportForCrm(crm,audit,{unexpected:'object'}),/2000/);
  await db.query("ALTER TABLE audit_logs ADD CONSTRAINT simulated_review_failure CHECK(snapshot->>'kind' IS DISTINCT FROM 'REPORT_REVIEW')");
  await assert.rejects(reportService.approveReportForCrm(crm,audit,'Approval must roll back'),/simulated_review_failure/);
  assert.equal((await db.query('SELECT status FROM audit_reports WHERE id=$1',[report]))[0].status,'SUBMITTED');
  await db.query('ALTER TABLE audit_logs DROP CONSTRAINT simulated_review_failure');
  await reportService.approveReportForCrm(crm,audit,'  Evidence checked\nApproved for publication  ');
  const cco={roleCode:'CCO',userId:randomUUID()};
  const review=(id,versionNo,verdict='BENCHMARK',expectedStatus='APPROVED')=>db.transaction(manager=>recordReportQa(manager,cco,id,{expectedStatus,versionNo,citationAccuracy:5,evidenceClarity:4,briefProfessionalism:4,verdict,note:'Verify the supporting register'},[client]));
  assert.equal((await reportQaQueue(db,[client]))[0].sampleReason,'HIGH_RISK');
  assert.equal((await reportQaQueue(db,[randomUUID()])).length,0);
  assert.equal((await reportService.getReportStatusForCrm(crm,audit)).publicationQa.blocked,true);
  await assert.rejects(reportService.publishReportForCrm(crm,audit),/CCO sample/);
  await assert.rejects(review(report,2),/Report changed/);
  await review(report,1,'COACHING_NOTE');
  await assert.rejects(review(report,1),/already been reviewed/);
  assert.equal((await publicationQa(db,report)).blocked,false);
  await db.query("ALTER TABLE audit_logs ADD CONSTRAINT simulated_publish_log_failure CHECK(snapshot->>'decision' IS DISTINCT FROM 'PUBLISHED')");
  await assert.rejects(reportService.publishReportForCrm(crm,audit,'Publication must roll back'),/simulated_publish_log_failure/);
  assert.equal((await db.query('SELECT status FROM audit_reports WHERE id=$1',[report]))[0].status,'APPROVED');
  assert.equal((await db.query('SELECT * FROM audit_report_publications WHERE report_id=$1',[report])).length,0);
  await db.query('ALTER TABLE audit_logs DROP CONSTRAINT simulated_publish_log_failure');
  await reportService.publishReportForCrm(crm,audit,'  Issued after CRM review  ');
  const reloaded = await reportService.getReportStatusForCrm(crm,audit);
  assert.equal(reloaded.reviewHistory.length,2);
  assert(reloaded.reviewHistory.some(r=>r.decision==='APPROVED' && r.remarks==='Evidence checked\nApproved for publication'));
  assert(reloaded.reviewHistory.some(r=>r.decision==='PUBLISHED' && r.remarks==='Issued after CRM review'));
  assert(reloaded.reviewHistory.every(r=>r.reportId===report && r.revision==='1' && r.reviewedById===reviewer && r.reviewedBy==='Synthetic CRM reviewer' && r.reviewedAt));
  await assert.rejects(reportService.publishReportForCrm(crm,audit,'Duplicate click'),/Only APPROVED/);
  assert.equal((await reportService.getReportStatusForCrm(crm,audit)).reviewHistory.length,2);
  const original = await readIssuedReport(db,report);
  assert.equal(original.subarray(0,5).toString(),'%PDF-');
  assert(original.length > 1000);
  assert.equal(Number((await db.query('SELECT assessment_score FROM audit_report_publications WHERE report_id=$1',[report]))[0].assessment_score),62);
  await assert.rejects(db.query('UPDATE audit_report_publications SET pdf=$2 WHERE report_id=$1',[report,Buffer.from('modified')]),/immutable/);
  await assert.rejects(db.query('DELETE FROM audit_report_publications WHERE report_id=$1',[report]),/immutable/);
  // Published, unresolved findings must be correctable before audit closure.
  const auditor = randomUUID();
  await db.query('UPDATE audits SET assigned_auditor_id=$2 WHERE id=$1',[audit,auditor]);
  const service = Object.create(AuditsService.prototype); service.dataSource = db;
  await db.query('INSERT INTO audit_entry_sessions VALUES($1,now(),now()) ON CONFLICT(audit_id) DO UPDATE SET submitted_at=now()',[audit]);
  const reopened = await service.reopenAuditForReaudit({userId:auditor,roleCode:'AUDITOR'},audit,'Resolve the issued findings');
  const revision = reopened.reportId;
  assert.equal((await db.query('SELECT submitted_at FROM audit_entry_sessions WHERE audit_id=$1',[audit]))[0].submitted_at,null,'reopening must unlock the statutory checklist');
  assert(revision && revision !== report);
  assert.equal(Number(reopened.previousScore),62);
  assert.equal((await db.query('SELECT score FROM audits WHERE id=$1',[audit]))[0].score,null);
  assert.equal((await db.query('SELECT status FROM audit_reports WHERE id=$1',[report]))[0].status,'PUBLISHED');
  assert.equal((await reportService.getReportStatusForCrm(crm,audit)).reviewHistory.length,0);
  assert.equal((await db.query("SELECT * FROM audit_logs WHERE snapshot->>'reportId'=$1 AND snapshot->>'kind'='REPORT_REVIEW'",[report])).length,2);
  await db.query("UPDATE audit_observations SET observation='New revision finding',status='OPEN' WHERE id=$1",[observation]);
  assert.deepEqual(await readIssuedReport(db,report),original);
  // Finalization holds the same audit lock; a concurrent writer wakes and rejects.
  const lock = db.createQueryRunner(); await lock.connect(); await lock.startTransaction();
  await lock.query('SELECT id FROM audits WHERE id=$1 FOR UPDATE',[audit]);
  const competing = db.query("UPDATE audit_observations SET observation='late edit' WHERE id=$1",[observation]);
  const rejection = assert.rejects(competing,/read-only/);
  await lock.query("UPDATE audit_reports SET status='SUBMITTED' WHERE id=$1",[revision]);
  await lock.commitTransaction(); await lock.release(); await rejection;
  // A failure while archiving must roll back publication itself.
  await db.query("UPDATE audit_reports SET status='APPROVED' WHERE id=$1",[revision]);
  await db.query(`ALTER TABLE audit_report_publications ADD CONSTRAINT simulated_storage_failure CHECK (report_id <> '${revision}'::uuid)`);
  const version=Number((await db.query('SELECT version_no FROM audit_reports WHERE id=$1',[revision]))[0].version_no);
  await assert.rejects(transitionGovernedReport(db,{id:revision,status:'APPROVED'},'publishAdmin'),/CCO sample/);
  await review(revision,version,'RECALL_REQUESTED');
  await assert.rejects(transitionGovernedReport(db,{id:revision,status:'APPROVED'},'publishAdmin'),/CCO requested corrections/);
  await reportService.sendBackReportForCrm(crm,audit,'Correct the register reference');
  const returned=(await db.query('SELECT version_no,status FROM audit_reports WHERE id=$1',[revision]))[0];
  assert.equal(returned.status,'DRAFT');
  assert.equal(returned.version_no,version+1);
  await db.query("UPDATE audit_reports SET status='SUBMITTED' WHERE id=$1",[revision]);
  await reportService.approveReportForCrm(crm,audit,'Rechecked');
  assert.equal((await publicationQa(db,revision)).reason,'CORRECTION');
  assert.equal((await publicationQa(db,revision)).blocked,true);
  await review(revision,version+1);
  console.log('PASS: CRM and Admin release gates, sample scope, correction hold, stale and duplicate reviews, revised clearance');
  await assert.rejects(transitionGovernedReport(db,{id:revision,status:'APPROVED'},'publishAdmin'),/simulated_storage_failure/);
  assert.equal((await db.query('SELECT status FROM audit_reports WHERE id=$1',[revision]))[0].status,'APPROVED');
  assert.equal((await db.query('SELECT * FROM audit_report_publications WHERE report_id=$1',[revision])).length,0);
  await db.query('ALTER TABLE audit_report_publications DROP CONSTRAINT simulated_storage_failure');
  await transitionGovernedReport(db,{id:revision,status:'APPROVED'},'publishAdmin');
  assert.notDeepEqual(await readIssuedReport(db,revision),original);
  assert.deepEqual(await readIssuedReport(db,report),original);
  await assert.rejects(readIssuedReport(db,randomUUID()),/Report is not published/);
  // Experienced auditor, clean low-risk report outside the deterministic random sample.
  const clean=randomUUID();
  const [pick]=await db.query('SELECT id FROM (SELECT gen_random_uuid() AS id FROM generate_series(1,100)) t WHERE abs(hashtext(id::text)::bigint)%100>=15 LIMIT 1');
  await db.query("INSERT INTO audits(id,client_id,assigned_auditor_id,status) VALUES($1,$2,$3,'SUBMITTED')",[clean,client,auditor]);
  await db.query("INSERT INTO audit_reports(id,audit_id,status,published_date) SELECT gen_random_uuid(),$1,'PUBLISHED',CURRENT_DATE-1 FROM generate_series(1,5)",[clean]);
  await db.query("INSERT INTO audit_reports(id,audit_id,status,approved_date,version_no,report_type) VALUES($1,$2,'APPROVED',CURRENT_DATE,6,'CLIENT')",[pick.id,clean]);
  assert.equal(await publicationQa(db,pick.id),null);
  await transitionGovernedReport(db,{id:pick.id,status:'APPROVED'},'publishCrm',reviewer);
  assert.equal((await db.query('SELECT status FROM audit_reports WHERE id=$1',[pick.id]))[0].status,'PUBLISHED');
  console.log('PASS: unsampled report can publish without CCO');
  // Recall after publication: the correction is a new report of the same audit,
  // and it needs the CCO again although nothing else would sample it.
  await db.query("INSERT INTO audit_non_compliances SELECT gen_random_uuid(),$1,'CLOSED' FROM generate_series(1,3)",[clean]);
  await review(pick.id,6,'RECALL_REQUESTED','PUBLISHED');
  await db.query('DELETE FROM audit_non_compliances WHERE audit_id=$1',[clean]);
  const picks=await db.query('SELECT id FROM (SELECT gen_random_uuid() AS id FROM generate_series(1,200)) t WHERE abs(hashtext(id::text)::bigint)%100>=15 LIMIT 2');
  const addReport=(id,status,version)=>db.query("INSERT INTO audit_reports(id,audit_id,status,approved_date,version_no,report_type,updated_at) VALUES($1,$2,$3,CURRENT_DATE,$4::int,'CLIENT',now()+$4::int*interval '1 second')",[id,clean,status,version]);
  await addReport(picks[0].id,'APPROVED',7);
  assert.equal((await publicationQa(db,picks[0].id))?.reason,'CORRECTION','a recalled report must be checked again');
  await assert.rejects(transitionGovernedReport(db,{id:picks[0].id,status:'APPROVED'},'publishCrm',reviewer),/CCO sample/);
  // An approved report replaced by a later revision is no longer work for the CCO.
  const queued=async()=>(await reportQaQueue(db,[client])).map(r=>r.reportId);
  assert((await queued()).includes(picks[0].id));
  await addReport(picks[1].id,'DRAFT',8);
  assert(!(await queued()).includes(picks[0].id),'a replaced report must leave the queue');
  await db.query('UPDATE audits SET score=71 WHERE id=$1',[clean]);
  // The report was issued before the audit had a score: the CCO sees what was
  // issued (no score), not the score the audit carries now.
  const [issuedCopy]=await db.query('SELECT assessment_score FROM audit_report_publications WHERE report_id=$1',[pick.id]);
  assert(issuedCopy,'the published report must have an issued copy');
  assert.equal(issuedCopy.assessment_score,null);
  assert.equal((await reportQaQueue(db,[client],pick.id))[0].score,null,'the CCO must see the issued score, not the later audit score');
  console.log('PASS: recall after publication, replaced reports and the score shown to the CCO');
  await verifyLegacyReconstruction(client);
  await db.query("UPDATE audits SET status='SUBMITTED',score=62,submitted_at=now() WHERE id=$1",[audit]);
  await db.query("UPDATE audits SET status='CLOSED',score=100 WHERE id=$1",[audit]);
  assert.equal(Number((await db.query('SELECT score FROM audits WHERE id=$1',[audit]))[0].score),62);
  await db.query("UPDATE audits SET status='CANCELLED' WHERE id=$1",[audit]);
  await assert.rejects(db.query("UPDATE audit_observations SET status='CLOSED' WHERE id=$1",[observation]),/read-only/);
  // Client archival may close metadata, but cannot rewrite or delete findings.
  await db.transaction(async manager => {
    await manager.query('UPDATE clients SET is_deleted=true WHERE id=$1',[client]);
    await manager.query("UPDATE audits SET status='CANCELLED' WHERE id=$1",[audit]);
    await manager.query("UPDATE audit_observations SET status='CLOSED' WHERE id=$1",[observation]);
  });
  assert.equal((await db.query('SELECT status FROM audit_observations WHERE id=$1',[observation]))[0].status,'CLOSED');
  await assert.rejects(db.query("UPDATE audit_observations SET status='CLOSED',observation='forbidden archival edit' WHERE id=$1",[observation]),/read-only/);
  await assert.rejects(db.query('DELETE FROM audit_observations WHERE id=$1',[observation]),/read-only/);
  assert.deepEqual(await readIssuedReport(db,report),original);
  console.log('PASS: idempotent migration, stored PDF, immutable versions, 62% score retention, draft locks, concurrent finalization, CRM/Admin publication and failure rollback. No live data or emails.');
  console.log('PASS: CRM approval/publication remarks survive reload with reviewer/version/time, invalid remarks and duplicate decisions are refused, review-log failure rolls back state and PDF, and new revisions retain separate history.');
}

async function verifyLegacyReconstruction(client) {
  const audit = randomUUID(), report = randomUUID(), nc = randomUUID(), resub = randomUUID(), job = randomUUID();
  await db.query("INSERT INTO audits(id,client_id,audit_code,audit_type,period_code,status,score) VALUES($1,$2,'TEST-LEGACY-RECONSTRUCTION','FACTORY','2026-08','IN_PROGRESS',62)", [audit,client]);
  const observations = [];
  for (let i=1; i<=12; i++) {
    const id = randomUUID(); observations.push(id);
    await db.query("INSERT INTO audit_observations(id,audit_id,sequence_number,observation,risk,status,evidence_file_paths) VALUES($1,$2,$3,$4,'HIGH','OPEN',$5)", [
      id,audit,i,'TEST ONLY reconstruction finding '+i+'. '+('Synthetic long finding and corrective requirement. '.repeat(12)),
      JSON.stringify(['TEST-ONLY-evidence-'+i+'.pdf','TEST-ONLY-photo-'+i+'.png']),
    ]);
  }
  await db.query("INSERT INTO audit_observations(id,audit_id,sequence_number,observation,risk,status) VALUES($1,$2,13,'EXCLUDED-SYNTHETIC-FINDING','LOW','OPEN')",[randomUUID(),audit]);
  await db.query("INSERT INTO audit_reports(id,audit_id,status,report_type,version_no,selected_observation_ids,executive_summary) VALUES($1,$2,'PUBLISHED','CLIENT',1,$3,'TEST ONLY legacy published report without an archived PDF')", [report,audit,JSON.stringify(observations)]);
  const writes = [];
  const readOnly = { query: (sql,params) => {
    if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) { writes.push(sql); throw new Error('Reconstruction attempted a write'); }
    return db.query(sql,params);
  }};
  const pdf = await readIssuedReport(readOnly,report);
  const parser = new PDFParse({data:new Uint8Array(pdf)});
  try {
    const result = await parser.getText();
    assert(result.total > 2, 'Long report must exercise continuation pages');
    for (const page of result.pages) {
      assert.match(page.text.replace(/\s+/g,' '), /RECONSTRUCTED \d{4}-\d{2}-\d{2} FROM CURRENT RECORDS - NOT THE ORIGINALLY ISSUED COPY/, 'Each page must identify the reconstruction');
    }
    assert(result.text.includes('reconstruction finding 12'));
    assert(result.text.includes('TEST-ONLY-evidence-12.pdf'));
    assert(!result.text.includes('EXCLUDED-SYNTHETIC-FINDING'), 'Keep the report observation selection');
    console.log('PASS: legacy reconstruction stamp, findings and attachment index on '+result.total+' PDF pages.');
  } finally { await parser.destroy(); }
  assert.equal(writes.length,0);
  assert.equal((await db.query('SELECT * FROM audit_report_publications WHERE report_id=$1',[report])).length,0);
  if (process.env.AUDIT_TEST_ARTIFACT_DIR) {
    fs.mkdirSync(process.env.AUDIT_TEST_ARTIFACT_DIR,{recursive:true});
    fs.writeFileSync(path.join(process.env.AUDIT_TEST_ARTIFACT_DIR,'legacy-reconstruction.pdf'),pdf);
  }
  // Exercise the real durable NC_ACCEPTED job, refresh and PDF read on one transaction.
  await db.query(`
    CREATE TABLE audit_resubmissions(id uuid PRIMARY KEY,non_compliance_id uuid,final_mark text,resubmitted_at timestamptz DEFAULT now(),created_at timestamptz DEFAULT now());
    CREATE TABLE audit_follow_up_jobs(id uuid PRIMARY KEY,audit_id uuid,nc_id uuid,resubmission_id uuid,event text,payload jsonb,status text,attempts int DEFAULT 0,next_attempt_at timestamptz DEFAULT now(),last_error text,completed_at timestamptz,updated_at timestamptz DEFAULT now());`);
  await db.query("INSERT INTO audit_non_compliances VALUES($1,$2,'ACCEPTED')",[nc,audit]);
  await db.query("INSERT INTO audit_resubmissions(id,non_compliance_id,final_mark) VALUES($1,$2,'COMPLIED')",[resub,nc]);
  await db.query("INSERT INTO audit_follow_up_jobs(id,audit_id,nc_id,resubmission_id,event,payload,status) VALUES($1,$2,$3,$4,'NC_ACCEPTED',$5,'PENDING')",[job,audit,nc,resub,JSON.stringify({action:'NC_ACCEPTED'})]);
  const fixtureAudit = {id:audit,clientId:client,auditCode:'TEST-LEGACY-RECONSTRUCTION',notes:'TEST ONLY isolated reconstruction',score:62};
  const repo = {findOne:async()=>fixtureAudit};
  const unexpectedDelivery = () => { throw new Error('Synthetic fixtures must not send notifications'); };
  const output = new AuditOutputEngineService(repo,{}, {}, {createTicket:unexpectedDelivery,notifyUser:unexpectedDelivery}, {sendAuditReportReady:unexpectedDelivery}, db);
  const managerFor = manager => ({
    query:manager.query.bind(manager), getRepository:()=>repo,
  });
  let refreshed;
  const followUps = new AuditFollowUpsService(db,
    {closeNc:async(id,manager)=>manager.query("UPDATE audit_non_compliances SET status='CLOSED' WHERE id=$1",[id])},
    {refreshAuditOutputs:async(id,manager)=>{refreshed=await output.refreshAuditOutputs(id,managerFor(manager));}},
    {log:async()=>{}},
  );
  assert.equal(await followUps.run(job),'SUCCEEDED');
  assert.equal(refreshed.score.blendedScore,62);
  assert.equal(refreshed.report.version,1);
  assert(refreshed.report.pdfBuffer.length>1000);
  const refreshedParser = new PDFParse({data:new Uint8Array(refreshed.report.pdfBuffer)});
  try {
    for (const page of (await refreshedParser.getText()).pages) {
      assert(page.text.includes('NOT THE ORIGINALLY ISSUED COPY'));
    }
  } finally { await refreshedParser.destroy(); }
  assert.equal((await db.query('SELECT status FROM audit_non_compliances WHERE id=$1',[nc]))[0].status,'CLOSED');
  assert.equal((await db.query('SELECT status FROM audit_follow_up_jobs WHERE id=$1',[job]))[0].status,'SUCCEEDED');
  assert.equal((await db.query('SELECT * FROM audit_report_publications WHERE report_id=$1',[report])).length,0);
  assert.equal(Number((await db.query('SELECT score FROM audits WHERE id=$1',[audit]))[0].score),62);
  assert.equal(await followUps.run(job),'SUCCEEDED');
  assert.equal((await db.query('SELECT attempts FROM audit_follow_up_jobs WHERE id=$1',[job]))[0].attempts,1);
  console.log('PASS: accepted legacy correction refresh succeeds once, preserves score/version, creates no archive and sends no test notifications.');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  if(db?.isInitialized) await db.destroy();
  if(admin.isInitialized){await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.destroy();}
});
