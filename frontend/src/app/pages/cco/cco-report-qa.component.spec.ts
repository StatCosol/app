import { page } from 'vitest/browser';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { describe, it, expect, vi } from 'vitest';
import { CcoReportQaComponent } from './cco-report-qa.component';
import { AuditsService } from '../../core/audits.service';

const pending = { reportId: 'r1', auditId: 'a1', auditCode: 'TEST-2099', clientName: 'Test client', branchName: 'Test unit', auditType: 'FACTORY', periodCode: '2099-11', auditorName: 'Test auditor', publishedDate: '2099-11-20', ncCount: 4, sampleReason: 'HIGH_RISK', reviewId: null };
const done = { ...pending, reportId: 'r2', auditCode: 'TEST-2098', sampleReason: 'RANDOM', reviewId: 'q1', verdict: 'BENCHMARK', citationAccuracy: 5, evidenceClarity: 5, briefProfessionalism: 4, note: '', reviewedByName: 'Test CCO', reviewedAt: '2099-11-21T09:00:00Z' };
const detail = { reportId: 'r1', versionNo: 1, executiveSummary: 'TEST summary', observations: [{ observation: 'TEST finding', risk: 'HIGH', clause: null }], nonCompliances: [] };
const rule = { randomPercent: 15, ncThreshold: 3, newAuditorReports: 5, windowDays: 120 };

function setup() {
  const api = {
    ccoReportQaQueue: vi.fn(() => of({ rule, items: [pending, done] })),
    ccoReportQaDetail: vi.fn(() => of(detail)),
    ccoReportQaPreview: vi.fn((): any => of(new Blob(['%PDF-TEST'], { type: 'application/pdf' }))),
    ccoReviewReport: vi.fn(() => of({ id: 'q2', verdict: 'COACHING_NOTE', notified: 2 })),
  };
  TestBed.configureTestingModule({ imports: [CcoReportQaComponent], providers: [{ provide: AuditsService, useValue: api }] });
  const fixture = TestBed.createComponent(CcoReportQaComponent);
  fixture.detectChanges();
  return { api, fixture, c: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
}

describe('CCO report quality review', () => {
  it.each([375, 768, 1366, 1920])('opens the selected pending sample at %ipx', async width => {
    await page.viewport(width, 960);
    const t = setup();
    t.c.rows = [pending, { ...pending, reportId: 'r3', auditCode: 'TEST-SECOND', status: 'APPROVED', versionNo: 1 }];
    t.api.ccoReportQaDetail.mockReturnValueOnce(of({ ...detail, reportId: 'r3', status: 'APPROVED' }));
    t.fixture.detectChanges();
    const row = t.el.querySelector<HTMLElement>('[data-testid="qa-row-r3"]')!;
    row.querySelector<HTMLButtonElement>('ui-button button')!.click();
    t.fixture.detectChanges();
    expect(t.api.ccoReportQaDetail).toHaveBeenCalledWith('r3');
    expect(row.textContent).toContain('TEST finding');
    expect(t.el.querySelector('[data-testid="qa-row-r1"]')?.textContent).not.toContain('TEST finding');
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
    expect(t.api.ccoReviewReport).not.toHaveBeenCalled();
  });

  it('cancels old details and PDF responses when changing the selected sample', () => {
    const t = setup();
    const old = new Subject<any>();
    const pdf = new Subject<Blob>();
    t.api.ccoReportQaDetail.mockReturnValueOnce(old);
    t.api.ccoReportQaPreview.mockReturnValueOnce(pdf);
    t.c.toggle(pending);
    t.c.openReport(pending);
    t.c.toggle(done);
    expect(old.observed).toBe(false);
    expect(pdf.observed).toBe(false);
    old.error(new Error('old response'));
    expect(t.c.detailError).toBe('');
    expect(t.c.previewBusy).toBe(false);
    expect(t.c.openId).toBe('r2');
  });

  it('lists reports still to review first, says why each was sampled and states the rule', () => {
    const t = setup();
    expect(t.c.visibleRows.map((r) => r.reportId)).toEqual(['r1']);
    expect(t.el.querySelector('[data-testid=qa-rule]')!.textContent).toContain('15%');
    expect(t.el.querySelector('article')!.textContent).toContain('High or critical finding');
    t.c.show = 'REVIEWED';
    t.fixture.detectChanges();
    expect(t.el.querySelector('article')!.textContent).toContain('Benchmark');
    expect(t.el.querySelector('[data-testid=qa-scorecard]')).toBeNull();
  });

  it('opens the report text and holds the scorecard until it is complete', () => {
    const t = setup();
    t.c.toggle(pending);
    t.fixture.detectChanges();
    expect(t.api.ccoReportQaDetail).toHaveBeenCalledWith('r1');
    const report = t.el.querySelector('[data-testid=qa-report]')!.textContent!;
    expect(report).toContain('TEST finding');
    expect(report).toContain('none cited');
    expect(t.c.missing).toContain('Rate');
    t.c.save(pending);
    Object.assign(t.c.card, { citationAccuracy: 3, evidenceClarity: 4, briefProfessionalism: 4 });
    expect(t.c.missing).toContain('verdict');
    t.c.card.verdict = 'COACHING_NOTE';
    t.c.card.note = 'short';
    expect(t.c.missing).toContain('at least 10');
    t.c.save(pending);
    expect(t.api.ccoReviewReport).not.toHaveBeenCalled();
    t.c.card.verdict = 'BENCHMARK';
    expect(t.c.missing).toBe('');
  });

  it('shows the approved stage and binds a correction to its revision',()=>{
    const t=setup();
    const row={...pending,status:'APPROVED',versionNo:3,approvedDate:'2099-11-19'};
    t.c.rows=[row];
    t.api.ccoReportQaDetail.mockReturnValueOnce(of({...detail,status:'APPROVED',versionNo:3}));
    t.c.toggle(row);
    t.fixture.detectChanges();
    expect(t.el.textContent).toContain('Awaiting CCO verification');
    expect(t.el.textContent).toContain('Request corrections');
    Object.assign(t.c.card,{citationAccuracy:3,evidenceClarity:4,briefProfessionalism:4,verdict:'RECALL_REQUESTED',note:'Correct the cited law.'});
    t.c.save(row);
    expect(t.api.ccoReviewReport).toHaveBeenCalledWith('r1',expect.objectContaining({expectedStatus:'APPROVED',versionNo:3}));
  });
  it('saves once, says who was told and reloads', () => {
    const t = setup();
    t.c.toggle(pending);
    Object.assign(t.c.card, { citationAccuracy: 3, evidenceClarity: 4, briefProfessionalism: 4, verdict: 'COACHING_NOTE', note: '  TEST ONLY cite the rule.  ' });
    const wait = new Subject<any>();
    t.api.ccoReviewReport.mockReturnValueOnce(wait as any);
    t.c.save(pending);
    t.c.save(pending);
    expect(t.api.ccoReviewReport).toHaveBeenCalledTimes(1);
    expect(t.api.ccoReviewReport).toHaveBeenCalledWith('r1', { expectedStatus:undefined,versionNo:1,citationAccuracy: 3, evidenceClarity: 4, briefProfessionalism: 4, aiOverrideAccuracy: null, verdict: 'COACHING_NOTE', note: 'TEST ONLY cite the rule.' });
    wait.next({ notified: 2 });
    wait.complete();
    expect(t.c.message).toContain('auditor and CRM have been told');
    expect(t.api.ccoReportQaQueue).toHaveBeenCalledTimes(2);
    expect(t.c.openId).toBe('');
  });

  it('keeps a refusal visible, never re-reviews, and admits when no notice went out', () => {
    const t = setup();
    t.c.save(done);
    expect(t.api.ccoReviewReport).not.toHaveBeenCalled();
    t.c.toggle(pending);
    Object.assign(t.c.card, { citationAccuracy: 5, evidenceClarity: 5, briefProfessionalism: 5, verdict: 'BENCHMARK' });
    t.api.ccoReviewReport.mockReturnValueOnce(throwError(() => ({ error: { message: 'This report revision has already been reviewed' } })) as any);
    t.c.save(pending);
    expect(t.c.error).toContain('already been reviewed');
    expect(t.c.busy).toBe(false);
    t.api.ccoReviewReport.mockReturnValueOnce(of({ notified: 0 }) as any);
    t.c.save(pending);
    expect(t.c.message).toContain('tell the auditor and CRM yourself');
  });

  it('names the person a notice did not reach instead of saying both were told', () => {
    const t = setup();
    const told = (notice: any, notified: number) => {
      t.c.toggle(pending);
      Object.assign(t.c.card, { citationAccuracy: 2, evidenceClarity: 2, briefProfessionalism: 2, verdict: 'RECALL_REQUESTED', note: 'TEST ONLY recall and correct.' });
      t.api.ccoReviewReport.mockReturnValueOnce(of({ notified, notice }) as any);
      t.c.save(pending);
      return t.c.message;
    };
    const partial = told({ auditor: 'SENT', crm: 'FAILED' }, 1);
    expect(partial).toContain('The auditor has been told.');
    expect(partial).toContain('The notice to the CRM could not be sent; tell the CRM yourself.');
    expect(partial).not.toContain('auditor and CRM have been told');
    expect(told({ auditor: 'SENT', crm: 'SENT' }, 2)).toContain('The auditor and CRM have been told.');
    expect(told({ auditor: 'FAILED', crm: 'FAILED' }, 0)).toContain('tell the auditor and CRM yourself');
    const unassigned = told({ auditor: 'SENT', crm: 'NONE' }, 1);
    expect(unassigned).toContain('The auditor has been told.');
    expect(unassigned).toContain('This audit has no CRM assigned.');
  });

  it('opens the full report beside the scorecard, and says so when it cannot', () => {
    const t = setup();
    t.c.toggle(pending);
    t.fixture.detectChanges();
    const button = [...t.el.querySelectorAll('button')].find((b) => b.textContent!.includes('Open full report'))!;
    button.click();
    expect(t.api.ccoReportQaPreview).toHaveBeenCalledWith('r1');
    expect(t.c.preview?.name).toBe('TEST-2099 - report.pdf');
    t.c.preview = null;
    t.api.ccoReportQaPreview.mockReturnValue(throwError(() => new Error('TEST')));
    t.c.openReport(pending);
    expect(t.c.preview).toBeNull();
    expect(t.c.detailError).toContain('Unable to open the full report');
  });
});
