import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Input,
  OnChanges,
  OnDestroy,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { AiDocCheckResultComponent } from './ai-doc-check-result.component';
import {
  AiDocCheckApi,
  AiDocCheckSource,
  AiDocCheckView,
  toAiDocCheckView,
} from './ai-doc-check.api';

/**
 * Reviewer view of the AI check for one document: shows the latest stored
 * check with the extracted fields, and lets the reviewer run it again.
 * Hidden entirely when AI is off or the reviewer cannot see the check.
 */
@Component({
  standalone: true,
  selector: 'app-ai-doc-check-panel',
  imports: [AiDocCheckResultComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible) {
      <section class="ai-panel" aria-label="AI document check">
        @if (loading) {
          <p class="muted">Reading AI check…</p>
        } @else if (view) {
          <app-ai-doc-check-result [view]="view" [showFields]="true" />
        } @else {
          <p class="muted">No AI check yet for this document.</p>
        }
        <button type="button" class="run" (click)="run()" [disabled]="loading">
          {{ view ? 'Re-run AI check' : 'Run AI check' }}
        </button>
      </section>
    }
  `,
  styles: [`
    .ai-panel { margin: 8px 0 12px; }
    .muted { font-size: 12px; color: #4b5563; margin: 4px 0; }
    .run { font-size: 12px; padding: 3px 10px; border: 1px solid #9ca3af; border-radius: 6px; background: #fff; color: #1f2937; cursor: pointer; }
    .run:disabled { opacity: .6; cursor: default; }
  `],
})
export class AiDocCheckPanelComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) documentId!: string;
  @Input() source: AiDocCheckSource = 'CONTRACTOR';

  visible = false;
  loading = false;
  view: AiDocCheckView | null = null;
  private sub?: Subscription;

  constructor(
    private api: AiDocCheckApi,
    private cdr: ChangeDetectorRef,
  ) {}

  ngOnChanges(): void {
    this.view = null;
    this.visible = false;
    if (!this.documentId) return;
    this.sub?.unsubscribe();
    this.loading = true;
    this.sub = this.api.latest(this.source, this.documentId).subscribe({
      next: (res) => {
        this.loading = false;
        this.view = toAiDocCheckView(res?.check);
        // Nothing to show and nothing to run: keep the reviewer's view clean.
        this.visible = !!this.view || !!res?.aiAvailable;
        this.cdr.markForCheck();
      },
      error: () => {
        this.loading = false;
        this.visible = false;
        this.cdr.markForCheck();
      },
    });
  }

  run(): void {
    if (this.loading) return;
    this.sub?.unsubscribe();
    this.loading = true;
    this.cdr.markForCheck();
    const id = this.documentId;
    this.sub = this.api.run(this.source, id).subscribe({
      next: (res) => {
        if (id !== this.documentId) return;
        this.loading = false;
        this.view = toAiDocCheckView(res);
        this.cdr.markForCheck();
      },
      error: () => {
        this.loading = false;
        this.cdr.markForCheck();
      },
    });
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }
}
