import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  ViewChild,
  computed,
  inject,
  signal,
} from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { NavigationEnd, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter, timeout } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { AuthService } from '../../../core/auth.service';
import {
  AskBriefLine,
  AskCitation,
  briefQuestion,
  citationRoute,
  portalOf,
  starterQuestions,
} from './ask-statco.routes';

interface AskResponse {
  status: 'OK' | 'AI_NOT_CONFIGURED' | 'DISABLED' | 'ERROR';
  answer: string;
  citations: AskCitation[];
  actions?: AskAction[];
}
export interface AskAction {
  id: string;
  summary: string;
  changes: {label:string;before:string;after:string}[];
  expiresAt: number;
  busy?: boolean;
  status?: 'COMPLETED'|'AWAITING_APPROVAL'|'CANCELLED';
  message?: string;
}
export interface AskTurn {
  role: 'user' | 'assistant';
  content: string;
  citations?: AskCitation[];
  notice?: boolean;
  actions?: AskAction[];
}

/**
 * "Ask StatCo": a floating button + side panel on every signed-in portal.
 * Answers and supported action previews; writes require a separate confirmation.
 * Mounted once in the app root, it shows itself only on portal routes.
 */
@Component({
  selector: 'app-ask-statco',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible()) {
      @if (!open()) {
        <button #launcher type="button" class="ask-launcher" (click)="show()"
          aria-haspopup="dialog" aria-controls="ask-statco-panel" title="Ask StatCo (Alt + /)">
          <span aria-hidden="true" class="ask-launcher__spark">✦</span>
          <span>Ask StatCo</span>
        </button>
      }
      @if (open()) {
        <section id="ask-statco-panel" class="ask-panel" role="dialog" aria-modal="false"
          aria-labelledby="ask-statco-title" (keydown.escape)="hide()">
          <header class="ask-panel__head">
            <div>
              <h2 id="ask-statco-title">Ask StatCo</h2>
              <p>Answers and supported actions from your own records</p>
            </div>
            <div class="ask-panel__head-actions">
              @if (turns().length) {
                <button type="button" class="ask-ghost" (click)="clear()">New chat</button>
              }
              <button type="button" class="ask-icon" (click)="hide()" aria-label="Close Ask StatCo">✕</button>
            </div>
          </header>

          <div class="ask-panel__body" #scroller aria-live="polite" aria-relevant="additions">
            @if (unavailable()) {
              <p class="ask-notice" role="status">{{ unavailable() }}</p>
            }
            @if (!turns().length && !unavailable() && brief().length) {
              <section class="ask-brief" aria-label="Waiting on you">
                <h3>Waiting on you</h3>
                <ul>
                  @for (line of brief(); track line.area) {
                    <li><button type="button" class="ask-starter" (click)="ask(briefQuestion(line))">
                      <strong>{{ line.total }}</strong> {{ line.label }}@if (line.overdue) { <span class="ask-brief__late"> · {{ line.overdue }} overdue</span> }
                    </button></li>
                  }
                </ul>
              </section>
            }
            @if (!turns().length && !unavailable()) {
              <p class="ask-intro">Ask about your pending work, due dates, licences, audits{{ portal() === 'ess' ? ', leave, attendance or payslips' : '' }}. Try:</p>
              <ul class="ask-starters" aria-label="Suggested questions">
                @for (q of starters(); track q) {
                  <li><button type="button" class="ask-starter" (click)="ask(q)">{{ q }}</button></li>
                }
              </ul>
            }
            @for (turn of turns(); track $index) {
              <div class="ask-turn" [class.ask-turn--user]="turn.role === 'user'" [class.ask-turn--notice]="turn.notice">
                <span class="sr-only">{{ turn.role === 'user' ? 'You asked:' : 'Ask StatCo answered:' }}</span>
                <p class="ask-turn__text">{{ turn.content }}</p>
                @for (action of turn.actions || []; track action.id) {
                  <section class="ask-action" aria-label="Review proposed change">
                    <h3>{{ action.summary }}</h3>
                    <dl>
                      @for (change of action.changes; track $index) {
                        <dt>{{ change.label }}</dt>
                        <dd>@if (change.before && change.before !== change.after) { {{ change.before }} → }{{ change.after || 'Not supplied' }}</dd>
                      }
                    </dl>
                    @if (action.message) { <p role="status">{{ action.message }}</p> }
                    @if (!action.status) {
                      <p>Confirm only after checking these details. The preview expires after 10 minutes.</p>
                      <button type="button" class="ask-ghost" [disabled]="action.busy" (click)="runAction(action, 'confirm')">{{ action.busy ? 'Checking…' : 'Confirm action' }}</button>
                      <button type="button" class="ask-ghost" [disabled]="action.busy" (click)="runAction(action, 'cancel')">Cancel</button>
                    } @else { <p>{{ action.status }}</p> }
                  </section>
                }
                @if (turn.citations?.length) {
                  <ul class="ask-cites" aria-label="Records used in this answer">
                    @for (c of turn.citations; track c.ref) {
                      <li>
                        <button type="button" class="ask-cite" (click)="openCitation(c)">
                          <span class="ask-cite__ref">{{ c.ref }}</span>
                          <span class="ask-cite__label">{{ c.label }}</span>
                          @if (c.detail) { <span class="ask-cite__detail">{{ c.detail }}</span> }
                        </button>
                      </li>
                    }
                  </ul>
                }
              </div>
            }
            @if (busy()) {
              <p class="ask-thinking" role="status">Looking through your records…</p>
            }
          </div>

          <form class="ask-panel__form" (submit)="$event.preventDefault(); ask(input.value)">
            <label class="sr-only" for="ask-statco-input">Your question</label>
            <textarea #input id="ask-statco-input" rows="2" maxlength="500"
              placeholder="e.g. What is overdue this month?" [disabled]="busy()"
              (keydown.enter)="onEnter($event, input.value)"></textarea>
            <button type="submit" class="ask-send" [disabled]="busy()">Ask</button>
          </form>
          <p class="ask-panel__foot">AI can make mistakes — open the linked record before acting.</p>
        </section>
      }
    }
  `,
  styles: [`
    :host {
      --ask-bg: #ffffff; --ask-surface: #f4f7f5; --ask-ink: #13251d; --ask-muted: #4f645a;
      --ask-border: #d3ded8; --ask-accent: #0f5c4a; --ask-accent-ink: #ffffff; --ask-user: #e3efe9;
      --ask-cite: #eef4f1; --ask-focus: #f2a900;
    }
    @media (prefers-color-scheme: dark) {
      :host {
        --ask-bg: #111a16; --ask-surface: #18241f; --ask-ink: #e8f1ec; --ask-muted: #a9bcb2;
        --ask-border: #2c3d35; --ask-accent: #5cc6a6; --ask-accent-ink: #062018; --ask-user: #1f3229;
        --ask-cite: #1b2a24; --ask-focus: #ffd166;
      }
    }
    .sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
    button:focus-visible, textarea:focus-visible { outline: 3px solid var(--ask-focus); outline-offset: 2px; }
    /* Above page content, below menus (35+) and pop-up forms (45+) so it never covers their buttons. */
    .ask-launcher {
      position: fixed; right: 20px; bottom: 20px; z-index: 30; display: inline-flex; align-items: center; gap: 8px;
      padding: 12px 18px; border-radius: 999px; border: 0; cursor: pointer; font: 600 14px/1 inherit;
      background: var(--ask-accent); color: var(--ask-accent-ink); box-shadow: 0 8px 24px rgba(0,0,0,.22);
    }
    .ask-launcher__spark { font-size: 16px; }
    .ask-panel {
      position: fixed; top: 0; right: 0; bottom: 0; z-index: 1050; width: min(420px, 100vw);
      display: flex; flex-direction: column; background: var(--ask-bg); color: var(--ask-ink);
      border-left: 1px solid var(--ask-border); box-shadow: -12px 0 32px rgba(0,0,0,.18);
    }
    .ask-panel__head { display:flex; justify-content:space-between; gap:12px; padding:16px; border-bottom:1px solid var(--ask-border); }
    .ask-panel__head h2 { margin:0; font-size:18px; color: var(--ask-ink); }
    .ask-panel__head p { margin:2px 0 0; font-size:12px; color: var(--ask-muted); }
    .ask-panel__head-actions { display:flex; align-items:flex-start; gap:6px; }
    .ask-ghost, .ask-icon { background:transparent; border:1px solid var(--ask-border); color:var(--ask-ink); border-radius:8px; padding:6px 10px; cursor:pointer; font-size:13px; min-height:32px; }
    .ask-panel__body { flex:1; overflow-y:auto; padding:16px; display:flex; flex-direction:column; gap:12px; }
    .ask-intro, .ask-thinking { margin:0; color: var(--ask-muted); font-size:14px; }
    .ask-notice { margin:0; padding:12px; border-radius:10px; background: var(--ask-surface); border:1px solid var(--ask-border); font-size:14px; }
    .ask-brief { margin-bottom:14px; }
    .ask-brief h3 { font-size:13px; margin:0 0 8px; }
    .ask-brief ul { list-style:none; margin:0; padding:0; display:grid; gap:8px; }
    .ask-brief__late { font-weight:600; }
    .ask-starters { list-style:none; margin:0; padding:0; display:grid; gap:8px; }
    .ask-starter { width:100%; text-align:left; padding:10px 12px; border-radius:10px; border:1px solid var(--ask-border); background: var(--ask-surface); color: var(--ask-ink); cursor:pointer; font-size:14px; }
    .ask-turn { padding:12px; border-radius:12px; background: var(--ask-surface); border:1px solid var(--ask-border); }
    .ask-turn--user { align-self:flex-end; max-width:88%; background: var(--ask-user); }
    .ask-turn__text { margin:0; white-space:pre-wrap; overflow-wrap:anywhere; font-size:14px; line-height:1.5; }
    .ask-action { margin-top:12px; border-top:1px solid var(--ask-border); padding-top:10px; font-size:13px; overflow-wrap:anywhere; }
    .ask-action h3 { font-size:14px; margin:0 0 10px; }
    .ask-action dl { margin:0; }
    .ask-action dt { font-weight:600; margin-top:6px; }
    .ask-action dd { margin:0; white-space:pre-wrap; }
    .ask-action button { margin:4px; min-height:44px; }
    .ask-cites { list-style:none; margin:10px 0 0; padding:0; display:grid; gap:6px; }
    .ask-cite { width:100%; display:grid; grid-template-columns:auto 1fr; gap:2px 8px; text-align:left; padding:8px 10px; border-radius:8px; border:1px solid var(--ask-border); background: var(--ask-cite); color: var(--ask-ink); cursor:pointer; font-size:13px; }
    .ask-cite__ref { grid-row: span 2; font-weight:700; color: var(--ask-accent); }
    .ask-cite__label { font-weight:600; overflow-wrap:anywhere; }
    .ask-cite__detail { color: var(--ask-muted); font-size:12px; }
    .ask-panel__form { display:flex; gap:8px; padding:12px 16px 4px; border-top:1px solid var(--ask-border); }
    .ask-panel__form textarea { flex:1; resize:none; border-radius:10px; border:1px solid var(--ask-border); background: var(--ask-bg); color: var(--ask-ink); padding:8px 10px; font: inherit; font-size:14px; }
    .ask-send { border:0; border-radius:10px; padding:0 18px; background: var(--ask-accent); color: var(--ask-accent-ink); font-weight:600; cursor:pointer; min-height:44px; }
    .ask-send:disabled, textarea:disabled { opacity:.6; cursor:not-allowed; }
    .ask-panel__foot { margin:0; padding:4px 16px 12px; font-size:11px; color: var(--ask-muted); }
    @media (max-width: 640px) {
      .ask-launcher { right: 12px; bottom: 12px; padding: 12px 14px; }
      .ask-panel { width: 100vw; border-left: 0; }
    }
    @media print { :host { display:none; } }
  `],
})
export class AskStatcoComponent {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly api = `${environment.apiBaseUrl}/api/v1/assistant`;

  @ViewChild('input') input?: ElementRef<HTMLTextAreaElement>;
  @ViewChild('launcher') launcher?: ElementRef<HTMLButtonElement>;
  @ViewChild('scroller') scroller?: ElementRef<HTMLElement>;

  readonly url = signal(this.router.url);
  readonly open = signal(false);
  readonly busy = signal(false);
  readonly unavailable = signal<string | null>(null);
  readonly turns = signal<AskTurn[]>([]);
  readonly portal = computed(() => portalOf(this.url()));
  readonly visible = computed(() => !!this.portal() && this.auth.isLoggedIn());
  readonly starters = computed(() => starterQuestions(this.portal()));
  readonly brief = signal<AskBriefLine[]>([]);
  readonly briefQuestion = briefQuestion;
  private statusChecked = false;
  private briefLoaded = false;
  private generation = 0;

  constructor() {
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd), takeUntilDestroyed(this.destroyRef))
      .subscribe((e) => {
        const before = this.portal();
        this.url.set(e.urlAfterRedirects);
        // A different portal is a different user/role: never carry answers over.
        if (before !== this.portal()) this.reset();
      });
    this.auth.sessionReset$?.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.reset());
  }

  @HostListener('document:keydown', ['$event'])
  shortcut(event: KeyboardEvent): void {
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.key === '/' && this.visible()) {
      event.preventDefault();
      if (this.open()) this.focusInput();
      else this.show();
    }
  }

  show(): void {
    this.open.set(true);
    this.focusInput();
    this.loadBrief();
    if (!this.statusChecked) {
      this.statusChecked = true;
      this.http.get<{ available: boolean; reason: string | null }>(`${this.api}/status`)
        .pipe(timeout(15000), takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (s) => this.unavailable.set(s.available ? null : s.reason || 'Ask StatCo is not available right now.'),
          error: () => { this.statusChecked = false; },
        });
    }
  }

  hide(): void {
    this.open.set(false);
    setTimeout(() => this.launcher?.nativeElement.focus());
  }

  clear(): void {
    this.generation++;
    this.busy.set(false);
    this.turns.set([]);
    this.focusInput();
  }

  onEnter(event: Event, value: string): void {
    const key = event as KeyboardEvent;
    if (key.shiftKey) return;
    key.preventDefault();
    this.ask(value);
  }

  ask(raw: string): void {
    const question = (raw || '').trim().slice(0, 500);
    if (question.length < 2 || this.busy()) return;
    const generation = this.generation;
    const history = this.turns()
      .filter((t) => !t.notice)
      .slice(-6)
      .map(({ role, content }) => ({ role, content: content.slice(0, 2000) }));
    this.turns.update((list) => [...list, { role: 'user', content: question }]);
    if (this.input) this.input.nativeElement.value = '';
    this.busy.set(true);
    this.scrollToEnd();
    this.http.post<AskResponse>(`${this.api}/ask`, { question, history })
      .pipe(timeout(60000), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          if (generation !== this.generation) return;
          const notice = res.status !== 'OK';
          if (res.status === 'AI_NOT_CONFIGURED' || res.status === 'DISABLED') this.unavailable.set(res.answer);
          this.push({ role: 'assistant', content: res.answer, citations: res.citations || [], actions: res.actions || [], notice });
        },
        error: (err: HttpErrorResponse | Error) => { if(generation === this.generation) this.push({ role: 'assistant', content: this.errorText(err), notice: true }); },
      });
  }

  openCitation(c: AskCitation): void {
    const target = citationRoute(this.portal(), c);
    void this.router.navigate(target.path, target.queryParams ? { queryParams: target.queryParams } : undefined);
    // On narrow screens the panel covers the page: get out of the way.
    if (typeof window !== 'undefined' && window.innerWidth <= 640) this.hide();
  }

  runAction(action: AskAction, operation: 'confirm'|'cancel'): void {
    if(action.busy || action.status || !this.turns().some(t=>t.actions?.includes(action))) return;
    const generation=this.generation;
    this.updateAction(action.id,{busy:true,message:undefined});
    this.http.post<{status:'COMPLETED'|'AWAITING_APPROVAL'|'CANCELLED';summary?:string}>(`${this.api}/actions/${encodeURIComponent(action.id)}/${operation}`,{})
      .pipe(timeout(60000),takeUntilDestroyed(this.destroyRef)).subscribe({
        next:result=>{if(generation===this.generation) this.updateAction(action.id,{busy:false,status:result.status,message:result.summary || 'Action cancelled. No changes were made by this proposal.'});},
        error:(err:HttpErrorResponse)=>{
          if(generation!==this.generation) return;
          const detail=err.error?.message;
          this.updateAction(action.id,{busy:false,message:typeof detail==='string'?detail:'Could not verify the result. Retry this same confirmation to retrieve its status without repeating the action.'});
        },
      });
  }

  private updateAction(id:string,patch:Partial<AskAction>):void {
    this.turns.update(turns=>turns.map(turn=>({...turn,actions:turn.actions?.map(a=>a.id===id?{...a,...patch}:a)})));
  }

  private push(turn: AskTurn): void {
    this.busy.set(false);
    this.turns.update((list) => [...list, turn]);
    this.scrollToEnd();
    this.focusInput();
  }

  private errorText(err: HttpErrorResponse | Error): string {
    if (err instanceof HttpErrorResponse) {
      const message = err.error?.message;
      const text = Array.isArray(message) ? message.join(' ') : message;
      if (err.status === 429)
        return typeof text === 'string' && text ? text : 'You are asking too quickly. Please wait a minute and try again.';
      if (err.status === 401 || err.status === 403) return 'Your session does not allow this question. Please sign in again.';
    }
    return "Sorry, I couldn't reach Ask StatCo. Please check your connection and try again.";
  }

  /** Counts of what is waiting on this user; best effort, never blocks asking. */
  private loadBrief(): void {
    if (this.briefLoaded) return;
    this.briefLoaded = true;
    const generation = this.generation;
    this.http.get<{ lines?: AskBriefLine[] }>(`${this.api}/brief`)
      .pipe(timeout(15000), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          // A reply that arrives after a reset belongs to the previous user.
          if (generation !== this.generation) { this.briefLoaded = false; return; }
          this.brief.set((res?.lines || []).filter((l) => l.total > 0));
        },
        error: () => { this.briefLoaded = false; },
      });
  }

  private reset(): void {
    this.brief.set([]);
    this.briefLoaded = false;
    this.generation++;
    this.turns.set([]);
    this.busy.set(false);
    this.open.set(false);
    this.unavailable.set(null);
    this.statusChecked = false;
  }

  private focusInput(): void {
    setTimeout(() => this.input?.nativeElement.focus());
  }

  private scrollToEnd(): void {
    setTimeout(() => {
      const el = this.scroller?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }
}
