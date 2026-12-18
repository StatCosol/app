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

async function backlog(width: number, height: number, box: number, items = [request(1, 'OPEN'), request(2, 'REVERIFIED')]) {
  await page.viewport(width, height);
  vi.spyOn(CrmReuploadBacklogComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [CrmReuploadBacklogComponent],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(CrmReuploadBacklogComponent);
  Object.assign(fixture.componentInstance, {
    loading: false,
    items,
    total: items.length,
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

  // The backlog scrolled sideways at every width (1278px of table in at most 1230px), with
  // View document off to the right. Below 1150px of box it is now cards.
  it.each([[768, 1024, 734], [820, 1180, 786], [1024, 768, 734], [1180, 900, 890], [1366, 900, 1076]])(
    'shows cards with View document on screen when the box is narrower than the table (%ipx x %ipx window, %ipx box)',
    async (width, height, box) => {
      const b = await backlog(width, height, box);
      expect(getComputedStyle(b.table.querySelector('thead')!).display).toBe('none');
      expect(b.wrap.scrollWidth).toBeLessThanOrEqual(b.wrap.clientWidth + 1);
      const right = b.wrap.getBoundingClientRect().right;
      for (const row of b.rows) {
        const button = row.querySelector<HTMLButtonElement>('button[aria-label="View document"]')!;
        button.scrollIntoView({ block: 'center' });
        const r = button.getBoundingClientRect();
        expect(r.right).toBeLessThanOrEqual(right + 1);
        expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(32);
        expect(button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
        expect(getComputedStyle(button, '::after').content).toBe('"View document"');
      }
      // Values sit side by side on a wide card: Client beside Status.
      const first = b.rows[0];
      expect(Math.abs(first.querySelector('.phone-cards__status')!.getBoundingClientRect().top
        - first.querySelector('td[data-label="Client"]')!.getBoundingClientRect().top)).toBeLessThan(2);
    },
  );

  // From 1150px of box (1536 and wider, or 1366 with the sidebar collapsed) it stays a table,
  // which now fits: client, branch and time may wrap instead of pushing Action off screen.
  // Real-length names and an overdue submission: as one-line cells this needed about 1320px.
  const realLength = (n: number, status: string) => ({
    ...request(n, status),
    clientName: 'Vedha Entech India Private Limited',
    unitName: 'Vedha Entech Gummidipoondi Industrial Estate Unit 2',
    deadlineDate: '2026-01-05',
    updatedAt: '2026-12-31T18:29:00Z',
  });
  it.each([[1536, 900, 1230], [1920, 1080, 1230]])('keeps a table that fits, View document in view (%ipx x %ipx window, %ipx box)', async (width, height, box) => {
    const b = await backlog(width, height, box, [realLength(1, 'SUBMITTED'), realLength(2, 'REVERIFIED')]);
    expect(b.rows[0].cells[4].textContent!.replace(/\s+/g, ' ').trim()).toBe('Submitted Overdue');
    expect(getComputedStyle(b.table).display).toBe('table');
    expect(getComputedStyle(b.table.querySelector('thead')!).display).toBe('table-header-group');
    expect(getComputedStyle(b.rows[0]).display).toBe('table-row');
    expect(getComputedStyle(b.rows[0].cells[1], '::before').content).toBe('none');
    expect(b.wrap.scrollWidth).toBeLessThanOrEqual(b.wrap.clientWidth + 1);
    const right = b.wrap.getBoundingClientRect().right;
    for (const row of b.rows) {
      const button = row.querySelector<HTMLButtonElement>('button[aria-label="View document"]')!;
      const r = button.getBoundingClientRect();
      expect(r.right).toBeLessThanOrEqual(right + 1);
      expect(button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
    }
  });
});
