import { Component, HostListener, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { ProtectedFileService } from '../../shared/files/services/protected-file.service';

interface Assignment {
  id: string;
  clientId: string;
  clientName: string;
  branchId: string | null;
  branchName: string | null;
  contractorId: string | null;
  contractorName: string | null;
  auditType: string;
  auditCode: string;
  periodCode: string;
  status: string;
  auditorName: string;
}
interface Category {
  name: string;
  count: number;
}
interface Point {
  id: string;
  category: string;
  serial: number;
  head: string;
  statute: string;
  legalProvision: string | null;
  auditParameter: string | null;
  description: string;
  relevantForm: string | null;
  dueDate: string | null;
  maxMarks: number;
  riskType: string;
  answerOptions: string[] | null;
}
interface Answer {
  answer: string;
  status: string;
  remarks: string;
  version: number;
}
@Component({
  standalone: true,
  selector: 'app-auditor-statutory-entry',
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './auditor-statutory-entry.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./auditor-statutory-entry.component.scss'],
})
export class AuditorStatutoryEntryComponent implements OnInit {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private files = inject(ProtectedFileService);
  readonly base = `${environment.apiBaseUrl}/api/v1/auditor/statutory-audit-entry`;
  assignments: Assignment[] = [];
  categories: Category[] = [];
  types: { value: string; label: string; available: boolean }[] = [];
  missing: string[] = [];
  clientId = '';
  unitType = 'FACTORY';
  branchId = '';
  auditId = '';
  category = '';
  search = '';
  statusFilter = '';
  page = 1;
  readonly pageSize = 20;
  audit: Assignment | null = null;
  session: any = null;
  items: Point[] = [];
  drafts: Record<string, Answer> = {};
  saved: Record<string, Answer> = {};
  evidence: Record<string, string> = {};
  artifactBriefs: Record<string, string> = {};
  /** The brief as the server holds it, to tell an edited brief from a saved one. */
  savedBriefs: Record<string, string> = {};
  /** Changes whenever the audit on screen changes, so a late AI reply for the previous one is dropped. */
  private aiEpoch = 0;
  aiScrutiny: Record<
    string,
    {
      mode: string;
      sourceFile: string | null;
      suggestedStatus: string;
      suggestedAnswer: string;
      suggestedRemarks: string;
      documentFeedback: string;
      confidence: string;
      limitation: string;
      model?: string;
    }
  > = {};
  aiLoading = new Set<string>();
  dirty = new Set<string>();
  auditeeName = '';
  auditMode = 'PHYSICAL';
  scope: string[] = [];
  scopeAcknowledged = false;
  busy = false;
  loading = true;
  error = '';
  message = '';
  showSubmit = false;
  documents: Record<string, any> = {};
  reviewRemarks: Record<string, string> = {};
  get clients() {
    return [
      ...new Map(
        this.assignments.map((a) => [a.clientId, { id: a.clientId, name: a.clientName }]),
      ).values(),
    ];
  }
  get typeAssignments() {
    return this.assignments.filter(
      (a) => a.clientId === this.clientId && a.auditType === this.unitType && !a.contractorId,
    );
  }
  get units() {
    return [
      ...new Map(
        this.typeAssignments.map((a) => [
          a.branchId || 'company',
          { id: a.branchId || 'company', name: a.branchName || 'Company-wide' },
        ]),
      ).values(),
    ];
  }
  get audits() {
    return this.typeAssignments.filter((a) => (a.branchId || 'company') === this.branchId);
  }
  get selectedClientName(): string {
    return this.clients.find((c) => c.id === this.clientId)?.name || 'this company';
  }
  get unitTypeLabel(): string {
    return this.types.find((t) => t.value === this.unitType)?.label || this.label(this.unitType);
  }
  get otherClientAuditTypes(): string[] {
    if (!this.clientId) return [];
    const others = this.assignments
      .filter((a) => a.clientId === this.clientId && (a.auditType !== this.unitType || !!a.contractorId))
      .map((a) => this.label(a.auditType));
    return [...new Set(others)].sort();
  }
  get supported() {
    return this.types.find((t) => t.value === this.unitType)?.available === true;
  }
  get readonly() {
    return (
      !!this.session?.submitted_at ||
      (!!this.audit && !['PLANNED', 'IN_PROGRESS'].includes(this.audit.status))
    );
  }
  get completed() {
    return Object.keys(this.saved).length;
  }
  get hasUnsavedReviewRemarks() {
    return Object.entries(this.documents).some(
      ([id, document]) =>
        this.reviewRemarks[id] !== undefined &&
        this.reviewRemarks[id] !== (document.review_remarks || ''),
    );
  }
  get filtered() {
    const q = this.search.toLowerCase().trim();
    return this.items.filter(
      (p) =>
        (!this.category || p.category === this.category) &&
        (!this.statusFilter || (this.saved[p.id]?.status || 'PENDING') === this.statusFilter) &&
        (!q ||
          `${p.description} ${p.statute} ${p.auditParameter || ''} ${p.head}`
            .toLowerCase()
            .includes(q)),
    );
  }
  get pages() {
    return Math.max(1, Math.ceil(this.filtered.length / this.pageSize));
  }
  get visible() {
    return this.filtered.slice((this.page - 1) * this.pageSize, this.page * this.pageSize);
  }
  get cataloguePoints() {
    return this.categories.reduce((n, c) => n + c.count, 0);
  }
  /**
   * Categories are stored under the name of the sheet they were supplied in
   * ("Telangana Factory_Part B_2018", "PESO 2018", "Telengana_Excise_2018"). Shown
   * as "Telangana Factory – Part B (2018)", "PESO (2018)", "Telangana – Excise (2018)";
   * the stored name is what is saved and filtered on.
   */
  categoryLabel(name: string): string {
    const text = String(name || '').replace(/Telengana/g, 'Telangana').trim();
    const dated = /^(.*\S)[ _]+((?:19|20)\d\d)$/.exec(text);
    const parts = (dated ? dated[1] : text).split('_').map((p) => p.trim()).filter(Boolean);
    return parts.join(' – ') + (dated ? ` (${dated[2]})` : '');
  }
  get missingLabels(): string {
    return this.missing.map((name) => this.categoryLabel(name)).join(', ');
  }
  // --- changing the scope of an entry already started ---
  editingScope = false;
  scopeEdit: string[] = [];
  scopeEditAcknowledged = false;
  /** Categories with a saved answer, evidence or an auditee document: these stay in scope. */
  get categoriesWithWork(): Set<string> {
    const used = new Set<string>();
    for (const p of this.items)
      if (this.saved[p.id] || this.evidence[p.id] || this.documents[p.id] || this.dirty.has(p.id))
        used.add(p.category);
    return used;
  }
  get scopeEditCount() {
    return this.categories
      .filter((c) => this.scopeEdit.includes(c.name))
      .reduce((n, c) => n + c.count, 0);
  }
  get scopeEditChanged() {
    const now: string[] = this.session?.categories || [];
    return now.length !== this.scopeEdit.length || now.some((n) => !this.scopeEdit.includes(n));
  }
  /** Saving the scope reloads the audit, which would discard unsaved answers and review remarks. */
  get hasUnsavedWork() {
    return this.dirty.size > 0 || this.hasUnsavedReviewRemarks || this.hasUnsavedBriefs;
  }
  /** True when the brief typed for a point differs from the one saved with its artifact. */
  briefUnsaved(id: string): boolean {
    return (this.artifactBriefs?.[id] || '').trim() !== (this.savedBriefs?.[id] || '');
  }
  get hasUnsavedBriefs(): boolean {
    return Object.keys(this.artifactBriefs || {}).some((id) => this.briefUnsaved(id));
  }
  private resetAiState() {
    this.artifactBriefs = {};
    this.savedBriefs = {};
    this.aiScrutiny = {};
    this.aiLoading.clear();
    this.aiEpoch++;
  }
  openScopeEdit() {
    this.scopeEdit = [...(this.session?.categories || [])];
    this.scopeEditAcknowledged = false;
    this.editingScope = true;
    this.message = '';
  }
  toggleScopeEdit(name: string, checked: boolean) {
    if (!checked && this.categoriesWithWork.has(name)) return;
    this.scopeEdit = checked
      ? [...this.scopeEdit, name]
      : this.scopeEdit.filter((n) => n !== name);
  }
  async saveScopeEdit() {
    if (!this.scopeEdit.length || !this.scopeEditAcknowledged || this.busy) return;
    if (this.hasUnsavedWork) {
      this.error = 'Save your answers, artifact briefs and document review remarks before changing the scope.';
      return;
    }
    this.busy = true;
    this.error = '';
    try {
      const result = await firstValueFrom(
        this.http.put<{ added: string[]; removed: string[] }>(`${this.base}/${this.auditId}/scope`, {
          categories: this.scopeEdit,
          scopeAcknowledged: true,
        }),
      );
      this.editingScope = false;
      this.busy = false;
      await this.load();
      this.category = '';
      this.page = 1;
      this.message = `Scope updated: ${result.added.length} added, ${result.removed.length} removed.`;
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  selectAllScope(on: boolean) {
    this.scope = on ? this.categories.map((c) => c.name) : [];
  }
  get scopeCount() {
    return this.categories
      .filter((c) => this.scope.includes(c.name))
      .reduce((n, c) => n + c.count, 0);
  }
  get canSubmit() {
    return (
      !!this.session &&
      !this.readonly &&
      !this.busy &&
      !this.dirty.size &&
      !this.hasUnsavedReviewRemarks &&
      !this.hasUnsavedBriefs &&
      this.items.length > 0 &&
      this.completed === this.items.length
    );
  }
  async ngOnInit() {
    try {
      const [catalogue, assignments] = await Promise.all([
        firstValueFrom(this.http.get<any>(`${this.base}/catalogue`)),
        firstValueFrom(this.http.get<Assignment[]>(`${this.base}/assignments`)),
      ]);
      this.categories = catalogue.categories;
      this.types = catalogue.types;
      this.missing = catalogue.missingCategories;
      this.assignments = assignments;
      this.scope = [];
      const requested = this.route.snapshot.queryParamMap.get('auditId');
      const selected = this.assignments.find((a) => a.id === requested);
      if (selected) {
        this.clientId = selected.clientId;
        this.unitType = selected.auditType;
        this.branchId = selected.branchId || 'company';
        await this.selectAudit(selected.id);
      }
    } catch (e) {
      this.fail(e);
    } finally {
      this.loading = false;
    }
  }
  /** IN_PROGRESS -> "In progress": stored codes are not shown as they are. */
  label(value: unknown): string {
    return String(value || '').toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }
  fail(e: any) {
    this.error =
      e?.error?.message instanceof Array
        ? e.error.message.join('. ')
        : e?.error?.message || 'Unable to complete the request. Please try again.';
  }
  canLeave() {
    return (
      !this.busy &&
      (!this.hasUnsavedWork ||
        window.confirm('Leave this audit and discard unsaved answers, artifact briefs or document review remarks?'))
    );
  }
  @HostListener('window:beforeunload', ['$event']) beforeUnload(e: BeforeUnloadEvent) {
    if (this.hasUnsavedWork || this.busy) {
      e.preventDefault();
      e.returnValue = '';
    }
  }
  changeContext(field: 'clientId' | 'unitType' | 'branchId', value: string) {
    if (!this.canLeave()) return;
    this[field] = value;
    if (field !== 'branchId') this.branchId = '';
    this.auditId = '';
    this.audit = null;
    this.session = null;
    this.items = [];
    this.saved = {};
    this.drafts = {};
    this.evidence = {};
    this.resetAiState();
    this.documents = {};
    this.reviewRemarks = {};
    this.dirty.clear();
    this.error = '';
    this.message = '';
    this.showSubmit = false;
    if (this.clientId && this.supported) {
      if (field !== 'branchId' && this.units.length === 1) {
        this.branchId = this.units[0].id;
      }
      if (this.branchId && this.audits.length === 1) {
        void this.selectAudit(this.audits[0].id);
      }
    }
  }
  async selectAudit(id: string) {
    if (!this.canLeave()) return;
    this.auditId = id;
    this.audit = this.assignments.find((a) => a.id === id) || null;
    this.items = [];
    this.session = null;
    this.saved = {};
    this.drafts = {};
    this.dirty.clear();
    this.evidence = {};
    this.resetAiState();
    this.documents = {};
    this.reviewRemarks = {};
    this.category = '';
    this.page = 1;
    this.search = '';
    this.statusFilter = '';
    this.error = '';
    this.message = '';
    this.showSubmit = false;
    this.auditeeName = '';
    this.scopeAcknowledged = false;
    this.scope = [];
    this.editingScope = false;
    if (id) await this.load();
  }
  async load() {
    this.busy = true;
    try {
      const data = await firstValueFrom(this.http.get<any>(`${this.base}/${this.auditId}`));
      this.session = data.session;
      this.items = data.items;
      this.saved = {};
      this.drafts = {};
      this.evidence = {};
      this.resetAiState();
      if (this.audit) this.audit.status = data.auditStatus;
      for (const p of this.items)
        this.drafts[p.id] = { answer: '', status: '', remarks: '', version: 0 };
      for (const a of data.answers) {
        const answer = {
          answer: a.answer,
          status: a.status,
          remarks: a.remarks,
          version: a.version,
        };
        if (!a.stale) this.saved[a.item_id] = answer;
        this.drafts[a.item_id] = { ...answer };
      }
      for (const e of data.evidence) {
        this.evidence[e.item_id] = e.filename;
        this.artifactBriefs[e.item_id] = e.artifact_brief || '';
        this.savedBriefs[e.item_id] = e.artifact_brief || '';
      }
      this.documents = {};
      this.reviewRemarks = {};
      for (const d of data.documents) {
        this.documents[d.item_id] = d;
        this.reviewRemarks[d.item_id] = d.review_remarks || '';
      }
      this.dirty.clear();
      for (const a of data.answers) if (a.stale) this.dirty.add(a.item_id);
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  toggleScope(name: string, checked: boolean) {
    this.scope = checked ? [...this.scope, name] : this.scope.filter((n) => n !== name);
  }
  async configure() {
    this.busy = true;
    this.error = '';
    try {
      await firstValueFrom(
        this.http.post(`${this.base}/${this.auditId}/scope`, {
          unitType: this.unitType,
          auditMode: this.auditMode,
          auditeeName: this.auditeeName,
          categories: this.scope,
          scopeAcknowledged: this.scopeAcknowledged,
        }),
      );
      this.busy = false;
      await this.load();
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  edit(id: string) {
    this.dirty.add(id);
    this.message = '';
  }
  async save(point: Point) {
    this.busy = true;
    this.error = '';
    try {
      const result = await firstValueFrom(
        this.http.put<any>(
          `${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}`,
          this.drafts[point.id],
        ),
      );
      this.saved[point.id] = {
        answer: result.answer,
        status: result.status,
        remarks: result.remarks,
        version: result.version,
      };
      this.drafts[point.id] = { ...this.saved[point.id] };
      this.dirty.delete(point.id);
      this.message = `Point ${point.serial} saved.`;
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  async upload(point: Point, event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (
      file.size > 5 * 1024 * 1024 ||
      !['image/png', 'image/jpeg', 'application/pdf'].includes(file.type)
    ) {
      this.error = 'Choose a PNG, JPEG or PDF up to 5 MB.';
      input.value = '';
      return;
    }
    if (this.evidence[point.id] && !window.confirm('Replace the saved evidence for this point?')) {
      input.value = '';
      return;
    }
    const form = new FormData();
    form.append('file', file);
    if (this.artifactBriefs[point.id]?.trim()) {
      form.append('artifactBrief', this.artifactBriefs[point.id].trim());
    }
    this.busy = true;
    this.error = '';
    try {
      const result = await firstValueFrom(
        this.http.post<any>(
          `${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}/evidence`,
          form,
        ),
      );
      this.evidence[point.id] = result.filename;
      if (result.artifact_brief !== undefined) {
        this.artifactBriefs[point.id] = result.artifact_brief;
        this.savedBriefs[point.id] = result.artifact_brief;
      }
      this.message = 'Onsite artifact saved.';
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
      input.value = '';
    }
  }
  async saveArtifactBrief(point: Point) {
    if (!this.evidence[point.id] || this.readonly || this.busy) return;
    this.busy = true;
    this.error = '';
    try {
      const result = await firstValueFrom(
        this.http.put<any>(
          `${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}/evidence/brief`,
          { artifactBrief: this.artifactBriefs[point.id] || '' },
        ),
      );
      this.artifactBriefs[point.id] = result.artifact_brief || '';
      this.savedBriefs[point.id] = result.artifact_brief || '';
      this.message = 'Artifact brief saved.';
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  async scrutinize(point: Point) {
    if (this.readonly || this.busy || this.aiLoading.has(point.id)) return;
    this.aiLoading.add(point.id);
    this.error = '';
    // Point ids are shared between audits, so a reply that arrives after the
    // auditor moved to another audit must not land on that audit's point.
    const epoch = this.aiEpoch;
    try {
      const draft = this.drafts[point.id];
      const result = await firstValueFrom(
        this.http.post<any>(
          `${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}/ai-scrutiny`,
          {
            answer: draft?.answer || '',
            remarks: draft?.remarks || '',
            artifactBrief: this.artifactBriefs[point.id] || '',
          },
        ),
      );
      if (epoch !== this.aiEpoch) return;
      this.aiScrutiny[point.id] = result;
      this.message = 'AI scrutiny completed. Review the draft remarks and apply or edit before saving.';
    } catch (e) {
      if (epoch === this.aiEpoch) this.fail(e);
    } finally {
      if (epoch === this.aiEpoch) this.aiLoading.delete(point.id);
    }
  }
  applyAiScrutiny(point: Point) {
    const ai = this.aiScrutiny[point.id];
    if (!ai || this.readonly) return;
    const draft = this.drafts[point.id];
    if (draft) {
      if (ai.suggestedAnswer) draft.answer = ai.suggestedAnswer;
      if (ai.suggestedStatus) draft.status = ai.suggestedStatus;
      if (ai.suggestedRemarks) draft.remarks = ai.suggestedRemarks;
      this.edit(point.id);
    }
    if (this.session?.audit_mode === 'ONLINE' && ai.documentFeedback) {
      this.reviewRemarks[point.id] = ai.documentFeedback;
    }
    this.message = 'AI remarks applied to draft. Verify and click Save point when ready.';
  }
  async download(ncOnly = false) {
    this.busy = true;
    this.error = '';
    try {
      await firstValueFrom(
        this.files.download(
          `${this.base}/${this.auditId}/export?ncOnly=${ncOnly}`,
          `audit-${this.audit?.auditCode || this.auditId}${ncOnly ? '-NC' : ''}.xlsx`,
        ),
      );
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  async openEvidence(point: Point) {
    this.error = '';
    try {
      await firstValueFrom(
        this.files.download(
          `${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}/evidence`,
          this.evidence[point.id],
        ),
      );
    } catch (e) {
      this.fail(e);
    }
  }
  async refreshDocuments() {
    this.busy = true;
    this.error = '';
    try {
      const data = await firstValueFrom(this.http.get<any>(`${this.base}/${this.auditId}`));
      const previousDocuments = this.documents;
      const previousRemarks = this.reviewRemarks;
      this.documents = {};
      this.reviewRemarks = {};
      for (const d of data.documents) {
        const previous = previousDocuments[d.item_id];
        const draft = previousRemarks[d.item_id];
        const sameReview =
          !!previous && previous.id === d.id && previous.review_version === d.review_version;
        this.documents[d.item_id] = d;
        this.reviewRemarks[d.item_id] =
          sameReview && draft !== undefined && draft !== (previous.review_remarks || '')
            ? draft
            : d.review_remarks || '';
      }
      for (const a of data.answers)
        if (a.stale) {
          delete this.saved[a.item_id];
          this.dirty.add(a.item_id);
        }
      if (this.audit) this.audit.status = data.auditStatus;
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  async reloadSaved() {
    if (this.canLeave()) {
      this.error = '';
      await this.load();
    }
  }
  async openDocument(p: Point) {
    try {
      const d = this.documents[p.id];
      await firstValueFrom(
        this.files.download(`${this.base}/${this.auditId}/documents/${d.id}`, d.filename),
      );
    } catch (e) {
      this.fail(e);
    }
  }
  async reviewDocument(p: Point, status: string) {
    this.busy = true;
    this.error = '';
    try {
      const d = this.documents[p.id];
      const result = await firstValueFrom(
        this.http.put<any>(`${this.base}/${this.auditId}/documents/${d.id}/review`, {
          status,
          remarks: this.reviewRemarks[p.id] || '',
          version: d.review_version,
        }),
      );
      d.review_status = status;
      d.review_version = result.version;
      d.review_remarks = this.reviewRemarks[p.id];
      delete this.saved[p.id];
      this.dirty.add(p.id);
      this.message = 'Document reviewed. Save the compliance point to record your conclusion.';
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  async submit() {
    if (!this.canSubmit) return;
    this.busy = true;
    this.error = '';
    try {
      await firstValueFrom(
        this.http.post(
          `${environment.apiBaseUrl}/api/v1/auditor/audits/${this.auditId}/submit`,
          {},
        ),
      );
      this.showSubmit = false;
      this.message = 'Audit submitted. Non-compliances are available in the correction workflow.';
      await this.load();
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
}
