// Disposable synthetic database only. Never loads application DB settings.
const assert = require('node:assert/strict');
const {PGlite} = require(process.argv[2] || '@electric-sql/pglite');
const {ClientAuditAssignmentService} = require('../dist/src/audits/client-audit-assignment.service');
const {AUDIT_PROGRAMME_DDL} = require('../dist/src/audits/audit-programme.schema');
const {nextAuditCode,assertSchedulable} = require('../dist/src/audits/audit-scheduling');
const {actualAuditSql,actualContractorDocumentSql} = require('../dist/src/common/actual-records');
const {carryForwardAuditDocuments} = require('../dist/src/audits/audit-document-carry-forward');
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
(async()=>{
  const db = new PGlite();
  const adapter = tx => ({query:async(sql,args)=>(await tx.query(sql,args)).rows});
  const data = {transaction:(...args)=>db.transaction(tx=>args.at(-1)(adapter(tx)))};
  const service = new ClientAuditAssignmentService(data);
  const actor = {userId:id(1),roleCode:'CRM'};
  const input = {clientId:id(10),assignedAuditorId:id(2),auditType:'CONTRACTOR',frequency:'MONTHLY',periodYear:2099,periodCode:'2099-12',dueDate:'2099-12-31',notes:'TEST ONLY client-wide assignment'};
  try {
    await db.exec(`
      CREATE TABLE clients(id uuid PRIMARY KEY,status text,is_deleted boolean);
      CREATE TABLE client_assignments_current(client_id uuid,assignment_type text,assigned_to_user_id uuid);
      CREATE TABLE roles(id uuid PRIMARY KEY,code text);
      CREATE TABLE users(id uuid PRIMARY KEY,name text,role_id uuid,is_active boolean,deleted_at timestamp);
      CREATE TABLE client_branches(id uuid PRIMARY KEY,clientid uuid,branchname text,isactive boolean,isdeleted boolean);
      CREATE TABLE branch_contractor(client_id uuid,branch_id uuid,contractor_user_id uuid);
      CREATE TABLE audits(id uuid PRIMARY KEY,audit_code varchar(20) UNIQUE,client_id uuid,branch_id uuid,contractor_user_id uuid,
        assigned_auditor_id uuid,created_by_user_id uuid,frequency text,audit_type text,period_year int,period_code text,status text,
        due_date date,upload_lock_from date,upload_lock_until date,notes text,created_at timestamp DEFAULT NOW());
      CREATE TABLE contractor_documents(id uuid DEFAULT gen_random_uuid(),contractor_user_id uuid,client_id uuid,branch_id uuid,
        doc_type text,title text,audit_id uuid,observation_id uuid,file_name text,file_path text,file_type text,file_size int,
        uploaded_by_user_id uuid,status text,doc_month date,expiry_date date,reviewed_by_user_id uuid,reviewed_at timestamp,
        review_notes text,uploaded_by_role text,acting_on_behalf boolean,original_owner_role text);
      CREATE TABLE audit_resubmissions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),audit_id uuid,document_id uuid,source_table text,file_path text,
        file_name text,mime_type text,file_size bigint,resubmitted_by uuid,resubmitted_at timestamptz,reviewed_at timestamptz,created_at timestamptz DEFAULT now());
      CREATE TABLE audit_logs(entity_type text,entity_id uuid,action text,created_at timestamptz DEFAULT now());
    `);
    for(const sql of AUDIT_PROGRAMME_DDL) await db.query(sql);
    await db.query("INSERT INTO users(id,name,is_active) VALUES($1,'Synthetic CRM',true)",[id(1)]);
    await db.query("INSERT INTO clients VALUES($1,'ACTIVE',FALSE),($2,'ACTIVE',FALSE)",[id(10),id(20)]);
    await db.query("INSERT INTO client_assignments_current VALUES($1,'CRM',$2)",[id(10),id(1)]);
    await db.query("INSERT INTO roles VALUES($1,'AUDITOR'),($2,'CONTRACTOR')",[id(90),id(91)]);
    for(const [n,r,active] of [[2,90,true],[3,90,true],[101,91,true],[102,91,true],[103,91,false]]) await db.query('INSERT INTO users VALUES($1,$2,$3,$4,NULL)',[id(n),`Synthetic user ${n}`,id(r),active]);
    for(const [n,c,active] of [[11,10,true],[12,10,true],[13,10,true],[14,10,false],[21,20,true]]) await db.query('INSERT INTO client_branches VALUES($1,$2,$3,$4,FALSE)',[id(n),id(c),`Synthetic branch ${n}`,active]);
    for(const [c,b,v] of [[10,11,101],[10,11,102],[10,12,101],[10,13,103],[10,14,101],[20,21,102]]) await db.query('INSERT INTO branch_contractor VALUES($1,$2,$3)',[id(c),id(b),id(v)]);
    const preview = await service.preview(actor,input);
    assert.equal(preview.branchCount,3);assert.equal(preview.createCount,3);assert.equal(preview.uncoveredBranches.length,1);
    assert.equal((await db.query('SELECT COUNT(*)::int n FROM audits')).rows[0].n,0);
    await assert.rejects(service.preview({...actor,roleCode:'CLIENT'},input),/CRM access/);
    await assert.rejects(service.preview(actor,{...input,clientId:id(20)}),/not assigned/);
    await assert.rejects(service.preview(actor,{...input,assignedAuditorId:id(101)}),/active auditor/);
    await assert.rejects(service.preview(actor,{...input,branchId:id(11)}),/cannot specify/);
    await assert.rejects(service.preview(actor,{...input,dueDate:'2099-02-30'}),/valid audit/);
    await assert.rejects(service.assign(actor,input),/Preview/);
    await assert.rejects(service.assign(actor,{...input,previewToken:preview.previewToken,dueDate:'2100-01-01'}),/changed/);
    const result = await service.assign(actor,{...input,previewToken:preview.previewToken});
    assert.equal(result.created.length,3);
    const saved=(await db.query('SELECT * FROM audits')).rows;
    assert.ok(saved.every(a=>a.assigned_auditor_id===id(2)&&a.status==='PLANNED'&&a.notes.startsWith('TEST ONLY')));
    // One contractor works at both branches, the other only at the first.
    // Count alone would miss a cross-branch substitution.
    const expectedPairs=[[id(11),id(101)],[id(11),id(102)],[id(12),id(101)]];
    assert.deepEqual(preview.items.map(i=>[i.branchId,i.contractorUserId]),expectedPairs);
    assert.deepEqual(preview.uncoveredBranches.map(b=>b.id),[id(13)]);
    assert.deepEqual(saved.map(a=>[a.branch_id,a.contractor_user_id]).sort(),expectedPairs);
    const members=(await db.query('SELECT audit_id FROM audit_programme_members WHERE programme_id=$1',[result.scheduleId])).rows;
    assert.deepEqual(members.map(m=>m.audit_id).sort(),saved.map(a=>a.id).sort());
    assert.equal((await db.query(`SELECT COUNT(*)::int n FROM audits a WHERE ${actualAuditSql('a')}`)).rows[0].n,0);
    const markerOnly={...input,periodCode:'2099-10',notes:'TEST ONLY'};
    const markerPreview=await service.preview(actor,markerOnly);
    await service.assign(actor,{...markerOnly,previewToken:markerPreview.previewToken});
    assert.equal((await db.query(`SELECT COUNT(*)::int n FROM audits a WHERE ${actualAuditSql('a')}`)).rows[0].n,0);
    await assert.rejects(service.assign(actor,{...input,previewToken:preview.previewToken}),/changed/);
    const repeat=await service.preview(actor,input);assert.equal(repeat.createCount,0);assert.equal(repeat.existingCount,3);
    assert.equal((await service.assign(actor,{...input,previewToken:repeat.previewToken})).created.length,0);
    const actual=await service.preview(actor,{...input,notes:'Operational audit'});assert.equal(actual.createCount,3);
    const conflict=await service.preview(actor,{...input,assignedAuditorId:id(3)});assert.equal(conflict.canAssign,false);
    await assert.rejects(service.assign(actor,{...input,assignedAuditorId:id(3),previewToken:conflict.previewToken}),/conflicting/);
    const factory=await service.preview(actor,{...input,auditType:'FACTORY'});assert.equal(factory.createCount,3);assert.equal(factory.uncoveredBranches.length,0);
    // Both scheduling paths share the same carry-forward helper. New test audits
    // inherit only test-audit evidence, and copies remain explicitly synthetic.
    const source=(await db.query('SELECT * FROM audits WHERE branch_id=$1 AND contractor_user_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1',[id(11),id(101)])).rows[0];
    for(const status of ['APPROVED','REJECTED','PENDING_REVIEW','DRAFT']) await db.query(`INSERT INTO contractor_documents
      (audit_id,client_id,branch_id,contractor_user_id,doc_type,title,file_name,file_path,status,reviewed_by_user_id,reviewed_at)
      VALUES ($1,$2,$3,$4,$5,'Synthetic prior evidence',$6,$6,$5,$7,NOW())`,[source.id,id(10),id(11),id(101),status,`synthetic-${status}.pdf`,id(2)]);
    // Corrupt/mismatched ownership on prior evidence is not propagated.
    await db.query(`INSERT INTO contractor_documents(audit_id,client_id,branch_id,contractor_user_id,doc_type,status)
      VALUES ($1,$2,$3,$4,'WRONG_BRANCH','APPROVED')`,[source.id,id(10),id(12),id(101)]);
    const carryInput={...input,periodYear:2100,periodCode:'2100-01',dueDate:'2100-01-31'};
    const carryPreview=await service.preview(actor,carryInput);
    const carried=await service.assign(actor,{...carryInput,previewToken:carryPreview.previewToken});
    const copies=(await db.query('SELECT * FROM contractor_documents WHERE audit_id=ANY($1::uuid[])',[carried.created.map(a=>a.id)])).rows;
    assert.equal(copies.length,3);assert.ok(copies.every(d=>d.title.startsWith('TEST ONLY')));
    assert.equal(copies.filter(d=>d.status==='APPROVED').length,1);assert.equal(copies.filter(d=>d.status==='PENDING_REVIEW').length,2);
    assert.ok(copies.filter(d=>d.status==='PENDING_REVIEW').every(d=>d.reviewed_by_user_id===null&&d.reviewed_at===null));
    assert.equal((await db.query(`SELECT COUNT(*)::int n FROM contractor_documents d WHERE d.audit_id=ANY($1::uuid[]) AND ${actualContractorDocumentSql('d')}`,[carried.created.map(a=>a.id)])).rows[0].n,0);
    const copiedAudit=(await db.query('SELECT * FROM audits WHERE id=$1',[copies[0].audit_id])).rows[0];
    await carryForwardAuditDocuments(adapter(db),{id:copiedAudit.id,clientId:id(10),branchId:id(11),contractorUserId:id(101),auditType:'CONTRACTOR',notes:copiedAudit.notes});
    assert.equal((await db.query('SELECT COUNT(*)::int n FROM contractor_documents WHERE audit_id=$1',[copiedAudit.id])).rows[0].n,3);
    const actualCarry={...carryInput,periodCode:'2100-02',notes:'Operational audit'};
    const actualCarryPreview=await service.preview(actor,actualCarry);
    const actualCreated=await service.assign(actor,{...actualCarry,previewToken:actualCarryPreview.previewToken});
    assert.equal((await db.query('SELECT COUNT(*)::int n FROM contractor_documents WHERE audit_id=ANY($1::uuid[])',[actualCreated.created.map(a=>a.id)])).rows[0].n,0);
    const actualSource=(await db.query('SELECT id FROM audits WHERE id=ANY($1::uuid[]) AND branch_id=$2 AND contractor_user_id=$3',[actualCreated.created.map(a=>a.id),id(11),id(101)])).rows[0].id;
    for(const [title,file] of [['Prior approved evidence','approved.pdf'],['TEST ONLY mixed evidence','TEST_evidence.pdf']]) await db.query(`INSERT INTO contractor_documents
      (audit_id,client_id,branch_id,contractor_user_id,doc_type,title,file_name,file_path,status)
      VALUES ($1,$2,$3,$4,'APPROVED',$5,$6,$6,'APPROVED')`,[actualSource,id(10),id(11),id(101),title,file]);
    // The auditor accepted a corrected file for it; a later one is not reviewed yet.
    for(const [file,at,reviewed] of [['rejected-again.pdf','2099-01-01','2099-01-02'],['corrected.pdf','2099-01-03','2099-01-04'],['unreviewed.pdf','2099-01-05',null]]) await db.query(`INSERT INTO audit_resubmissions
      (audit_id,document_id,source_table,file_path,file_name,mime_type,file_size,resubmitted_by,resubmitted_at,reviewed_at)
      SELECT audit_id,id,'contractor_documents',$2,$2,'application/pdf',12,$3,$4,$5 FROM contractor_documents WHERE audit_id=$1 AND file_name='approved.pdf'`,[actualSource,file,id(101),at,reviewed]);
    const nextActual={...actualCarry,periodCode:'2100-03'};
    const nextActualPreview=await service.preview(actor,nextActual);
    const nextActualSaved=await service.assign(actor,{...nextActual,previewToken:nextActualPreview.previewToken});
    const actualCopies=(await db.query('SELECT * FROM contractor_documents WHERE audit_id=ANY($1::uuid[])',[nextActualSaved.created.map(a=>a.id)])).rows;
    assert.equal(actualCopies.length,1);assert.equal(actualCopies[0].status,'APPROVED');assert.equal(actualCopies[0].file_name,'corrected.pdf');assert.equal(actualCopies[0].file_path,'corrected.pdf');assert.equal(actualCopies[0].uploaded_by_user_id,id(101));
    const copyFailureInput={...actualCarry,periodCode:'2100-04'};
    const copyFailurePreview=await service.preview(actor,copyFailureInput);
    const copyFailure=new ClientAuditAssignmentService({transaction:(...args)=>db.transaction(tx=>args.at(-1)({query:async(sql,params)=>{
      if(sql.startsWith('INSERT INTO contractor_documents')) throw new Error('synthetic copy failure');
      return (await tx.query(sql,params)).rows;
    }}))});
    await assert.rejects(copyFailure.assign(actor,{...copyFailureInput,previewToken:copyFailurePreview.previewToken}),/copy failure/);
    assert.equal((await db.query("SELECT COUNT(*)::int n FROM audits WHERE period_code='2100-04'")).rows[0].n,0);
    // Two separate PostgreSQL connections submitting the same preview cannot duplicate the batch.
    if(db.client) {
      const {Client}=require('pg');
      const connection=new Client(db.client.connectionParameters);await connection.connect();
      try {
        const concurrent=new ClientAuditAssignmentService({transaction:async(...args)=>{
          await connection.query('BEGIN');
          try { const result=await args.at(-1)(adapter(connection));await connection.query('COMMIT');return result; }
          catch(e) { await connection.query('ROLLBACK');throw e; }
        }});
        const parallelInput={...input,periodCode:'2099-11'};
        const reviewed=await service.preview(actor,parallelInput);
        const submissions=await Promise.allSettled([
          service.assign(actor,{...parallelInput,previewToken:reviewed.previewToken}),
          concurrent.assign(actor,{...parallelInput,previewToken:reviewed.previewToken}),
        ]);
        assert.equal(submissions.filter(r=>r.status==='fulfilled').length,1);
        assert.equal(submissions.filter(r=>r.status==='rejected').length,1);
        assert.equal((await db.query("SELECT COUNT(*)::int n FROM audits WHERE period_code='2099-11'")).rows[0].n,3);
      } finally { await connection.end(); }
    }
    // A contractor added to a branch later joins the schedule that holds the others.
    await db.query('INSERT INTO branch_contractor VALUES($1,$2,$3)',[id(10),id(13),id(101)]);
    const later=await service.preview(actor,nextActual);assert.equal(later.createCount,1);assert.equal(later.existingCount,3);
    const added=await service.assign(actor,{...nextActual,previewToken:later.previewToken});
    assert.equal(added.scheduleId,nextActualSaved.scheduleId);
    assert.equal((await db.query("SELECT COUNT(*)::int n FROM audit_programmes WHERE period_code='2100-03'")).rows[0].n,1);
    assert.equal((await db.query('SELECT COUNT(*)::int n FROM audit_programme_members WHERE programme_id=$1',[added.scheduleId])).rows[0].n,4);
    await db.query('DELETE FROM branch_contractor WHERE branch_id=$1 AND contractor_user_id=$2',[id(13),id(101)]);
    // Audit numbers are compared as numbers: as text, 999 sorts after 1000.
    const numbered=(n,code)=>db.query("INSERT INTO audits(id,audit_code,status) VALUES($1,$2,'CANCELLED')",[id(n),code]);
    assert.equal(await nextAuditCode(adapter(db),2098),'AUD-2098-001');
    await numbered(900,'AUD-2098-999');assert.equal(await nextAuditCode(adapter(db),2098),'AUD-2098-1000');
    await numbered(901,'AUD-2098-1000');await numbered(902,'AUD-2098-OLD');
    assert.equal(await nextAuditCode(adapter(db),2098),'AUD-2098-1001');
    // Only an active auditor, and an active contractor who works at the branch.
    const pair={clientId:id(10),branchId:id(12),contractorUserId:id(101),assignedAuditorId:id(2)};
    await assertSchedulable(adapter(db),pair);
    await assertSchedulable(adapter(db),{...pair,contractorUserId:null});
    await assert.rejects(assertSchedulable(adapter(db),{...pair,contractorUserId:id(102)}),/not assigned to the selected branch/);
    await assert.rejects(assertSchedulable(adapter(db),{...pair,branchId:id(13),contractorUserId:id(103)}),/active contractor/);
    await assert.rejects(assertSchedulable(adapter(db),{...pair,assignedAuditorId:id(103)}),/active auditor/);
    // A disappearing assignment invalidates the preview before any inserts.
    await db.query('DELETE FROM branch_contractor WHERE branch_id=$1 AND contractor_user_id=$2',[id(11),id(102)]);
    await assert.rejects(service.assign(actor,{...input,previewToken:repeat.previewToken}),/changed/);
    // Failure midway rolls back the entire new assignment.
    const rollbackInput={...input,auditType:'FACTORY'};
    const rollbackPreview=await service.preview(actor,rollbackInput);
    const failing = new ClientAuditAssignmentService({transaction:(...args)=>db.transaction(tx=>args.at(-1)({query:async(sql,params)=>{
      if(sql.startsWith('INSERT INTO audits') && params[3]===id(12)) throw new Error('synthetic second insert failure');
      return (await tx.query(sql,params)).rows;
    }}))});
    await assert.rejects(failing.assign(actor,{...rollbackInput,previewToken:rollbackPreview.previewToken}),/second insert/);
    assert.equal((await db.query("SELECT COUNT(*)::int n FROM audits WHERE audit_type='FACTORY'")).rows[0].n,0);
    await db.query('UPDATE audits SET branch_id=NULL WHERE id=$1',[saved[0].id]);
    const incomplete=await service.preview(actor,input);assert.equal(incomplete.canAssign,false);assert.equal(incomplete.blocking.length,1);
    await db.query('DELETE FROM client_assignments_current');
    await assert.rejects(service.assign(actor,{...input,previewToken:incomplete.previewToken}),/not assigned/);
    console.log('PASS: client-wide coverage, tenant/role checks, one auditor, test separation, conflict preservation, preview expiry, duplicate retry and atomic rollback (synthetic database only).');
  } finally { await db.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
