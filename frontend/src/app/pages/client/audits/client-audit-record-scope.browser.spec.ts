import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { of, Subject } from 'rxjs';
import { page } from 'vitest/browser';
import { ClientAuditsComponent } from './client-audits.component';
import { ClientAuditsService } from '../../../core/client-audits.service';
import { ReportsService } from '../../../core/reports.service';

describe('Client audit record scope', () => {
  const actual = { id: 'actual', auditCode: 'ACTUAL-2099', periodYear: 2099, status: 'PLANNED', auditType: 'OTHER' };
  const test = { ...actual, id: 'test', auditCode: 'TEST ONLY fixture', status: 'IN_PROGRESS' };
  function setup() {
    const api = {
      list: vi.fn((filters: any) => of(filters.recordScope === 'TEST' ? [test] : [actual])),
      publishedReport: vi.fn(() => of(new Blob())),
    };
    const component = new ClientAuditsComponent(api as any, { markForCheck: vi.fn() } as any, { queryParamMap: of(new Map()) } as any);
    return { api, component };
  }

  it('defaults to actual and retains explicit test scope for filters, refresh and export', () => {
    const { component: c, api } = setup();
    c.loadAudits(); expect(c.audits[0].id).toBe('actual');
    c.filters.recordScope = 'TEST'; c.filters.year = ''; c.loadAudits();
    expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ recordScope: 'TEST', year: '' }));
    expect(c.auditCounts).toEqual({ total: 1, planned: 0, inProgress: 1, completed: 0 });
    const exportSpy = vi.spyOn(ReportsService, 'exportCsv').mockImplementation(() => {});
    c.exportCsv(); expect(exportSpy).toHaveBeenLastCalledWith(c.audits, expect.any(Array), 'TEST-ONLY-client-audits.csv');
    c.filters.recordScope = 'ACTUAL'; c.loadAudits();
    expect(c.audits[0].id).toBe('actual'); expect(c.auditCounts.inProgress).toBe(0);
    exportSpy.mockRestore(); c.ngOnDestroy();
  });

  it('clears old rows, selection and late report previews across scopes and failed requests', () => {
    const { component: c, api } = setup(); c.filters.recordScope = 'TEST'; c.loadAudits();
    c.openAuditDetail(test);
    const report = new Subject<Blob>(); api.publishedReport.mockReturnValueOnce(report);
    c.openReport({ ...test, publishedReportAvailable: true });
    const pending = new Subject<any[]>(); api.list.mockReturnValueOnce(pending);
    c.filters.recordScope = 'ACTUAL'; c.loadAudits();
    expect(c.selectedAudit).toBeNull(); expect(c.audits).toEqual([]); expect(c.openingReport).toBe('');
    report.next(new Blob(['old test report'])); report.complete(); expect(c.preview).toBeNull();
    const exportSpy = vi.spyOn(ReportsService, 'exportCsv').mockImplementation(() => {});
    c.exportCsv(); expect(exportSpy).not.toHaveBeenCalled();
    pending.error(new Error('offline')); expect(c.errorMessage).toBeTruthy();
    c.exportCsv(); expect(exportSpy).not.toHaveBeenCalled();
    exportSpy.mockRestore(); c.ngOnDestroy();
  });

  it('closes old and in-flight report previews when opening another audit', () => {
    const { component: c, api } = setup();
    const report = new Subject<Blob>();
    api.publishedReport.mockReturnValueOnce(report);
    c.openReport({ ...actual, publishedReportAvailable: true });
    c.openAuditDetail({ id: 'next' });
    report.next(new Blob(['TEST ONLY']));
    expect(c.preview).toBeNull();
    expect(c.openingReport).toBe('');
    expect(c.selectedAudit.id).toBe('next');
    c.ngOnDestroy();
  });

  it('searches the report label independently of audit status and keeps row actions scoped', async () => {
    const { api } = setup();
    const rows = [
      { ...actual, auditCode: 'WAIT-001', status: 'SUBMITTED', publishedReportAvailable: false },
      { ...actual, id: 'issued', auditCode: 'ISSUED-002', status: 'SUBMITTED', publishedReportAvailable: true },
      { ...actual, id: 'legacy', auditCode: 'OLD-003', status: 'CLOSED' },
    ];
    const list = vi.fn(() => of(rows));
    await TestBed.configureTestingModule({
      imports: [ClientAuditsComponent],
      providers: [provideHttpClient(), provideRouter([]), { provide: ClientAuditsService, useValue: { ...api, list } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(ClientAuditsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const input = root.querySelector<HTMLInputElement>('ui-data-table input[type="search"]')!;
    const search = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      return Array.from(root.querySelectorAll('tbody tr'), row => row.textContent?.trim());
    };

    expect(search('  NOT published  ')).toEqual([expect.stringContaining('WAIT-001'), expect.stringContaining('OLD-003')]);
    expect(root.textContent).toContain('2 matching records');
    expect(search('Not   published')).toHaveLength(2);
    expect(search('')).toHaveLength(3);
    expect(search('wait-001')).toEqual([expect.stringContaining('Not published')]);
    expect(search('Published')).toEqual([expect.stringContaining('ISSUED-002')]);
    expect(search('View published report')).toEqual([expect.stringContaining('ISSUED-002')]);
    expect(fixture.componentInstance.auditCounts).toEqual({ total: 3, planned: 0, inProgress: 1, completed: 2 });
    expect(list).toHaveBeenCalledTimes(1);
    expect(api.publishedReport).not.toHaveBeenCalled();
    const open = vi.spyOn(fixture.componentInstance, 'openReport').mockImplementation(() => {});
    root.querySelector<HTMLButtonElement>('tbody button')!.click();
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: 'issued' }));
    fixture.destroy();
    TestBed.resetTestingModule();
  });

  it.each([390, 768, 1440])('shows explicit scope and isolated totals at %s px', async width => {
    await page.viewport(width, 1000);
    const t = setup();
    await TestBed.configureTestingModule({ imports: [ClientAuditsComponent], providers: [provideHttpClient(), provideRouter([]), { provide: ClientAuditsService, useValue: t.api }] }).compileComponents();
    const fixture = TestBed.createComponent(ClientAuditsComponent);
    fixture.detectChanges(); await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const select = root.querySelector('#client-audit-record-scope') as HTMLSelectElement;
    expect(select).toBeTruthy();
    select.value = Array.from(select.options).find(option => option.textContent?.trim() === 'Test audits only')!.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.componentInstance.filters.recordScope).toBe('TEST');
    expect(fixture.componentInstance.audits[0].id).toBe('test');
    expect(root.textContent).toContain('Test audits only.');
    expect(select.getBoundingClientRect().right).toBeLessThanOrEqual(width);
    fixture.destroy(); TestBed.resetTestingModule();
  });
});
