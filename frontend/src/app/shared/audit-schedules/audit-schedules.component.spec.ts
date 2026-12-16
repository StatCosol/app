import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { page } from 'vitest/browser';
import { AuditSchedulesComponent, ScheduledAudit } from './audit-schedules.component';

const base:ScheduledAudit={id:'vendor1',auditCode:'TEST ONLY 1',clientId:'client1',clientName:'Synthetic client',branchId:'branch1',branchName:'Test branch',auditType:'CONTRACTOR',periodCode:'2026-11',status:'PLANNED',score:null,contractorName:'Vendor One',scheduleId:'schedule1',scheduleTitle:'November compliance'};
const rows=[base,{...base,id:'vendor2',contractorName:'Vendor Two'}, {...base,id:'factory',auditType:'FACTORY',contractorName:null}, {...base,id:'branch2',branchId:'branch2',branchName:'Second branch'}, {...base,id:'old',scheduleId:null,scheduleTitle:null}];
async function setup(crm=false) {
  await TestBed.configureTestingModule({imports:[AuditSchedulesComponent],providers:[provideHttpClient(),provideHttpClientTesting(),provideRouter([])]}).compileComponents();
  const fixture=TestBed.createComponent(AuditSchedulesComponent);fixture.componentRef.setInput('crm',crm);fixture.detectChanges();
  const http=TestBed.inject(HttpTestingController);http.expectOne(r=>r.url==='/api/v1/audit-programmes'&&r.params.get('recordScope')==='ACTUAL').flush(rows);
  fixture.detectChanges();return {fixture,c:fixture.componentInstance,http,root:fixture.nativeElement as HTMLElement};
}
afterEach(()=>{TestBed.resetTestingModule();});
describe('schedule hierarchy',()=>{
  it.each([390,768,1440])('navigates Client → Schedule → Branch → Type at %s px',async width=>{
    await page.viewport(width,1000);const t=await setup();
    t.c.clientId='client1';t.c.changeClient();t.c.scheduleId='schedule1';t.c.changeSchedule();t.c.branchId='branch1';t.c.auditType='CONTRACTOR';t.c.mode='OFFLINE';t.fixture.detectChanges();
    expect(t.c.schedules.length).toBe(1);expect(t.c.unassigned.length).toBe(1);expect(t.c.visible.map(a=>a.id)).toEqual(['vendor1','vendor2']);
    const links=Array.from(t.root.querySelectorAll<HTMLAnchorElement>('[data-testid=my-audit] a'));expect(links).toHaveLength(2);expect(links[0].getAttribute('href')).toContain('mode=OFFLINE');expect(links[0].getAttribute('href')).toContain('vendor1/workspace');
    expect(t.root.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    t.c.changeClient();t.fixture.detectChanges();expect(t.root.querySelectorAll('[data-testid=my-audit] a')).toHaveLength(5);t.http.verify();
  });
  it('lists every assigned audit to the auditor at once, and only the programme picker to CRM',async()=>{
    const t=await setup();
    // Nothing chosen yet: all five audits are already listed, each with its own link.
    expect(t.c.auditorRows.map(a=>a.id)).toEqual(['vendor1','vendor2','factory','branch2','old']);
    const items=Array.from(t.root.querySelectorAll<HTMLElement>('[data-testid=my-audit]'));
    expect(items).toHaveLength(5);
    expect(items[2].textContent).toContain('Synthetic client · Test branch');expect(items[2].textContent).toContain('Factory audit');expect(items[2].textContent).toContain('Planned');
    expect(items[2].querySelector('a')!.getAttribute('href')).toContain('factory/workspace');
    expect(t.root.textContent).toContain('My audits');expect(t.root.textContent).not.toContain('1. Client');
    // The selects narrow the list instead of gating it.
    t.c.auditType='FACTORY';expect(t.c.auditorRows.map(a=>a.id)).toEqual(['factory']);
    t.c.auditType='';t.c.clientId='client1';t.c.scheduleId='UNASSIGNED';expect(t.c.auditorRows.map(a=>a.id)).toEqual(['old']);
    t.c.scheduleId='';t.c.statusScope='COMPLETED';expect(t.c.auditorRows).toEqual([]);
    t.http.verify();TestBed.resetTestingModule();
    const crm=await setup(true);
    expect(crm.root.querySelectorAll('[data-testid=my-audit]')).toHaveLength(0);expect(crm.root.textContent).toContain('1. Client');crm.http.verify();
  });
  it('returns to the schedule of the audit that was open, and never guesses between schedules',async()=>{
    const t=await setup();
    const apply=(qp:any)=>{t.c.clientId='';t.c.changeClient();(t.c as any).pendingQueryParams=qp;(t.c as any).applyPendingQueryParams();};
    t.c.rows=[{...base,id:'december',scheduleId:'schedule2',scheduleTitle:'December compliance',periodCode:'2026-12'},...rows];
    const from={clientId:'client1',branchId:'branch1'};
    apply({...from,auditId:'vendor2'});expect([t.c.scheduleId,t.c.branchId]).toEqual(['schedule1','branch1']);
    apply({...from,auditId:'old'});expect(t.c.scheduleId).toBe('UNASSIGNED');
    apply(from);expect([t.c.clientId,t.c.scheduleId,t.c.branchId]).toEqual(['client1','','']);
    apply({clientId:'client1',branchId:'branch2'});expect([t.c.scheduleId,t.c.branchId]).toEqual(['schedule1','branch2']);
    t.http.verify();
  });
  it('discards an earlier list response after changing actual/test scope',async()=>{
    const t=await setup();t.c.load();const old=t.http.expectOne('/api/v1/audit-programmes?recordScope=ACTUAL');
    t.c.scope='TEST';t.c.load();const fresh=t.http.expectOne('/api/v1/audit-programmes?recordScope=TEST');
    fresh.flush([{...base,id:'test-only'}]);old.flush(rows);expect(t.c.rows.map(a=>a.id)).toEqual(['test-only']);t.http.verify();
  });
  it('preserves explicit allocation when saving fails and never posts from the Auditor view',async()=>{
    const t=await setup(true);t.c.clientId='client1';t.c.title='Test programme';t.c.period='2026-11';t.c.selected.add('old');t.c.create();
    const req=t.http.expectOne(r=>r.method==='POST');expect(req.request.body.auditIds).toEqual(['old']);req.flush({message:'Scope changed'},{status:409,statusText:'Conflict'});
    expect(t.c.selected.has('old')).toBe(true);expect(t.c.error).toBe('Scope changed');t.c.crm=false;t.c.create();t.http.expectNone(r=>r.method==='POST');t.http.verify();
  });
});
