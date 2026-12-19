import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { AuthService } from '../core/auth.service';
import { MonthlyReportsPageComponent } from '../shared/monthly-reports/monthly-reports-page.component';

function setup(role = 'CCO') {
  const kind = role === 'CCO' || role === 'CEO' ? 'CEO' : 'CLIENT';
  const data = (id: string) => ({
    id, period: id, kind, status: 'DRAFT', narrative: { whatChanged: id }, factRows: [],
    facts: { periodLabel: id, trend: [], byBranch: [], sections: [], audits: { keyFindings: [] },
      expiries: { items: [] }, crmPerformance: [], topClients: [], bottomClients: [] },
  });
  TestBed.configureTestingModule({
    imports: [MonthlyReportsPageComponent],
    providers: [
      provideHttpClient(), provideHttpClientTesting(),
      { provide: AuthService, useValue: { getUser: () => ({ roleCode: role }) } },
      { provide: ActivatedRoute, useValue: { snapshot: { data: { kind } } } },
    ],
  });
  const f = TestBed.createComponent(MonthlyReportsPageComponent);
  const http = TestBed.inject(HttpTestingController);
  const request = (suffix: string) => http.expectOne(r => r.url.endsWith('/monthly-reports' + suffix));
  f.detectChanges();
  request(role === 'CLIENT' ? '' : '?kind=' + kind).flush([data('Jan'), data('Feb')]);
  f.detectChanges();
  const choose = (i: number) => {
    f.nativeElement.querySelectorAll('[aria-label="Report history"] button')[i].click();
    f.detectChanges();
  };
  return { f, c: f.componentInstance, data, choose, request, http };
}

describe('Monthly report selection', () => {
  it.each(['CCO', 'CEO', 'CRM', 'CLIENT', 'ADMIN'])('stays on the chosen month for %s', role => {
    const { c, request, choose, data, http, f } = setup(role);
    const old = request('/Jan');
    choose(1);
    expect(old.cancelled).toBe(true);
    request('/Feb').flush(data('Feb'));
    f.detectChanges();
    expect(c.current()?.id).toBe('Feb');
    expect(c.draft.whatChanged).toBe('Feb');
    c.downloadPdf(c.current()!);
    const pdf = request('/Feb/pdf');
    const previous = c.current()!;
    choose(0);
    expect(pdf.cancelled).toBe(true);
    expect(c.current()).toBeNull();
    c.act(previous, 'approve');
    c.saveText(previous);
    c.downloadPdf(previous);
    request('/Jan').flush({}, {status: 503, statusText: 'Unavailable'});
    expect(c.selectedId()).toBeNull();
    choose(0);
    request('/Jan').flush(data('Jan'));
    expect(c.current()?.id).toBe('Jan');
    http.verify();
  });

  it('keeps a pending save on its own row, allowing navigation again on completion', () => {
    const { f, c, request, choose, data, http } = setup();
    request('/Jan').flush(data('Jan'));
    c.saveText(c.current()!);
    f.detectChanges();
    choose(1);
    expect(c.selectedId()).toBe('Jan');
    request('/Jan/text').flush(data('Jan'));
    f.detectChanges();
    choose(1);
    request('/Feb').flush(data('Feb'));
    expect(c.current()?.id).toBe('Feb');
    http.verify();
  });

  it('rejects a mismatched response and cancels outstanding reads on navigation', () => {
    const { f, c, request, choose, data, http } = setup();
    request('/Jan').flush(data('Feb'));
    expect(c.current()).toBeNull();
    expect(c.message()).toContain('could not be opened');
    choose(0);
    const next = request('/Jan');
    f.destroy();
    expect(next.cancelled).toBe(true);
    http.verify();
  });
});
