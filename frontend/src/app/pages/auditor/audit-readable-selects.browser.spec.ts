import '@angular/compiler';
import { Component, Input, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { page } from 'vitest/browser';
import { AuditSchedulesComponent } from '../../shared/audit-schedules/audit-schedules.component';
import { CcoOversightComponent } from '../cco/cco-oversight.component';
import { AuditorRepeatNcAnalyticsComponent } from './analytics/auditor-repeat-nc-analytics.component';

/** Whether a select shows its whole chosen option. */
function readable(select: HTMLSelectElement) {
  const style = getComputedStyle(select);
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = style.font;
  const needed = ctx.measureText(select.selectedOptions[0].text).width;
  const room = select.clientWidth - parseFloat(style.paddingLeft) - Math.max(parseFloat(style.paddingRight), 20);
  return { text: select.selectedOptions[0].text, fits: needed <= room + 1 };
}

/** Portal page frame (workspace styles apply under .workspace-ui main) at a given content width. */
@Component({
  standalone: true,
  selector: 'app-test-frame',
  template: `<div class="workspace-ui"><main [style.width.px]="width"><ng-content /></main></div>`,
})
class Frame {
  @Input() width = 351;
}

async function mount<T>(type: Type<T>, width: number, state: Record<string, unknown> = {}) {
  vi.spyOn(type.prototype as any, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [type],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(type);
  Object.assign(fixture.componentInstance as any, state);
  const el: HTMLElement = fixture.nativeElement;
  // Put the screen inside the portal frame so shared workspace styles apply.
  const frame = TestBed.createComponent(Frame);
  frame.componentInstance.width = width;
  frame.detectChanges();
  frame.nativeElement.querySelector('main').appendChild(el);
  el.style.display = 'block';
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return el;
}

describe('Dropdowns show the chosen value', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it.each([
    [768, 720],
    [1024, 700],
    [1366, 1040],
  ])('calendar "Open as" at %ipx', async (viewport, width) => {
    await page.viewport(viewport, 900);
    const el = await mount(AuditSchedulesComponent, width, { loading: false, mode: 'OFFLINE' });
    const select = [...el.querySelectorAll<HTMLSelectElement>('select')].find((s) => s.textContent!.includes('Online — uploaded'))!;
    expect(readable(select)).toEqual({ text: 'Offline — site evidence and remarks', fits: true });
  });

  it('CCO oversight "Window" on a phone', async () => {
    await page.viewport(375, 812);
    const el = await mount(CcoOversightComponent, 351, { loading: false, trendMonths: 12 });
    expect(readable(el.querySelector<HTMLSelectElement>('#trendMonths')!)).toEqual({ text: 'Last 12 months', fits: true });
  });

  it('Repeat findings client beside Refresh on a phone', async () => {
    await page.viewport(375, 812);
    const el = await mount(AuditorRepeatNcAnalyticsComponent, 351);
    const select = el.querySelector<HTMLSelectElement>('.field-action-group select')!;
    expect(readable(select)).toEqual({ text: '— Select a client —', fits: true });
    // Refresh moves under the field rather than off the screen.
    const refresh = el.querySelector('.field-action-group button')!.getBoundingClientRect();
    expect(refresh.right).toBeLessThanOrEqual(el.getBoundingClientRect().right + 1);
  });
});
