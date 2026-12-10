import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subject, finalize, takeUntil } from 'rxjs';
import { POINT_STATUS_LABELS, PointQuery, StatutoryPointQueriesService } from '../../../core/statutory-point-queries.service';
import { ActionButtonComponent, LoadingSpinnerComponent, PageHeaderComponent } from '../../../shared/ui';
import { describeApiError } from '../../../shared/utils/api-error.util';
import { hasPosition, mapLink, positionLabel } from '../../auditor/field-capture';

type Show = 'ALL' | 'NON_COMPLIED' | 'QUERIED' | 'CHANGED';

@Component({
  selector: 'app-crm-statutory-points',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PageHeaderComponent, ActionButtonComponent, LoadingSpinnerComponent],
  templateUrl: './crm-statutory-points.component.html',
  styleUrl: './crm-statutory-points.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class CrmStatutoryPointsComponent implements OnInit, OnDestroy {
  auditId = '';
  data: any = null;
  loading = false;
  busy = false;
  error = '';
  message = '';
  show: Show = 'ALL';
  /** The point whose query box is open, and its text. */
  askingItem = '';
  question = '';
  /** Notes typed against queries about to be accepted, by query id. */
  notes: Record<string, string> = {};
  private readonly destroy$ = new Subject<void>();
  /** The point whose voice note is playing. */
  playingFor = '';
  private player: HTMLAudioElement | null = null;
  private playerUrl = '';
  /** Moves on at every Listen and Stop, so a download that arrives late is dropped. */
  private playRun = 0;
  readonly hasPosition = hasPosition;
  readonly positionLabel = positionLabel;
  readonly mapLink = mapLink;

  constructor(private api: StatutoryPointQueriesService, private route: ActivatedRoute, private cdr: ChangeDetectorRef) {}

  ngOnInit() {
    this.auditId = this.route.snapshot.paramMap.get('auditId') || '';
    this.load();
  }

  label(status: string | null | undefined) { return (status && POINT_STATUS_LABELS[status]) || 'Not answered'; }

  /** The query still in progress on a point, if any. */
  active(itemId: string): PointQuery | null {
    return (this.data?.queries || []).find((q: PointQuery) => q.itemId === itemId && q.status !== 'RESOLVED') || null;
  }
  history(itemId: string): PointQuery[] {
    return (this.data?.queries || []).filter((q: PointQuery) => q.itemId === itemId && q.status === 'RESOLVED');
  }

  get counts() {
    const items: any[] = this.data?.items || [];
    return {
      all: items.length,
      nonComplied: items.filter((i) => i.answer?.status === 'NON_COMPLIED').length,
      queried: items.filter((i) => this.active(i.id)).length,
      changed: items.filter((i) => this.active(i.id)?.changed).length,
      awaitingAuditor: items.filter((i) => this.active(i.id)?.status === 'OPEN').length,
    };
  }

  get visibleItems() {
    const items: any[] = this.data?.items || [];
    return items.filter((i) =>
      this.show === 'ALL' ||
      (this.show === 'NON_COMPLIED' && i.answer?.status === 'NON_COMPLIED') ||
      (this.show === 'QUERIED' && !!this.active(i.id)) ||
      (this.show === 'CHANGED' && !!this.active(i.id)?.changed));
  }

  load() {
    if (!this.auditId) { this.error = 'No audit was chosen.'; return; }
    this.loading = true;
    this.error = '';
    this.api.crmRead(this.auditId).pipe(takeUntil(this.destroy$), finalize(() => { this.loading = false; this.cdr.markForCheck(); })).subscribe({
      next: (data) => { this.data = data; },
      error: (e) => { this.error = describeApiError(e, 'Unable to open the statutory points.'); },
    });
  }

  /** Plays the auditor's voice note for a point; a second click stops it. */
  playVoice(item: any) {
    const same = this.playingFor === item.id;
    this.stopVoice();
    if (same) return;
    this.error = '';
    this.playingFor = item.id;
    const run = this.playRun;
    this.api.crmVoiceNote(this.auditId, item.id).pipe(takeUntil(this.destroy$), finalize(() => this.cdr.markForCheck())).subscribe({
      next: (blob) => {
        if (run !== this.playRun) return;
        this.playerUrl = URL.createObjectURL(blob);
        this.player = new Audio(this.playerUrl);
        this.player.onended = () => { this.stopVoice(); this.cdr.markForCheck(); };
        void this.player.play().catch(() => {
          if (run !== this.playRun) return;
          this.stopVoice();
          this.error = 'This browser could not play the voice note.';
          this.cdr.markForCheck();
        });
      },
      error: (e) => { if (run !== this.playRun) return; this.stopVoice(); this.error = describeApiError(e, 'The voice note could not be opened.'); },
    });
  }
  private stopVoice() {
    this.playRun++;
    this.player?.pause();
    this.player = null;
    if (this.playerUrl) URL.revokeObjectURL(this.playerUrl);
    this.playerUrl = '';
    this.playingFor = '';
  }

  ask(itemId: string) {
    this.askingItem = this.askingItem === itemId ? '' : itemId;
    this.question = '';
  }

  raise(item: any) {
    const text = this.question.trim();
    if (this.busy || text.length < 5) return;
    this.busy = true;
    this.error = '';
    this.message = '';
    this.api.raise(this.auditId, item.id, text).pipe(takeUntil(this.destroy$), finalize(() => { this.busy = false; this.cdr.markForCheck(); })).subscribe({
      next: () => { this.message = `Query sent to the auditor for point ${item.serial}.`; this.askingItem = ''; this.question = ''; this.load(); },
      error: (e) => { this.error = describeApiError(e, 'The query was not sent.'); },
    });
  }

  /** What accepting will do for the client, so the CRM knows before clicking. */
  effect(item: any, query: PointQuery): string {
    const now = item.answer?.status;
    if (!query.changed) return '';
    if (now === query.before.status) return now === 'NON_COMPLIED' ? 'Accepting updates the wording of the non-compliance the client already has for this point.' : '';
    if (now === 'NON_COMPLIED') return 'Accepting raises a non-compliance to the client for this point.';
    if (query.before.status === 'NON_COMPLIED') return 'Accepting withdraws the non-compliance already sent to the client for this point.';
    return '';
  }

  resolve(item: any, query: PointQuery) {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.message = '';
    this.api.resolve(this.auditId, query.id, (this.notes[query.id] || '').trim()).pipe(takeUntil(this.destroy$), finalize(() => { this.busy = false; this.cdr.markForCheck(); })).subscribe({
      next: (result) => {
        this.message = `Query on point ${item.serial} closed.` +
          (result?.nonCompliance === 'RAISED' ? ' A non-compliance was raised to the client.' : '') +
          (result?.nonCompliance === 'WITHDRAWN' ? ' The non-compliance sent to the client was withdrawn.' : '') +
          (result?.nonCompliance === 'UPDATED' ? ' The non-compliance the client has now carries the corrected wording.' : '');
        this.load();
      },
      error: (e) => { this.error = describeApiError(e, 'The query was not closed.'); },
    });
  }

  ngOnDestroy() { this.stopVoice(); this.destroy$.next(); this.destroy$.complete(); }
}
