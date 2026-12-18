import '@angular/compiler';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { page } from 'vitest/browser';

/**
 * The shared, opt-in phone cards (styles/phone-cards.scss): a wide table with
 * class "phone-cards" becomes one card per row below 640px; a table without
 * the class, and the same table on a tablet or desktop, keep their layout.
 */
@Component({
  standalone: true,
  template: `
    <div style="display:block;width:327px">
      <div class="table-wrap" id="opted">
        <table class="min-w-full text-sm phone-cards">
          <thead><tr><th>Code</th><th>Client</th><th>Period</th><th>Auditor</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            @for (n of [1, 2]; track n) {
              <tr>
                <td class="phone-cards__title">AUD-2086-00{{ n }}</td>
                <td data-label="Client">Alpha Test Manufacturing, Alpha Warehouse Two</td>
                <td data-label="Period">2086-03 monthly</td>
                <td data-label="Auditor">Test Auditor One</td>
                <td class="phone-cards__status" data-label="Status"><span class="badge">Planned</span></td>
                <td class="phone-cards__actions" data-label="Actions" style="white-space:nowrap">
                  <div class="flex gap-1">
                    <button type="button" class="compact-action" aria-label="Approve" data-action-label="Approve" data-action-icon="check-circle">✓</button>
                    <button type="button">Request cancellation</button>
                  </div>
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <div class="table-wrap" id="plain">
        <table class="min-w-full text-sm">
          <thead><tr><th>Code</th><th>Client</th><th>Period</th><th>Auditor</th><th>Status</th></tr></thead>
          <tbody><tr><td>AUD-1</td><td>Alpha Test Manufacturing</td><td>2086-03</td><td>Test Auditor One</td><td>Planned</td></tr></tbody>
        </table>
      </div>
    </div>`,
})
class Lists {}

async function render(width: number, height: number) {
  await page.viewport(width, height);
  TestBed.configureTestingModule({ imports: [Lists] });
  const fixture = TestBed.createComponent(Lists);
  fixture.detectChanges();
  await fixture.whenStable();
  const el: HTMLElement = fixture.nativeElement;
  const box = (id: string) => el.querySelector<HTMLElement>(`#${id}`)!;
  return { el, opted: box('opted'), plain: box('plain') };
}

describe('Phone cards for wide lists (opt-in)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('turns each row of an opted-in table into a card on a phone, every button on screen', async () => {
    const { opted } = await render(375, 812);
    const table = opted.querySelector('table')!;
    expect(getComputedStyle(table.querySelector('thead')!).display).toBe('none');
    expect(opted.scrollWidth).toBeLessThanOrEqual(opted.clientWidth + 1);
    const row = table.querySelector('tbody tr')!;
    // The code comes first, then the status badge; each value keeps its column name.
    expect(row.querySelector('td')!.getBoundingClientRect().top).toBeLessThan(
      row.querySelector('.phone-cards__status')!.getBoundingClientRect().top);
    expect(getComputedStyle(row.querySelector('td[data-label="Client"]')!, '::before').content).toBe('"Client"');
    const right = opted.getBoundingClientRect().right;
    for (const button of [...row.querySelectorAll('button')]) {
      button.scrollIntoView({ block: 'center' });
      const r = button.getBoundingClientRect();
      expect(r.right).toBeLessThanOrEqual(right + 1);
      expect(r.height).toBeGreaterThanOrEqual(32);
      expect(r.width).toBeGreaterThanOrEqual(32);
      expect(button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))).toBe(true);
    }
    // A tooltip-only button says what it does: there is no hover on a phone.
    expect(getComputedStyle(row.querySelector('.compact-action')!, '::after').content).toBe('"Approve"');
  });

  it('leaves a table without the class alone on a phone', async () => {
    const { plain } = await render(375, 812);
    expect(getComputedStyle(plain.querySelector('thead')!).display).toBe('table-header-group');
    expect(getComputedStyle(plain.querySelector('tbody tr')!).display).toBe('table-row');
  });

  it.each([[768, 1024], [1366, 900]])('keeps the table at %ipx', async (width, height) => {
    const { opted } = await render(width, height);
    const table = opted.querySelector('table')!;
    expect(getComputedStyle(table).display).toBe('table');
    expect(getComputedStyle(table.querySelector('thead')!).display).toBe('table-header-group');
    expect(getComputedStyle(table.querySelector('tbody tr')!).display).toBe('table-row');
    expect(getComputedStyle(table.querySelector('td[data-label="Client"]')!, '::before').content).toBe('none');
  });
});
