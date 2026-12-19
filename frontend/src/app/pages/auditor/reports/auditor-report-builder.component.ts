import { AuditFilePreviewComponent, AuditFilePreview } from '../../../shared/files/components/audit-file-preview.component';
import { IconComponent } from '../../../shared/ui/icon/icon.component';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  HostListener,
  OnDestroy,
  OnInit,
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { Observable, Subject, forkJoin, of } from 'rxjs';
import { catchError, finalize, switchMap, takeUntil } from 'rxjs/operators';

import {
  AuditorReportDraft,
  AuditorReportVersion,
  AuditsService,
} from '../../../core/audits.service';
import { AuditorObservationsService } from '../../../core/auditor-observations.service';
import { AuditCopilotService, CopilotSummaryDraft } from '../../../core/audit-copilot.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { AuditContextComponent } from '../audit-context.component';
import { auditContext } from '../audit-context';

@Component({
  standalone: true,
  selector: 'app-auditor-report-builder',
  imports: [AuditFilePreviewComponent, IconComponent, FormsModule, RouterModule, AuditContextComponent],
  templateUrl: './auditor-report-builder.component.html',
  styleUrls: ['./auditor-report-builder.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuditorReportBuilderComponent implements OnInit, OnDestroy {
  preview: AuditFilePreview | null = null;
  private readonly destroy$ = new Subject<void>();

  loading = true;
  saving = false;
  exporting = false;
  auditId = '';

  audit: any | null = null;
  observations: any[] = [];
  draft: AuditorReportDraft | null = null;
  private savedFingerprint: string | null = null;
  // AI co-pilot summary: a suggestion until the report is saved with it.
  summaryDraft: CopilotSummaryDraft | null = null;
  summaryDrafting = false;
  private insertedSummaryId: string | null = null;

  private reportPayload() {
    const draft = this.draft!;
    return { version: draft.version, executiveSummary: draft.executiveSummary, scope: draft.scope,
      methodology: draft.methodology, findings: draft.findings, recommendations: draft.recommendations,
      selectedObservationIds: [...draft.selectedObservationIds] };
  }

  get hasUnsavedChanges(): boolean {
    return !!this.draft && this.savedFingerprint !== null && JSON.stringify(this.reportPayload()) !== this.savedFingerprint;
  }

  canLeave(): boolean {
    if (this.saving) return false;
    return !this.hasUnsavedChanges || window.confirm('Leave without saving your report changes?');
  }

  @HostListener('window:beforeunload', ['$event'])
  beforeUnload(event: BeforeUnloadEvent): void {
    if (this.hasUnsavedChanges || this.saving) { event.preventDefault(); event.returnValue = ''; }
  }

  private rememberSavedDraft(): void {
    this.savedFingerprint = JSON.stringify(this.reportPayload());
  }

  constructor(
    private readonly route: ActivatedRoute,
    private readonly auditsApi: AuditsService,
    private readonly observationsApi: AuditorObservationsService,
    private readonly toast: ToastService,
    private readonly cdr: ChangeDetectorRef,
    // Optional so hand-built specs need not supply it; DI always provides it.
    private readonly copilotApi?: AuditCopilotService,
  ) {}

  ngOnInit(): void {
    this.auditId = this.route.snapshot.paramMap.get('auditId') || '';
    if (!this.auditId) {
      this.loading = false;
      this.toast.error('Missing audit id for report builder');
      return;
    }
    this.loadBuilder();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  get auditClosed(): boolean {
    return ['COMPLETED', 'CLOSED', 'CANCELLED'].includes(String(this.audit?.status || '').toUpperCase());
  }

  get editBlockedReason(): string {
    if (this.auditClosed) return 'This audit is completed, closed or cancelled. Its report is read-only.';
    if (this.draft?.held) return 'Report is on hold. Editing and reopening are unavailable.';
    return 'Report is already finalized';
  }

  get canEdit(): boolean {
    return !!this.draft && !this.saving && !this.auditClosed && !this.draft.held && this.draft.stage === 'DRAFT';
  }

  get selectedCount(): number {
    if (!this.draft) return 0;
    return this.draft.selectedObservationIds.length;
  }

  get finalLockedText(): string {
    if (!this.draft) return '-';
    return this.draft.stage === 'FINAL'
      ? `Finalized on ${this.formatDate(this.draft.finalizedAt)}`
      : 'Draft mode';
  }

  get canExportFinal(): boolean {
    return !!this.draft && this.draft.stage === 'FINAL';
  }

  get canReopen(): boolean {
    return !!this.draft && !this.auditClosed && !this.draft.held && this.draft.stage === 'FINAL' && this.draft.status === 'SUBMITTED';
  }

  get reportGuardrails(): Array<{ label: string; passed: boolean; detail: string }> {
    if (!this.draft) return [];
    return [
      {
        label: 'Executive Summary',
        passed: this.draft.executiveSummary.trim().length >= 20,
        detail:
          this.draft.executiveSummary.trim().length >= 20
            ? 'Summary coverage looks sufficient'
            : 'Add at least 20 characters in executive summary',
      },
      {
        label: 'Scope',
        passed: this.draft.scope.trim().length >= 10,
        detail:
          this.draft.scope.trim().length >= 10
            ? 'Scope section captured'
            : 'Add at least 10 characters in scope',
      },
      {
        label: 'Methodology',
        passed: this.draft.methodology.trim().length >= 10,
        detail:
          this.draft.methodology.trim().length >= 10
            ? 'Methodology captured'
            : 'Add at least 10 characters in methodology',
      },
      {
        label: 'Findings',
        passed: this.draft.findings.trim().length >= 20,
        detail:
          this.draft.findings.trim().length >= 20
            ? 'Findings section ready'
            : 'Add at least 20 characters in findings',
      },
      {
        label: 'Recommendations',
        passed: this.draft.recommendations.trim().length >= 20,
        detail:
          this.draft.recommendations.trim().length >= 20
            ? 'Recommendations section ready'
            : 'Add at least 20 characters in recommendations',
      },
      {
        label: 'Observation Selection',
        passed: (this.selectedCount > 0 || this.observations.length === 0),
        detail: (this.selectedCount > 0 || this.observations.length === 0) ? `${this.selectedCount} observations selected` : 'Select at least one observation',
      },
    ];
  }

  get canFinalize(): boolean {
    return this.canEdit && this.reportGuardrails.every((item) => item.passed);
  }

  get finalizeGuardReason(): string {
    if (!this.draft) return 'Report draft unavailable';
    if (!this.canEdit) return this.editBlockedReason;
    const firstBlocker = this.reportGuardrails.find((item) => !item.passed);
    return firstBlocker ? firstBlocker.detail : '';
  }

  get reportTimeline(): Array<{ label: string; at: string | null; detail: string }> {
    if (!this.draft) return [];
    return [
      {
        label: 'Draft Saved',
        at: this.draft.updatedAt,
        detail: this.draft.updatedAt ? `Last draft update (${this.draft.version})` : 'Draft not saved yet',
      },
      {
        label: 'Finalized',
        at: this.draft.finalizedAt,
        detail: this.draft.finalizedAt ? 'Report submitted for CRM review' : 'Not finalized',
      },
    ];
  }

  isSelected(obs: any): boolean {
    if (!this.draft) return false;
    return this.draft.selectedObservationIds.includes(String(obs.id));
  }

  toggleObservation(obs: any): void {
    if (!this.draft || !this.canEdit) return;
    const id = String(obs.id);
    if (this.draft.selectedObservationIds.includes(id)) {
      this.draft.selectedObservationIds = this.draft.selectedObservationIds.filter((x) => x !== id);
    } else {
      this.draft.selectedObservationIds = [...this.draft.selectedObservationIds, id];
    }
  }

  switchVersion(version: AuditorReportVersion): void {
    if (!this.draft || !this.canEdit) return;
    this.draft.version = version;
  }

  importSelectedObservations(): void {
    if (!this.draft || !this.canEdit) return;
    const selected = this.observations.filter((o) =>
      this.draft!.selectedObservationIds.includes(String(o.id)),
    );
    if (!selected.length) {
      this.toast.warning('Select observations to import');
      return;
    }

    const findings = selected
      .map((o, idx) => `${idx + 1}. ${o.observation || '-'} (Risk: ${o.risk || 'LOW'})`)
      .join('\n');
    const recommendations = selected
      .map((o, idx) => `${idx + 1}. ${o.recommendation || 'No recommendation captured'}`)
      .join('\n');

    this.draft.findings = findings;
    this.draft.recommendations = recommendations;
  }

  /** True while a section the audit can supply is still blank. */
  get canFillFromAudit(): boolean {
    const d = this.draft;
    if (!d || !this.canEdit) return false;
    return !d.scope.trim() || !d.methodology.trim() ||
      (this.observations.length > 0 && (!d.findings.trim() || !d.recommendations.trim()));
  }

  /**
   * Fills blank sections from what was already recorded: scope from the audit,
   * a standard method statement, findings and recommendations from the
   * selected observations. Anything the auditor has typed is left alone.
   */
  fillEmptySectionsFromAudit(): void {
    const d = this.draft;
    if (!d || !this.canEdit) return;
    const filled: string[] = [];
    const c = auditContext(this.audit);
    if (!d.scope.trim()) {
      const contractor = c.contractor === 'Not a contractor audit' || c.contractor === 'Contractor not specified' ? '' : `, contractor ${c.contractor}`;
      d.scope = `${c.type} of ${c.client}, ${c.branch}${contractor}, for the period ${c.period} (audit reference ${c.code}).`;
      filled.push('Scope');
    }
    if (!d.methodology.trim()) {
      d.methodology = 'Documents and records submitted for the audit were reviewed, and each point on the audit checklist was verified against the evidence provided or by site inspection. Each point was recorded as complied, non-complied or not applicable with the auditor\'s remarks. Non-compliances were recorded as observations with their risk and a recommended corrective action.';
      filled.push('Methodology');
    }
    const selected = this.observations.filter((o) => d.selectedObservationIds.includes(String(o.id)));
    if (selected.length && !d.findings.trim()) {
      d.findings = selected.map((o, idx) => `${idx + 1}. ${o.observation || '-'} (Risk: ${o.risk || 'LOW'})`).join('\n');
      filled.push('Findings');
    }
    if (selected.length && !d.recommendations.trim()) {
      d.recommendations = selected.map((o, idx) => `${idx + 1}. ${o.recommendation || 'No recommendation captured'}`).join('\n');
      filled.push('Recommendations');
    }
    if (filled.length) this.toast.success(`Filled ${filled.join(', ')}. Review the text before saving.`);
    else this.toast.info('Nothing to fill: these sections already have text.');
  }

  draftSummaryWithCopilot(): void {
    if (!this.auditId || !this.canEdit || this.summaryDrafting) return;
    this.summaryDrafting = true;
    this.copilotApi!
      .draftSummary(this.auditId)
      .pipe(takeUntil(this.destroy$), finalize(() => { this.summaryDrafting = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (draft) => (this.summaryDraft = draft),
        error: (err) => this.toast.error(err?.error?.message || 'Could not draft the summary'),
      });
  }

  useSummaryDraft(): void {
    if (!this.draft || !this.summaryDraft) return;
    this.draft.executiveSummary = this.summaryDraft.text;
    this.insertedSummaryId = this.summaryDraft.id;
    this.summaryDraft = null;
  }

  discardSummaryDraft(): void {
    const draft = this.summaryDraft;
    this.summaryDraft = null;
    if (draft) this.copilotApi?.decide(this.auditId, draft.id, { decision: 'REJECT' }).subscribe({ error: () => undefined });
  }

  /** After the report is saved: what went in, compared with the draft. */
  private summaryDecision(text: string): Observable<unknown> {
    const id = this.insertedSummaryId;
    if (!id || !this.copilotApi) return of(null);
    this.insertedSummaryId = null;
    // Tracking only: a failure here must never block the report.
    return this.copilotApi.decide(this.auditId, id, { decision: 'ACCEPT', text }).pipe(catchError(() => of(null)));
  }

  private recordSummaryDecision(): void {
    if (this.draft) this.summaryDecision(this.draft.executiveSummary).subscribe();
  }

  saveDraft(): void {
    if (!this.draft || this.saving || !this.canEdit) return;
    this.saving = true;
    this.auditsApi
      .auditorSaveReport(this.auditId, {
        version: this.draft.version,
        executiveSummary: this.draft.executiveSummary,
        scope: this.draft.scope,
        methodology: this.draft.methodology,
        findings: this.draft.findings,
        recommendations: this.draft.recommendations,
        selectedObservationIds: this.draft.selectedObservationIds,
      })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.saving = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (draft) => {
          this.draft = this.normalizeReport(draft, this.observations);
          this.recordSummaryDecision();
          this.rememberSavedDraft();
          this.toast.success('Report draft saved');
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to save draft'),
      });
  }

  finalizeDraft(): void {
    if (!this.draft || this.saving || !this.canEdit) return;
    if (!this.canFinalize) {
      this.toast.warning(this.finalizeGuardReason || 'Complete all required sections before finalizing');
      return;
    }
    const payload = this.reportPayload();
    this.saving = true;
    this.auditsApi
      .auditorSaveReport(this.auditId, payload)
      .pipe(
        // Recorded before finalizing: a finalized report is no longer co-pilot editable.
        switchMap(() => this.summaryDecision(payload.executiveSummary)),
        switchMap(() => this.auditsApi.auditorFinalizeReport(this.auditId)),
        takeUntil(this.destroy$),
        finalize(() => {
          this.saving = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (draft) => {
          this.draft = this.normalizeReport(draft, this.observations);
          this.rememberSavedDraft();
          this.toast.success('Current report saved and submitted for CRM review');
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to finalize report'),
      });
  }

  reopenDraft(): void {
    if (!this.canReopen || this.saving) return;
    this.saving = true;
    this.auditsApi
      .auditorReopenReport(this.auditId)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.saving = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (draft) => {
          this.draft = this.normalizeReport(draft, this.observations);
          this.rememberSavedDraft();
          this.toast.info('Report moved back to draft');
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to reopen report'),
      });
  }

  exportFinalPdf(): void {
    if (!this.auditId || this.exporting || !this.canExportFinal) return;
    this.exporting = true;
    this.auditsApi
      .auditorExportReportPdf(this.auditId)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.exporting = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (blob) => {
          this.preview = { blob, name: `audit-report-${this.auditId}.pdf` };
          this.cdr.markForCheck();
        },
        error: (err) =>
          this.toast.error(err?.error?.message || 'Failed to export final report PDF'),
      });
  }

  formatDate(input?: string | null): string {
    if (!input) return '-';
    const d = new Date(input);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  private loadBuilder(): void {
    this.loading = true;
    forkJoin({
      audit: this.auditsApi.auditorGetAudit(this.auditId),
      observations: this.observationsApi.list(this.auditId),
      report: this.auditsApi.auditorGetReport(this.auditId),
    })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: ({ audit, observations, report }) => {
          this.audit = audit || null;
          this.observations = Array.isArray(observations) ? observations : [];
          this.draft = this.normalizeReport(report, this.observations);
          this.rememberSavedDraft();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to load report builder'),
      });
  }

  private normalizeReport(
    report: AuditorReportDraft | null | undefined,
    observations: any[],
  ): AuditorReportDraft {
    const selected = Array.isArray(report?.selectedObservationIds)
      ? report!.selectedObservationIds.map((x) => String(x))
      : [];
    const defaultIds = observations.map((o) => String(o.id));
    const validSelected = report?.stage === 'FINAL' ? selected : selected.filter(id => defaultIds.includes(id));

    return {
      reportId: report?.reportId || null,
      auditId: report?.auditId || this.auditId,
      stage: report?.stage === 'FINAL' ? 'FINAL' : 'DRAFT',
      status: report?.status || (report?.stage === 'FINAL' ? 'SUBMITTED' : 'DRAFT'),
      returnFeedback: report?.returnFeedback || [],
      held: report?.held === true,
      holdRemarks: report?.holdRemarks || null,
      version: report?.version === 'CLIENT' ? 'CLIENT' : 'INTERNAL',
      executiveSummary: report?.executiveSummary || '',
      scope: report?.scope || '',
      methodology: report?.methodology || '',
      findings: report?.findings || '',
      recommendations: report?.recommendations || '',
      selectedObservationIds: Array.isArray(report?.selectedObservationIds) ? validSelected : defaultIds,
      updatedAt: report?.updatedAt || null,
      finalizedAt: report?.finalizedAt || null,
    };
  }
}
