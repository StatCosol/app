const assert=require('node:assert/strict');
const path=require('node:path');
require('ts-node').register({transpileOnly:true,project:path.join(__dirname,'../tsconfig.json')});
const {PGlite}=require('./auditxpert-test-db.cjs');
const {AuditActionDashboardService}=require('../src/audits/audit-action-dashboard.service');
const {ENTRY_CATEGORIES}=require('../src/audits/statutory-audit-entry.catalogue');
const {AUDIT_PROGRAMME_DDL}=require('../src/audits/audit-programme.schema');
const {AUDIT_COPILOT_SUGGESTIONS_DDL}=require('../src/audits/copilot/audit-copilot-suggestion.entity');
(async()=>{
 const db=new PGlite();try{
 await db.exec(`CREATE TABLE clients(id uuid PRIMARY KEY,client_name text,is_deleted boolean DEFAULT false);
 CREATE TABLE users(id uuid PRIMARY KEY,name text);
 CREATE TABLE client_branches(id uuid PRIMARY KEY,branchname text);
 CREATE TABLE audits(id uuid PRIMARY KEY,audit_code text,client_id uuid,branch_id uuid,audit_type text,period_code text,status text,due_date date,contractor_user_id uuid,assigned_auditor_id uuid,notes text);
 CREATE TABLE audit_checklist_items(id uuid PRIMARY KEY,audit_id uuid,item_label text,doc_type text,status text,is_required boolean,linked_doc_id uuid,linked_doc_table text,evidence_revision integer DEFAULT 0,evidence_kind text DEFAULT 'DOCUMENT',automated_remarks text,automation_reviewed boolean);
 CREATE TABLE audit_entry_sessions(audit_id uuid,categories jsonb,audit_mode text,submitted_at timestamptz);
 CREATE TABLE audit_entry_answers(audit_id uuid,item_id text,document_token text);
 CREATE TABLE audit_entry_evidence(audit_id uuid,item_id text,uploaded_at timestamptz,artifact_brief text,PRIMARY KEY(audit_id,item_id));
 CREATE TABLE audit_entry_ai_drafts(audit_id uuid,item_id text,state text,source_token text,updated_at timestamptz DEFAULT now(),PRIMARY KEY(audit_id,item_id));
 CREATE TABLE audit_entry_documents(id uuid,audit_id uuid,item_id text,revision integer,review_version integer,review_status text DEFAULT 'PENDING');
 CREATE TABLE audit_item_evidence(item_id uuid,audit_id uuid);
 CREATE TABLE audit_logs(entity_type text,entity_id uuid,action text,snapshot jsonb);
 CREATE TABLE audit_reports(id uuid DEFAULT gen_random_uuid(),audit_id uuid,status text,report_type text,held_at timestamptz,updated_at timestamptz,created_at timestamptz);
 CREATE TABLE audit_non_compliances(audit_id uuid,document_name text,status text);`);
 for(const sql of [...AUDIT_PROGRAMME_DDL,...AUDIT_COPILOT_SUGGESTIONS_DDL])await db.exec(sql);
 const ids=Array.from({length:8},(_,i)=>`10000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
 const [client,user,branch,audit,schedule,point,other,test]=ids;
 await db.query('INSERT INTO clients(id,client_name) VALUES($1,\'Example Client\')',[client]);
 await db.query('INSERT INTO users VALUES($1,\'Auditor\')',[user]);
 await db.query('INSERT INTO client_branches VALUES($1,\'Branch\')',[branch]);
 for(const [id,owner,notes] of [[audit,user,''],[other,other,''],[test,user,'TEST ONLY dashboard fixture']])await db.query("INSERT INTO audits VALUES($1,'AUD-1',$2,$3,'FACTORY','2026-11','IN_PROGRESS','2026-12-07',NULL,$4,$5)",[id,client,branch,owner,notes]);
 await db.query("INSERT INTO audit_programmes(id,client_id,title,period_code,created_by) VALUES($1,$2,'November schedule','2026-11',$3)",[schedule,client,user]);
 await db.query('INSERT INTO audit_programme_members(audit_id,programme_id) VALUES($1,$2)',[audit,schedule]);
 await db.query("INSERT INTO audit_checklist_items(id,audit_id,item_label,doc_type,status,is_required) VALUES($1,$2,'Training','TRAINING','PENDING',true)",[point,audit]);
 await db.query("INSERT INTO audit_non_compliances VALUES($1,'real.pdf','REUPLOADED'),($1,'TEST ONLY fixture.pdf','REUPLOADED')",[audit]);
 await db.query("INSERT INTO audit_copilot_suggestions(audit_id,item_id,kind,suggestion,model,source,evidence_revision,created_by) VALUES($1,$2,'CHECKLIST','{}','test','AI',0,$3),($1,$2,'CHECKLIST','{}','test','AI',9,$3)",[audit,point,user]);
 const manager={query:async(sql,p)=>{assert.match(sql.trim(),/^SELECT/);return(await db.query(sql,p)).rows;}};
 const svc=new AuditActionDashboardService(manager,{listDocumentsForAudit:async()=>({branchDocuments:[],contractorDocuments:[]})});
 let r=await svc.list({roleCode:'AUDITOR',userId:user});
 assert.equal(r.items.length,1);assert.equal(r.items[0].scheduleId,schedule);assert.equal(r.items[0].actions.find(x=>x.kind==='CORRECTION').text.startsWith('1 '),true);assert.equal(r.items[0].actions.find(x=>x.kind==='AI_READY').text.startsWith('1 '),true);
 // Exercise the actual dashboard SQL against document replacements and review changes.
 const category=ENTRY_CATEGORIES[0];
 await db.query("INSERT INTO audit_entry_sessions VALUES($1,$2,'ONLINE')",[audit,JSON.stringify([category.name])]);
 for(const entry of category.items)await db.query("INSERT INTO audit_entry_answers VALUES($1,$2,'')",[audit,String(entry.id)]);
 const pending=async()=> (await svc.list({roleCode:'AUDITOR',userId:user})).items[0].actions.find(a=>a.kind==='STATUTORY');
 assert.equal(await pending(),undefined); // Current no-document answers.
 const itemId=String(category.items[0].id);
 await db.query('INSERT INTO audit_entry_documents VALUES($1,$2,$3,1,1)',[point,audit,itemId]);
 assert.match((await pending()).text,/1 point/); // First upload invalidates the old empty token.
 await db.query('UPDATE audit_entry_answers SET document_token=$1 WHERE audit_id=$2 AND item_id=$3',[point+':1',audit,itemId]);
 assert.equal(await pending(),undefined);
 await db.query('INSERT INTO audit_entry_documents VALUES($1,$2,$3,2,1)',[other,audit,itemId]);
 assert.match((await pending()).text,/1 point/); // New file ID, same review version.
 const uploads=async()=>(await svc.list({roleCode:'AUDITOR',userId:user})).items[0].actions.find(a=>a.kind==='UPLOAD'&&a.tab==='statutory')?.text;
 assert.match(await uploads(),/^1 document/); // Only the latest revision of a point waits for review.
 await db.query("UPDATE audit_entry_documents SET review_status='APPROVED' WHERE id=$1",[other]);
 assert.equal(await uploads(),undefined);
 await db.query('UPDATE audit_entry_answers SET document_token=$1 WHERE audit_id=$2 AND item_id=$3',[other+':1',audit,itemId]);
 assert.equal(await pending(),undefined);
 await db.query('UPDATE audit_entry_documents SET review_version=2 WHERE id=$1',[other]);
 assert.match((await pending()).text,/1 point/); // Review version also invalidates the answer.
 await db.query("UPDATE audit_entry_sessions SET audit_mode='OFFLINE' WHERE audit_id=$1",[audit]);
 assert.equal(await pending(),undefined); // Offline answers do not depend on auditee files.
 await db.query("UPDATE audit_entry_sessions SET audit_mode='ONLINE' WHERE audit_id=$1",[audit]);
 await db.query('UPDATE audit_entry_answers SET document_token=$1 WHERE audit_id=$2 AND item_id=$3',[other+':2',audit,itemId]);
 assert.equal(await pending(),undefined);
 // Statutory AI alerts must describe the current evidence, just like the checklist.
 const aiCounts=async()=>{
   const card=(await svc.list({roleCode:'AUDITOR',userId:user})).items[0];
   const count=kind=>parseInt(card.actions.find(a=>a.kind===kind&&a.tab==='statutory')?.text.match(/\d+/)?.[0]||'0',10);
   return [count('AI_READY'),count('AI_FAILED')];
 };
 const draft=async(state,token)=>db.query(
   'INSERT INTO audit_entry_ai_drafts(audit_id,item_id,state,source_token) VALUES($1,$2,$3,$4) ON CONFLICT(audit_id,item_id) DO UPDATE SET state=$3,source_token=$4,updated_at=now()',
   [audit,itemId,state,token]);
 await draft('READY','doc:'+other);
 assert.deepEqual(await aiCounts(),[0,0],'saved decision hides draft');
 await db.query("UPDATE audit_entry_answers SET document_token='old' WHERE audit_id=$1 AND item_id=$2",[audit,itemId]);
 assert.deepEqual(await aiCounts(),[1,0],'stale decision does not hide current draft');
 await draft('READY','doc:'+point);
 assert.deepEqual(await aiCounts(),[0,0],'draft about replaced register');
 await draft('FAILED','doc:'+point);
 assert.deepEqual(await aiCounts(),[0,0],'failure about replaced register');
 await draft('FAILED','doc:'+other);
 assert.deepEqual(await aiCounts(),[0,1],'failure about current register');
 // Exercise a replacement while the draft remains unchanged.
 await draft('READY','doc:'+other);
 assert.deepEqual(await aiCounts(),[1,0],'current online draft');
 await db.query('INSERT INTO audit_entry_documents VALUES($1,$2,$3,3,1)',[schedule,audit,itemId]);
 assert.deepEqual(await aiCounts(),[0,0],'new upload invalidates the existing draft');
 await draft('QUEUED','doc:'+schedule);
 await db.query("UPDATE audit_entry_ai_drafts SET updated_at=now()-interval '11 minutes' WHERE audit_id=$1 AND item_id=$2",[audit,itemId]);
 assert.deepEqual(await aiCounts(),[0,1],'interrupted review of the new upload');
 await db.query("DELETE FROM audit_entry_answers WHERE audit_id=$1 AND item_id=$2",[audit,itemId]);
 await db.query("UPDATE audit_entry_sessions SET audit_mode='PHYSICAL' WHERE audit_id=$1",[audit]);
 const uploadedAt='2026-12-01T04:00:00.123456Z';
 const time=new Date(uploadedAt);
 const token=brief=>'ev:'+time.getTime()+':'+require('node:crypto').createHash('sha1').update(brief).digest('hex').slice(0,12);
 await db.query('INSERT INTO audit_entry_evidence VALUES($1,$2,$3,$4)',[audit,itemId,uploadedAt,'Site record']);
 await draft('READY',token('Site record'));
 assert.deepEqual(await aiCounts(),[1,0],'current artifact');
 await db.query("UPDATE audit_entry_evidence SET artifact_brief='Revised note' WHERE audit_id=$1",[audit]);
 assert.deepEqual(await aiCounts(),[0,0],'editing only the artifact brief invalidates the draft');
 await draft('FAILED',token('Revised note'));
 assert.deepEqual(await aiCounts(),[0,1],'current failure');
 await db.query("UPDATE audit_entry_evidence SET uploaded_at=uploaded_at+interval '1 millisecond' WHERE audit_id=$1",[audit]);
 assert.deepEqual(await aiCounts(),[0,0],'replacing the artifact invalidates its failure');
 await db.query('DELETE FROM audit_entry_evidence WHERE audit_id=$1',[audit]);
 await draft('READY','');
 assert.deepEqual(await aiCounts(),[1,0],'manual notes without a file');
 await db.query('UPDATE audit_entry_sessions SET categories=$1 WHERE audit_id=$2',[JSON.stringify([ENTRY_CATEGORIES[1].name]),audit]);
 assert.deepEqual(await aiCounts(),[0,0],'a point removed from scope has no AI alert');
 await db.query('UPDATE audit_entry_sessions SET categories=$1 WHERE audit_id=$2',[JSON.stringify([category.name]),audit]);
 await draft('QUEUED','');
 assert.deepEqual(await aiCounts(),[0,0],'active queue');
 await db.query("UPDATE audit_entry_ai_drafts SET updated_at=now()-interval '12 minutes'");
 assert.deepEqual(await aiCounts(),[0,1],'interrupted queue');
 await db.query("UPDATE audit_entry_sessions SET submitted_at=now()");
 assert.deepEqual(await aiCounts(),[0,0],'submitted checklist');
 console.log('PASS: statutory AI alerts for current documents, site artifacts, notes and queued drafts');
 await db.query("INSERT INTO audit_reports(audit_id,status,held_at,updated_at,created_at) VALUES($1,'SUBMITTED',NULL,NOW(),NOW())",[audit]);
 r=await svc.list({roleCode:'AUDITOR',userId:user});assert.equal(r.items[0].deadlineActionable,false);assert.equal(r.items[0].actions.some(a=>a.kind==='CORRECTION'),true);
 await db.query('UPDATE audit_programmes SET is_test=true WHERE id=$1',[schedule]);
 r=await svc.list({roleCode:'AUDITOR',userId:user});assert.equal(r.items.length,0);
 console.log('Dashboard database checks passed: assignment, synthetic audit/schedule/NC exclusion, context, current AI revision, report deadlines; SELECT-only service.');
 }finally{await db.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
