import '@angular/compiler';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { page } from 'vitest/browser';
import { DataTableComponent, TableCellDirective, TableColumn } from '../shared/ui';

/**
 * The opt-in card mode of the shared ui-data-table (styles/phone-cards.scss).
 * Off (the default, on every other page) the table renders exactly as before.
 */
const COLUMNS: TableColumn[] = [
  { key: 'select', header: '', width: '40px' },
  { key: 'name', header: 'Task', card: 'title', sortable: true },
  { key: 'client', header: 'Client', sortable: true },
  { key: 'branch', header: 'Branch', cardLabel: 'Unit' },
  { key: 'due', header: 'Due Date' },
  { key: 'status', header: 'Status', card: 'status' },
  { key: 'actions', header: 'Actions', align: 'right', card: 'actions' },
];

// Real-length values: Linux CI fonts are wider than Windows ones.
const ROWS = [1, 2, 3].map((n) => ({
  id: n,
  name: `Monthly muster roll cum wage register and payment of wages return for contract labour ${n}`,
  client: 'Sri Venkateswara Precision Engineering and Allied Industries Private Limited',
  branch: 'Hyderabad Industrial Development Area Phase Two Warehouse and Dispatch Unit',
  due: '27 Feb 2092',
  status: n === 2 ? 'PENDING' : 'SUBMITTED',
}));

@Component({
  standalone: true,
  imports: [DataTableComponent, TableCellDirective],
  template: `
    <div [style.width.px]="box" style="display:block">
      <ui-data-table [columns]="columns" [data]="rows" [loading]="loading" [phoneCards]="cards" [enableSearch]="false"
        [showPagination]="true" [totalItems]="40" [currentPage]="1" [pageSize]="20" [clickable]="true"
        (rowClick)="clicked.push($event.row.id)" (sortChange)="sorted.push($event.column)" (pageChange)="pages.push($event.page)"
        emptyMessage="No tasks found.">
        <ng-template uiTableCell="select" let-row><input type="checkbox" [attr.aria-label]="'Select ' + row.name" (change)="ticked.push(row.id)" /></ng-template>
        <ng-template uiTableCell="status" let-row><span class="badge rounded-full">{{ row.status }}</span></ng-template>
        <ng-template uiTableCell="actions" let-row>
          <div class="flex items-center justify-end gap-2">
            <button type="button" class="btn btn-primary btn-sm" (click)="pressed.push('approve ' + row.id)">Approve</button>
            <button type="button" class="btn btn-danger btn-sm" (click)="pressed.push('reject ' + row.id)">Reject</button>
          </div>
        </ng-template>
      </ui-data-table>
    </div>`,
})
class Host {
  columns = COLUMNS;
  rows: any[] = ROWS;
  loading = false;
  cards: boolean | 760 | 1000 | 1150 = false;
  box = 327;
  clicked: number[] = [];
  sorted: string[] = [];
  pages: number[] = [];
  ticked: number[] = [];
  pressed: string[] = [];
}

async function mount(width: number, height: number, box: number, set: Partial<Host> = {}) {
  await page.viewport(width, height);
  TestBed.configureTestingModule({ imports: [Host] });
  const fixture = TestBed.createComponent(Host);
  Object.assign(fixture.componentInstance, { box, ...set });
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const el: HTMLElement = fixture.nativeElement;
  const table = el.querySelector<HTMLTableElement>('ui-data-table table')!;
  const wrap = table.closest<HTMLElement>('[role=region]')!;
  const rows = [...table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')];
  return { fixture, host: fixture.componentInstance, el, table, wrap, rows };
}

/** Markup without Angular's generated scoping attributes and comment anchors. */
function markup(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.parentNode!.removeChild(c));
  for (const node of [copy, ...copy.querySelectorAll('*')]) {
    for (const name of node.getAttributeNames()) if (/^_ng(content|host)-/.test(name)) node.removeAttribute(name);
  }
  return copy.outerHTML;
}

/** A button is on screen, inside the list, and is what a tap at its centre reaches. */
function tappable(button: HTMLElement, wrap: HTMLElement) {
  button.scrollIntoView({ block: 'center' });
  const r = button.getBoundingClientRect();
  const box = wrap.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return r.left >= box.left - 1 && r.right <= box.left + wrap.clientWidth + 1 && !!hit && button.contains(hit);
}

describe('ui-data-table phone cards (opt-in)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it.each([[375, 812, 327], [1366, 900, 1028]])('off: renders exactly as before at %ipx (no card class, role, label or fit class)', async (width, height, box) => {
    const t = await mount(width, height, box);
    const before = markup(t.el.querySelector('ui-data-table')!);
    expect(t.wrap.className).toBe('table-scroll overflow-x-auto');
    expect(t.table.className).toBe('table table-hover w-full table-fixed');
    expect(t.el.querySelectorAll('[data-label], ui-data-table [role=table], ui-data-table [role=row], ui-data-table [role=cell], ui-data-table [role=columnheader]')).toHaveLength(0);
    expect(t.rows[0].cells[1].className).toBe('px-4 py-4 text-sm text-gray-700 truncate max-w-0 text-left');
    expect(t.rows[0].cells[6].className).toBe('px-4 py-4 text-sm text-gray-700 truncate max-w-0 text-right');
    expect(getComputedStyle(t.table).display).toBe('table');
    expect(getComputedStyle(t.table.querySelector('thead')!).display).not.toBe('none');
    // Explicitly false is the same markup as leaving the input out.
    t.host.cards = false;
    t.fixture.detectChanges();
    expect(markup(t.el.querySelector('ui-data-table')!)).toBe(before);
    if (width < 640) expect(t.wrap.scrollWidth).toBeGreaterThan(t.wrap.clientWidth); // the old sideways table, unchanged
  });

  it('on: a card per row below 640px, each value named by its header, buttons on screen and tappable', async () => {
    const t = await mount(375, 812, 327, { cards: true });
    expect(t.table.classList.contains('phone-cards')).toBe(true);
    expect(getComputedStyle(t.table.querySelector('thead')!).display).toBe('none');
    expect(getComputedStyle(t.rows[0]).display).toBe('flex');
    expect(t.wrap.scrollWidth).toBeLessThanOrEqual(t.wrap.clientWidth + 1);
    // Header names beside values; none on the title; a column may rename itself (Branch -> Unit).
    const cells = [...t.rows[0].cells];
    expect(cells.map((c) => c.getAttribute('data-label'))).toEqual([null, null, 'Client', 'Unit', 'Due Date', 'Status', 'Actions']);
    expect(getComputedStyle(cells[2], '::before').content).toBe('"Client"');
    expect(cells[1].classList.contains('phone-cards__title')).toBe(true);
    expect(cells[5].classList.contains('phone-cards__status')).toBe(true);
    expect(cells[6].classList.contains('phone-cards__actions')).toBe(true);
    // The title comes first, then the status; long values wrap inside the card.
    expect(cells[1].getBoundingClientRect().top).toBeLessThan(cells[5].getBoundingClientRect().top);
    expect(cells[5].getBoundingClientRect().top).toBeLessThan(cells[2].getBoundingClientRect().top);
    for (const c of cells) expect(c.scrollWidth).toBeLessThanOrEqual(c.clientWidth + 1);
    // Table roles stay on boxes that are no longer table boxes.
    expect(t.table.getAttribute('role')).toBe('table');
    expect(t.rows.every((r) => r.getAttribute('role') === 'row' && [...r.cells].every((c) => c.getAttribute('role') === 'cell'))).toBe(true);
    expect([...t.table.querySelectorAll('thead th')].every((th) => th.getAttribute('role') === 'columnheader')).toBe(true);
    // Every row button is on screen, at least 44px tall and reachable by a tap; pressing works.
    for (const row of t.rows) {
      for (const button of row.querySelectorAll<HTMLElement>('td.phone-cards__actions button')) {
        expect(tappable(button, t.wrap), `${button.textContent} on row ${row.rowIndex}`).toBe(true);
        expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44 - 0.5);
        button.click();
      }
    }
    expect(t.host.pressed).toEqual(['approve 1', 'reject 1', 'approve 2', 'reject 2', 'approve 3', 'reject 3']);
    // A tap on the card opens the row, as a row click does on the table.
    t.host.clicked = [];
    t.rows[1].cells[2].click();
    expect(t.host.clicked).toEqual([2]);
    // Keyboard: the card is still focusable and Enter opens it; the tick box still ticks.
    t.rows[2].focus();
    expect(document.activeElement).toBe(t.rows[2]);
    t.rows[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(t.host.clicked).toEqual([2, 3]);
    t.rows[0].querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    expect(t.host.ticked).toEqual([1]);
    // Paging still works under the cards.
    t.el.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.click();
    expect(t.host.pages).toEqual([2]);
  });

  it('on (phone only): keeps the table on a desktop, with sorting', async () => {
    const t = await mount(1366, 900, 1028, { cards: true });
    expect(getComputedStyle(t.table).display).toBe('table');
    expect(getComputedStyle(t.rows[0]).display).toBe('table-row');
    expect(getComputedStyle(t.rows[0].cells[2], '::before').content).toBe('none');
    t.table.querySelectorAll<HTMLElement>('thead th')[2].click();
    expect(t.host.sorted).toEqual(['client']);
  });

  it.each([[1024, 768, 686, true], [1024, 768, 858, true], [1366, 900, 1028, false], [1536, 900, 1182, false]])(
    'by the list width (1000): at %ipx with a %ipx list, cards = %s',
    async (width, height, box, cards) => {
      const t = await mount(width, height, box, { cards: 1000 });
      expect(t.wrap.classList.contains('phone-cards-fit-1000')).toBe(true);
      expect(getComputedStyle(t.table).display).toBe(cards ? 'block' : 'table');
      expect(getComputedStyle(t.table.querySelector('thead')!).display === 'none').toBe(cards);
      if (cards) {
        expect(t.wrap.scrollWidth).toBeLessThanOrEqual(t.wrap.clientWidth + 1);
        for (const button of t.rows[0].querySelectorAll<HTMLElement>('button')) expect(tappable(button, t.wrap)).toBe(true);
      }
    },
  );

  it.each([[true, 'Loading data...'], [false, 'No tasks found.']])('on: the loading and empty states still read as one full-width message (loading=%s)', async (loading, text) => {
    const t = await mount(375, 812, 327, { cards: true, loading, rows: [] });
    expect(t.rows).toHaveLength(1);
    const cell = t.rows[0].cells[0];
    expect(cell.textContent).toContain(text);
    expect(cell.getAttribute('role')).toBe('cell');
    expect(cell.getAttribute('data-label')).toBeNull();
    expect(cell.getBoundingClientRect().width).toBeGreaterThan(250);
  });
});
