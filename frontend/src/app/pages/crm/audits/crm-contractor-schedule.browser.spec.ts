import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { page } from 'vitest/browser';
import { AuditsService } from '../../../core/audits.service';
import { CrmClientsApi } from '../../../core/api/crm-clients.api';
import { CrmComplianceTrackerApi } from '../../../core/api/crm-compliance-tracker.api';
import { errorInterceptor } from '../../../core/interceptors/error.interceptor';
import { ToastService } from '../../../shared/toast/toast.service';
import { CrmAuditManagementPageComponent } from './crm-audit-management-page.component';

afterEach(()=>{TestBed.inject(HttpTestingController).verify();TestBed.resetTestingModule();});
async function setup(lookup?: (id:string)=>Subject<any[]>){
  const toast={error:vi.fn(),success:vi.fn(),warning:vi.fn()};
  await TestBed.configureTestingModule({imports:[CrmAuditManagementPageComponent],providers:[
    provideRouter([]),provideHttpClient(withInterceptors([errorInterceptor])),provideHttpClientTesting(),AuditsService,
    {provide:CrmClientsApi,useValue:{getBranchesForClient:vi.fn(),listBranchContractors:lookup ?? ((id:string)=>of(id==='branch-a'?[{userId:'vendor'}]:[]))}},{provide:CrmComplianceTrackerApi,useValue:{}},{provide:ToastService,useValue:toast},
  ]}).compileComponents();
  const fixture=TestBed.createComponent(CrmAuditManagementPageComponent),vm=fixture.componentInstance;
  vi.spyOn(vm as any,'loadInitialData').mockImplementation(()=>{});
  vi.spyOn(vm,'refreshWorkspace').mockImplementation(()=>{});
  vm.loading=false;vm.showScheduleModal=true;
  vm.clients=[{id:'client',clientName:'Synthetic company'}] as any;
  vm.branchesByClient={client:[{id:'branch-a',branchName:'Synthetic unit A'},{id:'branch-b',branchName:'Synthetic unit B'}] as any};
  vm.contractorsByClient={client:[{id:'vendor',name:'Synthetic contractor',email:'synthetic@example.invalid'}]};
  vm.auditors=[{id:'auditor',name:'Synthetic reviewer'}];
  vm.scheduleModel={clientId:'client',branchId:'',contractorUserId:'',auditType:'CONTRACTOR',assignedAuditorId:'auditor',frequency:'MONTHLY',periodYear:2099,periodCode:'2099-12',dueDate:'2099-12-31',notes:'TEST ONLY isolated schedule'};
  const render=async()=>{(vm as any).cdr.markForCheck();fixture.detectChanges();await Promise.resolve();(vm as any).cdr.markForCheck();fixture.detectChanges();};
  await render();
  const root=fixture.nativeElement as HTMLElement;
  const change=async(id:string,value:string)=>{const select=root.querySelector('#'+id) as HTMLSelectElement;select.value=value;select.dispatchEvent(new Event('change'));await render();};
  const button=()=>root.querySelector('.modal-actions ui-button[variant="primary"] button') as HTMLButtonElement;
  return {fixture,vm,root,render,change,button,http:TestBed.inject(HttpTestingController),toast};
}
describe.each([390,768,1440])('Contractor scheduling at %ipx',width=>{
  beforeEach(async()=>page.viewport(width,950));
  it('opens from the Test queue and keeps an individual schedule isolated with blank or edited notes',async()=>{
    const t=await setup();t.vm.showScheduleModal=false;t.vm.recordScope='TEST';await t.render();
    const schedule=Array.from(t.root.querySelectorAll('ui-button button')).find(b=>b.textContent?.includes('Schedule Audit')) as HTMLButtonElement;
    expect(schedule.disabled).toBe(false);
    const auto=Array.from(t.root.querySelectorAll('ui-button button')).find(b=>b.textContent?.includes('Auto-Generate'));
    expect(auto).toBeUndefined();
    schedule.click();await t.render();expect(t.vm.showScheduleModal).toBe(true);
    expect((t.root.querySelector('#camp-record-scope') as HTMLSelectElement).disabled).toBe(true);
    expect(t.root.textContent).toContain('every new audit in this assignment will be marked TEST ONLY');
    Object.assign(t.vm.scheduleModel,{clientId:'client',branchId:'branch-a',contractorUserId:'vendor',assignedAuditorId:'auditor',periodCode:'2099-12',periodYear:2099,dueDate:'2099-12-31',notes:''});await t.render();
    await t.change('camp-branch-id','branch-a');await t.change('camp-contractor-user-id','vendor');
    t.button().click();const first=t.http.expectOne(r=>r.url.endsWith('/crm/audits')&&r.method==='POST');
    expect(first.request.body.notes).toMatch(/^TEST ONLY /);
    first.flush({message:'Retry fixture'},{status:409,statusText:'Conflict'});await t.render();
    t.vm.scheduleModel.notes='Edited explanation';await t.render();t.button().click();
    const retry=t.http.expectOne(r=>r.url.endsWith('/crm/audits')&&r.method==='POST');
    expect(retry.request.body.notes).toBe('TEST ONLY — Edited explanation');retry.flush({id:'test-created'});await t.render();
    expect(t.vm.recordScope).toBe('TEST');expect(t.vm.refreshWorkspace).toHaveBeenCalledWith('test-created');
  });
  it('only offers confirmed active mappings and retries failed lookups without losing the draft',async()=>{
    const first=new Subject<any[]>(),second=new Subject<any[]>(),retry=new Subject<any[]>();
    const t=await setup(vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValueOnce(retry));
    const select=()=>t.root.querySelector('#camp-contractor-user-id') as HTMLSelectElement;
    expect(select().disabled).toBe(true);
    await t.change('camp-branch-id','branch-a');
    expect(select().options.length).toBe(1);
    expect(t.root.textContent).toContain('Loading contractors');
    await t.change('camp-branch-id','branch-b');
    first.next([{userId:'vendor'}]);await t.render();
    expect(select().options.length).toBe(1);
    second.error(new Error('Temporary lookup failure'));await t.render();
    expect(select().disabled).toBe(true);
    expect(t.root.textContent).not.toContain('No active contractor');
    expect(t.root.textContent).toContain('Could not load contractors');
    (t.root.querySelector('.retry-contractors') as HTMLButtonElement).click();await t.render();
    retry.next([{userId:'vendor'},{userId:'inactive'},{userId:'vendor'}]);retry.complete();await t.render();
    expect(select().options.length).toBe(2);
    expect(t.vm.scheduleModel.notes).toBe('TEST ONLY isolated schedule');
    await t.change('camp-contractor-user-id','vendor');
    t.button().click();
    const req=t.http.expectOne(r=>r.method==='POST');
    expect(req.request.body).toMatchObject({branchId:'branch-b',contractorUserId:'vendor'});
    req.flush({id:'test-retry'});
  });
  it('requires a branch and contractor before posting and retains the draft on one inline error',async()=>{
    const t=await setup();
    expect(t.root.querySelector('label[for="camp-branch-id"]')?.textContent).toContain('*');
    expect(t.root.querySelector('label[for="camp-contractor-user-id"]')?.textContent).toBe('Contractor *');
    expect(t.root.querySelector('#camp-branch-id')?.textContent).not.toContain('All branches');
    expect(t.root.querySelector('#camp-contractor-user-id')?.textContent).not.toContain('All contractors');
    expect(t.root.textContent).toContain('separate audit for each branch-contractor pair');
    expect(t.button().disabled).toBe(true);
    t.vm.saveSchedule();t.http.expectNone(r=>r.method==='POST');await t.render();
    expect(t.root.querySelectorAll('.modal-panel [role="alert"]').length).toBe(1);
    await t.change('camp-branch-id','branch-a');expect(t.button().disabled).toBe(true);
    await t.change('camp-contractor-user-id','vendor');expect(t.button().disabled).toBe(false);
    t.button().click();await t.render();expect(t.button().disabled).toBe(true);
    t.vm.saveSchedule();
    const request=t.http.expectOne(r=>r.method==='POST'&&r.url.endsWith('/crm/audits'));
    expect(request.request.body).toMatchObject({branchId:'branch-a',contractorUserId:'vendor',auditType:'CONTRACTOR'});
    request.flush({message:'Synthetic assignment changed; choose another reviewer.'},{status:400,statusText:'Bad Request'});
    await t.render();
    expect(t.toast.error).not.toHaveBeenCalled();
    expect(t.root.querySelectorAll('.modal-panel [role="alert"]').length).toBe(1);
    expect(t.root.textContent).toContain('Synthetic assignment changed');
    // A user scrolls the form to its end before pressing Schedule; the refusal must then be
    // on screen, directly above the buttons, not at the top of the scrolled-away form.
    const body=t.root.querySelector('.modal-body') as HTMLElement;body.scrollTop=body.scrollHeight;await t.render();
    const alertBox=t.root.querySelector('.modal-panel [role="alert"]')!.getBoundingClientRect();
    const actionsBox=t.root.querySelector('.modal-actions')!.getBoundingClientRect();
    expect(alertBox.top).toBeGreaterThanOrEqual(0);expect(alertBox.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(alertBox.bottom).toBeLessThanOrEqual(actionsBox.top+1);expect(actionsBox.top-alertBox.bottom).toBeLessThan(24);
    expect(t.vm.scheduleModel.notes).toBe('TEST ONLY isolated schedule');expect(t.vm.showScheduleModal).toBe(true);
    expect(t.vm.scheduleModel.contractorUserId).toBe('vendor');
    const panel=t.root.querySelector('.modal-panel')!.getBoundingClientRect();
    expect(panel.left).toBeGreaterThanOrEqual(0);expect(panel.right).toBeLessThanOrEqual(width+1);
    t.button().click();t.http.expectOne(r=>r.method==='POST').flush({id:'synthetic-audit',auditCode:'TEST ONLY'});
    await t.render();expect(t.vm.showScheduleModal).toBe(false);
  });
});
it('retries failed branch and active contractor lists without reporting an empty branch',async()=>{
  const t=await setup();
  const getBranches=vi.mocked(TestBed.inject(CrmClientsApi).getBranchesForClient);
  getBranches.mockReturnValueOnce(throwError(()=>new Error('Unavailable')))
    .mockReturnValueOnce(of(t.vm.branchesByClient['client']));
  delete t.vm.branchesByClient['client'];delete t.vm.contractorsByClient['client'];
  t.vm.onScheduleClientChange();await t.render();
  expect(t.root.textContent).toContain('Could not load branches');
  (t.root.querySelector('.retry-branches') as HTMLButtonElement).click();await t.render();
  await t.change('camp-branch-id','branch-a');
  expect(t.root.textContent).toContain('Loading contractors');
  const list=()=>t.http.expectOne(r=>r.url.endsWith('/crm/users/contractors'));
  list().flush({}, {status:503,statusText:'Unavailable'});await t.render();
  expect(t.root.textContent).toContain('Could not load contractors');
  expect(t.root.textContent).not.toContain('No active contractor');
  (t.root.querySelector('.retry-contractors') as HTMLButtonElement).click();
  list().flush([{id:'vendor',name:'Mapped worker supplier'},{id:'other',name:'Other supplier'}]);await t.render();
  const options=t.root.querySelector('#camp-contractor-user-id')!.textContent;
  expect(options).toContain('Mapped worker supplier');expect(options).not.toContain('Other supplier');
  expect(t.vm.scheduleModel.branchId).toBe('branch-a');
});
it('ignores a superseded lookup after switching A to B and back to A',async()=>{
  const oldA=new Subject<any[]>(),b=new Subject<any[]>(),newA=new Subject<any[]>();
  const t=await setup(vi.fn().mockReturnValueOnce(oldA).mockReturnValueOnce(b).mockReturnValueOnce(newA));
  for(const id of ['branch-a','branch-b','branch-a']) await t.change('camp-branch-id',id);
  newA.next([]);oldA.next([{userId:'vendor'}]);await t.render();
  expect(t.root.textContent).toContain('No active contractor is assigned to this branch.');
  t.vm.scheduleModel.contractorUserId='vendor';
  t.vm.saveSchedule();t.http.expectNone(r=>r.method==='POST');
});
it('does not mark an actual schedule as test data',async()=>{
  const t=await setup();Object.assign(t.vm.scheduleModel,{branchId:'branch-a',contractorUserId:'vendor',notes:'Actual schedule'});await t.render();
  await t.change('camp-branch-id','branch-a');await t.change('camp-contractor-user-id','vendor');t.button().click();
  const request=t.http.expectOne(r=>r.method==='POST');expect(request.request.body.notes).toBe('Actual schedule');request.flush({id:'actual-fixture'});
});
it('clears a previous contractor on branch changes and keeps non-contractor all-branch scheduling available',async()=>{
  const t=await setup();
  await t.change('camp-branch-id','branch-a');await t.change('camp-contractor-user-id','vendor');
  await t.change('camp-branch-id','branch-b');expect(t.vm.scheduleModel.contractorUserId).toBe('');expect(t.button().disabled).toBe(true);
  // Only contractors working at the chosen branch are offered.
  expect(t.root.querySelector('#camp-contractor-user-id')?.textContent).not.toContain('Synthetic contractor');
  expect(t.root.textContent).toContain('No active contractor is assigned to this branch.');
  await t.change('camp-audit-type','SAFETY');await t.change('camp-branch-id','');
  expect(t.root.querySelector('#camp-branch-id')?.textContent).toContain('All branches');
  expect(t.root.querySelector('label[for="camp-contractor-user-id"]')?.textContent).toContain('Optional');
  expect(t.button().disabled).toBe(false);t.button().click();
  const request=t.http.expectOne(r=>r.method==='POST');expect(request.request.body.branchId).toBeUndefined();expect(request.request.body.contractorUserId).toBeUndefined();request.flush({id:'synthetic-safety'});
});
it('does not make legacy scope fields editable or block assignment-only updates',async()=>{
  const t=await setup();t.vm.scheduleMode='ASSIGN';t.vm.scheduleAuditId='legacy';await t.render();
  expect(t.vm.contractorScheduleScopeIncomplete).toBe(false);
  expect((t.root.querySelector('#camp-branch-id') as HTMLSelectElement).disabled).toBe(true);
  expect((t.root.querySelector('#camp-contractor-user-id') as HTMLSelectElement).disabled).toBe(true);
  expect(t.button().disabled).toBe(false);
});

describe.each([390,768,1440])('Client-wide assignment at %ipx',width=>{
  beforeEach(async()=>page.viewport(width,950));
  const coverage={previewToken:'reviewed-token',branchCount:2,createCount:3,existingCount:0,canAssign:true,blocking:[],uncoveredBranches:[],items:[
    {branchId:'branch-a',branchName:'Synthetic unit A',contractorUserId:'vendor',contractorName:'Synthetic contractor',action:'CREATE'},
    {branchId:'branch-a',branchName:'Synthetic unit A',contractorUserId:'other',contractorName:'Second contractor',action:'CREATE'},
    {branchId:'branch-b',branchName:'Synthetic unit B',contractorUserId:'vendor',contractorName:'Synthetic contractor',action:'CREATE'},
  ]};
  it('previews exact coverage before confirming one auditor for every pair',async()=>{
    const t=await setup();
    await t.change('camp-branch-id','branch-a');
    await t.change('camp-contractor-user-id','vendor');
    const coverageChoice=t.root.querySelector('#camp-assignment-scope') as HTMLSelectElement;
    await t.change('camp-assignment-scope',coverageChoice.options[1].value);
    expect(t.vm.scheduleModel.branchId).toBe('');
    expect(t.vm.scheduleModel.contractorUserId).toBe('');
    expect(t.root.querySelector('#camp-branch-id')).toBeNull();expect(t.button().textContent).toContain('Preview coverage');
    t.button().click();await t.render();expect(t.button().disabled).toBe(true);
    const preview=t.http.expectOne(r=>r.url.endsWith('/client-assignment/preview'));
    expect(preview.request.body.assignedAuditorId).toBe('auditor');expect(preview.request.body.branchId).toBeUndefined();
    expect(preview.request.body.contractorUserId).toBeUndefined();
    preview.flush(coverage);await t.render();
    expect(t.root.textContent).toContain('Synthetic unit A');expect(t.root.textContent).toContain('Synthetic unit B');
    const summary=t.root.querySelector('[aria-label="Client assignment coverage"]')!.textContent!;
    expect(summary).toContain('Synthetic unit A — Second contractor');
    expect(summary).not.toContain('Synthetic unit B — Second contractor');
    expect(t.button().textContent).toContain('Confirm client assignment');
    t.vm.scheduleModel.dueDate='2100-01-01';await t.render();
    expect(t.vm.currentAssignmentPreview).toBeNull();expect(t.button().textContent).toContain('Preview coverage');
    t.button().click();t.http.expectOne(r=>r.url.endsWith('/preview')).flush({...coverage,previewToken:'new-date-token'});await t.render();
    t.button().click();await t.render();t.vm.saveSchedule();
    const save=t.http.expectOne(r=>r.url.endsWith('/client-assignment'));
    expect(save.request.body.previewToken).toBe('new-date-token');expect(save.request.body.dueDate).toBe('2100-01-01');
    save.flush({created:[{id:'test-a'},{id:'test-b'},{id:'test-c'}],existingCount:0});await t.render();
    expect(t.vm.showScheduleModal).toBe(false);expect(t.toast.success).toHaveBeenCalledWith(expect.stringContaining('3 audits created'));
  });
  it('shows conflicts and unmapped branches, blocks confirmation, and recovers without losing the draft',async()=>{
    const t=await setup();t.vm.clientWideSchedule=true;await t.render();t.button().click();
    t.http.expectOne(r=>r.url.endsWith('/preview')).flush({...coverage,canAssign:false,uncoveredBranches:[{id:'empty',name:'Unmapped unit'}],items:[{...coverage.items[0],action:'CONFLICT'}]});await t.render();
    expect(t.button().disabled).toBe(true);expect(t.root.textContent).toContain('assigned to another auditor');expect(t.root.textContent).toContain('Unmapped unit');
    t.vm.scheduleModel.notes+=' retry';await t.render();t.button().click();
    t.http.expectOne(r=>r.url.endsWith('/preview')).flush(coverage);await t.render();t.button().click();
    t.http.expectOne(r=>r.url.endsWith('/client-assignment')).flush({message:'Coverage changed. Preview again.'},{status:409,statusText:'Conflict'});await t.render();
    expect(t.toast.error).not.toHaveBeenCalled();expect(t.vm.currentAssignmentPreview).toBeNull();expect(t.vm.scheduleModel.notes).toContain('retry');
    expect(t.root.querySelectorAll('.modal-panel [role="alert"]').length).toBe(1);
    const panel=t.root.querySelector('.modal-panel')!.getBoundingClientRect();expect(panel.left).toBeGreaterThanOrEqual(0);expect(panel.right).toBeLessThanOrEqual(width+1);
  });
  it('automatically marks assignments from Test records and invalidates a preview after record-scope changes',async()=>{
    const t=await setup();t.vm.clientWideSchedule=true;t.vm.recordScope='TEST';t.vm.scheduleModel.notes='';await t.render();
    expect(t.root.textContent).toContain('every new audit in this assignment will be marked TEST ONLY');
    t.button().click();const request=t.http.expectOne(r=>r.url.endsWith('/preview'));
    expect(request.request.body.notes).toMatch(/^TEST ONLY /);request.flush(coverage);await t.render();
    t.vm.recordScope='ACTUAL';await t.render();expect(t.vm.currentAssignmentPreview).toBeNull();
    t.vm.recordScope='TEST';await t.render();t.button().click();
    const save=t.http.expectOne(r=>r.url.endsWith('/client-assignment'));expect(save.request.body.notes).toMatch(/^TEST ONLY /);save.flush({created:[{id:'test'}],existingCount:0});
  });
});
