import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { page } from 'vitest/browser';
import { CrmReturnsFilingsComponent } from './crm-returns-filings.component';

const filing = (n: number) => ({
  id: `filing-${n}`,
  clientId: 'client-1',
  clientName: 'Alpha Test Manufacturing',
  branchId: 'branch-1',
  lawType: 'FACTORY',
  returnType: `LICENCE_AMENDMENT_TEST_${n}`,
  periodYear: 2046,
  periodMonth: 3,
  dueDate: '2046-04-20',
  status: 'PENDING',
  createdByRole: 'CRM',
}) as any;

async function returnsList(width: number, height: number, box: number) {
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
  el.style.width = `${box}px`;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const table = [...el.querySelectorAll('table')].find((t) => t.textContent!.includes('Workflow'))!;
  const wrap = table.closest<HTMLElement>('.table-wrap')!;
  return { fixture, component, table, wrap, rows: [...table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')] };
}

const tappable = (target: Element, right: number) => {
  target.scrollIntoView({ block: 'center' });
  const r = target.getBoundingClientRect();
  expect(r.right).toBeLessThanOrEqual(right + 1);
  expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(32);
  expect(target.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
};

describe('CRM returns and filings on a phone', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('shows each filing as a card: no sideways scroll, selection box and View details on screen', async () => {
    const r = await returnsList(375, 812, 325);
    expect(r.wrap.scrollWidth).toBeLessThanOrEqual(r.wrap.clientWidth + 1);
    const right = r.wrap.getBoundingClientRect().right;
    // Roles stay when the cells stop being table cells (Safari and VoiceOver drop them otherwise).
    expect(r.table.getAttribute('role')).toBe('table');
    expect([...r.table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')].every((row) => row.getAttribute('role') === 'row' && [...row.cells].every((c) => c.getAttribute('role') === 'cell'))).toBe(true);
    expect([...r.table.querySelectorAll(':scope > thead th')].every((th) => th.getAttribute('role') === 'columnheader')).toBe(true);
    // Select all stays, with its words; the column names go.
    const head = r.table.querySelector('thead')!;
    expect([...head.querySelectorAll('th')].filter((th) => getComputedStyle(th).display !== 'none')).toHaveLength(1);
    tappable(head.querySelector('label.row-check')!, right);
    // The card is unchanged: every value once, under its own name; the tablet table's folded copies stay hidden.
    expect([...r.table.querySelectorAll('.compact-only')].every((e) => !e.getClientRects().length)).toBe(true);
    expect([...r.rows[0].cells].filter((c) => c.getClientRects().length && c.dataset['label']).map((c) => c.dataset['label']))
      .toEqual(['Period', 'Due', 'Reference', 'Source', 'Workflow', 'Status']);
    expect(r.rows[0].cells[1].innerText.replace(/\s+/g, ' ').trim()).toBe('LICENCE_AMENDMENT_TEST_1 FACTORY');
    for (const row of r.rows) {
      tappable(row.querySelector('label.row-check')!, right);
      tappable(row.querySelector('button.open-filing')!, right);
    }
    // The 32px selection boxes from #1109 still pick rows, one or all.
    (r.rows[1].querySelector('label.row-check') as HTMLElement).click();
    expect(r.component.selectedTaskIds).toEqual(['filing-2']);
    (head.querySelector('input[type=checkbox]') as HTMLInputElement).click();
    expect(r.component.selectedTaskIds).toEqual(['filing-1', 'filing-2', 'filing-3']);
    // Tapping the words Select all shown ticks the box too.
    (head.querySelector('input[type=checkbox]') as HTMLInputElement).click();
    expect(r.component.selectedTaskIds).toEqual([]);
    const words = [...head.querySelectorAll<HTMLElement>('span')].find((e) => e.textContent!.trim() === 'Select all shown')!;
    expect(words.closest('label')).not.toBeNull();
    // Read once: the box already has the name Select all filings shown.
    expect(words.getAttribute('aria-hidden')).toBe('true');
    words.scrollIntoView({ block: 'center' });
    const w = words.getBoundingClientRect();
    expect(words.contains(document.elementFromPoint(w.x + w.width / 2, w.y + w.height / 2))).toBe(true);
    words.click();
    expect(r.component.selectedTaskIds).toEqual(['filing-1', 'filing-2', 'filing-3']);
    // View details opens that filing.
    (r.rows[2].querySelector('button.open-filing') as HTMLElement).click();
    expect(r.component.selected?.id).toBe('filing-3');
  });

  it.each([[375, 812, 325, true], [768, 1024, 702, false], [1366, 900, 591, false]])('a card tap brings the filing detail into view on a phone only (%ipx)', async (width, height, box, reveals) => {
    const r = await returnsList(width, height, box);
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this); });
    (r.rows[1].cells[2] as HTMLElement).click();
    expect(r.component.selected?.id).toBe('filing-2');
    expect(scrolled.some((e) => e.matches('aside.detail-panel'))).toBe(reveals);
  });

  it.each([[375, 812, 325, true], [1366, 900, 591, false]])('names the bulk icon buttons on a phone only (%ipx)', async (width, height, box, named) => {
    const r = await returnsList(width, height, box);
    (r.rows[0].querySelector('label.row-check') as HTMLElement).click();
    await r.fixture.whenStable();
    r.fixture.detectChanges();
    const buttons = [...r.fixture.nativeElement.querySelectorAll('.bulk-actions .compact-action')] as HTMLElement[];
    expect(buttons.map((b) => b.dataset['actionLabel'])).toEqual(['Bulk Verify', 'Bulk Return To Branch', 'Send Reminder']);
    for (const button of buttons) {
      const after = getComputedStyle(button, '::after');
      const shown = after.display !== 'none' && after.visibility === 'visible' && after.position === 'static';
      expect(shown).toBe(named);
      if (named) expect(button.getBoundingClientRect().width).toBeGreaterThan(60);
    }
  });

  it.each([[768, 1024, 702], [1366, 900, 591]])('keeps the table at %ipx', async (width, height, box) => {
    const r = await returnsList(width, height, box);
    expect(getComputedStyle(r.table).display).toBe('table');
    expect(getComputedStyle(r.table.querySelector('thead')!).display).toBe('table-header-group');
    // A list under 1100px shows four columns (period, reference, source and workflow fold into them).
    const shown = [...r.table.querySelectorAll('thead th')].filter((th) => getComputedStyle(th).display !== 'none');
    expect(shown).toHaveLength(4);
    expect(shown.every((th) => getComputedStyle(th).display === 'table-cell')).toBe(true);
    expect(getComputedStyle(r.rows[0]).display).toBe('table-row');
    expect(getComputedStyle(r.rows[0].cells[2], '::before').content).toBe('none');
    // The phone-only button and words are not on the table.
    expect(r.rows[0].querySelectorAll('button').length === 0 ||
      [...r.rows[0].querySelectorAll('button')].every((b) => !b.getClientRects().length)).toBe(true);
  });
});
