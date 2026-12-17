import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { page } from 'vitest/browser';
import { AuditorAuditWorkspaceComponent } from './auditor-audit-workspace.component';

const correction = (id: string) => ({
  id,
  documentName: 'Register of employment (Form 12) with signatures for every worker',
  raisedAt: '2079-01-10T00:00:00Z',
  status: 'REUPLOADED',
  remark: 'Register not maintained for March, signatures missing on page 2',
  correctedFilePath: `corrections/${id}.pdf`,
  correctedFileName: 'fixed-register-signed-copy.pdf',
  resubmittedByName: 'Branch user',
  resubmittedAt: '2079-01-12T00:00:00Z',
});

/** The Corrections tab of the audit workspace, in the width the page gets. */
async function corrections(width: number) {
  vi.spyOn(AuditorAuditWorkspaceComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [AuditorAuditWorkspaceComponent],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(AuditorAuditWorkspaceComponent);
  Object.assign(fixture.componentInstance as any, {
    auditId: 'audit-1',
    audit: { id: 'audit-1', auditCode: 'AUD-2079-012', status: 'CORRECTION_PENDING', clientName: 'Alpha Test Manufacturing' },
    loading: false,
    activeTab: 'corrected',
    loadingNc: false,
    ncLoaded: true,
    nonCompliances: [correction('nc-1'), correction('nc-2')],
  });
  const el: HTMLElement = fixture.nativeElement;
  el.style.display = 'block';
  el.style.width = `${width}px`;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const table = [...el.querySelectorAll<HTMLElement>('table')].find((t) => t.textContent!.includes('Corrected Upload'))!;
  const wrap = table.closest<HTMLElement>('.table-wrap')!;
  const row = table.querySelector<HTMLElement>('tbody tr')!;
  const right = wrap.getBoundingClientRect().right;
  const inside = (node: Element | null) => !!node && node.getBoundingClientRect().right <= right + 1;
  return { el, table, wrap, row, inside };
}

describe('Corrections on the audit workspace', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('shows each correction as a card on a phone, remark box and both buttons on screen', async () => {
    await page.viewport(375, 812);
    const t = await corrections(351);
    expect(getComputedStyle(t.table.querySelector('thead')!).display).toBe('none');
    expect(t.wrap.scrollWidth).toBeLessThanOrEqual(t.wrap.clientWidth + 1);
    expect(t.inside(t.row.querySelector('input[type=text]'))).toBe(true);
    expect(t.inside(t.row.querySelector('button[aria-label="Approve"]'))).toBe(true);
    expect(t.inside(t.row.querySelector('button[aria-label="Reject Again"]'))).toBe(true);
    // Every value keeps its column name.
    const labels = [...t.row.querySelectorAll('td')].map((td) => getComputedStyle(td, '::before').content);
    expect(labels).toEqual(['"Document"', '"Status"', '"Auditor Remark"', '"Corrected Upload"', '"Review Remark"', '"Action"']);
  });

  it('keeps the table on a tablet, with Reject Again reachable without a sideways swipe', async () => {
    await page.viewport(1024, 768);
    const t = await corrections(736);
    expect(getComputedStyle(t.table.querySelector('thead')!).display).toBe('table-header-group');
    expect(t.wrap.scrollWidth).toBeLessThanOrEqual(t.wrap.clientWidth + 1);
    expect(t.inside(t.row.querySelector('button[aria-label="Reject Again"]'))).toBe(true);
  });

  it('keeps the table on a desktop', async () => {
    await page.viewport(1366, 900);
    const t = await corrections(1078);
    expect(getComputedStyle(t.table.querySelector('thead')!).display).toBe('table-header-group');
    expect(t.inside(t.row.querySelector('button[aria-label="Reject Again"]'))).toBe(true);
  });
});
