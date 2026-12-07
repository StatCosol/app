import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { RouterTestingModule } from '@angular/router/testing';
import { Subject } from 'rxjs';
import { vi } from 'vitest';
import {
  AuditorDashboardComponent,
  auditTypeLabel,
  periodLabel,
} from './auditor-dashboard.component';
import { DashboardService } from '../../core/dashboard.service';
import { AuditorWorklist, AuditorWorklistItem } from './auditor-dashboard.dto';

const item = (over: Partial<AuditorWorklistItem>): AuditorWorklistItem => ({
  auditId: 'a1',
  auditCode: 'AUD-1',
  auditType: 'CONTRACTOR',
  periodCode: '2026-11',
  status: 'IN_PROGRESS',
  clientId: 'c1',
  clientName: 'Client One',
  branchName: 'Hyderabad Factory',
  contractorName: 'Demo Facility Services',
  dueDate: '2026-12-20',
  daysToDue: 13,
  checklistTotal: 10,
  checklistPending: 4,
  documentsReviewed: 0,
  correctionsToRecheck: 0,
  correctionsWithOthers: 0,
  oldestRequestDays: null,
  waitingOnRoles: null,
  reason: 'CONTINUE',
  action: 'Continue audit',
  detail: 'Due in 13 days. 6 of 10 checklist points done.',
  tab: null,
  ...over,
});

const list = (needsYou: AuditorWorklistItem[], waiting: AuditorWorklistItem[] = [], submittedThisMonth = 0): AuditorWorklist => ({
  needsYou,
  waiting,
  counts: { needsYou: needsYou.length, waiting: waiting.length, overdue: 0, submittedThisMonth },
});

describe('Auditor dashboard work list', () => {
  afterEach(() => TestBed.resetTestingModule());

  async function setup() {
    await TestBed.configureTestingModule({
      imports: [AuditorDashboardComponent, HttpClientTestingModule, RouterTestingModule],
    }).compileComponents();
    const requests: Subject<AuditorWorklist>[] = [];
    vi.spyOn(TestBed.inject(DashboardService), 'getAuditorWorklist').mockImplementation(() => {
      const request = new Subject<AuditorWorklist>();
      requests.push(request);
      return request;
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(AuditorDashboardComponent);
    const render = async () => {
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      // Not whenStable(): the open request holds a timeout timer.
      await Promise.resolve();
      fixture.detectChanges();
    };
    await render();
    const root = fixture.nativeElement as HTMLElement;
    const text = () => (root.textContent || '').replace(/\s+/g, ' ');
    const figure = (label: string) =>
      Array.from(root.querySelectorAll('.worklist-summary__item'))
        .find((el) => el.querySelector('.worklist-summary__label')?.textContent?.trim() === label)
        ?.querySelector('strong')?.textContent?.trim();
    return { fixture, component: fixture.componentInstance, requests, navigate, render, root, text, figure };
  }

  it('shows the audits in the order the server ranked them, each with one action', async () => {
    const t = await setup();
    t.requests[0].next(list([
      item({ auditId: 'r', reason: 'RECHECK', action: 'Re-check corrections', tab: 'corrected', detail: '2 corrections uploaded and waiting for your re-check. Due in 3 days.' }),
      item({ auditId: 'o', reason: 'OVERDUE', daysToDue: -4, detail: 'Overdue by 4 days. 6 of 10 checklist points done.' }),
      item({ auditId: 's', reason: 'START', status: 'PLANNED', action: 'Start audit', detail: 'Due in 13 days. Not started.' }),
    ], [], 3));
    t.requests[0].complete();
    await t.render();

    const rows = Array.from(t.root.querySelectorAll('.worklist-row'));
    expect(rows.map((r) => r.getAttribute('data-reason'))).toEqual(['RECHECK', 'OVERDUE', 'START']);
    expect(rows.map((r) => r.querySelector('.worklist-chip')!.textContent!.trim())).toEqual(['Re-check', 'Overdue', 'Not started']);
    expect(rows.map((r) => r.querySelectorAll('button').length)).toEqual([1, 1, 1]);
    expect(rows[0].textContent).toContain('Hyderabad Factory · Demo Facility Services');
    expect(rows[0].textContent).toContain('Contractor audit · Nov 2026 · AUD-1');
    expect(rows[0].textContent).toContain('2 corrections uploaded and waiting for your re-check.');
    // A started audit shows progress; one not started has nothing to show.
    expect(rows[1].querySelector('.worklist-progress')).not.toBeNull();
    expect(rows[2].querySelector('.worklist-progress')).toBeNull();
    expect(t.figure('Need you')).toBe('3');
    expect(t.figure('Overdue')).toBe('1');
    expect(t.figure('Submitted this month')).toBe('3');
    // One client: no picker. No waiting audits: no empty second section.
    expect(t.root.querySelector('ui-form-select')).toBeNull();
    expect(t.text()).not.toContain('Corrections you asked for');
  });

  it('opens an audit at the step that needs attention', async () => {
    const t = await setup();
    t.requests[0].next(list([
      item({ auditId: 'r', reason: 'RECHECK', action: 'Re-check corrections', tab: 'corrected' }),
      item({ auditId: 'c' }),
    ]));
    t.requests[0].complete();
    await t.render();
    const buttons = Array.from(t.root.querySelectorAll('.worklist-row button')) as HTMLButtonElement[];
    expect(buttons.map((b) => b.textContent!.trim())).toEqual(['Re-check corrections', 'Continue audit']);
    buttons[0].click();
    expect(t.navigate).toHaveBeenLastCalledWith(['/auditor/audits', 'r', 'workspace'], { queryParams: { tab: 'corrected' } });
    buttons[1].click();
    expect(t.navigate).toHaveBeenLastCalledWith(['/auditor/audits', 'c', 'workspace'], { queryParams: {} });
  });

  it('lists audits waiting on a vendor or branch separately, and says so when nothing needs the auditor', async () => {
    const t = await setup();
    t.requests[0].next(list([], [
      item({ auditId: 'w', reason: 'WAITING', status: 'CORRECTION_PENDING', action: 'View audit', tab: 'corrected', detail: '3 corrections with the contractor, oldest requested 12 days ago.' }),
    ]));
    t.requests[0].complete();
    await t.render();
    expect(t.text()).toContain('Nothing needs you right now');
    expect(t.text()).toContain('Your open audits are waiting on corrections from others.');
    expect(t.figure('Waiting on others')).toBe('1');
    const waiting = t.root.querySelector('.worklist--quiet .worklist-row')!;
    expect(waiting.textContent).toContain('3 corrections with the contractor, oldest requested 12 days ago.');
    expect(waiting.querySelector('.worklist-progress')).toBeNull();
  });

  it('offers a client picker only when there are several clients, and filters both lists and the figures', async () => {
    const t = await setup();
    t.requests[0].next(list(
      [item({ auditId: '1' }), item({ auditId: '2', clientId: 'c2', clientName: 'Client Two', daysToDue: -1, reason: 'OVERDUE' })],
      [item({ auditId: '3', clientId: 'c2', clientName: 'Client Two', reason: 'WAITING' })],
    ));
    t.requests[0].complete();
    await t.render();
    expect(t.component.clientOptions).toEqual([
      { value: '', label: 'All clients (3)' },
      { value: 'c1', label: 'Client One (1)' },
      { value: 'c2', label: 'Client Two (2)' },
    ]);
    expect(t.root.querySelector('ui-form-select')).not.toBeNull();
    t.component.clientFilter = 'c1';
    t.component.applyClientFilter();
    await t.render();
    expect(t.root.querySelectorAll('.worklist-row').length).toBe(1);
    expect(t.figure('Need you')).toBe('1');
    expect(t.figure('Waiting on others')).toBe('0');
    expect(t.figure('Overdue')).toBe('0');
  });

  it('says plainly when the list cannot be loaded and retries on request', async () => {
    const t = await setup();
    t.requests[0].error({ error: { message: ['not a string'] } });
    await t.render();
    expect(t.text()).toContain('Your audits could not be loaded.');
    expect(t.root.querySelector('.worklist-row')).toBeNull();
    (Array.from(t.root.querySelectorAll('button')).find((b) => b.textContent!.trim() === 'Try again') as HTMLButtonElement).click();
    expect(t.requests.length).toBe(2);
    t.requests[1].next(list([item({})]));
    t.requests[1].complete();
    await t.render();
    expect(t.root.querySelectorAll('.worklist-row').length).toBe(1);
    expect(t.text()).not.toContain('could not be loaded');
  });

  it('ignores a slow earlier reply once a newer load has started', async () => {
    const t = await setup();
    t.component.load();
    t.requests[1].next(list([item({ auditId: 'new' })]));
    t.requests[1].complete();
    t.requests[0].next(list([item({ auditId: 'stale' }), item({ auditId: 'stale-2' })]));
    await t.render();
    expect(t.component.needsYou.map((i) => i.auditId)).toEqual(['new']);
  });

  it('writes audit types and periods in plain words', () => {
    expect(auditTypeLabel('CONTRACTOR')).toBe('Contractor audit');
    expect(auditTypeLabel('SHOPS_ESTABLISHMENT')).toBe('Shops & Establishments audit');
    expect(auditTypeLabel('FSSAI')).toBe('FSSAI audit');
    expect(auditTypeLabel(null)).toBe('');
    expect(periodLabel('2026-11')).toBe('Nov 2026');
    expect(periodLabel('2026-Q3')).toBe('2026-Q3');
    expect(periodLabel('2026-13')).toBe('2026-13');
    expect(periodLabel(null)).toBe('');
  });
});
