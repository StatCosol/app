import { Component, OnDestroy, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { Subscription } from 'rxjs';
import {
  Lead,
  LeadActivity,
  LeadActivityOutcome,
  LeadActivityType,
  LeadStage,
  SalesService,
} from '../../modules/sales/sales.service';
import { IconComponent, PageHeaderComponent, EmptyStateComponent } from '../../shared/ui';

@Component({
  selector: 'app-sales-lead-detail',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, IconComponent, PageHeaderComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    @if (loading) {
      <div class="space-y-5">
        <div class="h-16 rounded-2xl bg-slate-100 animate-pulse"></div>
        <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div class="h-80 rounded-2xl bg-slate-100 animate-pulse"></div>
          <div class="lg:col-span-2 h-80 rounded-2xl bg-slate-100 animate-pulse"></div>
        </div>
      </div>
    }

    @if (!loading && loadError) {
      <div class="space-y-4">
        <ui-page-header
          eyebrow="SALES PIPELINE"
          title="Lead Detail"
          [breadcrumbs]="[{ label: 'My Pipeline', route: '/sales/dashboard' }, { label: 'Leads', route: '/sales/leads' }, { label: 'Detail' }]" />
        <div role="alert" class="bg-white rounded-2xl border border-red-200 p-8 text-center space-y-3">
          <p class="text-sm font-medium text-red-700">{{ loadError }}</p>
          <button type="button" (click)="reload()"
                  class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition">
            <ui-icon name="refresh" [size]="14" />
            <span>Retry</span>
          </button>
        </div>
      </div>
    }

    @if (!loading && lead) {
      <div class="space-y-5">
        <ui-page-header
          eyebrow="LEAD DETAIL"
          [title]="lead.companyName"
          [subtitle]="(lead.leadNo || 'Lead') + ' · Created ' + (lead.createdAt | date:'mediumDate')"
          [badge]="lead.stage"
          [badgeTone]="lead.stage === 'WON' ? 'emerald' : (lead.stage === 'LOST' ? 'red' : 'sky')"
          [breadcrumbs]="[{ label: 'My Pipeline', route: '/sales/dashboard' }, { label: 'Leads', route: '/sales/leads' }, { label: lead.companyName }]">
          <button type="button" (click)="reload()"
                  class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shadow-xs transition">
            <ui-icon name="refresh" [size]="14" />
            <span>Refresh</span>
          </button>
        </ui-page-header>

        @if (actionError) {
          <div role="alert" class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {{ actionError }}
          </div>
        }

        <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <!-- Lead summary -->
          <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4 lg:col-span-1">
            <div class="rounded-xl bg-gradient-to-br from-[#0A1F44] to-[#15386E] p-4 text-white">
              <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-300">Estimated Deal Value</p>
              <p class="text-2xl font-bold mt-1">₹ {{ +lead.estimatedValue | number:'1.0-0' }}</p>
              <p class="text-xs text-slate-300 mt-0.5">{{ lead.probability }}% win probability</p>
            </div>

            <div>
              <h3 class="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2.5">Lead Information</h3>
              <dl class="text-sm space-y-2">
                <div class="flex justify-between gap-2">
                  <dt class="text-slate-500">Contact</dt>
                  <dd class="font-medium text-slate-900 text-right">
                    {{ lead.contactName || '—' }}@if (lead.designation) { <span class="text-slate-500 font-normal"> ({{ lead.designation }})</span> }
                  </dd>
                </div>
                <div class="flex justify-between gap-2">
                  <dt class="text-slate-500">Phone</dt>
                  <dd class="font-medium text-slate-800 text-right">{{ lead.contactPhone || '—' }}</dd>
                </div>
                <div class="flex justify-between gap-2">
                  <dt class="text-slate-500">Email</dt>
                  <dd class="font-medium text-slate-800 text-right break-all">{{ lead.contactEmail || '—' }}</dd>
                </div>
                <div class="flex justify-between gap-2">
                  <dt class="text-slate-500">Industry</dt>
                  <dd class="text-slate-800 text-right">{{ lead.industry || '—' }}</dd>
                </div>
                <div class="flex justify-between gap-2">
                  <dt class="text-slate-500">Location</dt>
                  <dd class="text-slate-800 text-right">{{ lead.city || '—' }}@if (lead.state) { <span>, {{ lead.state }}</span> }</dd>
                </div>
                <div class="flex justify-between gap-2">
                  <dt class="text-slate-500">Employees</dt>
                  <dd class="text-slate-800 text-right">{{ lead.employeeCount ?? '—' }}</dd>
                </div>
                <div class="flex justify-between gap-2">
                  <dt class="text-slate-500">Source</dt>
                  <dd class="text-slate-800 text-right">{{ lead.source }}@if (lead.sourceDetail) { <span> · {{ lead.sourceDetail }}</span> }</dd>
                </div>
                <div class="flex justify-between gap-2">
                  <dt class="text-slate-500">Expected close</dt>
                  <dd class="text-slate-800 text-right">{{ lead.expectedCloseDate || '—' }}</dd>
                </div>
                <div class="flex justify-between gap-2">
                  <dt class="text-slate-500">Next follow-up</dt>
                  <dd class="text-right font-medium" [class.text-red-600]="isOverdue(lead.nextFollowupAt)">
                    {{ lead.nextFollowupAt ? (lead.nextFollowupAt | date:'medium') : '—' }}
                  </dd>
                </div>
              </dl>
              @if (lead.description) {
                <div class="text-xs text-slate-600 mt-3 pt-3 border-t border-slate-100 leading-relaxed">{{ lead.description }}</div>
              }
            </div>

            <div class="border-t border-slate-100 pt-3.5 space-y-1.5">
              <label class="block text-[11px] font-bold uppercase tracking-wider text-slate-500">Pipeline Stage</label>
              <select [(ngModel)]="newStage" (change)="updateStage()" class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none">
                @for (s of stages; track s) {
                  <option [value]="s">{{ s.replace('_', ' ') }}</option>
                }
              </select>
            </div>
          </div>

          <!-- Activity log + add -->
          <div class="lg:col-span-2 space-y-5">
            <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5">
              <h3 class="text-base font-bold text-slate-900 mb-3">Log Activity</h3>
              <form (submit)="$event.preventDefault(); logActivity()" class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <div>
                  <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Type</label>
                  <select [(ngModel)]="act.activityType" name="activityType" class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none">
                    @for (t of activityTypes; track t) {
                      <option [value]="t">{{ t }}</option>
                    }
                  </select>
                </div>
                <div>
                  <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Outcome</label>
                  <select [(ngModel)]="act.outcome" name="outcome" class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none">
                    <option [ngValue]="undefined">—</option>
                    @for (o of outcomes; track o) {
                      <option [value]="o">{{ o.replace('_', ' ') }}</option>
                    }
                  </select>
                </div>
                <div class="md:col-span-2">
                  <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Subject</label>
                  <input [(ngModel)]="act.subject" name="subject" placeholder="Brief summary of the call, meeting, or email..."
                         class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none" />
                </div>
                <div class="md:col-span-2">
                  <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Notes</label>
                  <textarea [(ngModel)]="act.notes" name="notes" rows="2" placeholder="Next steps, objections, or client feedback..."
                            class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none"></textarea>
                </div>
                <div>
                  <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Next follow-up</label>
                  <input [(ngModel)]="act.nextFollowupAt" name="nextFollowupAt" type="datetime-local" class="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none" />
                </div>
                <div class="flex items-end justify-end">
                  <button type="submit" [disabled]="logging" class="standard-action px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl shadow-sm transition disabled:opacity-50">
                    {{ logging ? 'Saving…' : 'Log Activity' }}
                  </button>
                </div>
              </form>
            </div>

            <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
              <div class="px-5 py-3.5 border-b border-slate-200/80 flex items-center justify-between bg-slate-50/70">
                <h3 class="text-sm font-bold text-slate-900">Activity Timeline</h3>
                <span class="text-xs font-semibold text-slate-500">{{ activities.length }} logged</span>
              </div>
              @if (activities.length === 0) {
                <ui-empty-state
                  title="No activities logged yet"
                  description="Record your first call, email, or meeting above to start tracking engagement." />
              } @else {
                <ul class="divide-y divide-slate-100">
                  @for (a of activities; track a.id) {
                    <li class="px-5 py-4 hover:bg-slate-50/50 transition-colors">
                      <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                          <div class="flex flex-wrap items-center gap-2">
                            <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-brand-50 text-brand-700">{{ a.activityType }}</span>
                            @if (a.outcome) {
                              <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700">{{ a.outcome }}</span>
                            }
                          </div>
                          @if (a.subject) {
                            <div class="text-sm font-semibold text-slate-800 mt-1.5">{{ a.subject }}</div>
                          }
                          @if (a.notes) {
                            <div class="text-xs text-slate-600 mt-1 whitespace-pre-line leading-relaxed">{{ a.notes }}</div>
                          }
                        </div>
                        <div class="text-xs text-slate-500 text-right shrink-0">
                          <div>{{ a.occurredAt | date:'medium' }}</div>
                          @if (a.nextFollowupAt) {
                            <div class="text-emerald-700 font-medium mt-0.5">Next: {{ a.nextFollowupAt | date:'short' }}</div>
                          }
                        </div>
                      </div>
                    </li>
                  }
                </ul>
              }
            </div>
          </div>
        </div>
      </div>
    }
  `,
})
export class SalesLeadDetailComponent implements OnInit, OnDestroy {
  loading = true;
  loadError = '';
  actionError = '';
  lead: Lead | null = null;
  activities: LeadActivity[] = [];
  newStage: LeadStage = 'NEW';
  logging = false;
  private leadId = '';
  private loadSub?: Subscription;
  private activitiesSub?: Subscription;

  stages: LeadStage[] = ['NEW','CONTACTED','QUALIFIED','PROPOSAL_SENT','NEGOTIATION','AGREEMENT_SENT','WON','LOST','ON_HOLD'];
  activityTypes: LeadActivityType[] = ['CALL','EMAIL','WHATSAPP','MEETING','PROPOSAL','AGREEMENT','NOTE'];
  outcomes: LeadActivityOutcome[] = ['NO_ANSWER','INTERESTED','NOT_INTERESTED','FOLLOW_UP','PROPOSAL_SENT','AGREEMENT_SIGNED','DECLINED','OTHER'];

  act: {
    activityType: LeadActivityType;
    outcome?: LeadActivityOutcome;
    subject?: string;
    notes?: string;
    nextFollowupAt?: string;
  } = { activityType: 'CALL' };

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private svc: SalesService,
  ) {}

  ngOnInit(): void {
    this.leadId = this.route.snapshot.paramMap.get('id') || '';
    this.reload();
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.activitiesSub?.unsubscribe();
  }

  reload(): void {
    if (!this.leadId) return;
    this.load(this.leadId);
  }

  private load(id: string): void {
    this.loadSub?.unsubscribe();
    this.activitiesSub?.unsubscribe();
    this.loading = true;
    this.loadError = '';
    this.actionError = '';
    this.loadSub = this.svc.get(id).subscribe({
      next: (l) => {
        this.lead = l;
        this.newStage = l.stage;
        this.loading = false;
        this.activitiesSub = this.svc.listActivities(id).subscribe({
          next: (a) => { this.activities = a; },
          error: () => { this.actionError = 'Could not load activity history.'; },
        });
      },
      error: () => {
        this.lead = null;
        this.loading = false;
        this.loadError = 'Could not load this lead. Check your access or connection and retry.';
      },
    });
  }

  logActivity(): void {
    if (!this.lead) return;
    this.logging = true;
    this.actionError = '';
    const body: any = { ...this.act };
    if (body.nextFollowupAt) body.nextFollowupAt = new Date(body.nextFollowupAt).toISOString();
    this.svc.addActivity(this.lead.id, body).subscribe({
      next: () => {
        this.logging = false;
        this.act = { activityType: 'CALL' };
        this.load(this.lead!.id);
      },
      error: () => {
        this.logging = false;
        this.actionError = 'Could not save activity. Please try again.';
      },
    });
  }

  updateStage(): void {
    if (!this.lead || this.newStage === this.lead.stage) return;
    const prevStage = this.lead.stage;
    this.actionError = '';
    this.svc.update(this.lead.id, { stage: this.newStage }).subscribe({
      next: (l) => { this.lead = l; },
      error: () => {
        this.newStage = prevStage;
        this.actionError = 'Could not update lead stage. Please try again.';
      },
    });
  }

  stageClass(stage: LeadStage): string {
    const map: Record<LeadStage, string> = {
      NEW: 'bg-brand-50 text-brand-700',
      CONTACTED: 'bg-cyan-50 text-cyan-700',
      QUALIFIED: 'bg-violet-50 text-violet-700',
      PROPOSAL_SENT: 'bg-amber-50 text-amber-700',
      NEGOTIATION: 'bg-orange-50 text-orange-700',
      AGREEMENT_SENT: 'bg-yellow-50 text-yellow-700',
      WON: 'bg-emerald-100 text-emerald-800',
      LOST: 'bg-rose-50 text-rose-700',
      ON_HOLD: 'bg-slate-100 text-slate-700',
    };
    return map[stage];
  }

  isOverdue(d: string | null): boolean {
    return !!d && new Date(d).getTime() <= Date.now();
  }
}
