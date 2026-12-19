import '@angular/compiler';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { page } from 'vitest/browser';
import { ProtectedFileService } from '../files/services/protected-file.service';
import { InvoiceVerificationComponent, invoiceCsv } from './invoice-verification.component';
const row = {
  id: 'v',
  month: '2099-11',
  revision: 'rev',
  contractorId: 'vendor',
  branchId: 'a',
  branch: 'Branch A',
  contractor: 'Example Vendor',
  status: 'Draft',
  files: [],
  workers: [
    { code: 'W1', name: 'Example', days: 24, approvedDays: 24, wage: 100, charge: 120, flags: [] },
  ],
  history: [],
  issues: [],
  gross: 100,
  expected: 120,
  version: 1,
  attendance: 'APPROVED',
  payroll: 'DRAFT',
  divisor: 25,
  variance: null,
  wageVariance: null,
  canReturn: false,
  canSubmit: false,
  canApprove: false,
};
const url = '/api/v1/invoice-verification';
describe('Invoice verification browser', () => {
  function render(data: object) {
    TestBed.configureTestingModule({
      imports: [InvoiceVerificationComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ProtectedFileService, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(InvoiceVerificationComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http
      .expectOne('/api/v1/contractor-payroll/versions/clients')
      .flush([{ id: 'c', clientName: 'Example client' }, { id: 'd', clientName: 'Another client' }]);
    const reload = (next: object) => {
      http.expectOne((r) => r.url === url && r.params.get('clientId') === 'c').flush([next]);
      fixture.detectChanges();
    };
    reload(data);
    const root: HTMLElement = fixture.nativeElement;
    const button = (name: string) =>
      Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === name)!;
    const fill = (name: string, value: string) => {
      const input = root.querySelector('[name="' + name + '"]') as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    return { http, reload, root, button, fill, fixture };
  }
  it('keeps correction inputs when clicking the selected invoice again', async () => {
    const { http, root, fixture, fill } = render({ ...row, canSubmit: true, status: 'Correction' });
    await fixture.whenStable();
    fill('ref', 'Corrected-42');
    fill('subtotal', '120');
    fill('note', 'Updated invoice');
    root.querySelector<HTMLButtonElement>('.invoice-queue-card')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.reference).toBe('Corrected-42');
    expect(fixture.componentInstance.subtotal).toBe(120);
    expect(fixture.componentInstance.note).toBe('Updated invoice');
    http.verify();
  });
  it('does not switch to another contractor when a returned version disappears', async () => {
    const { http, root, fixture, fill, button, reload } = render({ ...row, status: 'Submitted', canReturn: true });
    await fixture.whenStable();
    fill('note', 'Check wages');
    button('Request correction').click();
    http.expectOne(url + '/v').flush({});
    reload({ ...row, id: 'other', contractorId: 'other', contractor: 'Other vendor', canApprove: true });
    await fixture.whenStable();
    expect(root.querySelector('article')).toBeNull();
    expect(root.textContent).toContain('Select a contractor');
    root.querySelector<HTMLButtonElement>('.invoice-queue-card')!.click();
    fixture.detectChanges();
    expect(root.querySelector('article')?.textContent).toContain('Other vendor');
    expect(root.textContent).not.toContain('Invoice review saved');
    http.verify();
  });
  for (const scenario of ['reordered', 'removed', 'new month', 'new client']) {
    it('retries only the invoice read after a saved correction and failed refresh - ' + scenario, async () => {
      const { http, root, fixture, fill, button } = render({ ...row, status: 'Submitted', canReturn: true });
      await fixture.whenStable();
      const component = fixture.componentInstance;
      component.branch = row.branchId;
      component.search = 'Vendor';
      fill('note', 'Check wages');
      button('Request correction').click();
      http.expectOne(url + '/v').flush({});
      const read = () => http.expectOne((r) => r.method === 'GET' && r.url === url);
      const fail = () => {
        read().flush({}, { status: 503, statusText: 'Offline' });
        fixture.detectChanges();
        expect(root.querySelector('article')).toBeNull();
        expect(component.error()).toContain('Refresh');
        expect(root.textContent).toContain('Invoice review saved');
      };
      fail();
      button('Refresh').click();
      fail();
      if (scenario === 'new month') {
        const month = root.querySelector<HTMLInputElement>('input[type=month]')!;
        month.value = component.month === '2099-12' ? '2099-11' : '2099-12';
        month.dispatchEvent(new Event('input'));
      } else if (scenario === 'new client') {
        const client = root.querySelector<HTMLSelectElement>('select')!;
        client.value = 'd';
        client.dispatchEvent(new Event('change'));
      } else {
        button('Refresh').click();
      }
      const other = { ...row, id: 'other', contractorId: 'other', contractor: 'Other Vendor' };
      const next = read();
      expect(next.request.params.get('clientId')).toBe(scenario === 'new client' ? 'd' : 'c');
      expect(next.request.params.get('periodMonth')).toBe(component.month);
      next.flush(scenario === 'reordered' ? [other, { ...row, status: 'Correction' }] : [other]);
      fixture.detectChanges();
      await fixture.whenStable();
      if (scenario === 'new month' || scenario === 'new client') {
        expect(component.branch).toBe('');
        expect(component.selected()?.id).toBe('other');
        expect(component.message()).toBe('');
      } else {
        expect(component.branch).toBe(row.branchId);
        expect(component.search).toBe('Vendor');
        expect(component.selected()?.id).toBe(scenario === 'removed' ? undefined : row.id);
      }
      http.verify();
    });
  }
  it('submits amounts, shows CRM correction and resubmits', async () => {
    const { http, reload, button, fill, root, fixture } = render({ ...row, canSubmit: true });
    await fixture.whenStable();
    fill('ref', 'Example-11');
    fill('subtotal', '130');
    fill('wages', '100');
    button('Submit to CRM').click();
    const req = http.expectOne(url + '/v');
    expect(req.request.body).toMatchObject({
      action: 'submit',
      reference: 'Example-11',
      subtotal: 130,
      wages: 100,
      revision: 'rev',
    });
    req.flush({ ok: true });
    reload({
      ...row,
      status: 'Correction',
      canSubmit: true,
      history: [
        {
          action: 'BILL_RETURNED',
          details: {
            note: 'Review the charge',
            subtotal: 130,
            wages: 100,
            reference: 'Example-11',
          },
        },
      ],
    });
    await fixture.whenStable();
    expect(root.textContent).toContain('Review the charge');
    fill('subtotal', '120');
    button('Resubmit').click();
    const retry = http.expectOne(url + '/v');
    expect(retry.request.body.subtotal).toBe(120);
    retry.flush({ ok: true });
    reload({ ...row, status: 'Submitted' });
    http.verify();
  });
  it('requires CRM remarks to return a discrepancy and manual confirmation to approve', async () => {
    const { http, reload, button, fill, root, fixture } = render({
      ...row,
      status: 'Submitted',
      canReturn: true,
      issues: ['Wage mismatch'],
    });
    await fixture.whenStable();
    expect(button('Approve invoice').disabled).toBe(true);
    expect(button('Request correction').disabled).toBe(true);
    fill('note', 'Correct amount');
    button('Request correction').click();
    const req = http.expectOne(url + '/v');
    expect(req.request.body.action).toBe('return');
    req.flush({});
    reload({ ...row, status: 'Submitted', canReturn: true, canApprove: true });
    await fixture.whenStable();
    expect(button('Approve invoice').disabled).toBe(true);
    (root.querySelector('[name=checked]') as HTMLInputElement).click();
    fixture.detectChanges();
    button('Approve invoice').click();
    const post = http.expectOne(url + '/v');
    expect(post.request.body).toMatchObject({ action: 'approve', checked: true });
    post.flush({});
    reload({ ...row, status: 'Approved' });
    expect(root.textContent).toContain('Approved');
    http.verify();
  });
  for (const [portal, width] of [
    ['BranchDesk', 390],
    ['LegitX', 820],
    ['CRM', 1366],
  ] as const) {
    it(portal + ' shows read-only results and exports at ' + width, async () => {
      await page.viewport(width, 850);
      const { http, button, root, fixture } = render({ ...row, status: 'Approved' });
      await fixture.whenStable();
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      const blob = vi.spyOn(URL, 'createObjectURL');
      try {
        button('Download CSV').click();
        expect(click).toHaveBeenCalledTimes(1);
        expect((click.mock.contexts[0] as unknown as HTMLAnchorElement).download).toBe('invoice-verification-2099-11-v.csv');
        expect(await (blob.mock.calls[0][0] as Blob).text()).toContain('Example Vendor');
      } finally {
        click.mockRestore();
        blob.mockRestore();
      }
      expect(button('Approve invoice')).toBeUndefined();
      expect(button('Submit to CRM')).toBeUndefined();
      expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth + 1);
      const csv = invoiceCsv('=example', row);
      expect(csv).toContain("'=example");
      expect(csv).toContain('"W1"');
      http.verify();
    });
  }
});
