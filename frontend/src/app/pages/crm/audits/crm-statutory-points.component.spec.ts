import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, it, expect, vi } from 'vitest';
import { CrmStatutoryPointsComponent } from './crm-statutory-points.component';
import { StatutoryPointQueriesService } from '../../../core/statutory-point-queries.service';

const point = (id: string, serial: number, status: string) => ({ id, serial, category: 'TEST category', statute: 'TEST Act', legalProvision: null, description: 'TEST point ' + serial, answer: { answer: 'Yes', status, remarks: 'TEST remarks' }, artifact: null, document: null });
const query = (id: string, itemId: string, status: string, changed: boolean, before = 'NON_COMPLIED') => ({ id, itemId, question: 'TEST ONLY recheck', status, raisedAt: '2099-11-20T09:00:00Z', reply: status === 'OPEN' ? null : 'TEST ONLY reply', before: { status: before, answer: 'Yes', remarks: 'TEST remarks' }, changed, after: null });

function setup(data: any) {
  const api = { crmRead: vi.fn(() => of(data)), raise: vi.fn(() => of({ id: 'q9' })), resolve: vi.fn(() => of({ nonCompliance: 'WITHDRAWN' })) };
  TestBed.configureTestingModule({
    imports: [CrmStatutoryPointsComponent],
    providers: [provideRouter([]), { provide: StatutoryPointQueriesService, useValue: api }, { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ auditId: 'a1' }) } } }],
  });
  const fixture = TestBed.createComponent(CrmStatutoryPointsComponent);
  fixture.detectChanges();
  return { api, fixture, c: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
}
const base = { audit: { id: 'a1', code: 'TEST-2099', status: 'SUBMITTED' }, mode: 'PHYSICAL', canQuery: true };

describe('CRM statutory points', () => {
  it('shows every point, counts whose turn it is and filters to changed points', () => {
    const t = setup({ ...base, items: [point('p1', 1, 'COMPLIED'), point('p2', 2, 'NON_COMPLIED'), point('p3', 3, 'COMPLIED')], queries: [query('q1', 'p2', 'OPEN', false), query('q2', 'p3', 'ANSWERED', true)] });
    expect(t.c.counts).toEqual({ all: 3, nonComplied: 1, queried: 2, changed: 1, awaitingAuditor: 1 });
    expect(t.el.querySelector('[data-testid=points-summary]')!.textContent).toContain('1 query waiting on the auditor');
    t.c.show = 'CHANGED';
    t.fixture.detectChanges();
    expect(t.c.visibleItems.map((i) => i.id)).toEqual(['p3']);
    const diff = t.el.querySelector('[data-testid=point-diff]')!;
    expect(diff.querySelector('tr.differs')!.textContent).toContain('Non-complied');
    expect(t.el.querySelector('[data-testid=resolve-effect]')!.textContent).toContain('withdraws the non-compliance');
  });

  it('sends one query for a point and refuses a short one', () => {
    const t = setup({ ...base, items: [point('p1', 1, 'COMPLIED')], queries: [] });
    t.c.ask('p1');
    t.c.question = 'no';
    t.c.raise(t.c.data.items[0]);
    expect(t.api.raise).not.toHaveBeenCalled();
    t.c.question = '  TEST ONLY please recheck  ';
    t.c.raise(t.c.data.items[0]);
    expect(t.api.raise).toHaveBeenCalledWith('a1', 'p1', 'TEST ONLY please recheck');
    expect(t.c.message).toContain('point 1');
    expect(t.api.crmRead).toHaveBeenCalledTimes(2);
  });

  it('says what accepting did for the client, and keeps a refusal visible', () => {
    const data = { ...base, items: [point('p3', 3, 'COMPLIED')], queries: [query('q2', 'p3', 'ANSWERED', true)] };
    const t = setup(data);
    t.c.notes['q2'] = ' TEST ONLY fine ';
    t.c.resolve(data.items[0], data.queries[0] as any);
    expect(t.api.resolve).toHaveBeenCalledWith('a1', 'q2', 'TEST ONLY fine');
    expect(t.c.message).toContain('was withdrawn');
    t.api.resolve.mockReturnValueOnce(throwError(() => ({ error: { message: 'The report is already approved' } })) as any);
    t.c.resolve(data.items[0], data.queries[0] as any);
    expect(t.c.error).toContain('already approved');
    expect(t.c.busy).toBe(false);
  });

  it('offers no new query once the report is approved', () => {
    const t = setup({ ...base, canQuery: false, items: [point('p1', 1, 'COMPLIED')], queries: [] });
    expect(t.el.querySelector('[data-testid=points-locked]')).not.toBeNull();
    expect(t.el.textContent).not.toContain('Query this point');
    expect(t.c.effect(t.c.data.items[0], query('q', 'p1', 'ANSWERED', true, 'COMPLIED') as any)).toBe('');
  });
});
