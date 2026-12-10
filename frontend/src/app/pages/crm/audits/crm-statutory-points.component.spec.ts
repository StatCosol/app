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

  it('shows the site visits, when and where an artifact was captured, and lets the CRM hear a voice note', () => {
    const artifact = { filename: 'register.jpg', brief: '', captured_at: '2026-12-11T04:32:00Z', uploaded_at: '2026-12-11T04:33:00Z', latitude: 17.385044, longitude: 78.486671, accuracy_m: 12 };
    const t = setup({
      ...base,
      siteCheckins: [{ id: 'c1', checked_in_at: '2026-12-11T04:00:00Z', latitude: 17.385, longitude: 78.4866, accuracy_m: 20, auditorName: 'TEST Auditor' }],
      items: [{ ...point('p1', 1, 'COMPLIED'), artifact, voiceNote: { durationS: 35, recordedAt: '2026-12-11T04:40:00Z' } }, { ...point('p2', 2, 'COMPLIED'), artifact: { filename: 'board.jpg', brief: '', uploaded_at: '2026-12-11T05:00:00Z' }, voiceNote: null }],
      queries: [],
    });
    const visits = t.el.querySelector('[data-testid=site-visits]')!;
    expect(visits.textContent).toContain('TEST Auditor');
    expect(visits.querySelector('a')!.getAttribute('href')).toBe('https://www.google.com/maps?q=17.385,78.4866');
    const stamps = [...t.el.querySelectorAll('[data-testid=capture-stamp]')].map((e) => e.textContent!.replace(/\s+/g, ' ').trim());
    expect(stamps[0]).toContain('Captured'); expect(stamps[0]).toContain('17.38504, 78.48667 (within 12 m)');
    expect(stamps[1]).toContain('Uploaded'); expect(stamps[1]).toContain('location not recorded');
    expect(t.el.querySelector('[data-testid=voice-p1]')!.textContent).toContain('Listen');
    expect(t.el.querySelector('[data-testid=voice-p2]')).toBeNull();
  });

  it('says so when no visit was recorded, and shows no field details on an online audit', () => {
    const physical = setup({ ...base, siteCheckins: [], items: [point('p1', 1, 'COMPLIED')], queries: [] });
    expect(physical.el.querySelector('[data-testid=site-visits]')!.textContent).toContain('No site check-in was recorded');
    TestBed.resetTestingModule();
    const online = setup({ ...base, mode: 'ONLINE', siteCheckins: [], items: [{ ...point('p1', 1, 'COMPLIED'), artifact: { filename: 'x.pdf', brief: '' } }], queries: [] });
    expect(online.el.querySelector('[data-testid=site-visits]')).toBeNull();
    expect(online.el.querySelector('[data-testid=capture-stamp]')).toBeNull();
  });

  it('reports a voice note that cannot be opened and stops showing it as playing', () => {
    const t = setup({ ...base, siteCheckins: [], items: [{ ...point('p1', 1, 'COMPLIED'), voiceNote: { durationS: 5, recordedAt: null } }], queries: [] });
    (t.api as any).crmVoiceNote = vi.fn(() => throwError(() => ({ error: { message: 'Voice note not found' } })));
    t.c.playVoice(t.c.data.items[0]);
    expect((t.api as any).crmVoiceNote).toHaveBeenCalledWith('a1', 'p1');
    expect(t.c.playingFor).toBe(''); expect(t.c.error).toContain('Voice note not found');
  });

  it('plays one voice note at a time when Listen is pressed again before the first download arrives', async () => {
    const { Subject } = await import('rxjs');
    const t = setup({ ...base, siteCheckins: [], items: [{ ...point('p1', 1, 'COMPLIED'), voiceNote: { durationS: 5, recordedAt: null } }], queries: [] });
    const downloads: any[] = [];
    (t.api as any).crmVoiceNote = vi.fn(() => { const s = new Subject<Blob>(); downloads.push(s); return s; });
    const players: any[] = [];
    vi.stubGlobal('Audio', class { onended: any = null; pause = vi.fn(); play = vi.fn(async () => undefined); constructor() { players.push(this); } });
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    try {
      const item = t.c.data.items[0];
      t.c.playVoice(item); // Listen
      t.c.playVoice(item); // Stop
      t.c.playVoice(item); // Listen again
      downloads[0].next(new Blob(['a'])); downloads[0].complete();
      expect(players.length).toBe(0); // the first download is no longer wanted
      downloads[1].next(new Blob(['b'])); downloads[1].complete();
      expect(players.length).toBe(1);
      expect(t.c.playingFor).toBe('p1');
      t.c.playVoice(item); // Stop
      expect(players[0].pause).toHaveBeenCalled();
      expect(t.c.playingFor).toBe('');
    } finally {
      create.mockRestore(); revoke.mockRestore(); vi.unstubAllGlobals();
    }
  });
});
