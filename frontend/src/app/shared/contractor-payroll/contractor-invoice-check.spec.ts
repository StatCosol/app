import '@angular/compiler';
import {ContractorProfileApiService} from '../../core/contractor-profile-api.service';
import {it,expect} from 'vitest';
import {ContractorPayrollWorkflowComponent} from './contractor-payroll-workflow.component';
it('checks wage-only variance at paise precision without rounding invalid input',()=>{
  const page=new ContractorPayrollWorkflowComponent({} as any);
  expect(page.invoiceDifference(121.34,121.34)).toContain('match');
  expect(page.invoiceDifference(121.35,121.34)).toContain('0.01 above');
  expect(page.invoiceDifference(120,121.34)).toContain('1.34 below');
  for(const value of [-1,NaN,1.234]) expect(page.invoiceDifference(value,1)).toContain('Check');
});

it('sends a saved document reference instead of the workbook bytes',()=>{
  let sent:FormData|undefined;
  const api = new ContractorProfileApiService({post:(_url:string,data:FormData)=>{sent=data;}} as any);
  api.uploadAttendanceForPayroll({branchId:'a',periodMonth:'2026-08',uploadId:'saved',file:new File(['fixture'],'muster.xlsx')});
  expect(sent?.get('uploadId')).toBe('saved');
  expect(sent?.has('file')).toBe(false);
});

it('requires a contractor register, current invoice and wage amount for submission without a scheduled audit',()=>{
  const page=new ContractorPayrollWorkflowComponent({} as any);
  const item={id:'v',evidence:[{type:'INVOICE',proof:'current',status:'APPROVED'}]};
  page.invoiceWages['v']=100;
  expect(page.canCheck(item)).toBe(false);
  item.evidence.push({type:'MUSTER_ROLL',proof:'workbook',status:'PENDING_REVIEW'});
  expect(page.canCheck(item)).toBe(true);
  item.evidence[0].status='REJECTED';
  expect(page.canCheck(item)).toBe(false);
  item.evidence[0].status='APPROVED';
  delete page.invoiceWages['v'];
  expect(page.canCheck(item)).toBe(false);
});
