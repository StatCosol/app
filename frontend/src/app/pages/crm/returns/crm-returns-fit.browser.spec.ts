import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { page } from 'vitest/browser';
import { CrmReturnsFilingsComponent } from './crm-returns-filings.component';

// Real-length values: a return name with no spaces, a long law, an overdue filing.
const filing = (n: number) => ({
  id: `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`,
  clientId: 'client-1',
  clientName: 'Sri Venkateswara Precision Engineering and Allied Industries Private Limited',
  branchId: 'branch-1',
  branchName: 'Hyderabad Industrial Development Area Phase Two Warehouse and Dispatch Unit',
  lawType: n === 2 ? 'Contract Labour (Regulation and Abolition) Act' : 'Employees State Insurance Act 1948',
  returnType: n === 1
    ? 'HALF_YEARLY_RETURN_OF_CONTRIBUTIONS_AND_WAGES_FOR_ALL_INSURED_EMPLOYEES'
    : `Form XXV Annual Return of Principal Employer for establishments with contract labour ${n}`,
  periodYear: 2090,
  periodMonth: n,
  dueDate: n === 1 ? '2026-11-30' : '2090-04-20',
  status: n === 3 ? 'IN_PROGRESS' : 'PENDING',
  createdByRole: n === 2 ? 'BRANCH' : 'CRM',
}) as any;

const COLUMNS = ['Return', 'Period', 'Due', 'Reference', 'Source', 'Workflow', 'Status'];

/** The queue with its list `listWidth` px wide (the workspace puts it beside the detail panel above 1100px). */
async function queue(width: number, height: number, listWidth: number) {
  await page.viewport(width, height);
  vi.spyOn(CrmReturnsFilingsComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [CrmReturnsFilingsComponent],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(CrmReturnsFilingsComponent);
  const rows = [filing(1), filing(2), filing(3)];
  const component = fixture.componentInstance;
  vi.spyOn(component as any, 'fetchTimeline').mockImplementation(() => {});
  Object.assign(component, { loading: false, filings: rows, filteredFilings: rows });
  const el: HTMLElement = fixture.nativeElement;
  el.style.display = 'block';
  // The page caps itself at 1280px; lift that so a list wider than any real screen gives (1150px) can be tested too.
  fixture.detectChanges();
  el.querySelector<HTMLElement>('.page')!.style.maxWidth = 'none';
  el.style.width = `${listWidth}px`;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const table = [...el.querySelectorAll('table')].find((t) => t.textContent!.includes('Workflow'))!;
  const wrap = table.closest<HTMLElement>('.table-wrap')!;
  // Size the host so the list itself is listWidth wide, whatever share of the workspace it gets.
  for (let i = 0; i < 4 && Math.abs(wrap.clientWidth - listWidth) > 1; i++) {
    el.style.width = `${parseFloat(el.style.width) * listWidth / wrap.clientWidth}px`;
    await new Promise((r) => requestAnimationFrame(r));
  }
  expect(Math.abs(wrap.clientWidth - listWidth)).toBeLessThanOrEqual(2);
  return { fixture, component, table, wrap, rows: [...table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')] };
}

/** Each column's values (as the wide table has them) are on screen in the row, inside the list. */
function hiddenValues(table: HTMLTableElement, wrap: HTMLElement): string[] {
  const box = wrap.getBoundingClientRect();
  const right = box.left + wrap.clientWidth;
  const heads = [...table.querySelectorAll('thead th')].map((h) => h.textContent!.trim());
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const missing: string[] = [];
  for (const tr of table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')) {
    let shown = '';
    const walker = document.createTreeWalker(tr, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      if (rects.length && rects.every((r) => r.left >= box.left - 1 && r.right <= right + 1)) shown += ' ' + node.textContent;
    }
    shown = norm(shown);
    for (const column of COLUMNS) {
      const cell = tr.cells[heads.findIndex((h) => h.startsWith(column))].cloneNode(true) as HTMLElement;
      cell.querySelectorAll('.compact-only').forEach((e) => e.remove());
      const parts = [...cell.querySelectorAll('div, span:not(:has(*))')].map((e) => norm(e.textContent!)).filter(Boolean);
      for (const part of parts.length ? parts : [norm(cell.textContent!)]) if (!shown.includes(part)) missing.push(`${column}: ${part}`);
    }
  }
  return missing;
}

describe('CRM returns queue on tablets and desktops', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  // List widths measured live as crm1: 768 and 1024 (sidebar open), 1180, 1280, 1366, 1536 and 1920
  // (beside the detail panel), and 1024 and 1090 with the sidebar collapsed.
  it.each([[768, 1024, 702], [1024, 768, 702], [1024, 768, 874], [1180, 900, 483], [1280, 900, 541], [1366, 900, 591], [1536, 900, 680], [1090, 900, 940]])(
    'fits a %ipx screen with real-length values (screen %ipx high, list %ipx wide): no sideways scroll, every value on screen',
    async (width, height, list) => {
      const q = await queue(width, height, list);
      expect(q.wrap.scrollWidth).toBeLessThanOrEqual(q.wrap.clientWidth + 1);
      expect(hiddenValues(q.table, q.wrap)).toEqual([]);
      // Still a table, with column names; no card labels.
      expect(getComputedStyle(q.table).display).toBe('table');
      expect(getComputedStyle(q.rows[0]).display).toBe('table-row');
      expect(getComputedStyle(q.rows[0].cells[1], '::before').content).toBe('none');
      // A queue row stays short enough to scan (a phone card is about 350px).
      expect(Math.max(...q.rows.map((r) => r.getBoundingClientRect().height))).toBeLessThan(160);
    },
  );

  it('keeps all eight columns in a list 1100px or wider, still without sideways scroll', async () => {
    const q = await queue(1920, 1000, 1150);
    expect([...q.table.querySelectorAll('thead th')].filter((th) => getComputedStyle(th).display !== 'none')).toHaveLength(8);
    expect(q.wrap.scrollWidth).toBeLessThanOrEqual(q.wrap.clientWidth + 1);
    expect(hiddenValues(q.table, q.wrap)).toEqual([]);
  });

  it('names the merged columns once, for sighted and screen reader users alike', async () => {
    const q = await queue(1180, 900, 483);
    const heads = [...q.table.querySelectorAll<HTMLElement>('thead th')].filter((th) => getComputedStyle(th).display !== 'none');
    expect(heads.map((th) => th.innerText.trim().toLowerCase())).toEqual(['', 'return, period, reference', 'due', 'status and workflow']);
    // The folded chips carry hidden names, so a screen reader does not read a bare "CRM" or "FILED".
    const cells = q.rows[0].querySelectorAll<HTMLElement>('td');
    const spoken = [...cells].map((td) => td.textContent!.replace(/\s+/g, ' ')).join(' | ');
    expect(spoken).toMatch(/Reference: \S/);
    expect(spoken).toMatch(/Added by: \S/);
    expect(spoken).toMatch(/Workflow: \S/);
    for (const label of q.table.querySelectorAll<HTMLElement>('.compact-chips .sr-only')) expect(label.getBoundingClientRect().width).toBeLessThanOrEqual(1);
  });

  it('ticks rows, shows the bulk bar inside the list, and a row click opens and marks the filing', async () => {
    const q = await queue(1180, 900, 483);
    const panel = q.wrap.closest<HTMLElement>('.list-panel')!.getBoundingClientRect();
    for (const i of [0, 2]) {
      const box = q.rows[i].querySelector<HTMLElement>('label.row-check')!;
      // Linux CI fonts wrap the long names onto more lines, which can push the third row
      // below the test frame; bring it into view first, as a user scrolling the list would.
      box.scrollIntoView({ block: 'center' });
      const r = box.getBoundingClientRect();
      expect(r.right).toBeLessThanOrEqual(panel.right);
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      expect(box.contains(hit), `row ${i + 1} tick box at ${Math.round(r.y)}px is covered by ${hit?.tagName}.${hit?.className}`).toBe(true);
      box.click();
    }
    expect(q.component.selectedTaskIds).toEqual([filing(1).id, filing(3).id]);
    q.fixture.detectChanges();
    await q.fixture.whenStable();
    const bulk = [...q.fixture.nativeElement.querySelectorAll('.bulk-actions button')] as HTMLElement[];
    expect(bulk.length).toBe(5);
    for (const b of bulk) expect(b.getBoundingClientRect().right).toBeLessThanOrEqual(panel.right);
    // Select all still works from the header box.
    (q.table.querySelector('thead input[type=checkbox]') as HTMLInputElement).click();
    expect(q.component.selectedTaskIds.length).toBe(3);
    // A click on the row (not the box) opens it in the detail panel and highlights it.
    q.rows[1].cells[3].click();
    await q.fixture.whenStable();
    q.fixture.detectChanges();
    expect(q.component.selected?.id).toBe(filing(2).id);
    const picked = q.table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')[1];
    expect(picked.classList.contains('active')).toBe(true);
    picked.getAnimations().forEach((a) => a.finish()); // rows fade their background in
    expect(getComputedStyle(picked).backgroundColor).toBe('rgb(239, 246, 255)');
    expect(q.fixture.nativeElement.querySelector('aside.detail-panel')).not.toBeNull();
  });
});
