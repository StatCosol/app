import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { page } from 'vitest/browser';
import { CrmAuditManagementPageComponent } from './crm-audit-management-page.component';

const audit = (n: number) => ({
  id: `audit-${n}`,
  auditCode: `AUD-2086-00${n}`,
  clientId: 'client-1',
  client: { clientName: 'Alpha Test Manufacturing' },
  branch: { branchName: 'Alpha Warehouse Two' },
  periodCode: '2086-03',
  frequency: 'MONTHLY',
  periodYear: 2086,
  auditType: 'SHOPS_ESTABLISHMENT',
  auditor: { name: 'Test Auditor One' },
  dueDate: '2086-03-25',
  status: 'PLANNED',
}) as any;

/** The audit queue in the width the page gives it. */
async function queue(width: number, height: number, box: number, selected = false) {
  await page.viewport(width, height);
  vi.spyOn(CrmAuditManagementPageComponent.prototype, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [CrmAuditManagementPageComponent],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(CrmAuditManagementPageComponent);
  const rows = [audit(1), audit(2), audit(3)];
  Object.assign(fixture.componentInstance, { loading: false, audits: rows, filteredAudits: rows, selectedAudit: selected ? rows[1] : null });
  const el: HTMLElement = fixture.nativeElement;
  el.style.display = 'block';
  el.style.width = `${box}px`;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const table = [...el.querySelectorAll('table')].find((t) => t.textContent!.includes('Readiness'))!;
  const wrap = table.closest<HTMLElement>('.table-wrap')!;
  return { table, wrap, rows: [...table.querySelectorAll<HTMLElement>(':scope > tbody > tr')] };
}

describe('CRM audit queue on a phone', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('shows each audit as a card: no sideways scroll, every button on screen and tappable', async () => {
    const q = await queue(375, 812, 351);
    expect(getComputedStyle(q.table.querySelector('thead')!).display).toBe('none');
    // Roles stay when the cells stop being table cells (Safari and VoiceOver drop them otherwise).
    expect(q.table.getAttribute('role')).toBe('table');
    expect([...q.table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')].every((row) => row.getAttribute('role') === 'row' && [...row.cells].every((c) => c.getAttribute('role') === 'cell'))).toBe(true);
    expect([...q.table.querySelectorAll(':scope > thead th')].every((th) => th.getAttribute('role') === 'columnheader')).toBe(true);
    expect(q.wrap.scrollWidth).toBeLessThanOrEqual(q.wrap.clientWidth + 1);
    const right = q.wrap.getBoundingClientRect().right;
    for (const row of q.rows) {
      const buttons = [...row.querySelectorAll('button')];
      expect(buttons.map((b) => b.textContent!.trim())).toEqual(['Request cancellation', 'Request deletion', 'Reassign']);
      for (const button of buttons) {
        button.scrollIntoView({ block: 'center' });
        const r = button.getBoundingClientRect();
        expect(r.right).toBeLessThanOrEqual(right + 1);
        expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(32);
        expect(button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
      }
    }
    // The audit code leads the card, the status badge follows it, each value is named.
    const first = q.rows[0];
    expect(first.querySelector('td')!.textContent!.trim()).toBe('AUD-2086-001');
    expect(first.querySelector('.phone-cards__status')!.getBoundingClientRect().top)
      .toBeLessThan(first.querySelector('td[data-label="Client"]')!.getBoundingClientRect().top);
    expect(getComputedStyle(first.querySelector('td[data-label="Due"]')!, '::before').content).toBe('"Due"');
  });

  it('keeps the selected audit highlighted on its card', async () => {
    const q = await queue(375, 812, 351, true);
    const [plain, picked] = q.rows;
    expect(picked.classList.contains('row-selected')).toBe(true);
    expect(getComputedStyle(plain).backgroundColor).toBe('rgb(255, 255, 255)');
    expect(getComputedStyle(picked).backgroundColor).toBe('rgb(239, 246, 255)');
  });

  it.each([[768, 1024, 686], [1366, 900, 678]])('keeps the table at %ipx', async (width, height, box) => {
    const q = await queue(width, height, box);
    expect(getComputedStyle(q.table).display).toBe('table');
    expect(getComputedStyle(q.table.querySelector('thead')!).display).toBe('table-header-group');
    expect(getComputedStyle(q.rows[0]).display).toBe('table-row');
    expect(getComputedStyle((q.rows[0] as HTMLTableRowElement).cells[5], '::before').content).toBe('none');
  });
});
