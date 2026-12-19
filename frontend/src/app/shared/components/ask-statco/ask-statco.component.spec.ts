import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject } from 'rxjs';
import { AuthService } from '../../../core/auth.service';
import { AskStatcoComponent } from './ask-statco.component';
import { starterQuestions } from './ask-statco.routes';

@Component({ standalone: true, template: '' })
class BlankPage {}

const tick = () => new Promise((resolve) => setTimeout(resolve));

describe('Ask StatCo panel', () => {
  let http: HttpTestingController;
  let router: Router;
  let loggedIn = true;
  const sessionReset$ = new Subject<void>();

  beforeEach(() => {
    loggedIn = true;
    TestBed.configureTestingModule({
      imports: [AskStatcoComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: '**', component: BlankPage }]),
        { provide: AuthService, useValue: { isLoggedIn: () => loggedIn, sessionReset$ } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
  });
  afterEach(() => {
    // The panel asks for its brief on open; tests that are not about it leave it unanswered.
    http.match((r) => r.url.endsWith('/assistant/brief')).forEach((r) => { if (!r.cancelled) r.flush({ lines: [] }); });
    http.verify();
    TestBed.resetTestingModule();
  });

  async function mount(url: string) {
    await router.navigateByUrl(url);
    const f = TestBed.createComponent(AskStatcoComponent);
    f.detectChanges();
    await f.whenStable();
    return f;
  }
  const el = (f: { nativeElement: HTMLElement }, sel: string) =>
    f.nativeElement.querySelector(sel) as HTMLElement | null;

  it('stays hidden outside the portals and when signed out', async () => {
    const f = await mount('/login');
    expect(el(f, '.ask-launcher')).toBeNull();
    loggedIn = false;
    await router.navigateByUrl('/client/dashboard');
    f.detectChanges();
    expect(el(f, '.ask-launcher')).toBeNull();
  });

  it('opens from the floating button, checks availability and offers role starters', async () => {
    const f = await mount('/client/dashboard');
    el(f, '.ask-launcher')!.click();
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/api/v1/assistant/status')).flush({ available: true, reason: null });
    f.detectChanges();
    const panel = el(f, '[role="dialog"]')!;
    expect(panel.getAttribute('aria-labelledby')).toBe('ask-statco-title');
    const starters = [...f.nativeElement.querySelectorAll('.ask-starter')].map((b: Element) => b.textContent?.trim());
    expect(starters).toEqual(starterQuestions('client'));
    await tick();
    expect(document.activeElement?.id).toBe('ask-statco-input');
  });

  it('opens with what is waiting on the user and asks about a line when it is clicked', async () => {
    const f = await mount('/client/dashboard');
    el(f, '.ask-launcher')!.click();
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/status')).flush({ available: true, reason: null });
    http.expectOne((r) => r.url.endsWith('/assistant/brief')).flush({
      today: '2026-12-03',
      lines: [
        { area: 'LEAVE', label: 'Leave requests awaiting approval', total: 3, overdue: 0 },
        { area: 'NOTICES', label: 'Open notices', total: 2, overdue: 1 },
        { area: 'RETURNS', label: 'Statutory returns not yet closed', total: 0, overdue: 0 },
      ],
    });
    f.detectChanges();
    const lines = [...f.nativeElement.querySelectorAll('.ask-brief .ask-starter')].map((b: Element) => b.textContent?.replace(/\s+/g, ' ').trim());
    expect(lines).toEqual(['3 Leave requests awaiting approval', '2 Open notices · 1 overdue']);
    (f.nativeElement.querySelector('.ask-brief .ask-starter') as HTMLElement).click();
    f.detectChanges();
    const ask = http.expectOne((r) => r.url.endsWith('/assistant/ask'));
    expect(ask.request.body.question).toBe('Which leave requests are waiting for my approval?');
    ask.flush({ status: 'OK', answer: 'Three requests.', citations: [] });
    f.detectChanges();
    expect(el(f, '.ask-brief')).toBeNull();
  });

  it('does not show a brief that arrives after the portal changed', async () => {
    const f = await mount('/client/dashboard');
    el(f, '.ask-launcher')!.click();
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/status')).flush({ available: true, reason: null });
    const stale = http.expectOne((r) => r.url.endsWith('/assistant/brief'));
    await router.navigateByUrl('/crm/dashboard');
    f.detectChanges();
    stale.flush({ lines: [{ area: 'LEAVE', label: 'Leave requests awaiting approval', total: 3, overdue: 0 }] });
    el(f, '.ask-launcher')!.click();
    f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/status')).flush({ available: true, reason: null });
    f.detectChanges();
    expect(el(f, '.ask-brief')).toBeNull();
  });

  it('asks, shows the answer and opens cited records in the current portal', async () => {
    const f = await mount('/client/dashboard');
    f.componentInstance.show();
    http.expectOne((r) => r.url.endsWith('/status')).flush({ available: true, reason: null });
    f.componentInstance.ask('What is overdue?');
    const req = http.expectOne((r) => r.url.endsWith('/api/v1/assistant/ask'));
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ question: 'What is overdue?', history: [] });
    req.flush({
      status: 'OK',
      answer: 'One task is overdue.\n- PF return [R1]',
      citations: [{ ref: 'R1', kind: 'COMPLIANCE_TASK', id: '42', label: 'PF return', detail: 'Due 2026-11-15' }],
    });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('One task is overdue.');
    const cite = el(f, '.ask-cite')!;
    expect(cite.textContent).toContain('PF return');
    cite.click();
    await f.whenStable();
    expect(router.url).toBe('/client/compliance/status');

    // Follow-ups carry the earlier turns as context.
    f.componentInstance.ask('And next month?');
    const next = http.expectOne((r) => r.url.endsWith('/ask'));
    expect(next.request.body.history).toEqual([
      { role: 'user', content: 'What is overdue?' },
      { role: 'assistant', content: 'One task is overdue.\n- PF return [R1]' },
    ]);
    next.flush({ status: 'OK', answer: 'Nothing else.', citations: [] });
  });

  it('shows the friendly message when AI is not configured', async () => {
    const f = await mount('/ess/dashboard');
    f.componentInstance.show();
    http.expectOne((r) => r.url.endsWith('/status')).flush({ available: false, reason: 'AI has not been set up for this workspace.' });
    f.detectChanges();
    expect(el(f, '.ask-notice')!.textContent).toContain('AI has not been set up');
    expect(el(f, '.ask-starter')).toBeNull();
  });

  it('explains rate limiting using the server message', async () => {
    const f = await mount('/branch/dashboard');
    f.componentInstance.show();
    http.expectOne((r) => r.url.endsWith('/status')).flush({ available: true, reason: null });
    f.componentInstance.ask('What is due?');
    http.expectOne((r) => r.url.endsWith('/ask')).flush(
      { message: 'Please try again in about 3 minutes.' },
      { status: 429, statusText: 'Too Many Requests' },
    );
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Please try again in about 3 minutes.');
    expect(f.componentInstance.busy()).toBe(false);
  });

  it('closes on Escape and returns focus to the launcher; Alt+/ reopens', async () => {
    const f = await mount('/crm/dashboard');
    f.componentInstance.show();
    http.expectOne((r) => r.url.endsWith('/status')).flush({ available: true, reason: null });
    f.detectChanges();
    el(f, '[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    f.detectChanges();
    await tick();
    expect(el(f, '[role="dialog"]')).toBeNull();
    expect(document.activeElement?.classList.contains('ask-launcher')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', altKey: true }));
    f.detectChanges();
    expect(el(f, '[role="dialog"]')).not.toBeNull();
  });

  it('forgets the conversation when the portal changes', async () => {
    const f = await mount('/client/dashboard');
    f.componentInstance.show();
    http.expectOne((r) => r.url.endsWith('/status')).flush({ available: true, reason: null });
    f.componentInstance.ask('What is overdue?');
    http.expectOne((r) => r.url.endsWith('/ask')).flush({ status: 'OK', answer: 'x', citations: [] });
    expect(f.componentInstance.turns().length).toBe(2);
    await router.navigateByUrl('/admin/dashboard');
    expect(f.componentInstance.turns()).toEqual([]);
    expect(f.componentInstance.open()).toBe(false);
  });

  it('previews without executing, then confirms once and shows the saved receipt', async () => {
    const f=await mount('/admin/dashboard');
    f.componentInstance.show();
    http.expectOne(r=>r.url.endsWith('/status')).flush({available:true});
    f.componentInstance.ask('Record payment');
    http.expectOne(r=>r.url.endsWith('/ask')).flush({status:'OK',answer:'Review',citations:[],actions:[{id:'proposal',summary:'Receive 100',expiresAt:Date.now()+600000,changes:[{label:'Outstanding',before:'100',after:'0'}]}]});
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Outstanding');
    http.expectNone(r=>r.url.endsWith('/confirm'));
    const action=f.componentInstance.turns()[1].actions![0];
    f.componentInstance.runAction(action,'confirm');
    f.componentInstance.runAction(action,'confirm');
    const request=http.expectOne(r=>r.url.endsWith('/proposal/confirm'));
    expect(request.request.body).toEqual({});
    request.flush({status:'COMPLETED',summary:'Receipt TEST/001 recorded'});
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Receipt TEST/001 recorded');
    expect(f.nativeElement.textContent).not.toContain('Confirm action');
  });

  it('retains the same proposal after an uncertain response and ignores old-session completion',async()=>{
    const f=await mount('/admin/dashboard');
    f.componentInstance.turns.set([{role:'assistant',content:'Review',actions:[{id:'same-id',summary:'Receive 100',expiresAt:Date.now()+600000,changes:[]}]}]);
    f.componentInstance.runAction(f.componentInstance.turns()[0].actions![0],'confirm');
    http.expectOne(r=>r.url.endsWith('/same-id/confirm')).error(new ProgressEvent('error'));
    expect(f.componentInstance.turns()[0].actions![0].message).toContain('Retry this same');
    f.componentInstance.runAction(f.componentInstance.turns()[0].actions![0],'confirm');
    const pending=http.expectOne(r=>r.url.endsWith('/same-id/confirm'));
    sessionReset$.next();
    pending.flush({status:'COMPLETED',summary:'Old account receipt'});
    expect(f.componentInstance.turns()).toEqual([]);
  });

  for (const [portal, summary, state] of [
    ['payroll', 'Payroll submitted for CCO approval', 'AWAITING_APPROVAL'],
    ['client', 'Manual attendance saved for approval', 'AWAITING_APPROVAL'],
    ['contractor', 'Compliance evidence submitted', 'AWAITING_APPROVAL'],
    ['crm', 'Audit report published with archived PDF', 'COMPLETED'],
    ['admin', 'Compliance master configuration saved', 'COMPLETED'],
  ]) {
    it('confirms ' + portal + ' workflow only after reviewing its changes', async () => {
      const f = await mount('/' + portal + '/dashboard');
      f.componentInstance.show();
      http.expectOne(r => r.url.endsWith('/status')).flush({ available: true });
      f.componentInstance.ask('Prepare my requested action');
      http.expectOne(r => r.url.endsWith('/ask')).flush({ status: 'OK', answer: 'Review', citations: [], actions: [{ id: 'module-proposal', summary, expiresAt: Date.now() + 600000, changes: [{ label: 'Workflow stage', before: 'DRAFT', after: 'SUBMITTED' }] }] });
      f.detectChanges();
      expect(f.nativeElement.textContent).toContain('Workflow stage');
      http.expectNone(r => r.url.endsWith('/confirm'));
      const action = f.componentInstance.turns()[1].actions![0];
      f.componentInstance.runAction(action, 'confirm');
      f.componentInstance.runAction(action, 'confirm');
      http.expectOne(r => r.url.endsWith('/module-proposal/confirm')).flush({ status: state, summary });
      f.detectChanges();
      expect(f.nativeElement.textContent).toContain(summary);
      expect(f.nativeElement.textContent).not.toContain('Confirm action');
    });
  }
});

