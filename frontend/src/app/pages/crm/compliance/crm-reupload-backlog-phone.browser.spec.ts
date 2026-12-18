import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { page } from 'vitest/browser';
import { CrmReuploadBacklogComponent } from './crm-reupload-backlog.component';

const REASON = 'Register for March is not signed on page 2 and the wage column for contract workers is blank; upload the signed copy';
const request = (n: number, status: string) => ({
  id: `rq-${n}`,
  documentId: `doc-${n}`,
  documentType: 'COMPLIANCE_EVIDENCE',
  documentFilePath: `uploads/compliance/doc-${n}.pdf`,
  documentFileName: `doc-${n}.pdf`,
  clientId: 'client-1',
  clientName: 'Alpha Test Manufacturing',
  unitId: 'branch-1',
  unitName: 'Alpha Factory One',
  targetRole: 'BRANCH',
  requestedByRole: 'AUDITOR',
  reason: REASON,
  status,
  deadlineDate: '2026-01-05',
  submittedAt: null,
  reverifiedAt: null,
  crmRemarks: '',
  createdAt: '2026-01-01T10:00:00Z',
  updatedAt: '2026-01-02T10:00:00Z',
});

async function backlog(width: number, height: number, box: number) {
  await page.viewport(width, height);
  vi.spyOn(CrmReuploadBacklogComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [CrmReuploadBacklogComponent],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(CrmReuploadBacklogComponent);
  Object.assign(fixture.componentInstance, {
    loading: false,
    items: [request(1, 'OPEN'), request(2, 'REVERIFIED')],
    total: 2,
    kpi: { open: 1, submitted: 0, rejected: 0 },
  });
  const el: HTMLElement = fixture.nativeElement;
  el.style.display = 'block';
  el.style.width = `${box}px`;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const table = [...el.querySelectorAll('table')].find((t) => t.textContent!.includes('Deadline'))!;
  const wrap = table.parentElement as HTMLElement;
  return { el, table, wrap, rows: [...table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')] };
}

describe('CRM re-upload backlog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('shows each request as a card on a phone, View document on screen and tappable', async () => {
    const b = await backlog(375, 812, 349);
    expect(getComputedStyle(b.table.querySelector('thead')!).display).toBe('none');
    // Roles stay when the cells stop being table cells (Safari and VoiceOver drop them otherwise).
    expect(b.table.getAttribute('role')).toBe('table');
    expect([...b.table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')].every((row) => row.getAttribute('role') === 'row' && [...row.cells].every((c) => c.getAttribute('role') === 'cell'))).toBe(true);
    expect([...b.table.querySelectorAll(':scope > thead th')].every((th) => th.getAttribute('role') === 'columnheader')).toBe(true);
    expect(b.wrap.scrollWidth).toBeLessThanOrEqual(b.wrap.clientWidth + 1);
    const right = b.wrap.getBoundingClientRect().right;
    for (const row of b.rows) {
      const button = row.querySelector<HTMLButtonElement>('button[aria-label="View document"]')!;
      button.scrollIntoView({ block: 'center' });
      const r = button.getBoundingClientRect();
      expect(r.right).toBeLessThanOrEqual(right + 1);
      expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(32);
      expect(button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
      // Its name shows on the button: there is no hover tooltip on a phone.
      expect(getComputedStyle(button, '::after').content).toBe('"View document"');
    }
    expect(getComputedStyle(b.rows[0].querySelector('td[data-label="Reason"]')!, '::before').content).toBe('"Reason"');
  });

  it.each([[375, 812, 349], [1366, 900, 1076]])('names the document, target and status in words, and shows the whole reason at %ipx', async (width, height, box) => {
    const b = await backlog(width, height, box);
    const [open, done] = b.rows;
    expect(open.cells[0].textContent!.trim()).toBe('Compliance evidence');
    expect(open.cells[3].textContent!.trim()).toBe('Branch');
    expect(open.cells[4].textContent!.replace(/\s+/g, ' ').trim()).toBe('Open Overdue');
    expect(done.cells[4].textContent!.trim()).toBe('Re-verified');
    const reason = open.cells[5];
    expect(reason.textContent!.trim()).toBe(REASON);
    expect(reason.scrollWidth).toBeLessThanOrEqual(reason.clientWidth + 1);
    expect(getComputedStyle(reason).textOverflow).not.toBe('ellipsis');
    // The status tabs read in words too.
    const tabs = [...b.el.querySelectorAll('nav button')].map((t) => t.textContent!.trim());
    expect(tabs).toEqual(['All (1)', 'Open (1)', 'Submitted', 'Rejected', 'Re-verified']);
  });

  it.each([[768, 1024, 734], [1366, 900, 1076]])('keeps the table at %ipx', async (width, height, box) => {
    const b = await backlog(width, height, box);
    expect(getComputedStyle(b.table).display).toBe('table');
    expect(getComputedStyle(b.table.querySelector('thead')!).display).toBe('table-header-group');
    expect(getComputedStyle(b.rows[0]).display).toBe('table-row');
    expect(getComputedStyle(b.rows[0].cells[1], '::before').content).toBe('none');
  });
});
