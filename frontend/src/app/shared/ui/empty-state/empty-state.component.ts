import { Component, Input, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'ui-empty-state',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  template: `
    <div class="text-center py-14 px-4" style="animation: fadeUp 0.35s ease-out both">
      <!-- Icon -->
      <div class="mx-auto w-14 h-14 flex items-center justify-center rounded-2xl bg-slate-100 border border-slate-200/70 mb-4">
        <ng-content select="[slot=icon]"></ng-content>
        @if (!hasCustomIcon) {
          <svg class="h-7 w-7 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"></path>
          </svg>
        }
      </div>

      <!-- Title -->
      <h3 class="text-base font-semibold text-slate-900 mb-1">{{ title }}</h3>

      <!-- Description -->
      @if (description) {
        <p class="text-sm text-slate-500 max-w-md mx-auto mb-5 leading-relaxed">{{ description }}</p>
      }

      <!-- Action -->
      <div class="empty:hidden">
        <ng-content select="[slot=action]"></ng-content>
      </div>
    </div>
  `,
})
export class EmptyStateComponent {
  @Input() title = 'No data found';
  @Input() description = '';
  @Input() showAction = false;
  @Input() hasCustomIcon = false;
}
