import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { DialogFocusDirective } from '../../directives/dialog-focus.directive';

export type DrawerSize = 'sm' | 'md' | 'lg' | 'xl';

let nextDrawerId = 0;

@Component({
  selector: 'ui-drawer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DialogFocusDirective],
  template: `
    @if (isOpen) {
      <div
        class="fixed inset-0 z-50 flex justify-end"
        uiDialogFocus
        (uiDialogEscape)="onEscapeKey()"
        role="dialog"
        aria-modal="true"
        [attr.aria-labelledby]="title ? 'drawer-title-' + drawerUid : null">
        <!-- Backdrop -->
        <div
          class="fixed inset-0 bg-slate-900/50 backdrop-blur-[2px] transition-opacity"
          (click)="closeOnBackdrop && close()">
        </div>

        <!-- Slide-over Panel -->
        <div
          [class]="'relative z-10 flex h-full w-full flex-col bg-white shadow-2xl border-l border-slate-200/80 ' + panelClasses"
          (click)="$event.stopPropagation()">
          <!-- Header -->
          <div class="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200/80 px-5 py-4 sm:px-6 bg-slate-50/70">
            <div class="min-w-0">
              @if (eyebrow) {
                <p class="text-[11px] font-bold uppercase tracking-[0.08em] text-brand-700 mb-0.5">{{ eyebrow }}</p>
              }
              @if (title) {
                <h2 [id]="'drawer-title-' + drawerUid" class="text-lg font-bold text-slate-900 leading-snug">{{ title }}</h2>
              }
              @if (subtitle) {
                <p class="text-xs text-slate-500 mt-0.5">{{ subtitle }}</p>
              }
            </div>
            @if (showCloseButton) {
              <button
                type="button"
                class="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors"
                aria-label="Close panel"
                (click)="close()">
                <svg class="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
                </svg>
              </button>
            }
          </div>

          <!-- Body -->
          <div class="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
            <ng-content></ng-content>
          </div>

          <!-- Footer -->
          @if (showFooter) {
            <div class="flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-slate-200/80 bg-slate-50/80 px-5 py-3.5 sm:px-6 empty:hidden">
              <ng-content select="[slot=footer]"></ng-content>
            </div>
          }
        </div>
      </div>
    }
  `,
})
export class DrawerComponent {
  @Input() isOpen = false;
  @Input() eyebrow = '';
  @Input() title = '';
  @Input() subtitle = '';
  @Input() size: DrawerSize = 'md';
  @Input() showCloseButton = true;
  @Input() showFooter = true;
  @Input() closeOnBackdrop = true;
  @Input() closeOnEscape = true;

  readonly drawerUid = `drawer-${++nextDrawerId}`;

  @Output() closed = new EventEmitter<void>();

  onEscapeKey(): void {
    if (this.isOpen && this.closeOnEscape) {
      this.close();
    }
  }

  close(): void {
    this.closed.emit();
  }

  get panelClasses(): string {
    const map: Record<DrawerSize, string> = {
      sm: 'max-w-md',
      md: 'max-w-xl',
      lg: 'max-w-2xl',
      xl: 'max-w-4xl',
    };
    return map[this.size] || map.md;
  }
}
