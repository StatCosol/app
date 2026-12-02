// Local-only, disposable-schema integration test. Never reads .env or production credentials.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {DataSource}=require('typeorm');
const entities=require('../dist/src/accounts-billing/entities');
const {AssistantActions}=require('../dist/src/assistant/assistant-actions');
const {PostgresActionStore}=require('../dist/src/assistant/assistant-action-store');
const {InvoicePaymentAction}=require('../dist/src/assistant/invoice-payment-action');
const {InvoicePaymentsService}=require('../dist/src/accounts-billing/services/invoice-payments.service');
const schema='assistant_action_test_'+Date.now();
const base={type:'postgres',host:'127.0.0.1',port:Number(process.env.AUTOMATION_TEST_PORT||55439),username:'postgres',database:'postgres',password:process.env.AUTOMATION_TEST_PASSWORD||undefined};
const admin=new DataSource(base);
let db;
async function main(){
 await admin.initialize();
 await admin.query(`CREATE SCHEMA "${schema}"`);
 try {
  db=new DataSource({...base,schema,uuidExtension:'pgcrypto',extra:{options:`-c search_path=${schema}`,max:4},entities:Object.values(entities),synchronize:true});
  await db.initialize();
  await db.query('CREATE TABLE roles(id uuid PRIMARY KEY,code text); CREATE TABLE users(id uuid PRIMARY KEY,role_id uuid,is_active boolean,deleted_at timestamptz)');
  await db.query(fs.readFileSync(path.join(__dirname,'../migrations/20261202_assistant_action_proposals.sql'),'utf8'));
  const user=randomUUID(),role=randomUUID(),tenant=randomUUID();
  await db.query('INSERT INTO roles VALUES($1,\'ACCOUNTS\')',[role]);
  await db.query('INSERT INTO users VALUES($1,$2,true,NULL)',[user,role]);
  const client=await db.getRepository(entities.BillingClient).save({tenantId:tenant,billingCode:'TEST',legalName:'Isolated test',billingEmail:'test@example.invalid',stateName:'Test',stateCode:'00',billingAddress:'Test only'});
  const newInvoice=()=>db.getRepository(entities.Invoice).save({tenantId:tenant,billingClientId:client.id,invoiceType:'TAX_INVOICE',invoiceNumber:'TEST/'+randomUUID(),invoiceDate:'2026-12-02',financialYear:'2026-27',grandTotal:200,amountReceived:0,balanceOutstanding:200,invoiceStatus:'APPROVED',createdBy:user});
  const payments=new InvoicePaymentsService(db.getRepository(entities.Invoice),db.getRepository(entities.InvoicePayment),db);
  const store=new PostgresActionStore(db),adapter=new InvoicePaymentAction(payments);
  const engine=new AssistantActions(store,[adapter]);
  const actor={userId:user,sessionId:'isolated-test-session'};
  const invoice=await newInvoice();
  const input={invoiceId:invoice.id,amountReceived:100,tdsAmount:10,paymentDate:'2026-12-02',paymentMode:'NEFT',referenceNumber:'TEST-REFERENCE'};
  const p=await engine.prepare(actor,adapter.name,input);
  assert.equal(await db.getRepository(entities.InvoicePayment).count(),0);
  const results=await Promise.all([engine.confirm(actor,p.id),engine.confirm(actor,p.id)]);
  assert.deepEqual(results[0],results[1]);
  assert.equal(await db.getRepository(entities.InvoicePayment).count(),1);
  const paid=await db.getRepository(entities.Invoice).findOneByOrFail({id:invoice.id});
  assert.equal(Number(paid.balanceOutstanding),100);
  const receipt=await db.getRepository(entities.InvoicePayment).findOneByOrFail({id:results[0].recordIds[0]});
  assert.equal(Number(receipt.netReceived),90);
  assert.equal((await db.query('SELECT * FROM assistant_action_events')).length,1);
  await assert.rejects(engine.confirm({...actor,sessionId:'other'},p.id));
  const stale=await engine.prepare(actor,adapter.name,input);
  await db.getRepository(entities.Invoice).update(invoice.id,{amountReceived:120,balanceOutstanding:80});
  await assert.rejects(engine.confirm(actor,stale.id));
  const next=await newInvoice();
  const rollback=await engine.prepare(actor,adapter.name,{...input,invoiceId:next.id});
  const originalAudit=store.audit.bind(store);
  store.audit=async()=>{throw new Error('Simulated event log failure');};
  await assert.rejects(engine.confirm(actor,rollback.id),/Simulated/);
  assert.equal(await db.getRepository(entities.InvoicePayment).count(),1);
  assert.equal(Number((await db.getRepository(entities.Invoice).findOneByOrFail({id:next.id})).balanceOutstanding),200);
  store.audit=originalAudit;
  await engine.confirm(actor,rollback.id);
  assert.equal(await db.getRepository(entities.InvoicePayment).count(),2);
  await db.query('UPDATE users SET is_active=false WHERE id=$1',[user]);
  await assert.rejects(engine.confirm(actor,rollback.id));
  console.log('PASS: real PostgreSQL prepare, concurrent confirmation, receipt and balance persistence, session isolation, stale preview, transactional rollback, retry and revoked access.');
 } finally {
  if(db?.isInitialized) await db.destroy();
  if(!/^assistant_action_test_\d+$/.test(schema)) throw new Error('Unsafe cleanup target');
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.destroy();
 }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
