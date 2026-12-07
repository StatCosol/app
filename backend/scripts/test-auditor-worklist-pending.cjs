const assert=require('node:assert/strict');
const path=require('node:path');
require('ts-node').register({transpileOnly:true,project:path.join(__dirname,'../tsconfig.json')});
const {PGlite}=require('./auditxpert-test-db.cjs');
const {AUDITOR_WORKLIST_SQL}=require('../src/auditor/sql/auditor-dashboard.sql');
const {buildWorklist}=require('../src/auditor/auditor-worklist');
(async()=>{const db=new PGlite();try{
await db.exec(`CREATE TABLE audits(id uuid,assigned_auditor_id uuid,client_id uuid,branch_id uuid,contractor_user_id uuid,audit_code text,notes text,status text,audit_type text,period_code text,period_year int,due_date date);
CREATE TABLE clients(id uuid,client_name text); CREATE TABLE client_branches(id uuid,branchname text); CREATE TABLE users(id uuid,name text);
CREATE TABLE audit_checklist_items(audit_id uuid,status text,automated_remarks text,automation_reviewed boolean);
CREATE TABLE audit_document_reviews(audit_id uuid,document_id uuid,source_table text);
CREATE TABLE audit_non_compliances(audit_id uuid,status text,raised_at timestamptz,requested_to_role text);
CREATE TABLE branch_documents(id uuid,client_id uuid,branch_id uuid,period_year int,period_month int);
CREATE TABLE contractor_documents(id uuid,client_id uuid,branch_id uuid,contractor_user_id uuid,audit_id uuid,doc_month text);`);
const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const [audit,user,client,branch,vendor,doc]=[1,2,3,4,5,6].map(id);
await db.query("INSERT INTO audits VALUES($1,$2,$3,$4,$5,'AUD-1','','CORRECTION_PENDING','CONTRACTOR','2026-11',2026,CURRENT_DATE)",[audit,user,client,branch,vendor]);
await db.query("INSERT INTO audit_non_compliances VALUES($1,'AWAITING_REUPLOAD',NOW(),'CONTRACTOR')",[audit]);
async function list(){return buildWorklist((await db.query(AUDITOR_WORKLIST_SQL,[user,null])).rows);}
for(const [status,remarks,verified] of [['PENDING',null,false],['UPLOADED',null,false],['COMPLIED','Generated',false],['COMPLIED','Generated',null],['NOT_APPLICABLE',' ',false]]){
 await db.query('DELETE FROM audit_checklist_items');await db.query('INSERT INTO audit_checklist_items VALUES($1,$2,$3,$4)',[audit,status,remarks,verified]);
 const r=await list();assert.equal(r.needsYou.length,1);assert.equal(r.needsYou[0].checklistPending,1);assert.match(r.needsYou[0].detail,/0 of 1/);
}
await db.query("UPDATE audit_checklist_items SET status='COMPLIED',automation_reviewed=true");assert.equal((await list()).waiting.length,1);
await db.query('INSERT INTO branch_documents VALUES($1,$2,$3,2026,11)',[doc,client,branch]);assert.equal((await list()).needsYou[0].documentsPending,1);
await db.query("INSERT INTO audit_document_reviews VALUES($1,$2,'branch_documents')",[audit,doc]);assert.equal((await list()).waiting.length,1);
await db.query('INSERT INTO contractor_documents VALUES($1,$2,$3,$4,NULL,\'2026-11\')',[id(7),client,branch,vendor]);assert.equal((await list()).needsYou[0].documentsPending,1);
await db.query("INSERT INTO audit_document_reviews VALUES($1,$2,'contractor_documents')",[audit,id(7)]);assert.equal((await list()).waiting.length,1);
await db.query('INSERT INTO contractor_documents VALUES($1,$2,$3,$4,NULL,\'2026-11\'),($5,$6,$3,$7,NULL,\'2026-11\'),($8,$6,$3,$4,NULL,\'2026-10\')',[id(8),id(9),branch,vendor,id(10),client,id(11),id(12)]);assert.equal((await list()).waiting.length,1);
await db.query("UPDATE audits SET period_code='2026-Q4'");assert.equal((await list()).waiting.length,1);
await db.query('DELETE FROM audit_checklist_items');assert.equal((await list()).needsYou.length,1);
assert.equal((await db.query(AUDITOR_WORKLIST_SQL,[id(99),null])).rows.length,0);
console.log('PR 977 PostgreSQL checks passed: pending/uploaded/unverified states, verified completion, branch/contractor review work, client/vendor/period isolation, quarterly code, empty checklist, assignment scope.');
}finally{await db.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
