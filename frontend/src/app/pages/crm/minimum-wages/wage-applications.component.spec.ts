import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { WageApplicationsComponent } from './wage-applications.component';
import { CrmMinimumWagesService } from '../../../core/crm-minimum-wages.service';

describe('CRM published wage applications',()=>{
  afterEach(()=>TestBed.resetTestingModule());
  const publication={id:'published',snapshot:{zone:'ALL',occupation:'ALL',rate_type:'TOTAL',state_code:'TS',skill_category:'SKILLED',monthly_wage:15000,effective_from:'2026-01-01',source:'TEST source'}};
  async function setup() {
    const api={
      clients:vi.fn(()=>of([{id:'a',clientName:'TEST A'},{id:'b',clientName:'TEST B'}])),
      publications:vi.fn(()=>of([publication])),
      branches:vi.fn((_id:string)=>of([{id:'branch-a',branchName:'TEST TS',stateCode:'TS'},{id:'branch-ka',branchName:'TEST KA',stateCode:'KA'}])),
      applications:vi.fn((_id:string)=>of([] as any[])),
      applyPublication:vi.fn((_input:any)=>of({id:'application'})),
    };
    await TestBed.configureTestingModule({imports:[WageApplicationsComponent],providers:[{provide:CrmMinimumWagesService,useValue:api}]}).compileComponents();
    const fixture=TestBed.createComponent(WageApplicationsComponent);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    return {fixture,component:fixture.componentInstance,api};
  }
  it('sends only the published reference and selected scope, without editable amounts',async()=>{
    const {component,api,fixture}=await setup();
    component.clientId='a'; component.changeClient(); component.branchId='branch-a';
    component.publicationId='published'; component.effectiveFrom='2030-01-01'; component.reason='TEST applicability';
    component.apply(); fixture.detectChanges();
    expect(api.applyPublication).toHaveBeenCalledWith({clientId:'a',branchId:'branch-a',publicationId:'published',effectiveFrom:'2030-01-01',reason:'TEST applicability'});
    expect(fixture.nativeElement.textContent).toContain('Existing payroll and balances were not recalculated');
    expect(fixture.nativeElement.querySelector('input[type=number]')).toBeNull();
  });
  it('does not carry a selected publication to a different state',async()=>{
    const {component,api}=await setup();
    component.clientId='a';component.changeClient();component.branchId='branch-ka';component.publicationId='published';
    component.effectiveFrom='2030-01-01';component.reason='TEST applicability';
    expect(component.availableRates).toHaveLength(0);component.apply();expect(api.applyPublication).not.toHaveBeenCalled();
  });
  it('ignores the older client response after switching scope',async()=>{
    const {component,api}=await setup();
    const old=new Subject<any[]>();
    api.branches.mockImplementation(id=>id==='a'?old:of([{id:'branch-b',branchName:'B',stateCode:'KA'}]));
    component.clientId='a';component.changeClient();
    component.clientId='b';component.changeClient();
    old.next([{id:'wrong',branchName:'A',stateCode:'TS'}]);old.complete();
    expect(component.branches.map(b=>b.id)).toEqual(['branch-b']);
  });
  it('blocks duplicate clicks and keeps unavailable history explicit',async()=>{
    const {component,api}=await setup();
    component.clientId='a';component.changeClient();component.publicationId='published';component.effectiveFrom='2030-01-01';component.reason='TEST applicability';
    const pending=new Subject<any>();api.applyPublication.mockReturnValue(pending);
    component.apply();component.apply();expect(api.applyPublication).toHaveBeenCalledTimes(1);
    api.applications.mockReturnValue(throwError(()=>new Error('unavailable')));
    pending.next({});pending.complete();
    expect(component.message).toContain('Published rate applied');expect(component.error).toContain('history could not refresh');
  });
  it('excludes basic-only and unclassified historical publications from new applications',async()=>{
    const {component,api}=await setup();component.clientId='a';component.changeClient();
    component.publications=[{...publication,snapshot:{...publication.snapshot,rate_type:'BASIC_ONLY'}},{...publication,id:'legacy',snapshot:{...publication.snapshot,zone:null}}];
    component.publicationId='published';component.effectiveFrom='2030-01-01';component.reason='TEST applicability';
    expect(component.availableRates).toHaveLength(0);component.apply();expect(api.applyPublication).not.toHaveBeenCalled();
  });
  it.each([390,768,1440])('keeps the application controls within the page at %s px',async width=>{
    await page.viewport(width,900);
    const {component,fixture}=await setup();
    component.clientId='a';component.changeClient();fixture.detectChanges();
    await fixture.whenStable();
    const host=fixture.nativeElement as HTMLElement;
    expect(host.scrollWidth).toBeLessThanOrEqual(width);
    for(const control of Array.from(host.querySelectorAll('select,input,textarea,button'))) {
      const rect=control.getBoundingClientRect();
      expect(rect.right).toBeLessThanOrEqual(width);
      expect(rect.width).toBeGreaterThan(0);
    }
    await page.screenshot({path: '../../../../../../docs/reviews/2026-11-30/wage-applications-'+width+'.png'});
  });
});
