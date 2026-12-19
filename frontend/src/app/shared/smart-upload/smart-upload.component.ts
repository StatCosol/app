import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs/operators';
import { ToastService } from '../toast/toast.service';
import { describeApiError } from '../utils/api-error.util';
import {
  SmartBatch,
  SmartBatchFile,
  SmartDecision,
  SmartFrequency,
  SmartItemOption,
  SmartUploadApi,
} from './smart-upload.api';

const MAX_FILES = 50;
const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPT_EXT = ['.pdf', '.png', '.jpg', '.jpeg', '.xls', '.xlsx'];

interface ReviewRow {
  file: SmartBatchFile;
  include: boolean;
  rejected: boolean;
  itemCode: string;
  branchId: string;
  year: number | null;
  month: number | null;
  quarter: number | null;
  half: number | null;
  outcome: 'FILED' | 'REJECTED' | 'FAILED' | null;
  outcomeMessage: string;
}

/**
 * Drop a batch of files, let AI suggest what each one is, review, then file.
 * Nothing is filed until the user presses "File selected"; filing goes through
 * the normal upload endpoints on the server. Works without AI: rows then carry
 * filename hints only and start unselected.
 */
@Component({
  selector: 'app-smart-upload',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <section class="rounded-xl border border-gray-200 bg-white p-4 mb-4" aria-label="Smart upload">
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 class="text-base font-semibold text-gray-900">Smart upload</h3>
          <p class="text-sm text-gray-600">
            Drop up to {{ maxFiles }} files. We suggest the {{ itemNoun }}, period and branch for each — you confirm before anything is filed.
          </p>
        </div>
        @if (batch) {
          <button type="button" class="text-sm text-gray-600 underline" (click)="discard()" [disabled]="busy">
            Start over
          </button>
        }
      </div>

      @if (!batch) {
        <label
          class="flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-4 py-8 text-center cursor-pointer transition-colors"
          [class.border-brand-500]="dragging"
          [class.bg-brand-50]="dragging"
          [class.border-gray-300]="!dragging"
          (dragover)="onDragOver($event)"
          (dragleave)="dragging = false"
          (drop)="onDrop($event)">
          <input type="file" class="sr-only" multiple [accept]="accept" (change)="onPick($event)" [disabled]="busy" />
          @if (busy) {
            <span class="text-sm font-medium text-gray-800">Reading {{ pendingCount }} file(s)…</span>
            <span class="text-xs text-gray-600">This can take a minute for large batches.</span>
          } @else {
            <span class="text-sm font-medium text-gray-800">Drag files here or click to choose</span>
            <span class="text-xs text-gray-600">PDF, PNG, JPEG, XLS/XLSX · up to 10 MB each</span>
          }
        </label>
      } @else {
        @if (!batch.aiAvailable) {
          <p class="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
            AI sorting is not available right now. Rows are pre-filled from file names where possible — please choose each one.
          </p>
        }
        <div class="flex flex-wrap items-center gap-2 mb-3">
          <button type="button" class="rounded-md border border-gray-300 px-3 py-1.5 text-sm" (click)="selectConfident()" [disabled]="busy">
            Select confident matches
          </button>
          <button type="button" class="rounded-md border border-gray-300 px-3 py-1.5 text-sm" (click)="selectAllReady()" [disabled]="busy">
            Select all complete rows
          </button>
          <button type="button" class="rounded-md border border-gray-300 px-3 py-1.5 text-sm" (click)="clearSelection()" [disabled]="busy">
            Clear selection
          </button>
          <span class="ml-auto text-sm text-gray-700">{{ selectedCount }} to file · {{ rejectedCount }} to reject</span>
          <button type="button" class="rounded-md bg-brand-600 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            (click)="fileAll()" [disabled]="busy || (selectedCount === 0 && rejectedCount === 0)">
            {{ busy ? 'Filing…' : 'File selected' }}
          </button>
        </div>

        <div class="overflow-x-auto">
          <table class="min-w-full text-sm">
            <thead>
              <tr class="text-left text-xs uppercase text-gray-600 border-b">
                <th class="py-2 pr-2" scope="col"><span class="sr-only">File this row</span></th>
                <th class="py-2 pr-2" scope="col">File</th>
                <th class="py-2 pr-2" scope="col">{{ itemNounTitle }}</th>
                @if (branches.length > 1) {
                  <th class="py-2 pr-2" scope="col">Branch</th>
                }
                <th class="py-2 pr-2" scope="col">Period</th>
                <th class="py-2 pr-2" scope="col">Match</th>
                <th class="py-2" scope="col"><span class="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              @for (row of rows; track row.file.id) {
                <tr class="border-b align-top" [class.opacity-60]="row.rejected || row.outcome === 'FILED'">
                  <td class="py-2 pr-2">
                    <input type="checkbox" [(ngModel)]="row.include" [disabled]="!isOpen(row) || row.rejected || !ready(row)"
                      [attr.aria-label]="'File ' + row.file.originalName" />
                  </td>
                  <td class="py-2 pr-2 max-w-[220px]">
                    <div class="font-medium text-gray-900 break-words">{{ row.file.originalName }}</div>
                    <div class="text-xs text-gray-600">{{ sizeLabel(row.file.size) }}</div>
                    @if (row.file.status === 'INVALID') {
                      <div class="text-xs text-red-700">{{ row.file.error }}</div>
                    }
                  </td>
                  <td class="py-2 pr-2">
                    @if (isOpen(row)) {
                      <select class="field-select w-56" [(ngModel)]="row.itemCode" (ngModelChange)="onItemChange(row)"
                        [attr.aria-label]="itemNounTitle + ' for ' + row.file.originalName" [disabled]="row.rejected">
                        <option value="">Choose…</option>
                        @for (item of itemsFor(row); track item.code) {
                          <option [value]="item.code">{{ item.name }} · {{ freqLabel(item.frequency) }}</option>
                        }
                      </select>
                    }
                  </td>
                  @if (branches.length > 1) {
                    <td class="py-2 pr-2">
                      @if (isOpen(row)) {
                        <select class="field-select w-44" [(ngModel)]="row.branchId" (ngModelChange)="onBranchChange(row)"
                          [attr.aria-label]="'Branch for ' + row.file.originalName" [disabled]="row.rejected">
                          <option value="">Choose…</option>
                          @for (b of branchesFor(row); track b.id) {
                            <option [value]="b.id">{{ b.name }}</option>
                          }
                        </select>
                      }
                    </td>
                  }
                  <td class="py-2 pr-2 whitespace-nowrap">
                    @if (isOpen(row)) {
                      <select class="field-select w-24" [(ngModel)]="row.year" (ngModelChange)="touch(row)"
                        [attr.aria-label]="'Year for ' + row.file.originalName" [disabled]="row.rejected">
                        <option [ngValue]="null">Year</option>
                        @for (y of years; track y) {
                          <option [ngValue]="y">{{ y }}</option>
                        }
                      </select>
                      @switch (periodKind(row)) {
                        @case ('MONTH') {
                          <select class="field-select w-28 ml-1" [(ngModel)]="row.month" (ngModelChange)="touch(row)"
                            [attr.aria-label]="'Month for ' + row.file.originalName" [disabled]="row.rejected">
                            <option [ngValue]="null">Month</option>
                            @for (m of months; track m.value) {
                              <option [ngValue]="m.value">{{ m.label }}</option>
                            }
                          </select>
                        }
                        @case ('QUARTER') {
                          <select class="field-select w-20 ml-1" [(ngModel)]="row.quarter" (ngModelChange)="touch(row)"
                            [attr.aria-label]="'Quarter for ' + row.file.originalName" [disabled]="row.rejected">
                            <option [ngValue]="null">Qtr</option>
                            @for (q of [1, 2, 3, 4]; track q) {
                              <option [ngValue]="q">Q{{ q }}</option>
                            }
                          </select>
                        }
                        @case ('HALF') {
                          <select class="field-select w-20 ml-1" [(ngModel)]="row.half" (ngModelChange)="touch(row)"
                            [attr.aria-label]="'Half for ' + row.file.originalName" [disabled]="row.rejected">
                            <option [ngValue]="null">Half</option>
                            <option [ngValue]="1">H1</option>
                            <option [ngValue]="2">H2</option>
                          </select>
                        }
                      }
                    }
                  </td>
                  <td class="py-2 pr-2 max-w-[240px]">
                    @if (row.file.suggestion; as s) {
                      <span class="inline-block rounded-full px-2 py-0.5 text-xs font-medium" [class]="badgeClass(s.confidence, s.source)">
                        {{ badgeLabel(s.confidence, s.source) }}
                      </span>
                      @if (s.reason) {
                        <div class="text-xs text-gray-600 mt-1">{{ s.reason }}</div>
                      }
                    }
                  </td>
                  <td class="py-2 text-right whitespace-nowrap">
                    @if (row.outcome) {
                      <span class="text-xs font-medium"
                        [class.text-green-700]="row.outcome === 'FILED'"
                        [class.text-gray-700]="row.outcome === 'REJECTED'"
                        [class.text-red-700]="row.outcome === 'FAILED'">
                        {{ outcomeLabel(row) }}
                      </span>
                    } @else if (isOpen(row)) {
                      <button type="button" class="text-xs underline" [class.text-red-700]="!row.rejected" (click)="toggleReject(row)">
                        {{ row.rejected ? 'Undo reject' : 'Reject' }}
                      </button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <p class="mt-2 text-xs text-gray-600">
          Unfiled files are kept for 24 hours, then deleted. Filed documents go through the usual review.
        </p>
      }
    </section>
  `,
})
export class SmartUploadComponent implements OnChanges {
  /** CRM only: client the documents are for. */
  @Input() companyId: string | null = null;
  /** Optional: restrict suggestions to one branch. */
  @Input() branchId: string | null = null;
  /** "compliance item" for branches, "document type" for contractors. */
  @Input() itemNoun = 'compliance item';
  @Output() filed = new EventEmitter<number>();

  readonly maxFiles = MAX_FILES;
  readonly accept = ACCEPT_EXT.join(',');
  readonly months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ].map((label, i) => ({ value: i + 1, label }));
  readonly years: number[] = (() => {
    const now = new Date().getFullYear();
    return Array.from({ length: 6 }, (_, i) => now + 1 - i);
  })();

  batch: SmartBatch | null = null;
  rows: ReviewRow[] = [];
  busy = false;
  dragging = false;
  pendingCount = 0;

  constructor(
    private readonly api: SmartUploadApi,
    private readonly toast: ToastService,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  /**
   * Rows keep the branch they were read for. Once the page shows another
   * branch, filing them would put the documents under the previous one.
   */
  private branchRevision = 0;

  ngOnChanges(changes: SimpleChanges): void {
    const branch = changes['branchId'];
    if (!branch || branch.firstChange) return;
    // A delayed batch for A stays stale even if the user switches A → B → A.
    this.branchRevision++;
    if (!this.batch) return;
    const waiting = this.rows.some((r) => this.isOpen(r));
    this.discard();
    if (waiting) this.toast.info('Branch changed', this.busy
      ? 'The earlier submission is still processing for its original branch.'
      : 'Choose the files again for this branch. Nothing more was filed.');
  }

  get itemNounTitle(): string {
    return this.itemNoun.charAt(0).toUpperCase() + this.itemNoun.slice(1);
  }
  get branches() {
    return this.batch?.options.branches ?? [];
  }
  get items(): SmartItemOption[] {
    return this.batch?.options.items ?? [];
  }
  get selectedCount(): number {
    return this.rows.filter((r) => this.isOpen(r) && r.include && !r.rejected && this.ready(r)).length;
  }
  get rejectedCount(): number {
    return this.rows.filter((r) => this.isOpen(r) && r.rejected).length;
  }

  // ─── Picking files ──────────────────────────────────────

  onDragOver(e: DragEvent) {
    e.preventDefault();
    this.dragging = true;
  }

  onDrop(e: DragEvent) {
    e.preventDefault();
    this.dragging = false;
    this.start(Array.from(e.dataTransfer?.files ?? []));
  }

  onPick(e: Event) {
    const input = e.target as HTMLInputElement;
    this.start(Array.from(input.files ?? []));
    input.value = '';
  }

  private start(files: File[]) {
    if (this.busy || !files.length) return;
    if (files.length > MAX_FILES) {
      this.toast.warning(`Up to ${MAX_FILES} files at a time`, `You dropped ${files.length}.`);
      return;
    }
    const tooBig = files.filter((f) => f.size > MAX_BYTES);
    const wrongType = files.filter((f) => !ACCEPT_EXT.some((ext) => f.name.toLowerCase().endsWith(ext)));
    if (tooBig.length || wrongType.length) {
      const names = [...tooBig, ...wrongType].slice(0, 3).map((f) => f.name).join(', ');
      this.toast.warning('Some files were left out', `${names} — only PDF, images or Excel up to 10 MB.`);
    }
    const ok = files.filter((f) => !tooBig.includes(f) && !wrongType.includes(f));
    if (!ok.length) return;

    this.busy = true;
    this.pendingCount = ok.length;
    const branchId = this.branchId;
    const revision = this.branchRevision;
    this.api
      .stage(ok, { companyId: this.companyId || undefined, branchId: branchId || undefined })
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (batch) => {
          if (this.branchRevision === revision && this.branchId === branchId) return this.load(batch);
          this.api.discard(batch.batchId).subscribe({ error: () => undefined });
        },
        error: (err) => this.toast.error('Could not read the files', describeApiError(err)),
      });
  }

  private load(batch: SmartBatch) {
    this.batch = batch;
    const onlyBranch = batch.options.branches.length === 1 ? batch.options.branches[0].id : '';
    this.rows = batch.files.map((file) => {
      const s = file.suggestion;
      return {
        file,
        include: !!s?.preselected,
        rejected: false,
        itemCode: s?.itemCode ?? '',
        branchId: s?.branchId ?? onlyBranch,
        year: s?.periodYear ?? null,
        month: s?.periodMonth ?? null,
        quarter: s?.periodQuarter ?? null,
        half: s?.periodHalf ?? null,
        outcome: file.status === 'INVALID' ? 'FAILED' : null,
        outcomeMessage: file.status === 'INVALID' ? 'Not accepted' : '',
      };
    });
  }

  // ─── Row editing ────────────────────────────────────────

  isOpen(row: ReviewRow): boolean {
    return row.file.status === 'STAGED' && row.outcome !== 'FILED' && row.outcome !== 'REJECTED';
  }

  itemFor(row: ReviewRow): SmartItemOption | undefined {
    return this.items.find((i) => i.code === row.itemCode);
  }

  itemsFor(row: ReviewRow): SmartItemOption[] {
    return row.branchId ? this.items.filter((i) => i.branchIds.includes(row.branchId)) : this.items;
  }

  branchesFor(row: ReviewRow) {
    const item = this.itemFor(row);
    return item ? this.branches.filter((b) => item.branchIds.includes(b.id)) : this.branches;
  }

  periodKind(row: ReviewRow): 'MONTH' | 'QUARTER' | 'HALF' | 'NONE' {
    if (this.batch?.mode === 'CONTRACTOR') return 'MONTH';
    const f = this.itemFor(row)?.frequency;
    if (f === 'QUARTERLY') return 'QUARTER';
    if (f === 'HALF_YEARLY') return 'HALF';
    if (f === 'YEARLY') return 'NONE';
    return 'MONTH';
  }

  ready(row: ReviewRow): boolean {
    if (!row.itemCode || !row.branchId || !row.year) return false;
    const item = this.itemFor(row);
    if (!item || !item.branchIds.includes(row.branchId)) return false;
    switch (this.periodKind(row)) {
      case 'MONTH': return !!row.month;
      case 'QUARTER': return !!row.quarter;
      case 'HALF': return !!row.half;
      default: return true;
    }
  }

  /** Editing a row counts as confirming it once it is complete. */
  touch(row: ReviewRow) {
    row.include = this.ready(row);
    if (row.outcome === 'FAILED') { row.outcome = null; row.outcomeMessage = ''; }
  }

  onItemChange(row: ReviewRow) {
    const item = this.itemFor(row);
    if (item && row.branchId && !item.branchIds.includes(row.branchId)) row.branchId = '';
    if (item && !row.branchId && item.branchIds.length === 1) row.branchId = item.branchIds[0];
    this.touch(row);
  }

  onBranchChange(row: ReviewRow) {
    const item = this.itemFor(row);
    if (item && row.branchId && !item.branchIds.includes(row.branchId)) row.itemCode = '';
    this.touch(row);
  }

  toggleReject(row: ReviewRow) {
    row.rejected = !row.rejected;
    if (row.rejected) row.include = false;
  }

  selectConfident() {
    for (const r of this.rows)
      if (this.isOpen(r) && !r.rejected) r.include = !!r.file.suggestion?.preselected && this.ready(r);
  }

  selectAllReady() {
    for (const r of this.rows) if (this.isOpen(r) && !r.rejected) r.include = this.ready(r);
  }

  clearSelection() {
    for (const r of this.rows) r.include = false;
  }

  // ─── Filing ─────────────────────────────────────────────

  fileAll() {
    if (!this.batch || this.busy) return;
    const decisions: SmartDecision[] = [];
    for (const r of this.rows) {
      if (!this.isOpen(r)) continue;
      if (r.rejected) {
        decisions.push({ fileId: r.file.id, action: 'REJECT' });
        continue;
      }
      if (!r.include || !this.ready(r)) continue;
      const kind = this.periodKind(r);
      decisions.push({
        fileId: r.file.id,
        action: 'FILE',
        itemCode: r.itemCode,
        branchId: r.branchId,
        periodYear: r.year!,
        periodMonth: kind === 'MONTH' ? r.month! : undefined,
        periodQuarter: kind === 'QUARTER' ? r.quarter! : undefined,
        periodHalf: kind === 'HALF' ? r.half! : undefined,
      });
    }
    if (!decisions.length) return;

    this.busy = true;
    const submitted = this.batch;
    this.api
      .commit(submitted.batchId, decisions)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (res) => {
          if (this.batch !== submitted) {
            this.toast.info('Previous branch', `${res.filed} filed, ${res.failed} need attention. Check the original branch.`);
            return;
          }
          for (const result of res.results) {
            const row = this.rows.find((r) => r.file.id === result.fileId);
            if (!row) continue;
            row.outcome = result.status;
            row.outcomeMessage = result.error ?? '';
            row.include = false;
          }
          if (res.failed) {
            this.toast.warning(`${res.filed} filed, ${res.failed} need attention`, 'Check the rows marked in red.');
          } else {
            this.toast.success(`${res.filed} document(s) filed`);
          }
          if (res.filed) this.filed.emit(res.filed);
        },
        error: (err) => this.toast.error('Filing failed', describeApiError(err)),
      });
  }

  discard() {
    const id = this.batch?.batchId;
    this.batch = null;
    this.rows = [];
    if (id && !this.busy) this.api.discard(id).subscribe({ error: () => undefined });
  }

  // ─── Labels ─────────────────────────────────────────────

  freqLabel(f: SmartFrequency): string {
    return { MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', HALF_YEARLY: 'Half-yearly', YEARLY: 'Yearly' }[f] ?? f;
  }

  sizeLabel(bytes: number): string {
    if (!bytes) return '';
    return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  badgeLabel(conf: number, source: 'AI' | 'FILENAME'): string {
    if (source === 'FILENAME') return conf > 0 ? 'Name hint' : 'No match';
    const pct = Math.round(conf * 100);
    const threshold = this.batch?.autoSelectThreshold ?? 0.85;
    if (conf >= threshold) return `Confident · ${pct}%`;
    if (conf >= 0.5) return `Check · ${pct}%`;
    return conf > 0 ? `Unsure · ${pct}%` : 'No match';
  }

  badgeClass(conf: number, source: 'AI' | 'FILENAME'): string {
    const threshold = this.batch?.autoSelectThreshold ?? 0.85;
    if (source === 'AI' && conf >= threshold) return 'bg-green-100 text-green-800';
    if (conf >= 0.5) return 'bg-amber-100 text-amber-900';
    return 'bg-gray-100 text-gray-700';
  }

  outcomeLabel(row: ReviewRow): string {
    if (row.outcome === 'FILED') return 'Filed';
    if (row.outcome === 'REJECTED') return 'Rejected';
    return row.outcomeMessage || 'Failed';
  }
}
