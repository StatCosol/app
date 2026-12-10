import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { describe, it, expect, vi } from 'vitest';
import { AuditorCrmQueriesComponent } from './auditor-crm-queries.component';
import { StatutoryPointQueriesService } from '../../core/statutory-point-queries.service';

const open = { id: 'q1', itemId: 'p1', question: 'TEST ONLY recheck', status: 'OPEN', raisedAt: '2099-11-20T09:00:00Z', raisedByName: 'Test CRM', reply: null, before: { status: 'COMPLIED', answer: 'Yes', remarks: '' }, changed: false, after: null, item: { serial: 4, category: 'TEST', statute: 'TEST Act', description: 'TEST point', answerOptions: ['Yes', 'No'] }, current: { status: 'COMPLIED', answer: 'Yes', remarks: '' } };
const closed = { ...open, id: 'q0', status: 'RESOLVED', reply: 'TEST ONLY earlier reply', changed: true, after: { status: 'NON_COMPLIED', answer: 'No', remarks: 'x' } };

function setup(queries: any[] = [open, closed]) {
  const api = { auditorRead: vi.fn(() => of({ audit: { id: 'a1', code: 'TEST-2099' }, mode: 'ONLINE', queries })), reply: vi.fn(() => of({ changed: true })) };
  TestBed.configureTestingModule({
    imports: [AuditorCrmQueriesComponent],
    providers: [provideRouter([]), { provide: StatutoryPointQueriesService, useValue: api }, { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ auditId: 'a1' }) } } }],
  });
  const fixture = TestBed.createComponent(AuditorCrmQueriesComponent);
  fixture.detectChanges();
  return { api, fixture, c: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
}

describe('Auditor CRM queries', () => {
  it('lists queries to answer apart from answered ones, with the point as recorded', () => {
    const t = setup();
    expect(t.c.open.map((q) => q.id)).toEqual(['q1']);
    expect(t.el.textContent).toContain('To answer (1)');
    expect(t.el.textContent).toContain('TEST ONLY recheck');
    expect(t.el.textContent).toContain('was Complied, now Non-complied');
    expect(t.c.drafts['q1']).toMatchObject({ status: 'COMPLIED', answer: 'Yes', correct: false });
  });

  it('a plain reply sends no change; a correction must differ and carry remarks', () => {
    const t = setup();
    const d = t.c.drafts['q1'];
    expect(t.c.missing(open as any)).toContain('at least 5');
    d.reply = 'TEST ONLY it stands';
    expect(t.c.missing(open as any)).toBe('');
    d.correct = true;
    expect(t.c.missing(open as any)).toContain('same as the saved point');
    d.status = 'NON_COMPLIED';
    d.answer = 'No';
    expect(t.c.missing(open as any)).toContain('remarks');
    t.c.send(open as any);
    expect(t.api.reply).not.toHaveBeenCalled();
    d.remarks = ' TEST ONLY missing ';
    const wait = new Subject<any>();
    t.api.reply.mockReturnValueOnce(wait as any);
    t.c.send(open as any);
    t.c.send(open as any);
    expect(t.api.reply).toHaveBeenCalledTimes(1);
    expect(t.api.reply).toHaveBeenCalledWith('a1', 'q1', 'TEST ONLY it stands', { status: 'NON_COMPLIED', answer: 'No', remarks: 'TEST ONLY missing' });
    wait.next({ changed: true });
    wait.complete();
    expect(t.c.message).toContain('point 4 corrected');
  });

  it('sends null when the point is not corrected, and keeps a refusal visible', () => {
    const t = setup();
    t.c.drafts['q1'].reply = 'TEST ONLY it stands';
    t.api.reply.mockReturnValueOnce(throwError(() => ({ error: { message: 'Online compliance requires an approved auditee document' } })) as any);
    t.c.send(open as any);
    expect(t.api.reply).toHaveBeenCalledWith('a1', 'q1', 'TEST ONLY it stands', null);
    expect(t.c.error).toContain('approved auditee document');
    expect(t.c.drafts['q1'].reply).toBe('TEST ONLY it stands');
  });

  it('says so when there is nothing to answer', () => {
    const t = setup([]);
    expect(t.el.querySelector('[data-testid=queries-empty]')).not.toBeNull();
  });
});
