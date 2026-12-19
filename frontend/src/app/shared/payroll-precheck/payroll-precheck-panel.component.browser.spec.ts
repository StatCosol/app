import { page as browserPage } from 'vitest/browser';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { PayrollPrecheckPanelComponent, precheckBase } from './payroll-precheck-panel.component';

describe('Employee payroll bulk remarks', () => {
  const base = precheckBase('EMPLOYEE_RUN', 'run');
  const reason = 'Coverage evidence verified for this period.';
  function report(acked = false) {
    const findings = ['ESI_NOT_DEDUCTED', 'ESI_NOT_DEDUCTED', 'BANK_MISSING', 'ESI_NOT_DEDUCTED', 'PAY_CHANGE'].map((ruleCode, i) => ({
      id: 'f' + i, employeeCode: 'E00' + i, employeeName: 'Example ' + i, ruleCode,
      severity: i === 4 ? 'MEDIUM' : 'HIGH', message: ruleCode === 'ESI_NOT_DEDUCTED' ? 'ESI registration and applicability differ. Verify coverage for the payroll period.' : 'Check ' + i,
      acknowledged: i === 3 || (acked && i < 2), ackReason: i === 3 ? 'Previous reason' : reason,
    }));
    return {checkedAt: '2026-04-30', summary: {employeesChecked: 5, total: 5, HIGH: 4, MEDIUM: 1, LOW: 0, blockingHigh: acked ? 1 : 3}, findings};
  }

  function setup(role = 'PAYROLL') {
    TestBed.configureTestingModule({
      imports: [PayrollPrecheckPanelComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), {provide: AuthService, useValue: {getRoleCode: () => role}}],
    });
    const fixture = TestBed.createComponent(PayrollPrecheckPanelComponent);
    fixture.componentRef.setInput('kind', 'EMPLOYEE_RUN');
    fixture.componentRef.setInput('runId', 'run');
    const http = TestBed.inject(HttpTestingController);
    const page = fixture.componentInstance;
    const root: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne(base).flush(report());
    fixture.detectChanges();
    const click = (selector: string) => {
      const button = root.querySelector<HTMLElement>(selector);
      expect(button).toBeTruthy();
      button!.click();
      fixture.detectChanges();
    };
    return {fixture, page, root, http, click};
  }

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('previews just the two ESI blockers and confirms one request without overwriting existing reasons', () => {
    const {fixture, root, http, click, page} = setup();
    click('.pc-blockers button');
    expect(root.querySelectorAll('tbody tr').length).toBe(2);
    click('.pc-selection input');
    click('.pc-selection .pc-primary');
    expect(root.querySelector('.pc-preview')?.textContent).toContain('2 of 3 release blockers');
    expect(root.textContent).not.toContain('E002');
    const save = root.querySelector<HTMLButtonElement>('.pc-preview .pc-primary')!;
    expect(save.disabled).toBe(true);
    const text = root.querySelector<HTMLTextAreaElement>('.pc-preview textarea')!;
    text.value = '  ' + reason + '  ';
    text.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(save.disabled).toBe(false);
    save.click();
    page.saveSelected();
    const req = http.expectOne(base + '/findings/acknowledge');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({findingIds:['f0','f1'],reason});
    req.flush(report(true));
    fixture.detectChanges();
    expect(page.selected().size).toBe(0);
    expect(page.blockers()).toEqual([{code:'BANK_MISSING',count:1}]);
    click('.pc-filters button');
    expect(root.textContent).toContain('Previous reason');
    expect(root.querySelectorAll('tbody input[type=checkbox]').length).toBe(2);
  });

  it('resets hidden selections on filter changes, and supports individual selection and cancellation', () => {
    const {root, page, click, fixture} = setup();
    click('tbody input');
    expect([...page.selected()]).toEqual(['f0']);
    const input = root.querySelector<HTMLInputElement>('input[type=search]')!;
    input.value = 'example 1';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(page.selected().size).toBe(0);
    expect(page.visible().map(f=>f.id)).toEqual(['f1']);
    click('tbody input');
    click('.pc-selection .pc-primary');
    click('.pc-preview .link');
    expect(page.previewing()).toBe(false);
    click('.chip.medium');
    expect(page.selected().size).toBe(0);
    expect(page.visible()).toHaveLength(0);
  });

  it('refuses stale selections, clears them on run changes and retains individual acknowledgement', () => {
    const {fixture,page,http} = setup();
    page.toggleAll();
    expect(page.selected().size).toBe(4);
    page.previewing.set(true);
    page.remark.set(reason);
    page.saveSelected();
    http.expectOne(base+'/findings/acknowledge').flush({message:'Findings changed'}, {status:409,statusText:'Conflict'});
    expect(page.selected().size).toBe(0);
    expect(page.error()).toContain('changed');
    page.toggleAll();
    page.remark.set(reason);
    fixture.componentRef.setInput('runId','next');
    fixture.detectChanges();
    expect(page.selected().size).toBe(0);
    expect(page.remark()).toBe('');
    const next = precheckBase('EMPLOYEE_RUN','next');
    http.expectOne(next).flush(report());
    page.reasons['f0']=reason;
    page.acknowledge(page.visible()[0]);
    http.expectOne(next+'/findings/f0/acknowledge').flush(report());
  });

  it('combines the finding and status dropdowns, keeping acknowledged rows read-only', async () => {
    const {fixture, root, page} = setup();
    await fixture.whenStable();
    const [rule, status] = Array.from(root.querySelectorAll<HTMLSelectElement>('.pc-filters select'));
    rule.value = 'ESI_NOT_DEDUCTED';
    rule.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(page.visible().map(f => f.id)).toEqual(['f0', 'f1', 'f3']);
    status.value = 'ACK';
    status.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(page.visible().map(f => f.id)).toEqual(['f3']);
    expect(root.querySelector('tbody input')).toBeNull();
    expect(root.querySelector('.pc-selection .pc-primary')).toBeNull();
  });

  it.each([390, 768, 1280])('keeps bulk controls and selected findings visible at %ipx', async width => {
    await browserPage.viewport(width, 980);
    const {fixture, root, click} = setup();
    click('.pc-blockers button');
    click('.pc-selection input');
    await fixture.whenStable();
    const panel = root.querySelector<HTMLElement>('.precheck')!;
    const checkLayout = () => {
      expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);
      const wrap = panel.querySelector<HTMLElement>('.pc-table-wrap')!;
      expect(wrap.scrollWidth).toBeLessThanOrEqual(wrap.clientWidth + 1);
    };
    checkLayout();
    await browserPage.screenshot({element: panel, path: `../../../.vitest-attachments/precheck-filter-${width}.png`});
    click('.pc-selection .pc-primary');
    const reasonField = panel.querySelector<HTMLTextAreaElement>('.pc-preview textarea')!;
    reasonField.value = reason;
    reasonField.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(reasonField.value).toBe(reason);
    checkLayout();
    await browserPage.screenshot({element: panel, path: `../../../.vitest-attachments/precheck-confirm-${width}.png`});
  });

  it('never offers employee bulk actions to a viewer or in the contractor panel', () => {
    const {fixture,root,page,http} = setup('CRM');
    expect(root.querySelector('.pc-selection .pc-primary')).toBeNull();
    expect(page.canAct()).toBe(false);
    fixture.componentRef.setInput('kind','CONTRACTOR_VERSION');
    fixture.detectChanges();
    http.expectOne(precheckBase('CONTRACTOR_VERSION','run')).flush(report());
    fixture.detectChanges();
    expect(page.canAct()).toBe(true);
    expect(root.querySelector('.pc-selection')).toBeNull();
  });
});
