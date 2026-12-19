import '@angular/compiler';
import { CUSTOM_ELEMENTS_SCHEMA, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { Subject } from 'rxjs';
import { page, userEvent } from 'vitest/browser';
import { AuthService } from '../../../core/auth.service';
import { AskStatcoComponent } from '../../../shared/components/ask-statco/ask-statco.component';
import { CrmComplianceTasksComponent } from './crm-compliance-tasks.component';

// Real-length values, as the API sends them (Linux CI fonts are wider than Windows ones).
const task = (n: number) => ({
  id: 840 + n,
  compliance: { complianceName: 'Monthly muster roll cum wage register and payment of wages return for contract labour' },
  clientName: 'Sri Venkateswara Precision Engineering and Allied Industries Private Limited',
  branch: { branchName: 'Hyderabad Industrial Development Area Phase Two Warehouse and Dispatch Unit' },
  remarks: 'Wage register for March is not signed on page two and the contract labour columns are blank; resubmit the signed copy',
  dueDate: `2092-0${n}-27`,
  status: n === 2 ? 'PENDING' : 'SUBMITTED',
}) as any;
const TASKS = [task(1), task(2), task(3), task(4)];

@Component({ standalone: true, template: '' })
class BlankPage {}

/** The page as it sits in the CRM portal (main#main-content > .workspace-ui > main), Ask StatCo fixed at the bottom right. */
@Component({
  standalone: true,
  imports: [CrmComplianceTasksComponent, AskStatcoComponent],
  template: '<main id="main-content"><div class="workspace-ui"><main><app-crm-compliance-tasks /></main></div></main><app-ask-statco />',
})
class Portal {}

/** The page inside the CRM portal shell, as live: the shell's list styles and phone button sizes apply. */
@Component({
  standalone: true,
  imports: [CrmComplianceTasksComponent],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: '<app-crm-layout class="workspace-ui" style="display:block"><app-crm-compliance-tasks /></app-crm-layout>',
})
class Shell {}

function fill(component: CrmComplianceTasksComponent) {
  Object.assign(component, { loading: false, tasks: TASKS, total: TASKS.length });
}

/** The tasks page with its list `listWidth` px wide, as measured live as crm1. */
async function tasks(width: number, height: number, listWidth: number) {
  await page.viewport(width, height);
  vi.spyOn(CrmComplianceTasksComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [Shell],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(Shell);
  const tasksPage = fixture.debugElement.query((d) => d.name === 'app-crm-compliance-tasks');
  const component: CrmComplianceTasksComponent = tasksPage.componentInstance;
  fill(component);
  const el: HTMLElement = tasksPage.nativeElement;
  el.style.display = 'block';
  el.style.width = `${listWidth + 48}px`;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const table = el.querySelector<HTMLTableElement>('ui-data-table table')!;
  const wrap = table.closest<HTMLElement>('[role=region]')!;
  for (let i = 0; i < 4 && Math.abs(wrap.clientWidth - listWidth) > 1; i++) {
    el.style.width = `${parseFloat(el.style.width) + listWidth - wrap.clientWidth}px`;
    await new Promise((r) => requestAnimationFrame(r));
  }
  expect(Math.abs(wrap.clientWidth - listWidth)).toBeLessThanOrEqual(2);
  const rows = [...table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')];
  return { fixture, component, el, table, wrap, rows };
}

/** On screen, inside the list, on one line, clear of its neighbour, and what a tap at its centre reaches. */
function usable(button: HTMLElement, wrap: HTMLElement): string {
  button.scrollIntoView({ block: 'center' });
  const r = button.getBoundingClientRect();
  const box = wrap.getBoundingClientRect();
  const name = button.textContent!.trim();
  if (r.left < box.left - 1 || r.right > box.left + wrap.clientWidth + 1) return `${name} outside the list`;
  const cell = button.closest('td')!.getBoundingClientRect();
  if (r.left < cell.left - 1 || r.right > cell.right + 1) return `${name} spills out of its cell`;
  const label = document.createRange();
  label.selectNodeContents(button.querySelector('span')!);
  if (new Set([...label.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round(x.top))).size > 1) return `${name} wraps`;
  for (const other of button.closest('td')!.querySelectorAll('button')) {
    const o = other.getBoundingClientRect();
    if (other !== button && o.left < r.right - 1 && o.right > r.left + 1 && o.top < r.bottom - 1 && o.bottom > r.top + 1) return `${name} overlaps`;
  }
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return hit && button.contains(hit) ? 'ok' : `${name} covered by ${hit?.tagName}.${hit?.className}`;
}

const buttons = (rows: HTMLTableRowElement[]) => rows.flatMap((row) => [...row.querySelectorAll<HTMLElement>('td button')]);

describe('CRM compliance tasks on phones, tablets and desktops', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  // List widths measured live as crm1: 375, 414, 640, 768 and 1024 with the sidebar open, 1024 with it closed.
  it.each([[375, 812, 317], [414, 896, 356], [640, 900, 558], [768, 1024, 686], [1024, 768, 686], [1024, 768, 858]])(
    'shows a card per task at %ipx (%ipx high, list %ipx) with no sideways scroll and every row action tappable',
    async (width, height, list) => {
      const t = await tasks(width, height, list);
      expect(getComputedStyle(t.table.querySelector('thead')!).display).toBe('none');
      expect(t.wrap.scrollWidth).toBeLessThanOrEqual(t.wrap.clientWidth + 1);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(document.documentElement.clientWidth + 1);
      // Approve and Reject on each task waiting for review (three of four), each 44px tall.
      const all = buttons(t.rows);
      expect(all.map((b) => b.textContent!.trim())).toEqual(['Approve', 'Reject', 'Approve', 'Reject', 'Approve', 'Reject']);
      for (const b of all) {
        expect(usable(b, t.wrap)).toBe('ok');
        expect(b.getBoundingClientRect().height).toBeGreaterThanOrEqual(44 - 0.5);
      }
      // The task name leads; every value keeps its column name; nothing is cut off.
      const first = t.rows[0];
      expect(first.cells[1].textContent).toContain('Monthly muster roll');
      expect(first.cells[1].getBoundingClientRect().top).toBeLessThan(first.cells[2].getBoundingClientRect().top);
      expect([2, 3, 4, 5].map((i) => getComputedStyle(first.cells[i], '::before').content)).toEqual(['"Client"', '"Branch"', '"Due Date"', '"Status"']);
      for (const cell of first.cells) expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth + 1);
      // A task with nothing to review shows no empty button strip.
      expect(getComputedStyle(t.rows[1].cells[6]).display).toBe('none');
    },
  );

  // 1366 and 1536 with the sidebar open (1366 with it closed is 1182 too).
  it.each([[1366, 900, 1028], [1536, 900, 1182]])(
    'keeps the table at %ipx (%ipx high, list %ipx) with Approve and Reject whole, side by side and tappable',
    async (width, height, list) => {
      const t = await tasks(width, height, list);
      expect(getComputedStyle(t.table).display).toBe('table');
      expect(getComputedStyle(t.table.querySelector('thead')!).display).not.toBe('none');
      expect(getComputedStyle(t.rows[0].cells[2], '::before').content).toBe('none');
      expect(t.wrap.scrollWidth).toBeLessThanOrEqual(t.wrap.clientWidth + 1);
      for (const b of buttons(t.rows)) expect(usable(b, t.wrap)).toBe('ok');
      // The phone-only "Select" words stay hidden in the table.
      expect(getComputedStyle(t.rows[0].querySelector('.phone-cards__only')!).display).toBe('none');
    },
  );

  // Linux CI fonts run about 10% wider than Windows ones: with wider letters the buttons still sit on one line, side by side.
  it.each([[1366, 900, 1028], [1536, 900, 1182]])('keeps Approve and Reject on one line with a wider font at %ipx (%ipx high, list %ipx)', async (width, height, list) => {
    const t = await tasks(width, height, list);
    const wide = document.createElement('style');
    wide.textContent = 'ui-data-table td button { letter-spacing: 0.1em !important; }';
    document.head.append(wide);
    try {
      for (const b of buttons(t.rows)) expect(usable(b, t.wrap)).toBe('ok');
    } finally {
      wide.remove();
    }
  });

  it.each([[375, 812, 317, true], [1366, 900, 1028, false]])('tick boxes at %ipx (%ipx high, list %ipx): read once, easy to hit; cards = %s', async (width, height, list, cards) => {
    const t = await tasks(width, height, list);
    const label = t.rows[0].querySelector('input[type=checkbox]')!.closest('label')!;
    // The visible word is for sighted users; the box's own name is read once.
    expect(label.querySelector('.phone-cards__only')!.getAttribute('aria-hidden')).toBe('true');
    // 44px tall on a phone, 32px in the table (the row stays its height).
    expect(label.getBoundingClientRect().height).toBeGreaterThanOrEqual(cards ? 44 : 32);
    // A task with nothing to review has no tick box: no empty space on its card, the column kept in the table.
    const empty = t.rows[1].cells[0];
    expect(getComputedStyle(empty).display).toBe(cards ? 'none' : 'table-cell');
  });

  it('does not stripe a card when it is tapped or hovered', async () => {
    const t = await tasks(375, 812, 317);
    t.rows[0].scrollIntoView({ block: 'center' });
    await userEvent.hover(t.rows[0].cells[3]);
    for (const cell of [...t.rows[0].cells].filter((c) => getComputedStyle(c).display !== 'none')) {
      expect(getComputedStyle(cell).backgroundColor).toBe('rgba(0, 0, 0, 0)');
      expect(getComputedStyle(cell).boxShadow).toMatch(/^(none|rgba\(0, 0, 0, 0\) .*)$/);
    }
    await userEvent.unhover(t.rows[0].cells[3]);
  });

  it('ticks tasks from the cards for bulk review, and the row buttons open their dialogs', async () => {
    const t = await tasks(375, 812, 317);
    const approve = vi.spyOn(t.component, 'approve').mockResolvedValue();
    const reject = vi.spyOn(t.component, 'reject').mockResolvedValue();
    for (const i of [0, 2]) {
      const box = t.rows[i].querySelector<HTMLInputElement>('input[type=checkbox]')!;
      const label = box.closest('label')!;
      expect(box.getAttribute('aria-label')).toBe('Select Monthly muster roll cum wage register and payment of wages return for contract labour');
      expect(label.textContent!.trim()).toBe('Select');
      label.scrollIntoView({ block: 'center' });
      const r = label.getBoundingClientRect();
      expect(r.height).toBeGreaterThanOrEqual(24 - 0.5);
      expect(label.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
      label.click();
    }
    expect([...t.component.selectedIds]).toEqual([841, 843]);
    t.fixture.detectChanges();
    const bulk = [...t.el.querySelectorAll<HTMLElement>('[tableActions] button')];
    expect(bulk.map((b) => b.getAttribute('aria-label'))).toEqual(['Bulk Approve', 'Bulk Reject']);
    for (const b of bulk) {
      b.scrollIntoView({ block: 'center' });
      const r = b.getBoundingClientRect();
      expect(r.right).toBeLessThanOrEqual(t.wrap.getBoundingClientRect().right + 1);
      expect(b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
    }
    buttons(t.rows)[2].click();
    buttons(t.rows)[3].click();
    expect(approve).toHaveBeenCalledWith(TASKS[2]);
    expect(reject).toHaveBeenCalledWith(TASKS[2]);
  });

  // The bulk buttons are icon-only (a hover tooltip names them); a phone has no hover, so they show their names.
  it.each([[375, 812, 317, true], [414, 896, 356, true], [1366, 900, 1028, false]])(
    'bulk buttons at %ipx (%ipx high, list %ipx): names shown = %s, inside the list and tappable',
    async (width, height, list, named) => {
      const t = await tasks(width, height, list);
      for (const i of [0, 2]) t.rows[i].querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
      t.fixture.detectChanges();
      const bulk = [...t.el.querySelectorAll<HTMLElement>('[tableActions] button')];
      expect(bulk.map((b) => b.getAttribute('aria-label'))).toEqual(['Bulk Approve', 'Bulk Reject']);
      const box = t.wrap.getBoundingClientRect();
      for (const b of bulk) {
        const name = b.querySelector<HTMLElement>('.action-label-hidden')!;
        b.scrollIntoView({ block: 'center' });
        const r = b.getBoundingClientRect();
        if (named) {
          expect(getComputedStyle(name).display).not.toBe('none');
          expect(name.getBoundingClientRect().width).toBeGreaterThan(40);
          expect(name.textContent!.trim()).toBe(b.getAttribute('aria-label'));
          expect(name.getBoundingClientRect().left).toBeGreaterThanOrEqual(r.left);
          expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(r.right);
          expect(r.height).toBeGreaterThanOrEqual(40 - 0.5);
        } else {
          // Unchanged on a desktop: the square icon button, its name in the tooltip only.
          expect(getComputedStyle(name).display).toBe('none');
          expect(Math.round(r.width)).toBe(40);
        }
        expect(r.left).toBeGreaterThanOrEqual(box.left - 1);
        expect(r.right).toBeLessThanOrEqual(box.right + 1);
        expect(b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
      }
      // The two do not overlap.
      const [x, y] = bulk.map((b) => b.getBoundingClientRect());
      expect(x.right <= y.left || x.bottom <= y.top).toBe(true);
    },
  );

  it("leaves the last card's buttons and the pager clear of Ask StatCo at the bottom of the page", async () => {
    await page.viewport(375, 812);
    vi.spyOn(CrmComplianceTasksComponent.prototype, 'ngOnInit').mockImplementation(() => {});
    TestBed.configureTestingModule({
      imports: [Portal],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: '**', component: BlankPage }]),
        { provide: AuthService, useValue: { isLoggedIn: () => true, sessionReset$: new Subject<void>() } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/crm/compliance/tasks');
    const fixture = TestBed.createComponent(Portal);
    fill(fixture.debugElement.query((d) => d.name === 'app-crm-compliance-tasks').componentInstance);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const wrap = root.querySelector<HTMLElement>('ui-data-table [role=region]')!;
    const rows = [...root.querySelectorAll<HTMLTableRowElement>('ui-data-table tbody > tr')];
    const last = buttons([rows[rows.length - 1]]);
    expect(last).toHaveLength(2);
    // Scroll to the very end of the page and of the list, as a user does to reach the last card.
    wrap.scrollTop = wrap.scrollHeight;
    for (let node: HTMLElement | null = root; node; node = node.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) node.scrollTop = node.scrollHeight;
    }
    document.scrollingElement!.scrollTop = document.scrollingElement!.scrollHeight;
    await new Promise((r) => requestAnimationFrame(r));
    const pager = [...root.querySelectorAll<HTMLElement>('.table-pagination button, .table-pagination input')];
    for (const control of [...last, ...pager]) {
      const r = control.getBoundingClientRect();
      expect(r.bottom).toBeLessThanOrEqual(window.innerHeight);
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      expect(control.contains(hit), `${control.textContent || control.getAttribute('aria-label')} covered by ${hit?.className}`).toBe(true);
    }
  });
});
