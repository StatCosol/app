// Disposable loopback database only; never reads production connection settings.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { PGlite } = require('./auditxpert-test-db.cjs');
const { AuditDocumentReviewService } = require('../dist/src/audits/audit-document-review.service');
const { AuditDocumentReviewEntity } = require('../dist/src/audits/entities/audit-document-review.entity');
const { AuditNonComplianceEntity } = require('../dist/src/audits/entities/audit-non-compliance.entity');

async function main() {
  const db = new PGlite(); let ds;
  try {
    await db.ready;
    ds = new DataSource({ type:'postgres', host:'127.0.0.1', port:Number(process.env.AUDITXPERT_TEST_PORT || 55439), username:process.env.AUDITXPERT_TEST_USER || 'monthly_close_test', password:process.env.AUDITXPERT_TEST_PASSWORD, database:db.name, extra:{max:1}, synchronize:true, entities:[AuditDocumentReviewEntity, AuditNonComplianceEntity] });
    await ds.initialize();
    await ds.query(`CREATE TABLE audits(id uuid PRIMARY KEY, assigned_auditor_id uuid,client_id uuid,branch_id uuid,contractor_user_id uuid,period_code text,status text,updated_at timestamptz);
      CREATE TABLE audit_reports(audit_id uuid,status text,held_at timestamptz,updated_at timestamptz,created_at timestamptz,saved_pdf text);
      CREATE TABLE contractor_documents(id uuid PRIMARY KEY,client_id uuid,branch_id uuid,contractor_user_id uuid,doc_month text,audit_id uuid,status text,file_name text,review_notes text,reviewed_by_user_id uuid,reviewed_at timestamptz);
      CREATE TABLE branch_documents(id uuid PRIMARY KEY,client_id uuid,branch_id uuid,period_year int,period_month int,status text,file_name text,remarks text,reviewed_by uuid,reviewed_at timestamptz,reviewer_role text);
      CREATE TABLE audit_checklist_items(audit_id uuid,linked_doc_id uuid,linked_doc_table text,status text,automated_remarks text,automation_reviewed boolean,evidence_revision int,updated_at timestamptz);
      CREATE TABLE synthetic_tasks(nc_id uuid);`);
    const auditor = randomUUID(), client = randomUUID(), branch = randomUUID(), vendor = randomUUID();
    const user = { userId:auditor,roleCode:'AUDITOR' };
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
      const outcomes=await Promise.allSettled([f.reverse(), f.reverse()]);
      assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
      const reviews=await ds.query('SELECT compliance_mark,version FROM audit_document_reviews WHERE audit_id=$1 ORDER BY version',[f.auditId]);
      assert.deepEqual(reviews,[{compliance_mark:'COMPLIED',version:1},{compliance_mark:'NON_COMPLIED',version:2}]);
      assert.equal((await ds.query('SELECT * FROM audit_non_compliances WHERE audit_id=$1',[f.auditId])).length,1);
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
    console.log('PASS: branch/vendor reversals, concurrent duplicate guard, one-connection transaction, rollback and issued-report protection');
  } finally { if(ds?.isInitialized) await ds.destroy(); await db.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
