// Disposable loopback database only; never reads production connection settings.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { PGlite } = require('./auditxpert-test-db.cjs');
const { AuditDocumentReviewService } = require('../dist/src/audits/audit-document-review.service');
const { AuditDocumentReviewEntity } = require('../dist/src/audits/entities/audit-document-review.entity');
const { AuditNonComplianceEntity } = require('../dist/src/audits/entities/audit-non-compliance.entity');
const { AuditResubmissionEntity } = require('../dist/src/audits/entities/audit-resubmission.entity');
const { AuditEntity } = require('../dist/src/audits/entities/audit.entity');
const { AuditNcService } = require('../dist/src/audits/audit-nc.service');

async function main() {
  const db = new PGlite(); let ds;
  try {
    await db.ready;
    ds = new DataSource({ type:'postgres', host:'127.0.0.1', port:Number(process.env.AUDITXPERT_TEST_PORT || 55439), username:process.env.AUDITXPERT_TEST_USER || 'monthly_close_test', password:process.env.AUDITXPERT_TEST_PASSWORD, database:db.name, extra:{max:1}, synchronize:true, entities:[AuditDocumentReviewEntity, AuditNonComplianceEntity, AuditResubmissionEntity] });
    await ds.initialize();
    await ds.query(`CREATE TABLE audits(id uuid PRIMARY KEY, assigned_auditor_id uuid,client_id uuid,branch_id uuid,contractor_user_id uuid,period_code text,status text,updated_at timestamptz,notes text,audit_code text,submitted_at timestamptz);
      CREATE TABLE audit_entry_sessions(audit_id uuid PRIMARY KEY,audit_mode text,submitted_at timestamptz);
      CREATE TABLE audit_entry_documents(audit_id uuid,item_id text,revision int,review_status text);
      CREATE TABLE system_tasks(reference_type text,reference_id uuid,status text,closed_at timestamptz,updated_at timestamptz);
      CREATE TABLE audit_reports(audit_id uuid,status text,held_at timestamptz,updated_at timestamptz,created_at timestamptz,saved_pdf text);
      CREATE TABLE contractor_documents(id uuid PRIMARY KEY,client_id uuid,branch_id uuid,contractor_user_id uuid,doc_month text,audit_id uuid,status text,file_name text,review_notes text,reviewed_by_user_id uuid,reviewed_at timestamptz);
      CREATE TABLE branch_documents(id uuid PRIMARY KEY,client_id uuid,branch_id uuid,period_year int,period_month int,status text,file_name text,remarks text,reviewed_by uuid,reviewed_at timestamptz,reviewer_role text);
      CREATE TABLE audit_checklist_items(id uuid DEFAULT gen_random_uuid(),audit_id uuid,linked_doc_id uuid,linked_doc_table text,status text,automated_remarks text,automation_reviewed boolean,evidence_revision int,updated_at timestamptz);
      CREATE TABLE audit_item_reviews(item_id uuid);
      CREATE TABLE roles(id uuid PRIMARY KEY,code text);
      CREATE TABLE users(id uuid PRIMARY KEY,client_id uuid,role_id uuid,deleted_at timestamptz,is_active boolean NOT NULL DEFAULT true,created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE user_branches(user_id uuid,branch_id uuid);
      CREATE TABLE synthetic_tasks(nc_id uuid);`);
    const auditor = randomUUID(), client = randomUUID(), branch = randomUUID(), vendor = randomUUID();
    const user = { userId:auditor,roleCode:'AUDITOR' };
    const clientUser=randomUUID(), role=randomUUID();
    await ds.query("INSERT INTO roles VALUES($1,'CLIENT')",[role]);
    await ds.query('INSERT INTO users(id,client_id,role_id,deleted_at) VALUES($1,$2,$3,NULL)',[clientUser,client,role]);
    await ds.query('INSERT INTO users(id,client_id) VALUES($1,$2)',[vendor,client]);
    // Three people who must never receive this branch's corrections: a user of
    // another branch, a contractor mapped to this branch (both created earlier),
    // and a company-wide user while the branch has its own.
    const otherBranchUser=randomUUID(), masterUser=randomUUID(), contractorRole=randomUUID(), otherBranch=randomUUID();
    await ds.query("INSERT INTO roles VALUES($1,'CONTRACTOR')",[contractorRole]);
    await ds.query("UPDATE users SET role_id=$2,created_at=now()-interval '3 days' WHERE id=$1",[vendor,contractorRole]);
    for (const extra of [otherBranchUser,masterUser])
      await ds.query("INSERT INTO users(id,client_id,role_id,created_at) VALUES($1,$2,$3,now()-interval '2 days')",[extra,client,role]);
    for (const [id,at] of [[clientUser,branch],[vendor,branch],[otherBranchUser,otherBranch]])
      await ds.query('INSERT INTO user_branches VALUES($1,$2)',[id,at]);
    // Exercise the real upload service with the fixture audit's minimal columns.
    const corrections=Object.assign(Object.create(AuditNcService.prototype),{
      dataSource:{transaction:callback=>ds.transaction(manager=>callback({
        query:(...args)=>manager.query(...args),
        getRepository:entity=>entity===AuditEntity ? {
          findOne:async options=>{const [row]=await manager.query('SELECT id,status,client_id AS "clientId",branch_id AS "branchId" FROM audits WHERE id=$1 FOR UPDATE',[options.where.id]);return row;},
          save:async audit=>{await manager.query('UPDATE audits SET status=$2 WHERE id=$1',[audit.id,audit.status]);return audit;},
        }:manager.getRepository(entity),
      }))},
      followUps:{enqueue:async()=> 'synthetic-job',run:async()=> 'SUCCEEDED'},
    });
    let taskFails = false;
    const engine = { createTaskForNc: async (id, manager) => {
      assert(manager, 'must reuse the transaction with a one-connection pool');
      await manager.query('INSERT INTO synthetic_tasks VALUES($1)', [id]);
      if(taskFails) throw new Error('synthetic task failure');
    }};
    const svc = new AuditDocumentReviewService(null,null,null,null,null,ds,engine,null,null,null);
    async function fixture(source) {
      const auditId=randomUUID(), docId=randomUUID();
      await ds.query("INSERT INTO audits VALUES($1,$2,$3,$4,$5,'2026-11','IN_PROGRESS',NOW())",[auditId,auditor,client,branch,vendor]);
      if(source==='branch_documents') await ds.query("INSERT INTO branch_documents(id,client_id,branch_id,period_year,period_month,status,file_name) VALUES($1,$2,$3,2026,11,'APPROVED','TEST evidence.pdf')",[docId,client,branch]);
      else await ds.query("INSERT INTO contractor_documents(id,client_id,branch_id,contractor_user_id,doc_month,status,file_name) VALUES($1,$2,$3,$4,'2026-11','APPROVED','TEST evidence.pdf')",[docId,client,branch,vendor]);
      const repo=ds.getRepository(AuditDocumentReviewEntity);
      const review=await repo.save(repo.create({auditId,documentId:docId,sourceTable:source,complianceMark:'COMPLIED',auditorRemark:'Original approval',version:1,reviewedBy:auditor,reviewedAt:new Date()}));
      return {auditId,docId,review,reverse:()=>svc.reverseApproval(user,auditId,docId,source,review.id,'Wrong month reviewed')};
    }
    for(const source of ['branch_documents','contractor_documents']) {
      const f=await fixture(source);
      if(source==='branch_documents') {
        await ds.query("UPDATE audits SET status='SUBMITTED' WHERE id=$1",[f.auditId]);
        await ds.query("INSERT INTO audit_reports VALUES($1,'DRAFT',NULL,NOW(),NOW(),NULL)",[f.auditId]);
      }
      const manual=randomUUID(), automatic=randomUUID();
      await ds.query("INSERT INTO audit_checklist_items(id,audit_id,linked_doc_id,linked_doc_table,status,automated_remarks,automation_reviewed,evidence_revision) VALUES($1,$3,$4,$5,'COMPLIED','manual retained',true,0),($2,$3,$4,$5,'COMPLIED','old automation',true,0)",[manual,automatic,f.auditId,f.docId,source]);
      await ds.query('INSERT INTO audit_item_reviews VALUES($1)',[manual]);
      const outcomes=await Promise.allSettled([f.reverse(), f.reverse()]);
      assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
      const reviews=await ds.query('SELECT compliance_mark,version FROM audit_document_reviews WHERE audit_id=$1 ORDER BY version',[f.auditId]);
      assert.deepEqual(reviews,[{compliance_mark:'COMPLIED',version:1},{compliance_mark:'NON_COMPLIED',version:2}]);
      assert.equal((await ds.query('SELECT * FROM audit_non_compliances WHERE audit_id=$1',[f.auditId])).length,1);
      const [nc]=await ds.query('SELECT * FROM audit_non_compliances WHERE audit_id=$1',[f.auditId]);
      assert.equal(nc.requested_to_user_id,source==='branch_documents'?clientUser:vendor);
      const [manualItem]=await ds.query('SELECT status,automated_remarks FROM audit_checklist_items WHERE id=$1',[manual]);
      assert.deepEqual(manualItem,{status:'COMPLIED',automated_remarks:'manual retained'});
      assert.equal((await ds.query('SELECT status FROM audit_checklist_items WHERE id=$1',[automatic]))[0].status,'NON_COMPLIED');
      const file={path:'TEST-correction.pdf',originalname:'TEST-correction.pdf',mimetype:'application/pdf',size:10};
      for (const [userId,clientId] of [[otherBranchUser,client],[randomUUID(),randomUUID()]])
        await assert.rejects(corrections.uploadCorrectedFile({userId,roleCode:'CLIENT',clientId},nc.id,file),/Not your NC/);
      const uploaded=await corrections.uploadCorrectedFile({userId:nc.requested_to_user_id,roleCode:source==='branch_documents'?'CLIENT':'CONTRACTOR'},nc.id,file);
      assert.equal(uploaded.status,'REUPLOADED');
      assert.equal((await ds.query('SELECT resubmitted_by FROM audit_resubmissions WHERE id=$1',[uploaded.resubmissionId]))[0].resubmitted_by,nc.requested_to_user_id);
    }
    // Without a user of its own, the branch is answered by the company-wide one.
    await ds.query('UPDATE users SET is_active=false WHERE id=$1',[clientUser]);
    const fallback=await fixture('branch_documents'); await fallback.reverse();
    assert.equal((await ds.query('SELECT requested_to_user_id FROM audit_non_compliances WHERE audit_id=$1',[fallback.auditId]))[0].requested_to_user_id,masterUser);
    await ds.query('UPDATE users SET is_active=(id=$1) WHERE id IN ($1,$2)',[clientUser,masterUser]);
    for (const source of ['branch_documents','contractor_documents']) {
      const f=await fixture(source);
      const recipient=source==='branch_documents'?clientUser:vendor;
      for (const unavailable of ['inactive','deleted']) {
        await ds.query('UPDATE users SET is_active=$2,deleted_at=$3 WHERE id=$1',[recipient,unavailable!=='inactive',unavailable==='deleted'?new Date():null]);
        await assert.rejects(f.reverse(),/No (active contractor|client) user/);
        assert.equal((await ds.query(`SELECT status FROM ${source} WHERE id=$1`,[f.docId]))[0].status,'APPROVED');
        assert.equal((await ds.query('SELECT * FROM audit_document_reviews WHERE audit_id=$1',[f.auditId])).length,1);
        assert.equal((await ds.query('SELECT * FROM audit_non_compliances WHERE audit_id=$1',[f.auditId])).length,0);
      }
      await ds.query('UPDATE users SET is_active=true,deleted_at=NULL WHERE id=$1',[recipient]);
      await f.reverse();
    }
    // A first decision on a branch document runs its real SQL: the query used to
    // read branch_documents.audit_id, a column that has never existed.
    for (const [decision,status] of [['NON_COMPLIED','REJECTED'],['COMPLIED','APPROVED']]) {
      const f=await fixture('branch_documents');
      await ds.query("UPDATE branch_documents SET status='UPLOADED' WHERE id=$1",[f.docId]);
      const review=new AuditDocumentReviewService(
        {findOne:async()=>({id:f.auditId,clientId:client,branchId:branch,contractorUserId:null,assignedAuditorId:auditor,status:'IN_PROGRESS'})},
        null,null,ds.getRepository(AuditDocumentReviewEntity),ds.getRepository(AuditNonComplianceEntity),ds,{createTaskForNc:async()=>{},closeNc:async()=>{}},null,null,null);
      Object.assign(review,{
        listDocumentsForAudit:async()=>({branchDocuments:[{id:f.docId,status:'SUBMITTED'}],contractorDocuments:[]}),
        autoLinkChecklistItem:async()=>{},autoCreateObservationFromRejection:async()=>{},notifyAuditRejection:async()=>{},
      });
      await review.reviewDocumentForAudit(user,f.auditId,f.docId,decision,'TEST wrong month','branch_documents');
      assert.equal((await ds.query('SELECT status FROM branch_documents WHERE id=$1',[f.docId]))[0].status,status);
      const ncs=await ds.query('SELECT requested_to_user_id FROM audit_non_compliances WHERE audit_id=$1',[f.auditId]);
      assert.deepEqual(ncs.map(nc=>nc.requested_to_user_id),decision==='COMPLIED'?[]:[clientUser]);
    }
    const f=await fixture('contractor_documents');taskFails=true;
    await assert.rejects(f.reverse(),/synthetic task failure/);
    assert.equal((await ds.query('SELECT status FROM contractor_documents WHERE id=$1',[f.docId]))[0].status,'APPROVED');
    assert.equal((await ds.query('SELECT * FROM audit_document_reviews WHERE audit_id=$1',[f.auditId])).length,1);
    assert.equal((await ds.query('SELECT * FROM audit_non_compliances WHERE audit_id=$1',[f.auditId])).length,0);
    taskFails=false;
    await ds.query("INSERT INTO audit_reports VALUES($1,'PUBLISHED',NULL,NOW(),NOW(),'immutable-issued-copy')",[f.auditId]);
    await assert.rejects(f.reverse(),/draft revision/);
    assert.equal((await ds.query('SELECT saved_pdf FROM audit_reports WHERE audit_id=$1',[f.auditId]))[0].saved_pdf,'immutable-issued-copy');
    console.log('PASS: branch-first recipient routing, branch document decisions, assigned recipient correction uploads, wrong-user rejection, explicit checklist preservation, submitted draft reversal, concurrent duplicate guard, one-connection transaction, rollback and issued-report protection');
  } finally { if(ds?.isInitialized) await ds.destroy(); await db.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
