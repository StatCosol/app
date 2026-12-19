import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { ContractorDailyPunchesComponent, contractorTodayIst } from './contractor-daily-punches.component';

const response = (date = '2026-12-02') => ({ date, offset: 0, total: 2, hasMore: false,
  branches: [{ id: 'test-a', name: 'Test branch A' }, { id: 'test-b', name: 'Test branch B' }],
  data: [{ id: 'test-worker', name: 'Synthetic worker with a deliberately long name', employeeCode: 'TEST-1', branchName: 'Test branch A',
    punches: [{ time: '09:00:00', direction: 'IN', decision: 'AUTO', source: 'DEVICE' }, { time: '17:00:00', direction: 'OUT', decision: 'REVIEW', source: 'FACE' }], flags: ['Missing OUT'] },
    { id: 'test-none', name: 'Synthetic no punches', employeeCode: 'TEST-2', branchName: 'Test branch B', punches: [], flags: ['No accepted punches'] }] });
async function setup() {
  await TestBed.configureTestingModule({ imports: [ContractorDailyPunchesComponent], providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting()] }).compileComponents();
  const fixture = TestBed.createComponent(ContractorDailyPunchesComponent);
  fixture.componentInstance.date = '2026-12-02'; fixture.detectChanges();
  const http = TestBed.inject(HttpTestingController);
  return { fixture, c: fixture.componentInstance, http, request: () => http.expectOne(r => r.url === '/api/v1/contractor/daily-punches') };
}
afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });
for (const width of [390, 768, 1440]) it('renders read-only punches and missing warnings at ' + width, async () => {
  await page.viewport(width, 900);
  const { fixture, request } = await setup(); const req = request();
  expect(req.request.method).toBe('GET'); expect(req.request.params.keys().sort()).toEqual(['date', 'offset']); req.flush(response());
  fixture.detectChanges(); await fixture.whenStable();
  const el: HTMLElement = fixture.nativeElement;
  expect(el.textContent).toContain('09:00:00 · IN'); expect(el.textContent).toContain('17:00:00 · OUT');
  expect(el.textContent).toContain('Missing OUT'); expect(el.textContent).toContain('Pending review');
  expect(el.textContent).toContain('No punches recorded'); expect(el.textContent).toContain('No punches does not mean absent');
  expect(Array.from(el.querySelectorAll('button')).map(b => b.textContent?.trim())).toEqual(['Refresh', 'Previous', 'Next']);
  expect(el.scrollWidth).toBeLessThanOrEqual(width); fixture.destroy();
});
it('cancels superseded scope requests and clears prior workers on errors, then retries', async () => {
  const { fixture, c, request } = await setup(); request().flush(response()); fixture.detectChanges();
  c.branchId = 'test-a'; c.load(); const old = request(); expect(old.request.params.get('branchId')).toBe('test-a'); expect(c.rows).toEqual([]);
  c.branchId = 'test-b'; c.date = '2026-12-03'; c.load(); expect(old.cancelled).toBe(true);
  const next = request(); expect(next.request.params.get('date')).toBe('2026-12-03'); expect(next.request.params.get('branchId')).toBe('test-b');
  next.flush({}, { status: 503, statusText: 'Unavailable' }); fixture.detectChanges();
  expect(c.rows).toEqual([]); expect(fixture.nativeElement.textContent).toContain('could not be loaded');
  const retry = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(b => b.textContent?.trim() === 'Retry')!; retry.click();
  request().flush({ ...response('2026-12-03'), data: [], total: 0 }); fixture.detectChanges();
  expect(c.error).toBe(''); expect(c.loadedDate).toBe('2026-12-03'); expect(fixture.nativeElement.textContent).toContain('No workers available'); fixture.destroy();
});
it('uses bounded paging and recovers if the last page disappears', async () => {
  const { fixture, c, request } = await setup(); request().flush({ ...response(), total: 51, hasMore: true });
  c.load(50); const req = request(); expect(req.request.params.get('offset')).toBe('50');
  req.flush({ ...response(), total: 2, offset: 50, data: [] }); expect(request().request.params.get('offset')).toBe('0');
  // The recovery request is intentionally cancelled on teardown.
  fixture.destroy();
});
it('uses the IST calendar date across the UTC midnight boundary', async () => {
  const { fixture, request } = await setup(); request().flush(response());
  expect(contractorTodayIst(new Date('2026-12-02T18:30:00Z'))).toBe('2026-12-03');
  expect(contractorTodayIst(new Date('2026-12-02T18:29:59Z'))).toBe('2026-12-02'); fixture.destroy();
});
