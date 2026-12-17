import '@angular/compiler';
import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { page } from 'vitest/browser';
import { AuditeeAuditDocumentsComponent } from '../../shared/statutory-audit-entry/auditee-audit-documents.component';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';

/** Renders the screen in the width a page gets beside the sidebar, with start-up loading off. */
async function screen<T>(type: Type<T>, width: number, state: Record<string, unknown>) {
  vi.spyOn(type.prototype as any, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [type],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(type);
  Object.assign(fixture.componentInstance as any, state);
  const el: HTMLElement = fixture.nativeElement;
  el.style.width = `${width}px`;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return el;
}

/** Whether a select shows its whole chosen option. */
function readable(select: HTMLSelectElement) {
  const style = getComputedStyle(select);
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = style.font;
  const text = select.selectedOptions[0].text;
  const needed = ctx.measureText(text).width;
  const room = select.clientWidth - parseFloat(style.paddingLeft) - Math.max(parseFloat(style.paddingRight), 20);
  return { text, fits: needed <= room + 1 };
}

const audit = { id: 'a1', auditCode: 'AUD-2079-012', periodCode: '2079-01', branchName: 'Alpha Head Office', mode: 'ONLINE' };

describe('Audit pickers on a tablet held sideways (about 736px beside the sidebar)', () => {
  beforeEach(async () => page.viewport(1024, 768));
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('shows the whole client, schedule, audit type and audit with its period on the auditor checklist', async () => {
    const el = await screen(AuditorStatutoryEntryComponent, 736, {
      loading: false,
      assignments: [
        {
          ...audit,
          clientId: 'c1',
          clientName: 'Alpha Test Manufacturing',
          branchId: 'b1',
          auditType: 'SHOPS_ESTABLISHMENT',
        },
      ],
      types: [{ value: 'SHOPS_ESTABLISHMENT', label: 'Shops & Establishments' }],
      clientId: 'c1',
      scheduleId: 'UNASSIGNED',
      branchId: 'b1',
      unitType: 'SHOPS_ESTABLISHMENT',
      auditId: 'a1',
    });
    const selects = [...el.querySelectorAll<HTMLSelectElement>('section[aria-label="Audit selection"] select')];
    expect(selects.length).toBe(5);
    const shown = selects.map(readable);
    expect(shown[4].text).toBe('AUD-2079-012 · 2079-01');
    expect(shown.filter((s) => !s.fits)).toEqual([]);
  });

  it('keeps four pickers in a row on a desktop', async () => {
    await page.viewport(1366, 900);
    const el = await screen(AuditorStatutoryEntryComponent, 1078, { loading: false });
    const grid = getComputedStyle(el.querySelector('section[aria-label="Audit selection"]')!).gridTemplateColumns;
    expect(grid.split(' ').length).toBe(4);
  });

  it.each([
    [1024, 736],
    [768, 720],
  ])('shows the whole chosen audit on the branch / contractor / client audit documents page at %ipx', async (viewport, width) => {
    await page.viewport(viewport, 1024);
    const el = await screen(AuditeeAuditDocumentsComponent, width, { loading: false, audits: [audit], auditId: 'a1' });
    const select = el.querySelector<HTMLSelectElement>('.filters select')!;
    expect(readable(select)).toEqual({ text: 'AUD-2079-012 · Alpha Head Office · 2079-01 · Online audit', fits: true });
    // The Refresh button keeps its words inside it.
    const refresh = el.querySelector<HTMLButtonElement>('.filters > button')!;
    expect(refresh.textContent!.trim()).toBe('Refresh review feedback');
    expect(refresh.scrollWidth).toBeLessThanOrEqual(refresh.clientWidth + 1);
    expect(refresh.scrollHeight).toBeLessThanOrEqual(refresh.clientHeight + 1);
  });
});
