import { ChangeDetectorRef, Component, HostListener, OnDestroy, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpContext } from '@angular/common/http';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuditorCrossRegisterCheckComponent } from './auditor-cross-register-check.component';
import { environment } from '../../../environments/environment';
import { IdleTimeoutService } from '../../core/idle-timeout.service';
import { ProtectedFileService } from '../../shared/files/services/protected-file.service';
import { AuthService } from '../../core/auth.service';
import { SKIP_ERROR_TOAST } from '../../core/interceptors/error.interceptor';
import { CaptureKind, FieldCaptureQueue, QueuedCapture, fieldCaptureQueue, neverReachedServer, serverUnavailable } from './field-offline-queue';
import { AuditOfflineCopies, LISTS, auditCopyName, auditOfflineCopies, fromServerOrKept } from './audit-offline-copy';
import { keepAppPageForOffline } from '../../core/pwa/pwa';
import {
  CaptureFacts,
  VOICE_NOTE_MAX_BYTES,
  VoiceRecorder,
  VoiceStartCancelled,
  canRecordVoice,
  devicePosition,
  hasPosition,
  mapLink,
  positionLabel,
} from './field-capture';
import { ToastService } from '../../shared/toast/toast.service';

interface Assignment {
  scheduleId?: string | null;
  scheduleTitle?: string | null;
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
  provenance?: 'SUPPLIED' | 'INTERNAL_DRAFT';
  name: string;
  count: number;
  /** Audit types the category was written for; any category can still be ticked. */
  unitTypes?: string[];
}
/** An audit of a contractor uses the Contractor checklist whatever unit it was raised under. */
export function entryTypeOf(a: { auditType: string; contractorId?: string | null }): string {
  return a.contractorId ? 'CONTRACTOR' : a.auditType;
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
/** The most documents the bulk-accept endpoint takes in one request. */
const BULK_ACCEPT_BATCH = 100;
/**
 * How often waiting work is tried again. The browser announces only a lost
 * connection that came back, not a weak signal or a server that was restarting.
 */
const RETRY_WAITING_MS = 60_000;
/** The page reports these requests itself; no pop-up for each one. */
const QUIET = () => ({ context: new HttpContext().set(SKIP_ERROR_TOAST, true) });
/** The answer held in a waiting entry, as the server takes it. */
function answerOf(entry: QueuedCapture): Answer {
  const f = entry.fields;
  return {
    answer: f['answer'] || '',
    status: f['status'] || '',
    remarks: f['remarks'] || '',
    version: Number(f['version']) || 0,
  } as Answer;
}
/** Onsite work that failed only because the server could not take it now. After a 401 the auditor is told to save again. */
function worthKeeping(e: any): boolean {
  return serverUnavailable(e) && e?.status !== 401;
}

function retryQueuedAnswer(error: unknown): boolean {
  return serverUnavailable(error) || (error as { status?: number } | null)?.status === 500;
}
function noConnection(e: unknown): string {
  return neverReachedServer(e) ? 'No connection' : 'The server is not available';
}
/** What a set of waiting entries is called in a message: answers, captures, or both. */
function queuedNoun(entries: QueuedCapture[]): string {
  const answers = entries.filter((e) => e.kind === 'answer').length;
  return answers === entries.length ? 'answer' : answers ? 'item' : 'capture';
}
function queuedVerb(entries: QueuedCapture[]): string {
  const answers = entries.filter((e) => e.kind === 'answer').length;
  return answers === entries.length ? 'saved' : answers ? 'sent' : 'uploaded';
}

@Component({
  standalone: true,
  selector: 'app-auditor-statutory-entry',
  imports: [CommonModule, FormsModule, RouterLink, AuditorCrossRegisterCheckComponent],
  templateUrl: './auditor-statutory-entry.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./auditor-statutory-entry.component.scss'],
})
export class AuditorStatutoryEntryComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private files = inject(ProtectedFileService);
  private cdr = inject(ChangeDetectorRef, { optional: true });
  private idle = inject(IdleTimeoutService, { optional: true });
  private auth = inject(AuthService, { optional: true });
  private queue: FieldCaptureQueue | null = null;
  /** Onsite captures of this audit kept on this device until the connection returns. */
  queuedCaptures: QueuedCapture[] = [];
  sendingQueued = false;
  /** The connection is back: a page showing the device's copy loads the server's, unless that would drop typing. */
  private readonly onOnline = () => this.connectionBack();
  connectionBack() {
    if (!this.offlineCopyAt || this.busy || this.hasUnsavedWork) void this.sendQueued();
    else if (this.auditId) void this.load();
    else void this.loadLists().then(() => this.sendKept()).catch(() => undefined);
  }
  /** Shows what this device still holds for this auditor, then tries to send it. */
  private async sendKept() {
    await this.refreshQueued();
    await this.sendQueued();
  }
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private stopRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }
  /** Something is waiting on this device: try again in a while, whatever the browser says about the connection. */
  private retryLater() {
    this.stopRetry();
    this.retryTimer = setTimeout(async () => {
      this.retryTimer = null;
      const ready = await this.serverReady();
      if (this.destroyed) return;
      if (ready) this.connectionBack();
      else if (!this.retryTimer) this.retryLater();
    }, RETRY_WAITING_MS);
  }
  private copies: AuditOfflineCopies | null = null;
  private offlineCopies(): AuditOfflineCopies {
    this.copies ??= auditOfflineCopies(this.auth?.getUser()?.id);
    return this.copies;
  }
  /** Set when the page shows the copy kept on this device because the server could not be reached: when it was kept. */
  offlineCopyAt = '';
  /** What the server last sent for the audit on screen, kept in step with what is saved since. */
  private keptAudit: any = null;
  /** Only an open physical audit is kept for offline use; anything else is removed from the device. */
  private rememberAudit(auditId: string, data: any) {
    const keep = data?.session?.audit_mode === 'PHYSICAL' && !data?.session?.submitted_at;
    this.keptAudit = keep ? data : null;
    if (keep) void this.offlineCopies().keep(auditCopyName(auditId), data);
    else void this.offlineCopies().drop(auditCopyName(auditId));
  }
  /** Something was saved on the server: the device's copy must show it too if the connection is lost next. */
  private patchKept(list: 'answers' | 'evidence' | 'voiceNotes', itemId: string, row: any) {
    if (!this.keptAudit || !row) return;
    const rows: any[] = (this.keptAudit[list] ||= []);
    const next = { ...row, item_id: itemId };
    const at = rows.findIndex((r) => r.item_id === itemId);
    if (at < 0) rows.push(next);
    else rows[at] = next;
    // While the device's copy is what is shown, it keeps the time it was loaded from the server.
    void this.offlineCopies().keep(auditCopyName(this.auditId), this.keptAudit, this.offlineCopyAt || undefined);
  }
  /** Kept as a method so the page never depends on a service worker being there. */
  keepAppPage() {
    keepAppPageForOffline();
  }
  /** Asked for from the offline notice: try the server again. */
  async refreshFromServer() {
    if (this.busy || !this.canLeave()) return;
    if (this.auditId) await this.load();
    else
      await this.loadLists()
        .then(() => this.sendKept())
        .catch((e) => this.fail(e));
    if (this.offlineCopyAt) this.error = 'There is still no connection. The copy kept on this device is shown.';
  }
  private captureQueue(): FieldCaptureQueue {
    this.queue ??= fieldCaptureQueue(this.auth?.getUser()?.id);
    return this.queue;
  }
  queuedFor(itemId: string, kind: CaptureKind): QueuedCapture | null {
    return this.queuedCaptures.find((c) => c.itemId === itemId && c.kind === kind) || null;
  }
  /** Work kept on this device for audits other than the one on screen. */
  otherKept: { auditId: string; name: string; entries: QueuedCapture[]; canOpen: boolean }[] = [];
  private groupOtherKept(entries: QueuedCapture[]) {
    return [...new Set(entries.map((e) => e.auditId))].map((auditId) => {
      const audit = this.assignments?.find((a) => a.id === auditId);
      return {
        auditId,
        name: audit
          ? [audit.clientName, audit.branchName, audit.periodCode].filter(Boolean).join(' · ')
          : 'An audit no longer assigned to you',
        entries: entries.filter((e) => e.auditId === auditId),
        canOpen: !!audit,
      };
    });
  }
  /** Opens the audit a kept item belongs to. */
  async openKept(auditId: string) {
    const audit = this.assignments.find((a) => a.id === auditId);
    if (!audit || !this.canLeave()) return;
    this.dirty.clear();
    this.reviewRemarks = {};
    this.artifactBriefs = {};
    this.savedBriefs = {};
    this.clientId = audit.clientId;
    this.scheduleId = audit.scheduleId || 'UNASSIGNED';
    this.unitType = entryTypeOf(audit);
    this.branchId = audit.branchId || 'company';
    await this.selectAudit(audit.id);
  }
  async refreshQueued() {
    const auditId = this.auditId;
    const all = await this.captureQueue().list();
    const list = all.filter((e) => !!auditId && e.auditId === auditId);
    if (auditId === this.auditId) {
      this.otherKept = this.groupOtherKept?.(all.filter((e) => e.auditId !== auditId)) || [];
      this.queuedCaptures = list;
      this.showWaitingAnswers?.();
    }
    this.cdr?.markForCheck();
  }
  /**
   * An answer still waiting on this device is what the auditor last saved:
   * after a reload it is put back on screen, unless they have typed since.
   * One the server refused is not: it is shown beside the point instead.
   */
  private showWaitingAnswers() {
    for (const entry of this.queuedCaptures) {
      if (entry.kind !== 'answer' || entry.problem) continue;
      if (!this.drafts?.[entry.itemId] || this.dirty.has(entry.itemId)) continue;
      this.drafts[entry.itemId] = answerOf(entry);
    }
  }
  readonly trailingStop = /[.\s]+$/;
  /**
   * A kept answer the server refused must not stay in the editable fields: it
   * sits on a version of the point that no longer exists. The point is put
   * back to what the server holds now, unless the auditor has typed since.
   * The refused text stays readable in the note beside the point.
   */
  private async restoreServerAnswers(auditId: string, itemIds: string[]) {
    let data: any;
    try {
      data = await firstValueFrom(this.http.get<any>(`${this.base}/${auditId}`));
    } catch {
      // Without the server's answer nothing better can be shown; a reload will.
      return;
    }
    if (auditId !== this.auditId) return;
    for (const id of itemIds) {
      if (!this.drafts?.[id] || this.dirty.has(id)) continue;
      const row = (data?.answers || []).find((a: any) => a.item_id === id);
      if (!row) {
        delete this.saved[id];
        this.drafts[id] = { answer: '', status: '', remarks: '', version: 0 };
        continue;
      }
      const answer = { answer: row.answer, status: row.status, remarks: row.remarks, version: row.version };
      this.drafts[id] = { ...answer };
      if (row.stale) {
        delete this.saved[id];
        this.dirty.add(id);
      } else this.saved[id] = answer;
    }
    this.cdr?.markForCheck();
  }
  /** What a waiting answer says, for the note beside its point. */
  waitingAnswerText(entry: QueuedCapture): string {
    const a = answerOf(entry);
    return [a.answer, a.status.replace(/_/g, ' ').toLowerCase(), a.remarks].filter(Boolean).join(' · ');
  }
  /** Keeps a capture on this device. False when this browser cannot, so the caller reports the failure. */
  private async keepForLater(point: Point, kind: CaptureKind, file: Blob | undefined, filename: string, fields: Record<string, string>) {
    try {
      await this.captureQueue().add({ auditId: this.auditId, itemId: point.id, kind, file, filename, fields });
      await this.refreshQueued();
      this.retryLater?.();
      return true;
    } catch {
      return false;
    }
  }
  /** Shows a capture that has now reached the server, if its audit is the one on screen. */
  private showSent(entry: QueuedCapture, saved: any) {
    if (entry.auditId !== this.auditId || !saved) return;
    if (entry.kind === 'answer') {
      const answer = { answer: saved.answer, status: saved.status, remarks: saved.remarks, version: saved.version };
      this.patchKept?.('answers', entry.itemId, saved);
      this.saved[entry.itemId] = answer;
      // Text typed since is the auditor's newer answer: keep it, on the point's new version.
      if (this.dirty.has(entry.itemId) && this.drafts[entry.itemId]) this.drafts[entry.itemId].version = answer.version;
      else this.drafts[entry.itemId] = { ...answer };
      return;
    }
    if (entry.kind === 'voice') {
      this.voiceNotes[entry.itemId] = saved;
      this.patchKept?.('voiceNotes', entry.itemId, saved);
      return;
    }
    this.patchKept?.('evidence', entry.itemId, saved);
    this.documentsChanged++;
    this.evidence[entry.itemId] = saved.filename;
    this.evidenceFacts[entry.itemId] = saved;
    // A brief typed since the capture was queued is the auditor's newer text: leave it.
    if (saved.artifact_brief !== undefined && !this.briefUnsaved(entry.itemId)) {
      this.artifactBriefs[entry.itemId] = saved.artifact_brief;
      this.savedBriefs[entry.itemId] = saved.artifact_brief;
    }
  }
  /**
   * Before a capture is uploaded directly: let a running flush finish, so an
   * older queued capture of the same point cannot land after the new one.
   */
  private async queueIdle() {
    await this.captureQueue().idle();
  }
  /** After a direct upload succeeded: the capture that was waiting for this point is older; drop it. */
  private async supersedeQueued(point: Point, kind: CaptureKind) {
    await this.captureQueue().supersede(this.auditId, point.id, kind);
    if (this.queuedCaptures.some((c) => c.itemId === point.id && c.kind === kind)) await this.refreshQueued();
  }
  /** A send asked for while a direct upload was running; it is made when that upload ends. */
  private queuedSendHeld = false;
  private sendHeldQueued() {
    if (!this.queuedSendHeld) return;
    this.queuedSendHeld = false;
    void this.sendQueued();
  }
  /**
   * Asks the server something harmless before waiting work is sent. A sign-in
   * that ran out on site (it lasts minutes) is renewed by this request; a save
   * is never repeated after a renewal, so it would fail instead.
   */
  private async serverReady(): Promise<boolean> {
    try {
      await firstValueFrom(this.http.get(`${this.base}/assignments`, QUIET()));
      return true;
    } catch {
      return false;
    }
  }
  /**
   * The server's copy of a kept answer it refused because the point changed,
   * when that copy says the same: the first attempt was saved and only its
   * reply was lost on the way back.
   */
  private async alreadySaved(entry: QueuedCapture, e: any, audits: Map<string, Promise<any>>): Promise<any> {
    if (e?.status !== 409) return null;
    if (!audits.has(entry.auditId))
      audits.set(entry.auditId, firstValueFrom(this.http.get<any>(`${this.base}/${entry.auditId}`, QUIET())));
    let data: any;
    try {
      data = await audits.get(entry.auditId);
    } catch (failure) {
      // A failed verification leaves the answer undecided. A 500 retries only this item.
      if (retryQueuedAnswer(failure)) throw failure;
      return null;
    }
    const kept = answerOf(entry);
    const row = (data?.answers || []).find((a: any) => a.item_id === entry.itemId);
    const same = row && (['answer', 'status', 'remarks'] as const).every((k) => (row[k] || '').trim() === kept[k].trim());
    return same ? row : null;
  }
  /** Uploads what is waiting on this device, for every audit of this auditor. */
  async sendQueued(retryRefused = false) {
    const queue = this.captureQueue();
    // Not while a capture is being uploaded directly: the two must not cross.
    if (this.busy) {
      this.queuedSendHeld = true;
      return;
    }
    if (this.sendingQueued || !queue.available) return;
    const kept = await queue.list();
    const refusedBefore = new Set(kept.filter((e) => e.problem).map((e) => e.version));
    if (this.sendingQueued || !kept.some((e) => retryRefused || !e.problem)) return;
    this.sendingQueued = true;
    this.cdr?.markForCheck();
    // Points of the audit on screen whose kept answer the server has just refused.
    const refusedPoints: string[] = [];
    const auditOnScreen = this.auditId;
    const audits = new Map<string, Promise<any>>();
    let stillWaiting = false;
    try {
      if (this.serverReady && !(await this.serverReady())) {
        stillWaiting = true;
        if (retryRefused) this.error = 'The server could not be reached. Everything is still kept on this device.';
        return;
      }
      const result = await queue.flush(async (entry) => {
        if (entry.kind === 'answer') {
          try {
            const saved = await firstValueFrom(
              this.http.put<any>(
                `${this.base}/${entry.auditId}/points/${encodeURIComponent(entry.itemId)}`,
                answerOf(entry),
                QUIET(),
              ),
            ).catch(async (e) => {
              const row = await this.alreadySaved?.(entry, e, audits);
              if (row) return row;
              throw e;
            });
            this.showSent(entry, saved);
          } catch (e: any) {
            if (!retryQueuedAnswer(e) && entry.auditId === auditOnScreen)
              refusedPoints.push(entry.itemId);
            throw e;
          }
          return;
        }
        const form = new FormData();
        form.append('file', entry.file as Blob, entry.filename);
        for (const [name, value] of Object.entries(entry.fields)) form.append(name, value);
        const saved = await firstValueFrom(
          this.http.post<any>(
            `${this.base}/${entry.auditId}/points/${encodeURIComponent(entry.itemId)}/${entry.kind === 'voice' ? 'voice-note' : 'evidence'}`,
            form,
            QUIET(),
          ),
        );
        this.showSent(entry, saved);
      }, retryRefused);
      const sent = result.sent.length;
      stillWaiting = result.waiting > 0;
      if (sent)
        this.message =
          `${sent} ${queuedNoun(result.sent)}${sent === 1 ? '' : 's'} kept on this device ${sent === 1 ? 'was' : 'were'} ${queuedVerb(result.sent)}.` +
          (result.waiting ? ` ${result.waiting} still waiting for a connection.` : '');
      const refused = result.refused.filter((e) => retryRefused || !refusedBefore.has(e.version));
      // An earlier "will be sent when the connection returns" is no longer true.
      if (refused.length && !sent) this.message = '';
      if (refused.length)
        this.error = `${refused.length} ${queuedNoun(refused)}${refused.length === 1 ? ' was' : 's were'} not accepted by the server. The reason is shown on the point.`;
      if (refusedPoints.length) await this.restoreServerAnswers?.(auditOnScreen, refusedPoints);
    } finally {
      this.sendingQueued = false;
      if (stillWaiting && !this.destroyed) this.retryLater?.();
      await this.refreshQueued();
    }
  }
  async discardQueued(entry: QueuedCapture) {
    if (
      !window.confirm(
        entry.kind === 'answer'
          ? `Discard ${entry.filename}? It was never saved on the server.`
          : `Discard ${entry.filename}? It was never uploaded and cannot be recovered.`,
      )
    )
      return;
    await this.captureQueue().discard(entry.key);
    // What is on screen for that point is now saved nowhere.
    if (entry.kind === 'answer' && entry.auditId === this.auditId && !entry.problem && this.drafts?.[entry.itemId])
      this.dirty.add(entry.itemId);
    await this.refreshQueued();
  }
  /** When and where each onsite artifact was captured, as the auditor's device reported it. */
  evidenceFacts: Record<string, CaptureFacts> = {};
  siteCheckins: Array<CaptureFacts & { id: string; user_name?: string | null }> = [];
  voiceNotes: Record<string, { duration_s: number | null; recorded_at: string }> = {};
  /** The point being recorded for, and the one being played back. */
  recordingFor = '';
  playingFor = '';
  checkingIn = false;
  readonly canRecordVoice = canRecordVoice();
  readonly hasPosition = hasPosition;
  readonly positionLabel = positionLabel;
  readonly mapLink = mapLink;
  private recorder = new VoiceRecorder();
  private player: HTMLAudioElement | null = null;
  private playerUrl = '';
  readonly base = `${environment.apiBaseUrl}/api/v1/auditor/statutory-audit-entry`;
  assignments: Assignment[] = [];
  categories: Category[] = [];
  types: { value: string; label: string; available: boolean }[] = [];
  missing: string[] = [];
  clientId = '';
  scheduleId = '';
  unitType = '';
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
  /** Counts every change to the audit's artifacts and documents, for the cross-register panel. */
  documentsChanged = 0;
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
  /** Why AI could not scrutinise a point; cleared when a retry succeeds. */
  aiFailures: Record<string, { code: string; reason: string; sourceFile: string | null }> = {};
  /** Points the server is scrutinising in the background right now. */
  aiQueued = new Set<string>();
  /** Points that were a non-compliance in an earlier audit of this unit. */
  repeatNcs: Record<
    string,
    { count: number; audit_code: string | null; period_code: string | null; remark: string | null; status: string | null }
  > = {};
  private aiPoll: ReturnType<typeof setTimeout> | null = null;
  private aiPollsLeft = 0;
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
  private toast = inject(ToastService, { optional: true });
  documents: Record<string, any> = {};
  reviewRemarks: Record<string, string> = {};
  get clients() {
    return [
      ...new Map(
        this.assignments.map((a) => [a.clientId, { id: a.clientId, name: a.clientName }]),
      ).values(),
    ];
  }
  get schedules() {
    const rows = this.assignments.filter((a) => a.clientId === this.clientId);
    return [...new Map(rows.map((a) => [a.scheduleId || 'UNASSIGNED', {
      id: a.scheduleId || 'UNASSIGNED',
      name: a.scheduleId ? (a.scheduleTitle || 'Scheduled audit') + ' · ' + a.periodCode : 'Awaiting schedule allocation',
    }])).values()];
  }
  get scheduleAssignments() {
    return this.assignments.filter((a) => a.clientId === this.clientId &&
      (a.scheduleId || 'UNASSIGNED') === this.scheduleId);
  }
  get typeAssignments() {
    return this.scheduleAssignments.filter((a) => entryTypeOf(a) === this.unitType);
  }
  get units() {
    return [...new Map(this.scheduleAssignments.map((a) => [a.branchId || 'company', {
      id: a.branchId || 'company', name: a.branchName || 'Company-wide',
    }])).values()];
  }
  get availableTypes() {
    const assigned = new Set(this.scheduleAssignments.filter((a) => (a.branchId || 'company') === this.branchId).map(entryTypeOf));
    return this.types.filter((t) => assigned.has(t.value));
  }
  get audits() {
    return this.typeAssignments.filter((a) => (a.branchId || 'company') === this.branchId);
  }
  categoryProvenance(name: string): string {
    const source = this.categories.find((c) => c.name === name)?.provenance;
    return source === 'INTERNAL_DRAFT' ? 'Internal draft — compliance review pending' :
      source === 'SUPPLIED' ? 'Supplied checklist — confirm current applicability' : 'Source status unavailable — refresh online';
  }
  get draftScopeCategories() {
    const selected = this.session?.categories || this.scope;
    return this.categories.filter((c) => c.provenance === 'INTERNAL_DRAFT' && selected.includes(c.name));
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
      .filter((a) => a.clientId === this.clientId && entryTypeOf(a) !== this.unitType)
      .map((a) => this.label(entryTypeOf(a)));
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
  /** Latest auditee documents nobody has accepted or sent back yet. */
  get documentsWaiting(): any[] {
    return Object.values(this.documents).filter((d: any) => d.review_status === 'PENDING');
  }
  confirmingBulkAccept = false;
  /**
   * Accept every waiting document in one step. The server accepts only those
   * still unchanged since this screen read them and names the rest.
   */
  async acceptWaitingDocuments() {
    const waiting = this.documentsWaiting;
    this.confirmingBulkAccept = false;
    if (!waiting.length || this.readonly) return;
    this.busy = true;
    this.error = '';
    let n = 0;
    let left = 0;
    try {
      // The server takes up to 100 at a time; a large checklist goes in parts.
      for (let from = 0; from < waiting.length; from += BULK_ACCEPT_BATCH) {
        const result = await firstValueFrom(
          this.http.post<{
            accepted: Array<{ item_id: string; documentId: string; version: number }>;
            skipped: Array<{ documentId: string; reason: string }>;
          }>(`${this.base}/${this.auditId}/documents/bulk-accept`, {
            documents: waiting
              .slice(from, from + BULK_ACCEPT_BATCH)
              .map((d: any) => ({ documentId: d.id, version: d.review_version })),
          }),
        );
        for (const a of result.accepted) {
          const d = this.documents[a.item_id];
          if (!d || d.id !== a.documentId) continue;
          d.review_status = 'APPROVED';
          d.review_version = a.version;
          delete this.saved[a.item_id];
          this.dirty.add(a.item_id);
        }
        n += result.accepted.length;
        left += result.skipped.length;
      }
      this.message =
        `${n} document${n === 1 ? '' : 's'} accepted. Save each compliance point to record your conclusion.` +
        (left
          ? ` ${left} ${left === 1 ? 'was' : 'were'} left as ${left === 1 ? 'it' : 'they'} changed meanwhile; refresh auditee documents to see ${left === 1 ? 'it' : 'them'}.`
          : '');
    } catch (e) {
      this.fail(e);
      // Parts already accepted stay accepted; say how far it got.
      if (n)
        this.message = `${n} document${n === 1 ? ' was' : 's were'} accepted before this stopped. Use the button again for the rest.`;
    } finally {
      this.busy = false;
    }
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
        (!this.statusFilter ||
          (this.statusFilter === 'AI_READY'
            ? this.aiDraftWaiting(p.id)
            : this.statusFilter === 'AI_FAILED'
              ? !!this.aiFailures[p.id] && !this.saved[p.id]
              : (this.saved[p.id]?.status || 'PENDING') === this.statusFilter)) &&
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
  /** Bring one point of the checklist on screen, whatever filter is on. */
  showPoint(itemId: string) {
    const index = this.items.findIndex((p) => p.id === itemId);
    if (index < 0) return;
    const point = this.items[index];
    this.category = '';
    this.statusFilter = '';
    this.search = '';
    this.page = Math.floor(index / this.pageSize) + 1;
    this.message = `Showing point ${point.serial} of ${this.categoryLabel(point.category)}.`;
    setTimeout(() => document.getElementById('point-' + itemId)?.scrollIntoView({ block: 'start' }), 0);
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
      if (
        this.saved[p.id] ||
        this.evidence[p.id] ||
        this.documents[p.id] ||
        this.voiceNotes?.[p.id] ||
        this.dirty.has(p.id)
      )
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
    this.aiFailures = {};
    this.aiQueued.clear();
    this.repeatNcs = {};
    this.aiLoading.clear();
    this.stopAiPoll();
    this.aiEpoch++;
  }
  ngOnDestroy() {
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline);
    this.stopAiPoll();
    this.destroyed = true;
    this.stopRetry();
    this.resetFieldState();
  }
  /** Physical (onsite) audit: the only kind that records positions, check-ins and voice notes. */
  get physical(): boolean {
    return !!this.session && this.session.audit_mode !== 'ONLINE';
  }
  private resetFieldState() {
    this.idle?.setSiteAuditOpen(false);
    this.recorder.cancel();
    this.stopVoicePlayback();
    this.evidenceFacts = {};
    this.siteCheckins = [];
    this.voiceNotes = {};
    this.recordingFor = '';
    this.checkingIn = false;
    this.fieldRun++;
    this.queuedCaptures = [];
  }
  /** Moves on whenever the audit on screen changes; work started before then is dropped. */
  private fieldRun = 0;
  /** Kept as a method so the page never depends on the device having a location. */
  locate(timeoutMs: number) {
    return devicePosition(timeoutMs);
  }
  async checkIn() {
    if (this.readonly || this.busy || this.checkingIn) return;
    this.checkingIn = true;
    this.error = '';
    this.message = '';
    // The visit belongs to the audit that was open when the button was pressed.
    const run = this.fieldRun;
    const auditId = this.auditId;
    try {
      const position = await this.locate(15000);
      if (run !== this.fieldRun) return;
      if (!position) {
        this.error =
          'This device did not give its location. Allow location access for this site in the browser, then check in again.';
        return;
      }
      const row = await firstValueFrom(
        this.http.post<any>(`${this.base}/${auditId}/site-checkins`, {
          latitude: position.latitude,
          longitude: position.longitude,
          ...(position.accuracyM === null ? {} : { accuracyM: position.accuracyM }),
        }),
      );
      if (run !== this.fieldRun) return;
      const repeat = this.siteCheckins.some((c) => c.id === row.id);
      if (!repeat) this.siteCheckins = [...this.siteCheckins, row];
      this.message = repeat
        ? 'You checked in a moment ago; that check-in stands.'
        : 'Site check-in recorded.';
    } catch (e) {
      if (run === this.fieldRun) this.fail(e);
    } finally {
      if (run === this.fieldRun) this.checkingIn = false;
      this.cdr?.markForCheck();
    }
  }
  async startVoice(point: Point) {
    if (this.readonly || this.busy || this.recordingFor) return;
    if (this.voiceNotes[point.id] && !window.confirm('Replace the voice note saved for this point?')) return;
    this.error = '';
    this.message = '';
    const run = this.fieldRun;
    try {
      await this.recorder.start(() => void this.stopVoice(point));
      if (run !== this.fieldRun) {
        this.recorder.cancel();
        return;
      }
      this.recordingFor = point.id;
    } catch (e) {
      // Left the audit while the browser was still asking for the microphone.
      if (e instanceof VoiceStartCancelled || run !== this.fieldRun) return;
      this.error =
        'The microphone could not be used. Allow microphone access for this site in the browser, then try again.';
      this.message = '';
      // The page's message is at the top, far above this point: say it where the auditor is.
      this.toast?.error('Voice note not recorded', this.error);
    } finally {
      this.cdr?.markForCheck();
    }
  }
  async stopVoice(point: Point) {
    if (this.recordingFor !== point.id) return;
    this.recordingFor = '';
    this.busy = true;
    this.error = '';
    try {
      const clip = await this.recorder.stop();
      if (!clip.file.size) {
        this.error = 'Nothing was recorded. Try again.';
        this.message = '';
        // The page's message is at the top, far above this point: say it where the auditor is.
        this.toast?.error('Voice note not saved', this.error);
        return;
      }
      if (clip.file.size > VOICE_NOTE_MAX_BYTES) {
        this.error = 'The recording is over 2 MB. Record a shorter note.';
        this.message = '';
        // The page's message is at the top, far above this point: say it where the auditor is.
        this.toast?.error('Voice note not saved', this.error);
        return;
      }
      const form = new FormData();
      form.append('file', clip.file);
      form.append('durationS', String(clip.seconds));
      try {
        await this.queueIdle?.();
        this.voiceNotes[point.id] = await firstValueFrom(
          this.http.post<any>(
            `${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}/voice-note`,
            form,
          ),
        );
        await this.supersedeQueued?.(point, 'voice');
        this.patchKept?.('voiceNotes', point.id, this.voiceNotes[point.id]);
        this.message = 'Voice note saved.';
      } catch (e) {
        if (
          !worthKeeping(e) ||
          !(await this.keepForLater(point, 'voice', clip.file, clip.file.name, { durationS: String(clip.seconds) }))
        )
          throw e;
        this.message = noConnection(e) + '. The voice note is kept on this device and will upload when the connection returns.';
      }
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
      this.cdr?.markForCheck();
      this.sendHeldQueued?.();
    }
  }
  async playVoice(point: Point) {
    const same = this.playingFor === point.id;
    this.stopVoicePlayback();
    if (same) return;
    this.error = '';
    try {
      const blob = await firstValueFrom(
        this.http.get(`${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}/voice-note`, {
          responseType: 'blob',
        }),
      );
      this.playerUrl = URL.createObjectURL(blob);
      this.player = new Audio(this.playerUrl);
      this.playingFor = point.id;
      this.player.onended = () => {
        this.stopVoicePlayback();
        this.cdr?.markForCheck();
      };
      await this.player.play();
    } catch (e) {
      this.stopVoicePlayback();
      this.fail(e);
    } finally {
      this.cdr?.markForCheck();
    }
  }
  private stopVoicePlayback() {
    if (this.player) {
      this.player.onended = null;
      this.player.pause();
    }
    this.player = null;
    if (this.playerUrl) URL.revokeObjectURL(this.playerUrl);
    this.playerUrl = '';
    this.playingFor = '';
  }
  async deleteVoice(point: Point) {
    if (this.readonly || this.busy || !this.voiceNotes[point.id]) return;
    if (!window.confirm('Delete the voice note saved for this point?')) return;
    this.stopVoicePlayback();
    this.busy = true;
    this.error = '';
    try {
      await firstValueFrom(
        this.http.delete(`${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}/voice-note`),
      );
      const rest = { ...this.voiceNotes };
      delete rest[point.id];
      this.voiceNotes = rest;
      this.message = 'Voice note deleted.';
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  private stopAiPoll() {
    if (this.aiPoll) clearTimeout(this.aiPoll);
    this.aiPoll = null;
  }
  /** A draft is waiting when AI has written one and the auditor has not saved the point since. */
  aiDraftWaiting(id: string): boolean {
    return !!this.aiScrutiny[id] && !this.saved[id];
  }
  get aiReadyCount(): number {
    return this.items.filter((p) => this.aiDraftWaiting(p.id)).length;
  }
  get aiFailedCount(): number {
    return this.items.filter((p) => !!this.aiFailures[p.id] && !this.saved[p.id]).length;
  }
  /** Unanswered points that have a document (online) or an artifact (physical) for AI to read. */
  get aiScrutinisable(): number {
    const online = this.session?.audit_mode === 'ONLINE';
    return this.items.filter(
      (p) =>
        !this.saved[p.id] &&
        !this.aiDraftWaiting(p.id) &&
        !this.aiQueued.has(p.id) &&
        (online ? !!this.documents[p.id] : !!this.evidence[p.id]),
    ).length;
  }
  /**
   * Drafts the server holds: written when the auditee uploaded, or by
   * "scrutinise all". A draft about a replaced document is ignored, and one the
   * auditor asked for in this sitting is never overwritten by an older one.
   */
  private applyServerDrafts(data: any) {
    this.repeatNcs = {};
    for (const nc of data?.repeatNcs || []) this.repeatNcs[nc.item_id] = nc;
    this.aiQueued.clear();
    const failures: typeof this.aiFailures = {};
    for (const d of data?.aiDrafts || []) {
      if (d.stale) continue;
      if (d.state === 'QUEUED') this.aiQueued.add(d.item_id);
      else if (d.state === 'FAILED')
        failures[d.item_id] = {
          code: d.failure_code || 'FAILED',
          reason: d.failure_reason || 'AI scrutiny could not complete.',
          sourceFile: d.source_file || null,
        };
      else if (d.state === 'READY')
        this.aiScrutiny[d.item_id] = {
          mode: this.session?.audit_mode === 'ONLINE' ? 'ONLINE' : 'PHYSICAL',
          sourceFile: d.source_file || null,
          suggestedStatus: d.suggested_status || '',
          suggestedAnswer: d.suggested_answer || '',
          suggestedRemarks: d.suggested_remarks || '',
          documentFeedback: d.document_feedback || '',
          confidence: d.confidence || 'MEDIUM',
          limitation: d.limitation || '',
          model: d.model || undefined,
        };
    }
    this.aiFailures = failures;
    for (const id of Object.keys(failures)) delete this.aiScrutiny[id];
    if (this.aiQueued.size && this.aiPollsLeft > 0) this.scheduleAiPoll();
    else this.stopAiPoll();
  }
  private scheduleAiPoll() {
    this.stopAiPoll();
    const epoch = this.aiEpoch;
    this.aiPoll = setTimeout(async () => {
      this.aiPoll = null;
      if (epoch !== this.aiEpoch || !this.auditId) return;
      this.aiPollsLeft--;
      try {
        const data = await firstValueFrom(this.http.get<any>(`${this.base}/${this.auditId}`));
        if (epoch !== this.aiEpoch) return;
        const before = this.aiQueued.size;
        this.applyServerDrafts(data);
        // A long run keeps being followed for as long as it makes progress.
        if (this.aiQueued.size && this.aiQueued.size < before) this.aiPollsLeft = 100;
        if (before && !this.aiQueued.size) this.message = this.aiFinishedMessage();
      } catch {
        // A missed poll is not an error worth showing; Refresh still works.
      }
    }, 6000);
  }
  /** Ask the server to scrutinise every unanswered point that has something to read. */
  async scrutinizeAll() {
    if (this.readonly || this.busy || !this.auditId) return;
    this.busy = true;
    this.error = '';
    const epoch = this.aiEpoch;
    try {
      const result = await firstValueFrom(
        this.http.post<any>(`${this.base}/${this.auditId}/ai-scrutiny/pending`, {}),
      );
      if (epoch !== this.aiEpoch) return;
      const online = this.session?.audit_mode === 'ONLINE';
      if (!result.queued) {
        this.message = result.alreadyDrafted
          ? 'Every point with something to read already has an AI draft.'
          : online
            ? 'No uploaded documents are waiting for AI scrutiny.'
            : 'No artifacts are waiting for AI scrutiny. Upload an artifact on a point first.';
      } else {
        this.message =
          `AI is scrutinising ${result.queued} point(s). Drafts appear on each point as they are written; you can keep working.` +
          (result.remaining ? ` ${result.remaining} more will need another run.` : '');
      }
      const data = await firstValueFrom(this.http.get<any>(`${this.base}/${this.auditId}`));
      if (epoch !== this.aiEpoch) return;
      // About ten minutes of polling; after that the point reads as interrupted.
      this.aiPollsLeft = 100;
      this.applyServerDrafts(data);
      // A short run can be over before the first look.
      if (result.queued && !this.aiQueued.size) this.message = this.aiFinishedMessage();
    } catch (e) {
      if (epoch === this.aiEpoch) this.fail(e);
    } finally {
      this.busy = false;
    }
  }
  private aiFinishedMessage(): string {
    const failed = this.aiFailedCount;
    const ready = this.aiReadyCount;
    return (
      'AI scrutiny finished. ' +
      (ready ? `${ready} draft(s) are waiting: check each one before saving the point. ` : '') +
      (failed ? `${failed} point(s) could not be scrutinised; the reason is shown on each.` : '')
    ).trim();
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
  /** Written for this audit's type. */
  suitsType(c: Category): boolean {
    return !!c.unitTypes?.includes(this.unitType);
  }
  /** Every category, with the ones written for this audit's type listed first. */
  get scopeCategories(): Category[] {
    return [
      ...this.categories.filter((c) => this.suitsType(c)),
      ...this.categories.filter((c) => !this.suitsType(c)),
    ];
  }
  /** Contractor audits are told apart by the contractor's name. */
  auditOption(a: Assignment): string {
    return [a.auditCode || a.id, a.periodCode, a.contractorName].filter(Boolean).join(' · ');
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
      // A capture still on this device would be refused once the audit is submitted.
      !this.queuedCaptures?.length &&
      this.items.length > 0 &&
      this.completed === this.items.length
    );
  }
  async ngOnInit() {
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline);
    try {
      // With no connection the lists kept on this device at the last visit are used.
      await this.loadLists();
      if (this.destroyed) return;
      this.scope = [];
      const requested = this.route.snapshot.queryParamMap.get('auditId');
      const selected = this.assignments.find((a) => a.id === requested);
      if (selected) {
        this.clientId = selected.clientId;
        this.scheduleId = selected.scheduleId || 'UNASSIGNED';
        this.unitType = entryTypeOf(selected);
        this.branchId = selected.branchId || 'company';
        await this.selectAudit(selected.id);
      } else void this.sendKept?.();
    } catch (e) {
      this.fail(e);
    } finally {
      if (!this.destroyed && !this.session) this.idle?.setSiteAuditOpen(false);
      this.loading = false;
    }
  }
  /** The audits and checklists to choose from, then whatever this device still holds for any of them. */
  async loadLists() {
    const copies = this.offlineCopies?.();
    const lists = await fromServerOrKept(copies, LISTS, async () => {
      const [catalogue, assignments] = await Promise.all([
        firstValueFrom(this.http.get<any>(`${this.base}/catalogue`)),
        firstValueFrom(this.http.get<Assignment[]>(`${this.base}/assignments`)),
      ]);
      return { catalogue, assignments };
    });
    this.offlineCopyAt = lists.keptAt;
    if (!lists.keptAt) {
      void copies?.keep(LISTS, lists.data);
      // Reached through the app's own menus, the browser never asked the server for this page.
      this.keepAppPage?.();
    }
    const { catalogue, assignments } = lists.data;
    this.categories = catalogue.categories;
    this.types = catalogue.types;
    this.missing = catalogue.missingCategories;
    this.assignments = assignments;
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
  changeContext(field: 'clientId' | 'scheduleId' | 'unitType' | 'branchId', value: string) {
    if (!this.canLeave()) return;
    this[field] = value;
    if (field === 'clientId') this.scheduleId = '';
    if (field === 'clientId' || field === 'scheduleId') this.branchId = '';
    if (field !== 'unitType') this.unitType = '';
    this.auditId = '';
    this.audit = null;
    this.session = null;
    this.items = [];
    this.saved = {};
    this.drafts = {};
    this.evidence = {};
    this.resetFieldState();
    this.resetAiState();
    this.documents = {};
    this.reviewRemarks = {};
    this.dirty.clear();
    this.error = '';
    this.message = '';
    this.showSubmit = false;
    void this.refreshQueued?.();
    if (field === 'unitType' && this.branchId && this.audits.length === 1) {
      void this.selectAudit(this.audits[0].id);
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
    this.resetFieldState();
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
      const auditId = this.auditId;
      const got = await fromServerOrKept(this.offlineCopies?.(), auditCopyName(auditId), () =>
        firstValueFrom(this.http.get<any>(`${this.base}/${auditId}`)),
      );
      if (this.destroyed || this.auditId !== auditId) return;
      const data = got.data;
      this.offlineCopyAt = got.keptAt;
      if (got.keptAt) this.keptAudit = data;
      else this.rememberAudit?.(auditId, data);
      this.session = data.session;
      this.items = data.items;
      this.saved = {};
      this.drafts = {};
      this.evidence = {};
      this.resetAiState();
      if (this.audit) this.audit.status = data.auditStatus;
      // On site with no connection the auditor could not sign in again.
      this.idle?.setSiteAuditOpen(this.physical && !this.readonly, auditId);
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
      this.evidenceFacts = {};
      this.siteCheckins = data.siteCheckins || [];
      this.voiceNotes = {};
      for (const v of data.voiceNotes || []) this.voiceNotes[v.item_id] = v;
      // Anything this device still holds for this auditor is tried now.
      void this.refreshQueued?.().then(() => this.sendQueued());
      for (const e of data.evidence) {
        this.evidence[e.item_id] = e.filename;
        this.evidenceFacts[e.item_id] = e;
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
      this.aiPollsLeft = 100;
      this.applyServerDrafts(data);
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
    // The answer as pressed: kept for later if the request is lost.
    let sent: Answer | null = null;
    try {
      // A waiting answer being sent right now must land first: this one is newer.
      await this.queueIdle?.();
      sent = { ...this.drafts[point.id] };
      const result = await firstValueFrom(
        this.http.put<any>(
          `${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}`,
          sent,
        ),
      );
      // The answer that was waiting for this point is older; it must never be sent over this one.
      await this.supersedeQueued?.(point, 'answer');
      this.patchKept?.('answers', point.id, result);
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
      if (
        sent &&
        this.physical &&
        worthKeeping(e) &&
        (await this.keepForLater?.(point, 'answer', undefined, `the answer to point ${point.serial}`, {
          answer: sent.answer,
          status: sent.status,
          remarks: sent.remarks,
          version: String(sent.version),
        }))
      ) {
        this.dirty.delete(point.id);
        this.message = `${noConnection(e)}: point ${point.serial} is kept on this device and will be saved when the connection returns.`;
      } else this.fail(e);
    } finally {
      this.busy = false;
      this.sendHeldQueued?.();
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
      this.message = '';
      // The page's message is at the top, far above this point: say it where the auditor is.
      this.toast?.error('Not saved', this.error);
      input.value = '';
      return;
    }
    if (this.evidence[point.id] && !window.confirm('Replace the saved evidence for this point?')) {
      input.value = '';
      return;
    }
    const form = new FormData();
    form.append('file', file);
    // The same fields are kept beside the file if it has to wait for a connection.
    const fields: Record<string, string> = {};
    const field = (name: string, value: string) => {
      form.append(name, value);
      fields[name] = value;
    };
    if (this.artifactBriefs[point.id]?.trim()) {
      field('artifactBrief', this.artifactBriefs[point.id].trim());
    }
    this.busy = true;
    this.error = '';
    let located = true;
    try {
      if (this.physical) {
        // The moment the auditor chose the file, by this device's clock.
        field('capturedAt', new Date().toISOString());
        const position = await this.locate(6000);
        located = !!position;
        if (position) {
          field('latitude', String(position.latitude));
          field('longitude', String(position.longitude));
          if (position.accuracyM !== null) field('accuracyM', String(position.accuracyM));
        }
      }
      await this.queueIdle?.();
      const result = await firstValueFrom(
        this.http.post<any>(
          `${this.base}/${this.auditId}/points/${encodeURIComponent(point.id)}/evidence`,
          form,
        ),
      );
      await this.supersedeQueued?.(point, 'evidence');
      this.patchKept?.('evidence', point.id, result);
      this.documentsChanged++;
      this.evidence[point.id] = result.filename;
      this.evidenceFacts[point.id] = result;
      if (result.artifact_brief !== undefined) {
        this.artifactBriefs[point.id] = result.artifact_brief;
        this.savedBriefs[point.id] = result.artifact_brief;
      }
      this.message =
        'Onsite artifact saved.' +
        (located ? '' : ' Its location was not recorded: this device did not give one.');
    } catch (e) {
      if (this.physical && worthKeeping(e) && (await this.keepForLater(point, 'evidence', file, file.name, fields)))
        this.message =
          noConnection(e) +
          '. The artifact is kept on this device, with the time and place it was captured, and will upload when the connection returns.';
      else this.fail(e);
    } finally {
      this.busy = false;
      input.value = '';
      this.cdr?.markForCheck();
      this.sendHeldQueued?.();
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
      delete this.aiFailures[point.id];
      this.aiQueued.delete(point.id);
      this.message = 'AI scrutiny completed. Review the draft remarks and apply or edit before saving.';
    } catch (e: any) {
      if (epoch === this.aiEpoch) {
        this.fail(e);
        // Kept on the point, so the reason is still there after the banner is gone.
        // A draft already on the point is still good: only the new attempt failed.
        if (this.aiScrutiny[point.id]) this.error += ' The earlier AI draft is kept.';
        else this.aiFailures[point.id] = { code: 'FAILED', reason: this.error, sourceFile: null };
      }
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
      this.documentsChanged++;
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
      // A replaced document makes its draft out of date; the new one may already have its own.
      for (const id of Object.keys(this.aiScrutiny))
        if (previousDocuments[id] && previousDocuments[id].id !== this.documents[id]?.id)
          delete this.aiScrutiny[id];
      this.aiPollsLeft = 100;
      this.applyServerDrafts(data);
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
      this.toast?.success('Audit submitted', 'Non-compliances are available in the correction workflow.');
      await this.load();
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }
}
