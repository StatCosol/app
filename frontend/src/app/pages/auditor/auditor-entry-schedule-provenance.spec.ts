import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of } from 'rxjs';
import { provideRouter } from '@angular/router';
import { afterEach, expect, it, vi } from 'vitest';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';
afterEach(() => { TestBed.resetTestingModule(); vi.restoreAllMocks(); });
function setup() {
 TestBed.configureTestingModule({imports:[AuditorStatutoryEntryComponent],providers:[provideRouter([]),provideHttpClient(),provideHttpClientTesting()]});
 const f=TestBed.createComponent(AuditorStatutoryEntryComponent), c=f.componentInstance;
 vi.spyOn(c,'ngOnInit').mockResolvedValue(undefined); c.loading=false;
 const a=(id:string,clientId:string,scheduleId:string|null,branchId:string,auditType='FACTORY')=>({id,clientId,clientName:clientId,scheduleId,scheduleTitle:scheduleId,branchId,branchName:branchId,auditType,auditCode:id,periodCode:'2026-11',contractorId:null,contractorName:null,status:'PLANNED',auditorName:'Auditor'});
 c.assignments=[a('a','c1','s1','b1'),a('b','c1','s2','b1'),a('c','c2','s1','b2'),a('d','c1',null,'b3'),a('e','c1','s1','b1','CONTRACTOR')];
 c.types=[{value:'FACTORY',label:'Factory',available:true},{value:'CONTRACTOR',label:'Contractor',available:true}];
 return {f,c};
}
it('renders the schedule-first order with downstream selectors disabled',async()=>{
 const {f}=setup(); f.detectChanges(); await f.whenStable(); f.detectChanges();
 const section=f.nativeElement.querySelector('[aria-label="Audit selection"]');
 expect([...section.querySelectorAll('label')].map((e:any)=>e.firstChild.textContent.trim())).toEqual(['1. Client','2. Schedule','3. Branch','4. Audit type','5. Audit / contractor']);
 expect([...section.querySelectorAll('select')].map((e:any)=>e.disabled)).toEqual([false,true,true,true,true]);
});
it('isolates same-month schedules and branches and separates unallocated audits',()=>{
 const {c}=setup(); c.clientId='c1'; c.scheduleId='s1'; c.branchId='b1'; c.unitType='FACTORY';
 expect(c.audits.map(a=>a.id)).toEqual(['a']); expect(c.units.map(b=>b.id)).toEqual(['b1']);
 expect(c.availableTypes.map(t=>t.value)).toEqual(['FACTORY','CONTRACTOR']);
 c.scheduleId='s2'; expect(c.audits.map(a=>a.id)).toEqual(['b']);
 c.scheduleId='UNASSIGNED'; expect(c.units.map(b=>b.id)).toEqual(['b3']);
});
it('preserves current scope when unsaved-work navigation is declined and clears dependents on acceptance',()=>{
 const {c}=setup(); c.clientId='c1';c.scheduleId='s1';c.branchId='b1';c.unitType='FACTORY';c.auditId='a';
 const guard=vi.spyOn(c,'canLeave').mockReturnValue(false);
 c.changeContext('scheduleId','s2'); expect(c.auditId).toBe('a');expect(c.scheduleId).toBe('s1');
 guard.mockReturnValue(true); c.changeContext('scheduleId','s2');expect(c.auditId).toBe('');expect(c.branchId).toBe('');expect(c.unitType).toBe('');
});
it('shows draft provenance before and after scope starts without changing checklist answers',()=>{
 const {f,c}=setup(); c.categories=[{name:'Draft A',count:1,provenance:'INTERNAL_DRAFT'},{name:'Supplied B',count:1,provenance:'SUPPLIED'}];c.scope=['Draft A'];f.detectChanges();
 expect(f.nativeElement.textContent).toContain('Draft checklist content');
 expect(c.categoryProvenance('Supplied B')).toContain('confirm current applicability');
 c.scope=[];c.session={categories:['Draft A'],audit_mode:'ONLINE'};expect(c.draftScopeCategories.map(x=>x.name)).toEqual(['Draft A']);
 expect(c.categoryProvenance('Old offline copy')).toContain('Source status unavailable');
});

it('restores the confirmed schedule from a direct audit link without loading another audit',async()=>{
 const {c}=setup();
 const load=vi.spyOn(c,'load').mockResolvedValue(undefined);
 (c as any).route={snapshot:{queryParamMap:{get:()=> 'b'}}};
 (c as any).http={get:vi.fn((url:string)=>of(url.endsWith('/catalogue')?{categories:[],types:c.types,missingCategories:[]}:c.assignments))};
 (c as any).offlineCopies=()=>({keep:vi.fn()});
 vi.spyOn(c,'keepAppPage').mockImplementation(()=>{});
 await AuditorStatutoryEntryComponent.prototype.ngOnInit.call(c);
 expect(c.clientId).toBe('c1');expect(c.scheduleId).toBe('s2');expect(c.branchId).toBe('b1');expect(c.unitType).toBe('FACTORY');expect(c.auditId).toBe('b');expect(load).toHaveBeenCalledTimes(1);
});
