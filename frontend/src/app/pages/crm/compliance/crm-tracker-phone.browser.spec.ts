import '@angular/compiler';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { page } from 'vitest/browser';
import { CrmComplianceComponent } from './crm-compliance.component';
import { CrmContractorDocumentsApi } from '../../../core/api/crm-contractor-documents.api';
import { CrmClientsApi } from '../../../core/api/crm-clients.api';
import { ComplianceApiService } from '../../../shared/services/compliance-api.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { ClientContextStripComponent } from '../../../shared/ui';

const contractorDoc = (n: number) => ({
  id: `cdoc-${n}`, title: `WAGE_REGISTER_${n}`, fileName: `wages-${n}.pdf`, filePath: `contractor-documents/wages-${n}.pdf`,
  clientName: 'Alpha Test Manufacturing', branchName: 'Alpha Factory One', contractorName: 'Test Contractor Two',
  expiryDate: '2046-03-31', status: 'PENDING_REVIEW',
});
const monthlyDoc = (n: number) => ({
  id: `mdoc-${n}`, returnName: `Muster roll and wage register ${n}`, lawArea: 'Minimum Wages', periodYear: 2046, periodMonth: 3,
  dueDate: '2046-04-15', status: 'SUBMITTED', uploadedFileUrl: `branch-compliance/muster-${n}.pdf`, uploadedFileName: `muster-roll-march-2046-${n}.pdf`,
});
const mcdRow = (n: number) => ({
  branchId: `branch-${n}`, branchName: `Alpha Factory ${n}`, clientName: 'Alpha Test Manufacturing',
  totalApplicable: 12, uploaded: 6, pending: 6, returned: 0, rejected: 0, reviewed: 3, pct: 50, finalized: false,
});

async function tracker(width: number, height: number, box: number, tab: 'DOCS' | 'MCD', extra: Record<string, unknown> = {}) {
  await page.viewport(width, height);
  vi.spyOn(CrmComplianceComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  await TestBed.configureTestingModule({
    imports: [CrmComplianceComponent],
    providers: [
      provideRouter([]),
      { provide: CrmContractorDocumentsApi, useValue: { list: () => of({ data: [] }), kpis: () => of({}) } },
      { provide: CrmClientsApi, useValue: {} },
      { provide: ComplianceApiService, useValue: {} },
      { provide: ToastService, useValue: { error: vi.fn() } },
      { provide: ConfirmDialogService, useValue: {} },
      { provide: ProtectedFileService, useValue: {} },
    ],
  }).overrideComponent(CrmComplianceComponent, {
    remove: { imports: [ClientContextStripComponent] }, add: { schemas: [NO_ERRORS_SCHEMA] },
  }).compileComponents();
  const fixture = TestBed.createComponent(CrmComplianceComponent);
  Object.assign(fixture.componentInstance, {
    activeTab: tab,
    docs: [contractorDoc(1), contractorDoc(2)],
    complianceDocs: [monthlyDoc(1), monthlyDoc(2)],
    mcdRows: [mcdRow(1), mcdRow(2), { ...mcdRow(3), pct: 20 }],
    ...extra,
  });
  const el: HTMLElement = fixture.nativeElement;
  el.style.display = 'block';
  el.style.width = `${box}px`;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const table = (th: string) => [...el.querySelectorAll('table')].find((t) =>
    [...t.querySelectorAll(':scope > thead th')].some((h) => h.textContent!.trim() === th))!;
  return { el, table };
}

/** No sideways scroll in the list's box, and every row button on screen and tappable (the last ones named). */
function phoneCards(table: HTMLTableElement, buttons: string[]) {
  expect(getComputedStyle(table.querySelector('thead')!).display).toBe('none');
  // Roles stay when the cells stop being table cells (Safari and VoiceOver drop them otherwise).
  expect(table.getAttribute('role')).toBe('table');
  expect([...table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')].every((row) => row.getAttribute('role') === 'row' && [...row.cells].every((c) => c.getAttribute('role') === 'cell'))).toBe(true);
  expect([...table.querySelectorAll(':scope > thead th')].every((th) => th.getAttribute('role') === 'columnheader')).toBe(true);
  let box = table.parentElement!;
  while (!/(auto|scroll)/.test(getComputedStyle(box).overflowX) && box.parentElement) box = box.parentElement;
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
  expect(table.scrollWidth).toBeLessThanOrEqual(table.clientWidth + 1);
  const right = box.getBoundingClientRect().right;
  for (const row of [...table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')]) {
    const found = [...row.querySelectorAll<HTMLElement>('button')].filter((b) => b.getClientRects().length);
    expect(found.map((b) => (b.getAttribute('aria-label') || b.textContent!).trim()).slice(-buttons.length)).toEqual(buttons);
    for (const button of found) {
      button.scrollIntoView({ block: 'center' });
      const r = button.getBoundingClientRect();
      expect(r.right).toBeLessThanOrEqual(right + 1);
      expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(32);
      expect(button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
    }
  }
}

function keepsTable(table: HTMLTableElement) {
  expect(getComputedStyle(table.querySelector('thead')!).display).toBe('table-header-group');
  const row = table.querySelector<HTMLTableRowElement>(':scope > tbody > tr')!;
  expect(getComputedStyle(row).display).toBe('table-row');
  expect(getComputedStyle(row.cells[1], '::before').content).toBe('none');
}

describe('CRM compliance tracker lists on a phone, tablet and desktop', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('shows contractor and monthly documents as cards with every button on screen', async () => {
    const t = await tracker(375, 812, 343, 'DOCS');
    phoneCards(t.table('Contractor'), ['View', 'Download', 'Approve', 'Reject']);
    // The file name opens the file; it is checked with the buttons.
    phoneCards(t.table('Law Area'), ['Download', 'Approve', 'Reupload']);
  });

  it('shows the monthly MCD tracker as cards with View Items and Finalize on screen', async () => {
    const t = await tracker(375, 812, 343, 'MCD');
    phoneCards(t.table('Reviewed'), ['View Items', 'Finalize']);
  });

  it('keeps the SLA risk colour of an MCD row on its card', async () => {
    const t = await tracker(375, 812, 343, 'MCD');
    const rows = [...t.table('Reviewed').querySelectorAll<HTMLElement>(':scope > tbody > tr')];
    const risky = rows.find((r) => r.classList.contains('bg-red-50'))!;
    const probe = document.createElement('div');
    probe.className = 'bg-red-50';
    document.body.appendChild(probe);
    const red = getComputedStyle(probe).backgroundColor;
    probe.remove();
    expect(red).not.toBe('rgb(255, 255, 255)');
    expect(getComputedStyle(risky).display).toBe('flex');
    expect(getComputedStyle(risky).backgroundColor).toBe(red);
  });

  it('keeps status badges whole on the branch item cards inside an MCD card', async () => {
    const items = ['SUBMITTED', 'PENDING', 'APPROVED'].map((status, n) => ({
      id: `item-${n}`, complianceName: 'Register of wages (Form XVII)', itemLabel: 'Wage register for March', unitType: 'FACTORY', status,
    }));
    const t = await tracker(375, 812, 343, 'MCD', { expandedMcdBranchId: 'branch-1', mcdItems: items });
    const nested = t.el.querySelector<HTMLTableElement>('td table.phone-cards')!;
    expect(getComputedStyle(nested.querySelector('thead')!).display).toBe('none');
    for (const cell of [...nested.querySelectorAll<HTMLElement>(':scope > tbody > tr > td[data-label="Status"]')]) {
      const badge = cell.querySelector('span')!;
      const r = badge.getBoundingClientRect();
      // One line, and inside the card.
      expect(r.height).toBeLessThanOrEqual(24);
      expect(r.right).toBeLessThanOrEqual(cell.getBoundingClientRect().right + 1);
    }
  });

  it('fits the reject remarks and buttons on a branch item card at 375px', async () => {
    const items = [{ id: 'item-0', complianceName: 'Register of wages (Form XVII)', itemLabel: 'Wage register for March', unitType: 'FACTORY', status: 'SUBMITTED' }];
    const t = await tracker(375, 812, 343, 'MCD', { expandedMcdBranchId: 'branch-1', mcdItems: items, rejectingItemId: 'item-0' });
    const nested = t.el.querySelector<HTMLTableElement>('td table.phone-cards')!;
    const box = nested.closest<HTMLElement>('.table-wrap')!;
    expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
    const edge = box.getBoundingClientRect();
    const remarks = nested.querySelector<HTMLInputElement>('input[placeholder="Remarks (required)"]')!;
    const buttons = [...nested.querySelectorAll<HTMLButtonElement>('button')].filter((b) => /Confirm Reject|Cancel/.test(b.textContent!));
    expect(buttons).toHaveLength(2);
    for (const el of [remarks, ...buttons]) {
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      expect(r.left).toBeGreaterThanOrEqual(edge.left - 1);
      expect(r.right).toBeLessThanOrEqual(edge.right + 1);
      expect(el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
    }
  });

  // The list boxes as the live page gives them: [window, height, page width, document box, MCD box].
  // As tables the contractor and monthly documents need about 720px and the MCD tracker about 1030px.
  const wrapOf = (table: HTMLTableElement) => {
    let box = table.parentElement!;
    while (!/(auto|scroll)/.test(getComputedStyle(box).overflowX) && box.parentElement) box = box.parentElement;
    return box;
  };

  it.each([[768, 1024, 736, 662, 686], [820, 1180, 788, 714, 738], [1024, 768, 736, 662, 686], [1180, 900, 892, 818, 842]])(
    'shows the MCD tracker as cards when its box is narrower than the table (%ipx x %ipx window, %ipx page)',
    async (width, height, pageWidth, _docBox, mcdBox) => {
      const t = await tracker(width, height, pageWidth, 'MCD');
      const table = t.table('Reviewed');
      expect(Math.abs(wrapOf(table).clientWidth - mcdBox)).toBeLessThan(4);
      phoneCards(table, ['View Items', 'Finalize']);
    },
  );

  it.each([[768, 1024, 736, 662], [820, 1180, 788, 714], [1024, 768, 736, 662]])(
    'shows contractor and monthly documents as cards when their box is narrower than the table (%ipx x %ipx window, %ipx page)',
    async (width, height, pageWidth, docBox) => {
      const t = await tracker(width, height, pageWidth, 'DOCS');
      for (const th of ['Contractor', 'Law Area']) expect(Math.abs(wrapOf(t.table(th)).clientWidth - docBox)).toBeLessThan(4);
      phoneCards(t.table('Contractor'), ['View', 'Download', 'Approve', 'Reject']);
      phoneCards(t.table('Law Area'), ['Download', 'Approve', 'Reupload']);
    },
  );

  it.each([[1180, 900, 892], [1366, 900, 1078], [1536, 900, 1232]])('keeps the document tables where they fit (%ipx x %ipx window, %ipx page)', async (width, height, pageWidth) => {
    const docs = await tracker(width, height, pageWidth, 'DOCS');
    keepsTable(docs.table('Contractor'));
    keepsTable(docs.table('Law Area'));
  });

  // Real-length names and three-digit counts. Between 1000px and 1060px of list (a 1366 screen)
  // the coverage bar is shorter so the table fits; wider lists keep the full bar.
  const realMcd = (n: number) => ({
    ...mcdRow(n), branchName: `Vedha Entech Gummidipoondi Industrial Estate Unit ${n}`, clientName: 'Vedha Entech India Private Limited',
    totalApplicable: 148, uploaded: 112, pending: 36, returned: 104, rejected: 108, reviewed: 100, pct: 45,
  });
  it.each([[1366, 900, 1078, 1028, 64], [1536, 900, 1232, 1182, 112]])('keeps the MCD table, Action column in view, where it fits (%ipx x %ipx window, %ipx page)', async (width, height, pageWidth, mcdBox, bar) => {
    const mcd = await tracker(width, height, pageWidth, 'MCD', { mcdRows: [realMcd(1), realMcd(2), realMcd(3)] });
    const table = mcd.table('Reviewed');
    for (const b of [...table.querySelectorAll<HTMLElement>('td[data-label="Coverage"] div.h-2.bg-gray-200')]) {
      expect(Math.round(b.getBoundingClientRect().width)).toBe(bar);
    }
    expect(Math.abs(wrapOf(table).clientWidth - mcdBox)).toBeLessThan(4);
    keepsTable(table);
    const wrap = wrapOf(table);
    expect(wrap.scrollWidth).toBeLessThanOrEqual(wrap.clientWidth + 1);
    const right = wrap.getBoundingClientRect().right;
    for (const button of [...table.querySelectorAll<HTMLButtonElement>(':scope > tbody > tr > td button')]) {
      button.scrollIntoView({ block: 'center' });
      const r = button.getBoundingClientRect();
      expect(r.right).toBeLessThanOrEqual(right + 1);
      expect(button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
    }
  });
});
