import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { ProtectedFileService } from '../files/services/protected-file.service';
import { AuditeeAuditDocumentsComponent } from './auditee-audit-documents.component';

const audits = ['alpha','beta'].map(id => ({id, auditCode: 'AUD-' + id, periodCode: '2099-01', branchName: 'Test branch'}));
const detail = (id: string) => ({
  items: [{id: 'safety:1', category:'Safety', serial:1, description:'Check ' + id}, {id:'training', category:'Training', serial:2, description:'Training register'}],
  documents: [{id: 'doc-' + id, item_id:'training', filename:id+'.xlsx', revision:1, review_status:'REJECTED', review_remarks:'Replace '+id}],
  mode:'ONLINE', readonly:false, auditeeName:'Test vendor',
});
async function setup(id:string, list=audits) {
  const params = new BehaviorSubject(convertToParamMap({ auditId:id }));
  const files = {download: vi.fn(() => of(null))};
  TestBed.configureTestingModule({imports:[AuditeeAuditDocumentsComponent], providers:[
    provideRouter([]),provideHttpClient(),provideHttpClientTesting(),
    {provide:ActivatedRoute,useValue:{queryParamMap:params, snapshot:{queryParamMap:params.value}}},
    {provide:ProtectedFileService,useValue:files},
  ]});
  const f = TestBed.createComponent(AuditeeAuditDocumentsComponent);
  const http = TestBed.inject(HttpTestingController);
  const base=f.componentInstance.base;
  const render=async()=>{await Promise.resolve(); f.detectChanges(); await f.whenStable(); f.detectChanges();};
  f.detectChanges();
  http.expectOne(base).flush(list);
  await render();
  return {params,files,http,base,render,root:f.nativeElement as HTMLElement,c:f.componentInstance};
}
afterEach(()=>{TestBed.inject(HttpTestingController).verify();TestBed.resetTestingModule();});

it('does not substitute the sole assigned audit for a missing link',async()=>{
  const {root,c}=await setup('unavailable',[audits[0]]);
  expect(c.auditId).toBe('');
  expect(root.querySelector('[role=alert]')?.textContent).toContain('unavailable');
  expect(root.querySelector('input[type=file]')).toBeNull();
});
it('keeps the latest link when feedback for another audit is loading',async()=>{
  const t=await setup('alpha');
  t.params.next(convertToParamMap({auditId:'beta'}));
  t.http.expectOne(t.base+'/alpha').flush(detail('alpha'));
  await t.render();
  t.http.expectOne(t.base+'/beta').flush(detail('beta'));
  await t.render();
  expect(t.root.querySelector('.context')?.textContent).toContain('AUD-beta');
  expect(t.root.textContent).not.toContain('Replace alpha');
});
for (const width of [375,768,1366,1920]) {
  it('keeps feedback, download and upload on the right audit and point at '+width,async()=>{
    await page.viewport(width,960);
    const t=await setup('beta');
    t.http.expectOne(t.base+'/beta').flush(detail('beta'));
    await t.render();
    const points=t.root.querySelectorAll('article.point');
    expect(points.length).toBe(2);
    expect(points[0].textContent).not.toContain('beta.xlsx');
    expect(points[1].textContent).toContain('Replace beta');
    points[1].querySelector<HTMLButtonElement>('.auditee-document button')!.click();
    expect(t.files.download).toHaveBeenCalledWith(t.base+'/beta/documents/doc-beta','beta.xlsx');
    const input=points[0].querySelector<HTMLInputElement>('input[type=file]')!;
    const transfer=new DataTransfer();
    transfer.items.add(new File(['test only'],'inspection.pdf',{type:'application/pdf'}));
    input.files=transfer.files;
    input.dispatchEvent(new Event('change'));
    const req=t.http.expectOne(t.base+'/beta/points/safety%3A1/documents');
    expect(req.request.method).toBe('POST');
    expect(req.request.body.get('file').name).toBe('inspection.pdf');
    t.params.next(convertToParamMap({auditId:'alpha'}));
    req.flush({id:'doc2',filename:'inspection.pdf',item_id:'safety:1',revision:1});
    await t.render();
    t.http.expectOne(t.base+'/alpha').flush(detail('alpha'));
    await t.render();
    expect(t.root.textContent).toContain('Replace alpha');
    expect(t.root.textContent).not.toContain('inspection.pdf');
    expect(t.root.querySelector('main')!.scrollWidth).toBeLessThanOrEqual(width+1);
  });
}
