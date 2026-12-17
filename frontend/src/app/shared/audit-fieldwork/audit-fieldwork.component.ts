import {
  Component,
  Input,
  Output,
  EventEmitter,
  OnChanges,
  OnDestroy,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  ElementRef,
  Optional,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Subscription } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuditFilePreviewComponent, AuditFilePreview } from '../files/components/audit-file-preview.component';
import {
  ProtectedFileService,
  ProtectedFileHandle,
} from '../files/services/protected-file.service';

interface Evidence {
  id: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  description: string;
  location: string;
  uploadedRole: string;
  uploadedByName: string;
  createdAt: string;
  revision: number;
  url: string;
}
interface AuditPoint {
  mappedEvidenceToken?: string;
  id: string;
  itemLabel: string;
  kind: string;
  status: string;
  remarks: string;
  automatedRemarks: string;
  automationReviewed: boolean;
  revision: number;
  reviewedAt: string;
  reviewedByName: string;
  evidence: Evidence[];
  history: any[];
}
interface Draft {
  revision: number;
  remarks: string;
  decision: string;
  verified: boolean;
  baseRemarks: string;
  baseDecision: string;
  baseVerified: boolean;
  description: string;
  location: string;
  file: File | null;
}
@Component({
  standalone: true,
  selector: 'app-audit-fieldwork',
  imports: [CommonModule, FormsModule, AuditFilePreviewComponent],
  templateUrl: './audit-fieldwork.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./audit-fieldwork.component.scss'],
})
export class AuditFieldworkComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) auditId = '';
  @Input() auditor = false;
  @Input() refreshToken = 0;
  @Output() changed = new EventEmitter<void>();
  @Output() logObservation = new EventEmitter<AuditPoint>();
  audit: any = null;
  items: AuditPoint[] = [];
  canEdit = false;
  availablePoints = 0;
  loading = false;
  busy = false;
  error = '';
  message = '';
  search = '';
  filter = 'ALL';
  selectedId = '';
  evidenceFilter = '';
  drafts: Record<string, Draft> = {};
  newLabel = '';
  newKind = 'SITE_INSPECTION';
  adding = false;
  preview: ProtectedFileHandle | null = null;
  previewName = '';
  documentPreview: AuditFilePreview | null = null;
  private requests = new Subscription();
  private loadRequest?: Subscription;
  private generation = 0;
  private previewGeneration = 0;
  private base = (environment.apiBaseUrl || '') + '/api/v1/audit-fieldwork/';
  constructor(
    private http: HttpClient,
    private files: ProtectedFileService,
    private cdr: ChangeDetectorRef,
    @Optional() private host?: ElementRef<HTMLElement>,
  ) {}
  ngOnChanges(changes?: Record<string, any>) {
    if (changes && changes['refreshToken'] && !changes['auditId'] && !changes['auditor']) {
      this.load();
      return;
    }
    this.generation++;
    this.requests.unsubscribe();
    this.requests = new Subscription();
    this.closePreview();
    this.drafts = {};
    this.items = [];
    this.audit = null;
    this.availablePoints = 0;
    this.selectedId = '';
    this.search = '';
    this.filter = 'ALL';
    this.evidenceFilter = '';
    this.busy = false;
    this.message = '';
    this.load();
  }
  ngOnDestroy() {
    this.generation++;
    this.loadRequest?.unsubscribe();
    this.requests.unsubscribe();
    this.closePreview();
  }
  get selected() {
    return this.visible.find((i) => i.id === this.selectedId);
  }
  get visibleEvidence() {
    return [...(this.selected?.evidence || [])]
      .filter(file => !this.evidenceFilter || file.id === this.evidenceFilter)
      .sort((a: any, b: any) =>
        (Number(b.revision || 0) - Number(a.revision || 0)) ||
        String(b.createdAt || '').localeCompare(String(a.createdAt || '')) ||
        String(b.id || '').localeCompare(String(a.id || '')),
      );
  }
  changeFilters() {
    this.closePreview();
    this.evidenceFilter = '';
    if (!this.selected) this.selectedId = this.visible[0]?.id || '';
    this.error = '';
    this.message = '';
  }
  get draft() {
    return this.drafts[this.selectedId];
  }
  get counts() {
    return {
      total: this.items.length,
      reviewed: this.items.filter(
        (i) =>
          ['COMPLIED', 'NON_COMPLIED', 'NOT_APPLICABLE'].includes(i.status) &&
          !this.needsCrossCheck(i),
      ).length,
      waiting: this.items.filter((i) => this.readyForReview(i)).length,
      corrections: this.items.filter((i) => i.status === 'NON_COMPLIED' && !this.needsCrossCheck(i)).length,
    };
  }
  get percent() {
    return this.counts.total ? Math.round((this.counts.reviewed / this.counts.total) * 100) : 0;
  }
  get visible() {
    const q = this.search.trim().toLowerCase();
    return this.items.filter(
      (i) =>
        (!q || i.itemLabel.toLowerCase().includes(q)) &&
        (this.filter === 'ALL' ||
          (this.filter === 'SITE_INSPECTION' && i.kind === 'SITE_INSPECTION') ||
          (this.filter === 'DOCUMENT' && i.kind === 'DOCUMENT') ||
          (this.filter === 'PENDING' && this.awaitsAuditor(i)) ||
          (this.filter === 'UPLOADED' && this.readyForReview(i)) ||
          (i.status === this.filter && !this.needsCrossCheck(i))),
    );
  }
  /**
   * Decided, but the remarks generated with that decision were never confirmed by the
   * auditor. Finish Audit holds the audit for these, so the list must not call them done.
   * One rule throughout: such a point counts as not yet decided. It is listed under
   * Needs review and Ready for review (and All / kind filters), never under Verified,
   * Correction needed or Not applicable, and is not counted as reviewed or as a correction.
   */
  needsCrossCheck(point: AuditPoint): boolean {
    return this.auditor && !!point.automatedRemarks && !point.automationReviewed &&
      !['PENDING', 'UPLOADED'].includes(point.status);
  }
  private awaitsAuditor(point: AuditPoint): boolean {
    return ['PENDING', 'UPLOADED'].includes(point.status) || this.needsCrossCheck(point);
  }
  readyForReview(point: AuditPoint): boolean {
    return point.status === 'UPLOADED' || this.needsCrossCheck(point) ||
      (point.status === 'PENDING' && point.evidence.length > 0);
  }
  pointLabel(point: AuditPoint): string {
    if (this.needsCrossCheck(point)) return `${this.label(point.status)}: cross-check needed`;
    if (this.readyForReview(point)) return 'Ready for review';
    if (point.status === 'PENDING' && point.kind === 'SITE_INSPECTION')
      return 'Inspection pending';
    return this.label(point.status);
  }
  label(status: string) {
    return (
      (
        {
          PENDING: 'Awaiting evidence',
          UPLOADED: 'Ready for review',
          COMPLIED: 'Verified',
          NON_COMPLIED: 'Correction needed',
          NOT_APPLICABLE: 'Not applicable',
          SITE_INSPECTION: 'Site inspection',
          DOCUMENT: 'Document review',
        } as Record<string, string>
      )[status] || status?.replaceAll('_', ' ')
    );
  }
  load() {
    if (!this.auditId) return;
    this.loadRequest?.unsubscribe();
    this.loading = true;
    this.error = '';
    const epoch = this.generation;
    this.loadRequest = this.http.get<any>(this.base + this.auditId).subscribe({
      next: (r) => {
        if (epoch !== this.generation) return;
        this.audit = r.audit;
        this.items = r.items;
        this.canEdit = r.canEdit;
        this.availablePoints = r.availablePoints || 0;
        for (const i of this.items) {
          const serverRemarks = i.remarks || '';
          const serverDecision = ['PENDING', 'UPLOADED'].includes(i.status) ? 'PENDING' : i.status;
          const serverVerified = Boolean(i.automationReviewed);
          const draft = this.drafts[i.id];
          if (draft) {
            if (draft.revision !== i.revision) {
              draft.revision = i.revision;
              draft.decision = 'PENDING';
              draft.verified = false;
              draft.baseDecision = 'PENDING';
              draft.baseVerified = false;
            } else if (
              draft.remarks === draft.baseRemarks &&
              draft.decision === draft.baseDecision &&
              draft.verified === draft.baseVerified
            ) {
              draft.remarks = serverRemarks;
              draft.decision = serverDecision;
              draft.verified = serverVerified;
              draft.baseRemarks = serverRemarks;
              draft.baseDecision = serverDecision;
              draft.baseVerified = serverVerified;
            }
          } else {
            this.drafts[i.id] = {
              revision: i.revision,
              remarks: serverRemarks,
              decision: serverDecision,
              verified: serverVerified,
              baseRemarks: serverRemarks,
              baseDecision: serverDecision,
              baseVerified: serverVerified,
              description: '',
              location: '',
              file: null,
            };
          }
        }
        if (!this.selected) {
          this.closePreview();
          this.evidenceFilter = '';
          this.selectedId = this.visible[0]?.id || '';
        }
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: (e) => {
        if (epoch !== this.generation) return;
        this.loading = false;
        this.error = this.errorText(e);
        this.cdr.markForCheck();
      },
    });
  }
  select(item: AuditPoint) {
    if (this.busy || !this.visible.some(row => row.id === item.id)) return;
    this.closePreview();
    this.evidenceFilter = '';
    this.selectedId = item.id;
    this.error = '';
    this.message = '';
  }
  fileChanged(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      this.draft.file = null;
      this.error = 'Choose a file smaller than 10 MB.';
      input.value = '';
      return;
    }
    this.draft.file = file;
    this.error = '';
  }
  upload() {
    const item = this.selected,
      d = this.draft;
    if (!item || !d?.file || this.busy || !this.canEdit) return;
    if (d.description.trim().length < 5) {
      this.error = 'Describe the document or what you observed at the site.';
      return;
    }
    const body = new FormData();
    body.append('file', d.file);
    body.append('description', d.description.trim());
    body.append('location', d.location.trim());
    this.mutate('items/' + item.id + '/evidence', body, () => {
      d.file = null;
      d.description = '';
      d.location = '';
      delete this.drafts[item.id];
      this.message = 'Evidence uploaded. The auditor can now review this point.';
    });
  }
  /** Why the review cannot be saved yet, in words the auditor can act on. */
  get reviewBlocker(): string {
    if (!this.canEdit) return '';
    if (this.busy || this.loading) return '';
    if (
      this.selected?.automatedRemarks &&
      this.draft?.decision !== 'PENDING' &&
      !this.draft?.verified
    )
      return 'Confirm that you checked the generated suggestions against the evidence.';
    if ((this.draft?.remarks || '').trim().length < 5)
      return 'Add remarks (at least 5 characters) to save your decision.';
    return '';
  }
  /** Verifying a point with nothing attached is allowed, but the auditor is told. */
  get noEvidenceWarning(): string {
    if (!this.auditor || !this.canEdit || this.draft?.decision !== 'COMPLIED') return '';
    if (this.selected?.evidence?.length) return '';
    return 'No document or photo is attached to this point. If you save it as verified, your remarks will be the only record.';
  }
  /** Where the selected point sits among the points shown, e.g. 3 of 45. */
  get position() {
    const index = this.visible.findIndex((i) => i.id === this.selectedId);
    return { index, total: this.visible.length };
  }
  /** The next point still waiting for a decision, searching forward and wrapping round. */
  nextUnreviewedId(fromId = this.selectedId): string {
    const rows = this.visible;
    const at = rows.findIndex((i) => i.id === fromId);
    const open = (i: AuditPoint) => i.id !== fromId && this.awaitsAuditor(i);
    return (rows.slice(at + 1).find(open) || rows.slice(0, Math.max(at, 0)).find(open))?.id || '';
  }
  step(by: number) {
    const row = this.visible[this.position.index + by];
    if (row) {
      this.select(row);
      this.revealSelected();
    }
  }
  private revealSelected() {
    setTimeout(() =>
      this.host?.nativeElement
        ?.querySelector?.('.point.selected')
        ?.scrollIntoView?.({ block: 'nearest' }),
    );
  }
  saveReview(thenNext = false) {
    const item = this.selected,
      d = this.draft;
    if (!item || !this.auditor || !this.canEdit || this.busy || this.loading) return;
    const nextId = thenNext ? this.nextUnreviewedId(item.id) : '';
    if (item.automatedRemarks && d.decision !== 'PENDING' && !d.verified) {
      this.error = 'Confirm that you checked the generated suggestions against the evidence.';
      return;
    }
    if (thenNext && d.decision === 'PENDING') {
      this.error = 'Select a decision (Verified, Correction needed, or Not applicable) before moving to the next point.';
      return;
    }
    if (d.remarks.trim().length < 5) {
      this.error = 'Add remarks explaining the evidence checked and your decision.';
      return;
    }
    this.mutate(
      'items/' + item.id + '/review',
      {
        decision: d.decision,
        remarks: d.remarks.trim(),
        revision: item.revision,
        mappedEvidenceToken: item.mappedEvidenceToken,
        automationReviewed: d.verified,
      },
      () => {
        delete this.drafts[item.id];
        this.message = 'Review saved with your remarks.';
        if (!thenNext) return;
        if (!nextId) {
          this.message = 'Review saved. No other points are waiting for a decision in this list.';
          return;
        }
        this.closePreview();
        this.evidenceFilter = '';
        this.selectedId = nextId;
        this.revealSelected();
      },
    );
  }
  refreshChecklist() {
    if (!this.auditor || !this.canEdit || this.loading || this.busy || !this.availablePoints)
      return;
    this.mutate('checklist/refresh', {}, (r) => {
      this.message = r.created
        ? `${r.created} missing audit points added. Existing evidence and reviews are preserved.`
        : 'This audit already has the latest checklist points.';
    });
  }
  addPoint() {
    if (
      !this.auditor ||
      !this.canEdit ||
      this.loading ||
      this.newLabel.trim().length < 3 ||
      this.busy
    )
      return;
    this.mutate('items', { label: this.newLabel.trim(), kind: this.newKind }, (r) => {
      this.selectedId = r.id;
      this.newLabel = '';
      this.adding = false;
      this.filter = 'ALL';
      this.search = '';
      this.message = 'Audit point added. The client can upload supporting documents here.';
    });
  }
  private mutate(route: string, body: any, success: (r: any) => void) {
    this.busy = true;
    this.error = '';
    this.message = '';
    const epoch = this.generation;
    this.requests.add(
      this.http.post<any>(this.base + this.auditId + '/' + route, body).subscribe({
        next: (r) => {
          if (epoch !== this.generation) return;
          this.busy = false;
          success(r);
          this.load();
          this.changed.emit();
          this.cdr.markForCheck();
        },
        error: (e) => {
          if (epoch !== this.generation) return;
          this.busy = false;
          this.error = this.errorText(e);
          if (e.status === 409) this.loadPreservingError();
          this.cdr.markForCheck();
        },
      }),
    );
  }
  private loadPreservingError() {
    const message = this.error;
    this.load();
    this.error = message;
  }
  view(e: Evidence) {
    this.closePreview();
    this.error = '';
    if (!e.mimeType.startsWith('image/')) {
      this.documentPreview = { url: e.url, name: e.fileName };
      return;
    }
    const epoch = this.generation;
    const point = this.selectedId;
    const previewEpoch = this.previewGeneration;
    this.requests.add(
      this.files.fetch(e.url, e.fileName).subscribe({
        next: (f) => {
          if (
            epoch !== this.generation ||
            point !== this.selectedId ||
            previewEpoch !== this.previewGeneration
          ) {
            f.revoke();
            return;
          }
          this.preview = f;
          this.previewName = e.fileName;
          this.cdr.markForCheck();
        },
        error: (err) => {
          this.error = this.errorText(err);
          this.cdr.markForCheck();
        },
      }),
    );
  }
  download(e: Evidence) {
    this.requests.add(
      this.files.download(e.url, e.fileName).subscribe({
        error: (err) => {
          this.error = this.errorText(err);
          this.cdr.markForCheck();
        },
      }),
    );
  }
  closePreview() {
    this.documentPreview = null;
    this.previewGeneration++;
    this.preview?.revoke();
    this.preview = null;
  }
  private errorText(e: any) {
    const m = e?.error?.message;
    return Array.isArray(m)
      ? m.join('. ')
      : typeof m === 'string'
        ? m
        : 'Unable to complete this action. Please try again.';
  }
}
