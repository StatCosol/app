import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subject } from 'rxjs';
import { takeUntil, finalize, timeout } from 'rxjs/operators';

import { AiApiService, AuditObservation } from '../../../core/ai-api.service';
import { AuditsService } from '../../../core/audits.service';
import { AuditorObservationsService } from '../../../core/auditor-observations.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { FilterOptionsService } from '../../../shared/filters/services/filter-options.service';
import { ClientOption } from '../../../shared/filters/models/filter.model';
import {
  PageHeaderComponent,
  LoadingSpinnerComponent,
  EmptyStateComponent,
  ActionButtonComponent,
  StatusBadgeComponent,
  ModalComponent,
} from '../../../shared/ui';

@Component({
  selector: 'app-auditor-ai-audit',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    PageHeaderComponent,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    ActionButtonComponent,
    StatusBadgeComponent,
    ModalComponent,
  ],
  template: `
    <div class="max-w-7xl mx-auto px-4 sm:px-6 py-6">
      <ui-page-header
        eyebrow="AUDITXPERT AI"
        title="AI Audit Insights"
        subtitle="Draft an observation from a finding, then add it to the audit. Drafts are reviewed by CRM or CCO.">
        <div slot="actions" class="flex items-center gap-3">
          <ui-button variant="secondary" size="sm" [disabled]="loading" (clicked)="loadObservations()" icon="refresh">Refresh</ui-button>
          <ui-button variant="primary" size="sm" (clicked)="showGenerate = !showGenerate">
            {{ showGenerate ? 'Cancel' : '+ Generate Observation' }}
          </ui-button>
        </div>
      </ui-page-header>

      <!-- Generate Observation Form -->
      @if (showGenerate) {
<div class="bg-amber-50 border border-amber-200 rounded-xl p-6 mb-6 shadow-sm">
        <h3 class="text-lg font-semibold text-amber-900 mb-4">Draft an observation</h3>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Client *</label>
            <select [(ngModel)]="genForm.clientId" (ngModelChange)="onClientChange()"
                    class="w-full rounded-lg border-gray-300 shadow-sm focus:ring-amber-500 focus:border-amber-500 text-sm">
              <option value="">Select client...</option>
              @for (c of clients; track c) {
<option [value]="c.id">{{ c.name }}</option>
}
            </select>
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Finding Type</label>
            <select [(ngModel)]="genForm.findingType"
                    class="w-full rounded-lg border-gray-300 shadow-sm focus:ring-amber-500 focus:border-amber-500 text-sm">
              <option value="">Select type...</option>
              <option value="NON_COMPLIANCE">Non-Compliance</option>
              <option value="PROCESS_GAP">Process Gap</option>
              <option value="DOCUMENTATION_ISSUE">Documentation Issue</option>
              <option value="SAFETY_VIOLATION">Safety Violation</option>
              <option value="WAGE_DISCREPANCY">Wage Discrepancy</option>
              <option value="REGISTRATION_LAPSE">Registration Lapse</option>
              <option value="OTHER">Other</option>
            </select>
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Applicable State</label>
            <input type="text" [(ngModel)]="genForm.applicableState" placeholder="e.g. Maharashtra, Karnataka"
                   class="w-full rounded-lg border-gray-300 shadow-sm focus:ring-amber-500 focus:border-amber-500 text-sm" />
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1" for="ai-audit-audit">Audit (optional)</label>
            <select id="ai-audit-audit" [(ngModel)]="genForm.auditId" [disabled]="!genForm.clientId || auditsLoading"
                    class="w-full rounded-lg border-gray-300 shadow-sm focus:ring-amber-500 focus:border-amber-500 text-sm">
              <option value="">{{ !genForm.clientId ? 'Select a client first' : auditsLoading ? 'Loading audits…' : clientAudits.length ? 'Not linked to an audit' : 'No audits assigned to you for this client' }}</option>
              @for (a of clientAudits; track a.id) {
<option [value]="a.id">{{ auditLabel(a) }}</option>
}
            </select>
            <p class="text-xs text-gray-500 mt-1">A draft linked to an audit can be added to that audit as an observation.</p>
          </div>
        </div>
        <div class="mb-4">
          <label class="block text-sm font-medium text-gray-700 mb-1">Finding Description *</label>
          <textarea [(ngModel)]="genForm.findingDescription" rows="3"
                    placeholder="Describe the finding, process flow issue, or non-compliance observed..."
                    class="w-full rounded-lg border-gray-300 shadow-sm focus:ring-amber-500 focus:border-amber-500 text-sm"></textarea>
        </div>
        <div class="flex justify-end">
          <ui-button variant="primary" [disabled]="generating || !genForm.clientId || !genForm.findingDescription"
                     (clicked)="generate()" icon="document-plus" [iconOnly]="false" label="Generate Observation">
            {{ generating ? 'Generating...' : 'Generate Observation' }}
          </ui-button>
        </div>
      </div>
}

      @if (loading) {
<ui-loading-spinner size="lg" class="py-16 block"></ui-loading-spinner>
}

      <!-- Observations List -->
      @if (!loading) {
<div class="space-y-4">
        @if (observations.length === 0) {
<div>
          <ui-empty-state
            title="No Observations Yet"
            message="Use the Generate button to draft an observation from a finding.">
          </ui-empty-state>
        </div>
}

        @for (obs of observations; track trackObs($index, obs)) {
<div
             class="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
          <div class="p-6">
            <div class="flex items-start justify-between mb-3">
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 mb-1">
                  <h3 class="font-semibold text-gray-900">{{ displayTitle(obs) }}</h3>
                  <ui-status-badge [status]="obs.status"></ui-status-badge>
                  @if (!isTemplate(obs)) {
                  <span class="px-2 py-0.5 text-xs font-medium rounded"
                        [ngClass]="{
                          'bg-red-100 text-red-700': obs.riskRating === 'CRITICAL' || obs.riskRating === 'HIGH',
                          'bg-yellow-100 text-yellow-700': obs.riskRating === 'MEDIUM',
                          'bg-green-100 text-green-700': obs.riskRating === 'LOW'
                        }">{{ obs.riskRating }}</span>
                  }
                </div>
                <p class="text-sm text-gray-500">
                  @if (obs.findingType) { {{ humanize(obs.findingType) }} · }{{ obs.createdAt | date:'mediumDate' }}
                  @if (obs.applicableState) {
<span> · {{ stateName(obs.applicableState) }}</span>
}
                </p>
              </div>
              <div class="flex gap-2 shrink-0">
                <ui-button variant="ghost" size="sm" (clicked)="selectObs(obs)" icon="eye" [iconOnly]="true" label="View">View</ui-button>
              </div>
            </div>

            <!-- Finding Description -->
            <div class="bg-gray-50 rounded-lg p-3 mb-3">
              <p class="text-xs font-semibold text-gray-500 mb-1">FINDING</p>
              <p class="text-sm text-gray-700">{{ obs.findingDescription }}</p>
            </div>

            @if (isTemplate(obs)) {
<p class="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3 mb-3" role="note">
              No AI analysis was available for this finding. The text below is a starting template only: the risk, legal reference, consequence and corrective action have not been assessed.
            </p>
}

            <!-- Generated Observation -->
            @if (obs.observationText) {
<div class="bg-amber-50 rounded-lg p-3 mb-3">
              <p class="text-xs font-semibold text-amber-600 mb-1">{{ sourceHeading(obs) }}</p>
              <p class="text-sm text-gray-800 whitespace-pre-line">{{ obs.observationText }}</p>
            </div>
}

            @if (!isPlaceholderTemplate(obs)) {
            <div class="grid grid-cols-1 md:grid-cols-4 gap-4 text-sm">
              @if (obs.sectionReference) {
<div>
                <p class="text-xs text-gray-500 font-medium">Legal Reference</p>
                <p class="text-gray-800 font-medium">{{ obs.sectionReference }}</p>
              </div>
}
              @if (obs.consequence) {
<div>
                <p class="text-xs text-gray-500 font-medium">Consequence</p>
                <p class="text-gray-800">{{ obs.consequence }}</p>
              </div>
}
              @if (obs.fineEstimationMin !== null && obs.fineEstimationMin !== undefined) {
<div>
                <p class="text-xs text-gray-500 font-medium">Fine Estimate</p>
                <p class="text-red-600 font-medium">₹{{ obs.fineEstimationMin | number:'1.0-0' }} – ₹{{ obs.fineEstimationMax | number:'1.0-0' }}</p>
              </div>
}
              @if (obs.correctiveAction && !isTemplate(obs)) {
<div>
                <p class="text-xs text-gray-500 font-medium">Corrective Action</p>
                <p class="text-gray-800">{{ obs.correctiveAction }}</p>
              </div>
}
            </div>
            }

            @if (obs.confidenceScore && !isTemplate(obs)) {
<div class="mt-3 flex items-center gap-2">
              <span class="text-xs text-gray-500">AI Confidence:</span>
              <div class="w-24 h-2 bg-gray-200 rounded-full">
                <div class="h-2 rounded-full bg-amber-500" [style.width.%]="confidencePercent(obs.confidenceScore)"></div>
              </div>
              <span class="text-xs text-gray-600">{{ confidencePercent(obs.confidenceScore) }}%</span>
            </div>
}

            <div class="mt-4 flex flex-wrap items-center gap-3">
              @if (addedAudit(obs); as audit) {
                <span class="text-sm text-emerald-700">Added to the audit as an observation.</span>
                <a class="text-sm font-semibold underline text-emerald-800" [routerLink]="['/auditor/audits', audit, 'workspace']">Open the audit to complete it</a>
              } @else if (obs.auditId) {
                <ui-button variant="secondary" size="sm" [disabled]="addingId === obs.id" (clicked)="addToAudit(obs)">
                  {{ addingId === obs.id ? 'Adding…' : 'Add to audit as an observation' }}
                </ui-button>
              } @else {
                <span class="text-xs text-gray-500">Not linked to an audit. To use it in one, draft it again with the audit selected.</span>
              }
            </div>
          </div>
        </div>
}
      </div>
}

      <!-- Detail Modal -->
      @if (selectedObs) {
<ui-modal [isOpen]="!!selectedObs" size="lg" (closed)="selectedObs = null">
        <div header>
          <h2 class="text-lg font-semibold">{{ displayTitle(selectedObs) }}</h2>
        </div>
        <div body>
          <div class="space-y-4">
            <div class="grid grid-cols-2 gap-4 text-sm">
              <div><span class="text-gray-500">Status:</span> <ui-status-badge [status]="selectedObs.status"></ui-status-badge></div>
              <div><span class="text-gray-500">Risk:</span> <span class="font-medium">{{ isTemplate(selectedObs) ? 'Not assessed' : selectedObs.riskRating }}</span></div>
              <div><span class="text-gray-500">Type:</span> <span>{{ humanize(selectedObs.findingType) }}</span></div>
              <div><span class="text-gray-500">State:</span> <span>{{ selectedObs.applicableState ? stateName(selectedObs.applicableState) : 'N/A' }}</span></div>
              <div><span class="text-gray-500">Timeline:</span> <span>{{ selectedObs.timelineDays ? selectedObs.timelineDays + ' days' : 'Not set' }}</span></div>
              <div><span class="text-gray-500">Source:</span> <span>{{ sourceLabel(selectedObs) }}</span></div>
            </div>
            @if (selectedObs.findingDescription) {
<div>
              <h4 class="font-semibold text-sm mb-1">Finding Description</h4>
              <p class="text-sm text-gray-700 bg-gray-50 rounded p-3">{{ selectedObs.findingDescription }}</p>
            </div>
}
            @if (selectedObs.observationText) {
<div>
              <h4 class="font-semibold text-sm mb-1">{{ isTemplate(selectedObs) ? 'Draft text (no AI analysis)' : 'Observation' }}</h4>
              <p class="text-sm text-gray-700 bg-amber-50 rounded p-3 whitespace-pre-line">{{ selectedObs.observationText }}</p>
            </div>
}
            @if (selectedObs.correctiveAction && !isTemplate(selectedObs)) {
<div>
              <h4 class="font-semibold text-sm mb-1">Corrective Action</h4>
              <p class="text-sm text-gray-700 bg-green-50 rounded p-3">{{ selectedObs.correctiveAction }}</p>
            </div>
}
            @if (selectedObs.stateSpecificRules && !isTemplate(selectedObs)) {
<div>
              <h4 class="font-semibold text-sm mb-1">State-Specific Rules</h4>
              <p class="text-sm text-gray-700 bg-yellow-50 rounded p-3">{{ selectedObs.stateSpecificRules }}</p>
            </div>
}
            @if (selectedObs.auditorNotes) {
<div>
              <h4 class="font-semibold text-sm mb-1">Review Notes</h4>
              <p class="text-sm text-gray-700 bg-brand-50 rounded p-3">{{ selectedObs.auditorNotes }}</p>
            </div>
}
          </div>
        </div>
      </ui-modal>
}
    </div>
  `,
})
export class AuditorAiAuditComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  loading = true;
  generating = false;
  showGenerate = false;
  observations: AuditObservation[] = [];
  selectedObs: AuditObservation | null = null;
  clients: ClientOption[] = [];
  /** Audits assigned to this auditor for the client chosen in the form. */
  clientAudits: any[] = [];
  auditsLoading = false;
  addingId = '';
  /** Draft id -> audit it was added to, for this visit to the page. */
  private readonly added = new Map<string, string>();

  genForm = {
    clientId: '',
    auditId: '',
    findingType: '',
    findingDescription: '',
    applicableState: '',
  };

  constructor(
    private ai: AiApiService,
    private cdr: ChangeDetectorRef,
    private toast: ToastService,
    private filterOptions: FilterOptionsService,
    private observationsApi: AuditorObservationsService,
    private audits: AuditsService,
  ) {}

  ngOnInit(): void {
    this.loadObservations();
    this.filterOptions.auditorClients()
      .pipe(takeUntil(this.destroy$), timeout(8000))
      .subscribe({
        next: (rows) => { this.clients = rows ?? []; this.cdr.markForCheck(); },
        error: () => { this.toast.error('Failed to load clients list.'); },
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadObservations(): void {
    this.loading = true;
    this.cdr.markForCheck();

    this.ai.listAuditObservations()
      .pipe(
        takeUntil(this.destroy$),
        timeout(10000),
        finalize(() => {
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (obs) => {
          this.observations = obs ?? [];
          this.cdr.markForCheck();
        },
        error: () => {
          this.toast.error('Failed to load observations.');
          this.cdr.markForCheck();
        },
      });
  }

  generate(): void {
    const findingDescription = this.genForm.findingDescription.trim();
    if (this.generating || !this.genForm.clientId || !findingDescription) return;
    this.generating = true;
    this.cdr.markForCheck();

    const params: any = {
      clientId: this.genForm.clientId,
      findingDescription,
    };
    if (this.genForm.auditId) params.auditId = this.genForm.auditId;
    if (this.genForm.findingType) params.findingType = this.genForm.findingType;
    if (this.genForm.applicableState) params.applicableState = this.genForm.applicableState;

    this.ai.generateAuditObservation(params)
      .pipe(
        takeUntil(this.destroy$),
        timeout(30000),
        finalize(() => {
          this.generating = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (obs) => {
          this.observations.unshift(obs);
          this.showGenerate = false;
          this.genForm = { clientId: '', auditId: '', findingType: '', findingDescription: '', applicableState: '' };
          this.clientAudits = [];
          if (this.isTemplate(obs)) this.toast.info('No AI analysis was available. A starting template was saved: complete it yourself.');
          else this.toast.success('Draft observation ready. Check it against the evidence before using it.');
          this.cdr.markForCheck();
        },
        error: (err) => {
          const message = err?.error?.message;
          this.toast.error(typeof message === 'string' && message ? message : 'Failed to generate observation.');
          this.cdr.markForCheck();
        },
      });
  }

  /** No model recorded means no AI or library result: the server's plain template. */
  isTemplate(obs: AuditObservation | null | undefined): boolean {
    return !String(obs?.aiModel || '').trim();
  }

  /**
   * Templates saved before the fix carry a placeholder section, a fixed fine
   * range and boilerplate steps that were never assessed: do not show them.
   */
  isPlaceholderTemplate(obs: AuditObservation | null | undefined): boolean {
    return this.isTemplate(obs) && /applicable section under relevant labour law/i.test(String(obs?.sectionReference || ''));
  }

  sourceLabel(obs: AuditObservation | null | undefined): string {
    const model = String(obs?.aiModel || '').trim();
    if (!model) return 'Template, no AI analysis';
    return model.startsWith('library:') ? 'Approved remark library' : `AI (${model})`;
  }

  sourceHeading(obs: AuditObservation): string {
    const model = String(obs?.aiModel || '').trim();
    if (!model) return 'DRAFT TEXT · NO AI ANALYSIS';
    return model.startsWith('library:') ? 'FROM THE APPROVED REMARK LIBRARY' : 'AI DRAFT';
  }

  auditLabel(audit: any): string {
    const code = audit?.auditCode || audit?.audit_code || 'Audit';
    const branch = audit?.branchName || audit?.branch?.branchName || audit?.branch_name || '';
    const type = this.humanize(audit?.auditType || audit?.audit_type || '');
    return [code, branch, type].filter(Boolean).join(' · ');
  }

  onClientChange(): void {
    this.genForm.auditId = '';
    this.clientAudits = [];
    const clientId = this.genForm.clientId;
    if (!clientId) return;
    this.auditsLoading = true;
    this.audits.auditorListAllAudits('ACTUAL', { clientId })
      .pipe(takeUntil(this.destroy$), timeout(10000), finalize(() => { this.auditsLoading = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (rows: any[]) => {
          if (this.genForm.clientId !== clientId) return;
          this.clientAudits = (rows || []).filter((a: any) => String(a?.clientId || a?.client_id || clientId) === clientId);
        },
        error: () => this.toast.error('Failed to load the audits for this client.'),
      });
  }

  addedAudit(obs: AuditObservation): string | null {
    return this.added.get(obs.id) || null;
  }

  /** Copies the draft into its audit as an observation; the auditor completes it there. */
  addToAudit(obs: AuditObservation): void {
    if (!obs?.auditId || this.addingId || this.added.has(obs.id)) return;
    const auditId = obs.auditId;
    const text = (value: string | null | undefined) => String(value || '').trim() || undefined;
    const risk = String(obs.riskRating || '').toUpperCase();
    this.addingId = obs.id;
    this.cdr.markForCheck();
    this.observationsApi
      .create({
        auditId,
        observation: this.displayTitle(obs).replace(/^Non-Compliance:\s*/i, '') || obs.findingDescription,
        elaboration: text(obs.observationText),
        clause: this.isPlaceholderTemplate(obs) ? undefined : text(obs.sectionReference),
        consequences: this.isPlaceholderTemplate(obs) ? undefined : text(obs.consequence),
        // Older templates carry the same boilerplate steps and state text even
        // where the section is a real coded one; a template never supplies these.
        recommendation: this.isTemplate(obs) ? undefined : text(obs.correctiveAction),
        complianceRequirements: this.isTemplate(obs) ? undefined : text(obs.stateSpecificRules),
        // A template carries no assessed risk; the auditor sets it in the audit.
        risk: !this.isTemplate(obs) && ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(risk) ? risk : undefined,
      })
      .pipe(takeUntil(this.destroy$), timeout(15000), finalize(() => { this.addingId = ''; this.cdr.markForCheck(); }))
      .subscribe({
        next: () => {
          this.added.set(obs.id, auditId);
          this.toast.success('Added to the audit as an observation. Open the audit to set the risk and recommendation.');
        },
        error: (err) => {
          const message = err?.error?.message;
          this.toast.error(typeof message === 'string' && message ? message : 'Failed to add the observation to the audit.');
        },
      });
  }

  selectObs(obs: AuditObservation): void {
    this.selectedObs = obs;
    this.cdr.markForCheck();
  }

  /** Stored scores are 0-100 (older rows may be 0-1); always show 0-100. */
  confidencePercent(score: number | string | null | undefined): number {
    return aiConfidencePercent(score);
  }

  humanize(code: string | null | undefined): string {
    return humanizeCode(code);
  }

  stateName(state: string | null | undefined): string {
    return titleCaseState(state);
  }

  displayTitle(obs: AuditObservation | null | undefined): string {
    return aiObservationTitle(obs);
  }

  trackObs(_: number, obs: AuditObservation): string {
    return obs.id;
  }
}

export function aiConfidencePercent(score: number | string | null | undefined): number {
  const n = Number(score);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(100, Math.round(n <= 1 ? n * 100 : n));
}

/** NON_COMPLIANCE -> Non-compliance; ordinary text is left alone. */
export function humanizeCode(code: string | null | undefined): string {
  const v = String(code || '').trim();
  if (!/^[A-Z0-9]+(_[A-Z0-9]+)*$/.test(v)) return v;
  const words = v.toLowerCase().split('_').join(' ');
  return (words.charAt(0).toUpperCase() + words.slice(1)).replace(/^Non /, 'Non-');
}

export function titleCaseState(state: string | null | undefined): string {
  const v = String(state || '').trim();
  if (!v || v !== v.toLowerCase()) return v;
  return v.replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

/** Older fallback titles read "Non-Compliance: NON_COMPLIANCE"; name the finding instead. */
export function aiObservationTitle(
  obs: { observationTitle?: string | null; findingDescription?: string | null } | null | undefined,
): string {
  const raw = String(obs?.observationTitle || '').trim();
  if (!raw) return 'Observation';
  const [prefix, ...rest] = raw.split(':');
  if (!rest.length) return raw;
  const tail = humanizeCode(rest.join(':').trim());
  const key = (x: string) => x.toLowerCase().replace(/[^a-z]/g, '');
  const finding = String(obs?.findingDescription || '').trim();
  if (key(prefix) === key(tail) && finding) {
    const short = finding.length > 80 ? `${finding.slice(0, 77).trimEnd()}…` : finding;
    return `${prefix.trim()}: ${short}`;
  }
  return `${prefix.trim()}: ${tail}`;
}
