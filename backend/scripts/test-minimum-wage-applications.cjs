/* Disposable loopback database only; no live data, external calls or notifications. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {DataSource} = require('typeorm');
const {MinimumWageApplicationsService} = require('../dist/src/contractor/contractor-employees/minimum-wage-applications.service');
const {appliedMinimumWage} = require('../dist/src/common/applied-minimum-wage');
const {operationalDate} = require('../dist/src/common/operational-date');
const {ClientCommsCronService} = require('../dist/src/client-contacts/client-comms-cron.service');
const {MinimumWageEntity} = require('../dist/src/contractor/contractor-employees/entities/minimum-wage.entity');
const {MinimumWageController} = require('../dist/src/contractor/contractor-employees/minimum-wage.controller');
const {MinimumWageService} = require('../dist/src/contractor/contractor-employees/minimum-wage.service');
const {PayrollEngineService} = require('../dist/src/payroll/engine/payroll-engine.service');
const url = new URL(process.env.AUDIT_TEST_DB_URL || 'postgresql://report_test@127.0.0.1:55461/postgres');
assert(['127.0.0.1','localhost'].includes(url.hostname), 'Loopback database required');
const schema = 'wage_application_test_' + Date.now();
const adminDb = new DataSource({type:'postgres',url:url.href});
let ds;
async function main() {
  await adminDb.initialize();
  await adminDb.query('CREATE SCHEMA '+schema);
  ds = new DataSource({type:'postgres',url:url.href,entities:[MinimumWageEntity],extra:{max:1,options:'-c search_path='+schema}});
  await ds.initialize();
  await ds.query(`
    CREATE TABLE clients(id uuid PRIMARY KEY,is_active boolean DEFAULT true,is_deleted boolean DEFAULT false);
    CREATE TABLE client_branches(id uuid PRIMARY KEY,clientid uuid,branchname text,statecode text,isactive boolean DEFAULT true,isdeleted boolean DEFAULT false);
    CREATE TABLE client_assignments_current(client_id uuid,assigned_to_user_id uuid);
    CREATE TABLE minimum_wages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),state_code text,skill_category text,scheduled_employment text,monthly_wage numeric,daily_wage numeric,effective_from date,effective_to date,source text,notes text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE payroll_sentinel(id int PRIMARY KEY,amount numeric);
    INSERT INTO payroll_sentinel VALUES(1,12345);
  `);
  const legacyId=randomUUID();
  await ds.query("INSERT INTO minimum_wages(id,state_code,skill_category,scheduled_employment,monthly_wage,effective_from,source) VALUES($1,'YY','SKILLED','TEST FABRICATION',12345,'2026-01-01','LEGACY TEST ONLY')",[legacyId]);
  // Pre-classification imports may contain grades that lack today's required fields.
  const historyId=randomUUID();
  await ds.query("INSERT INTO minimum_wages(id,state_code,skill_category,monthly_wage,effective_from,effective_to) VALUES($1,'ZZ','NOTIFIED_CATEGORY',12345,'2025-01-01','2025-01-31')",[historyId]);
  const migration = fs.readFileSync(path.join(__dirname,'../migrations/20261129_minimum_wage_applications.sql'),'utf8');
  await ds.query(migration); await ds.query(migration);
  const classificationMigration = fs.readFileSync(path.join(__dirname,'../migrations/20261130_minimum_wage_classification.sql'),'utf8');
  await ds.query(classificationMigration); await ds.query(classificationMigration);
  const readHistory=async()=>ds.query('SELECT * FROM minimum_wages WHERE id=$1',[historyId]);
  const beforeGradeMigration=await readHistory();
  const gradeMigration = fs.readFileSync(path.join(__dirname,'../migrations/20261216b_minimum_wage_notified_categories.sql'),'utf8');
  const validated=async()=>(await ds.query("SELECT convalidated FROM pg_constraint WHERE conrelid='minimum_wages'::regclass AND conname='chk_mw_skill'"))[0].convalidated;
  await ds.query(gradeMigration); await ds.query(gradeMigration);
  assert.deepEqual(await readHistory(),beforeGradeMigration,'Legacy classification and amounts must remain untouched');
  assert.equal(await validated(),false);
  await assert.rejects(ds.query("INSERT INTO minimum_wages(state_code,skill_category,monthly_wage,effective_from) VALUES('ZZ','NOTIFIED_CATEGORY',10000,'2026-01-01')"),{code:'23514',constraint:'chk_mw_skill'});
  await assert.rejects(ds.query('UPDATE minimum_wages SET monthly_wage=1 WHERE id=$1',[historyId]),{code:'23514',constraint:'chk_mw_skill'});
  assert.deepEqual(await readHistory(),beforeGradeMigration);
  // A separate table models a clean installation already migrated with the original file.
  await ds.query('CREATE TEMP TABLE minimum_wages (LIKE minimum_wages INCLUDING DEFAULTS)');
  try {
    await ds.query(fs.readFileSync(path.join(__dirname,'../migrations/obsolete/20261216_minimum_wage_notified_categories.sql'),'utf8'));
    await ds.query(gradeMigration);
    assert.equal(await validated(),true);
  } finally {
    await ds.query('DROP TABLE pg_temp.minimum_wages');
  }
  assert.deepEqual(await readHistory(),beforeGradeMigration);
  assert.equal((await ds.query('SELECT publication_required FROM minimum_wages WHERE id=$1',[legacyId]))[0].publication_required,false,'Migration preserves legacy-only fallback');
  const client=randomUUID(),other=randomUUID(),branch=randomUUID(),foreign=randomUUID(),ka=randomUUID(),rateId=randomUUID();
  const admin={id:randomUUID(),roleCode:'ADMIN'}, crm={id:randomUUID(),roleCode:'CRM'};
  await ds.query('INSERT INTO clients(id) VALUES($1),($2)',[client,other]);
  await ds.query("INSERT INTO client_branches(id,clientid,branchname,statecode) VALUES($1,$2,'TEST TS','TS'),($3,$4,'TEST other','TS'),($5,$2,'TEST KA','KA')",[branch,client,foreign,other,ka]);
  await ds.query('INSERT INTO client_assignments_current VALUES($1,$2)',[client,crm.id]);
  const today=operationalDate();
  await ds.query("INSERT INTO minimum_wages(id,state_code,skill_category,scheduled_employment,monthly_wage,daily_wage,effective_from,effective_to,source,notes,zone,occupation,rate_type) VALUES($1,'TS','SKILLED','TEST SCHEDULE',15000,600,'2020-01-01',NULL,'TEST notification',NULL,'ALL','ALL','TOTAL')",[rateId]);
  const svc=new MinimumWageApplicationsService(ds);
  await assert.rejects(svc.publish(crm,rateId),/Only Admin/);
  const publication=await svc.publish(admin,rateId);
  assert.equal((await svc.publish(admin,rateId)).id,publication.id);
  const input={clientId:client,branchId:branch,publicationId:publication.id,effectiveFrom:today,reason:'TEST ONLY explicit application'};
  for(const roleCode of ['CLIENT','CONTRACTOR','AUDITOR','PAYROLL','CCO']) await assert.rejects(svc.apply({...crm,roleCode},input));
  await assert.rejects(svc.apply(crm,{...input,clientId:other,branchId:foreign}),/not assigned/);
  await assert.rejects(svc.apply(crm,{...input,branchId:foreign}),/does not belong/);
  await assert.rejects(svc.apply(crm,{...input,branchId:ka}),/state must match/);
  await assert.rejects(svc.apply(crm,{...input,effectiveFrom:'2020-01-01'}),/future effective/);
  await assert.rejects(svc.apply(crm,{...input,effectiveFrom:'2030-02-31'}),/future effective/);
  await assert.rejects(svc.apply(crm,{...input,publicationId:rateId}),/Published rate not found/);
  await assert.rejects(svc.apply(crm,{...input,reason:'short'}),/reason/);
  const application=await svc.apply(crm,input);
  assert.equal((await svc.apply(crm,input)).id,application.id);
  assert.equal((await svc.history(crm,client)).length,1);
  await assert.rejects(svc.history(crm,other),/not assigned/);
  const scope={clientId:client,branchId:branch,stateCode:'TS',skillCategory:'SKILLED',scheduledEmployment:'TEST SCHEDULE',onDate:today};
  const lookup=s=>appliedMinimumWage((q,p)=>ds.query(q,p),s);
  assert.equal(Number((await lookup(scope)).monthly_wage),15000);
  for(const change of [{clientId:other},{branchId:foreign},{stateCode:'KA'},{skillCategory:'UNSKILLED'},{scheduledEmployment:'OTHER'},{onDate:'2020-01-01'}])
    assert.equal(await lookup({...scope,...change}),null);
  await ds.query('UPDATE minimum_wages SET monthly_wage=16000 WHERE id=$1',[rateId]);
  assert.equal(Number((await lookup(scope)).monthly_wage),15000, 'Editing preparation must not mutate an application snapshot');
  const revision=await svc.publish(admin,rateId);
  assert.notEqual(revision.id,publication.id);
  await svc.apply(crm,{...input,publicationId:revision.id});
  assert.equal(Number((await lookup(scope)).monthly_wage),16000);
  const wageLookup=new MinimumWageService({manager:ds.manager});
  assert.equal((await wageLookup.lookup('TS','SKILLED',today,'TEST SCHEDULE',client,branch)).minimumMonthlyWage,16000);
  await assert.rejects(wageLookup.validateSalary({...scope,monthlySalary:15999}),/below the statutory minimum/);
  const engine=Object.create(PayrollEngineService.prototype);engine.ds=ds;
  assert.equal(await engine.resolveMinWage('TS',today,'SKILLED','TEST SCHEDULE',client,branch),16000);
  await svc.apply(crm,{...input,branchId:undefined,publicationId:publication.id});
  assert.equal(Number((await lookup({...scope,branchId:null})).monthly_wage),15000);
  assert.equal(Number((await lookup(scope)).monthly_wage),16000,'Branch application wins over client default');
  await assert.rejects(ds.query('UPDATE minimum_wage_publications SET snapshot=\'{}\' WHERE id=$1',[publication.id]),/immutable/);
  await assert.rejects(ds.query('DELETE FROM minimum_wage_applications WHERE id=$1',[application.id]),/immutable/);
  await ds.query('DELETE FROM client_assignments_current WHERE assigned_to_user_id=$1',[crm.id]);
  await assert.rejects(svc.apply(crm,input),/not assigned/);
  assert.equal(Number((await ds.query('SELECT amount FROM payroll_sentinel'))[0].amount),12345);
  assert.equal((await ds.query('SELECT * FROM minimum_wage_applications')).length,3);
  await ds.query("UPDATE minimum_wages SET notes='BASIC_ONLY - October VDA unverified' WHERE id=$1",[rateId]);
  await assert.rejects(svc.publish(admin,rateId),/complete wage/);
  await ds.query("UPDATE minimum_wages SET notes=NULL, daily_wage=-1 WHERE id=$1",[rateId]);
  await assert.rejects(svc.publish(admin,rateId),/positive wage/);
  assert.equal((await ds.query('SELECT * FROM minimum_wage_publications')).length,2);
  await ds.query("UPDATE minimum_wages SET daily_wage=600,zone=NULL WHERE id=$1",[rateId]);
  await assert.rejects(svc.publish(admin,rateId),/zone and occupation/);
  await ds.query("UPDATE minimum_wages SET zone='III',occupation='Welder',rate_type='BASIC_ONLY' WHERE id=$1",[rateId]);
  await assert.rejects(svc.publish(admin,rateId),/total rate/);
  await ds.query("UPDATE minimum_wages SET rate_type='TOTAL',monthly_wage=18000 WHERE id=$1",[rateId]);
  const classified = await svc.publish(admin,rateId);
  assert.equal(classified.snapshot.zone,'III'); assert.equal(classified.snapshot.occupation,'Welder');
  await ds.query('INSERT INTO client_assignments_current VALUES($1,$2)',[client,crm.id]);
  await svc.apply(crm,{...input,publicationId:classified.id});
  assert.equal(Number((await lookup(scope)).monthly_wage),16000,'Specific occupation must never become generic');
  assert.equal(Number((await lookup({...scope,zone:'iii',occupation:'welder'})).monthly_wage),18000);
  for(const change of [{zone:'II',occupation:'Welder'},{zone:'III',occupation:'Fitter'},{zone:'III'}])
    assert.equal(Number((await lookup({...scope,...change})).monthly_wage),16000,'Mismatched or absent classification cannot use restricted rate');
  assert.equal(Number((await ds.query('SELECT amount FROM payroll_sentinel'))[0].amount),12345);

  assert.equal((await wageLookup.lookup('TS','SKILLED',today,'TEST SCHEDULE',client,branch,'III','Welder')).minimumMonthlyWage,18000);
  const repo=ds.getRepository(MinimumWageEntity), classifiedLookup=new MinimumWageService(repo);
  const controller=new MinimumWageController(repo,classifiedLookup);
  const categories=Array.from({length:9},(_,i)=>({stateCode:'ZZ',skillCategory:'SKILLED',scheduledEmployment:'TEST FABRICATION',zone:'III',occupation:'TEST occupation '+i,rateType:'TOTAL',monthlyWage:10000+i,effectiveFrom:'2026-01-01',source:'ISOLATED TEST ONLY'}));
  assert.equal((await controller.bulkImport({rows:categories})).inserted,9,'Same skill occupations remain separate');
  assert.equal((await controller.bulkImport({rows:categories})).skipped,9);
  assert.equal((await controller.bulkImport({rows:[{...categories[0],zone:'iii',occupation:'test occupation 0'}]})).skipped,1,'Case differences must not duplicate a classification');
  assert.equal((await controller.bulkImport({rows:[{...categories[0],monthlyWage:12000}]})).updated,1);
  assert.equal((await classifiedLookup.lookup('ZZ','SKILLED',today,'TEST FABRICATION',null,null,'III','TEST occupation 0')).minimumMonthlyWage,undefined,'Unapplied prepared totals cannot affect salary checks');
  assert.equal((await classifiedLookup.lookup('ZZ','SKILLED',today,'TEST FABRICATION')).minimumMonthlyWage,undefined);
  assert.equal((await classifiedLookup.lookup('ZZ','SKILLED',today,'TEST FABRICATION',null,null,'II','TEST occupation 0')).minimumMonthlyWage,undefined);
  assert.equal((await controller.bulkImport({rows:[{...categories[0],rateType:'BASIC_ONLY',monthlyWage:99999}]})).inserted,1);
  assert.equal((await classifiedLookup.lookup('ZZ','SKILLED',today,'TEST FABRICATION',null,null,'III','TEST occupation 0')).minimumMonthlyWage,undefined,'Basic-only cannot become a payroll total');
  assert.equal((await controller.bulkImport({rows:[{...categories[0],zone:'II'}],dryRun:true})).inserted,1);
  assert.equal((await classifiedLookup.lookup('ZZ','SKILLED',today,'TEST FABRICATION',null,null,'II','TEST occupation 0')).minimumMonthlyWage,undefined,'Dry-run does not persist');
  assert.equal(Number((await ds.query('SELECT amount FROM payroll_sentinel'))[0].amount),12345);
  await controller.create({...categories[0],zone:'ALL',occupation:'ALL',monthlyWage:99999});
  assert.equal((await classifiedLookup.lookup('ZZ','SKILLED',today,'TEST FABRICATION')).minimumMonthlyWage,undefined,'Even ALL classified totals require publication and CRM application');
  await controller.create({...categories[0],stateCode:'XX',zone:null,occupation:null,rateType:'UNSPECIFIED',monthlyWage:12345});
  assert.equal((await classifiedLookup.lookup('XX','SKILLED',today,'TEST FABRICATION')).minimumMonthlyWage,undefined,'New unverified drafts are not legacy fallback');
  assert.equal((await classifiedLookup.lookup('YY','SKILLED',today,'TEST FABRICATION')).minimumMonthlyWage,12345,'Preserve legacy unclassified fallback');
  const legacyEdit=await controller.update(legacyId,{monthlyWage:19000});
  assert.notEqual(legacyEdit.id,legacyId,'Editing legacy preparation creates a draft revision');
  assert.equal((await classifiedLookup.lookup('YY','SKILLED',today,'TEST FABRICATION')).minimumMonthlyWage,12345,'Legacy fallback remains unchanged while a revision is prepared');
  const legacyImport={...categories[0],stateCode:'YY',zone:null,occupation:null,rateType:'UNSPECIFIED',monthlyWage:20000,source:'LEGACY TEST ONLY'};
  assert.equal((await controller.bulkImport({rows:[legacyImport]})).updated,1);
  assert.equal((await controller.bulkImport({rows:[legacyImport]})).skipped,1);
  assert.equal((await classifiedLookup.lookup('YY','SKILLED',today,'TEST FABRICATION')).minimumMonthlyWage,12345,'Import updates draft instead of legacy fallback');
  const digestService=Object.assign(Object.create(ClientCommsCronService.prototype),{ds});
  const digestDraft=await controller.create({...categories[0],effectiveFrom:today,zone:'III',occupation:'Digest Welder',monthlyWage:19000});
  assert.equal((await digestService.latestMinimumWageRevisions(new Date(today))).length,0,'Prepared and legacy unverified rows do not enter client digests');
  await svc.publish(admin,digestDraft.id);
  let digestRates=await digestService.latestMinimumWageRevisions(new Date(today));
  assert.equal(digestRates.length,1);assert.equal(digestRates[0].zone,'III');assert.equal(digestRates[0].occupation,'Digest Welder');assert.equal(digestRates[0].rateType,'TOTAL');
  await controller.update(digestDraft.id,{monthlyWage:20000});
  assert.equal((await digestService.latestMinimumWageRevisions(new Date(today)))[0].monthlyWage,19000,'Editing preparation must not alter a published notification');
  await svc.publish(admin,digestDraft.id);
  digestRates=await digestService.latestMinimumWageRevisions(new Date(today));
  assert.equal(digestRates.length,1);assert.equal(digestRates[0].monthlyWage,20000,'Only latest publication revision appears');
  assert.ok(digestService.renderMinimumWageDigest(digestRates).includes('Digest Welder'));
  for(let i=1;i<=160;i++){
    const additional=await controller.create({...categories[0],effectiveFrom:today,zone:'III',occupation:'Digest category '+i,monthlyWage:19000});
    await svc.publish(admin,additional.id);
  }
  digestRates=await digestService.latestMinimumWageRevisions(new Date(today));
  assert.equal(digestRates.length,161,'The combined digest must not silently truncate a published schedule');
  assert.ok(digestService.renderMinimumWageDigest(digestRates).includes('Digest category 160'));
  const grade={stateCode:'TS',skillCategory:'NOTIFIED_CATEGORY',scheduledEmployment:'Test schedule',zone:'Centre 1',occupation:'Grade A',rateType:'TOTAL',monthlyWage:13001,dailyWage:500.04,effectiveFrom:today,effectiveTo:today,source:'Test notification'};
  const grades=[grade,{...grade,zone:'Centre 2',monthlyWage:14500},{...grade,rateType:'BASIC_ONLY',monthlyWage:9999}];
  const preview=await controller.bulkImport({rows:grades,dryRun:true});
  assert.equal(preview.inserted,3);
  assert.equal((await controller.list('TS','NOTIFIED_CATEGORY')).total,0);
  for(const change of [{zone:'ALL'},{occupation:null},{scheduledEmployment:''},{source:null},{rateType:'UNSPECIFIED'},{effectiveTo:'2025-02-29'}])
    await assert.rejects(controller.create({...grade,...change}));
  await assert.rejects(controller.bulkImport({rows:[grade,{...grade,zone:'centre 1'}]}),/Duplicate/);
  assert.equal((await controller.list('TS','NOTIFIED_CATEGORY')).total,0,'No partial grade import');
  const imported=await controller.bulkImport({rows:grades});
  assert.equal(imported.inserted,3);
  assert.equal((await controller.bulkImport({rows:grades.map(r=>({...r,scheduledEmployment:'TEST SCHEDULE'}))})).skipped,3);
  await assert.rejects(controller.bulkImport({rows:[{...grade,monthlyWage:1}]}),/Conflicting/);
  await assert.rejects(svc.publish(admin,imported.results[2].id),/total rate/);
  const exact=(z='Centre 1',occ='Grade A',s='Test schedule',cl=client,br=branch,date=today)=>classifiedLookup.lookup('TS','NOTIFIED_CATEGORY',date,s,cl,br,z,occ);
  assert.equal((await exact()).minimumMonthlyWage,undefined);
  for(const {id} of imported.results.slice(0,2)){
    const pub=await svc.publish(admin,id);
    await svc.apply(crm,{...input,publicationId:pub.id});
  }
  assert.equal((await exact('centre 1','grade a')).minimumMonthlyWage,13001);
  assert.equal((await exact('Centre 2')).minimumMonthlyWage,14500);
  assert.equal((await exact('')).reason,'zone required');
  assert.equal((await exact('Centre 1','')).reason,'occupation required');
  for(const args of [['ALL'],['Centre 3'],['Centre 1','Grade B'],['Centre 1','Grade A','other'],
    ['Centre 1','Grade A','Test schedule',other,foreign],['Centre 1','Grade A','Test schedule',client,ka],
    ['Centre 1','Grade A','Test schedule',client,branch,'2099-12-31']])
    assert.equal((await exact(...args)).minimumMonthlyWage,undefined);
  console.log('PASS: Exact grades, transactional preview/import, conflict rollback, total basis, dates, scope and duplicate protections');
  assert.equal(Number((await ds.query('SELECT amount FROM payroll_sentinel'))[0].amount),12345);
  console.log('PASS: Classification migration, nine-category idempotent import, case-insensitive keys, unpublished-rate isolation, exact zone/occupation matching, BASIC_ONLY denial, legacy preservation, Admin publication, current CRM assignment, cross-client/branch denial, single-connection transactions, state/skill/schedule/date matching, immutable snapshots, revisions, idempotent application, branch precedence, retained history and unchanged payroll sentinel.');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  if(ds?.isInitialized) await ds.destroy();
  if(adminDb.isInitialized){await adminDb.query('DROP SCHEMA '+schema+' CASCADE'); await adminDb.destroy();}
});
