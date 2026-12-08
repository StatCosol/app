import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';

@Component({
  selector: 'ui-filter-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="bg-white rounded-2xl border border-slate-200/80 shadow-sm px-4 py-3.5 space-y-3"
      [attr.aria-label]="ariaLabel">
      <div class="flex flex-wrap items-end gap-3">
        <ng-content></ng-content>

        @if (showClear && activeCount > 0) {
          <button
            type="button"
            (click)="cleared.emit()"
            class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 hover:text-slate-900 transition">
            <span>Clear filters</span>
            <span class="inline-flex items-center justify-center min-w-[1.15rem] h-[1.15rem] px-1 rounded-full bg-slate-700 text-white text-[10px] font-bold">
              {{ activeCount }}
            </span>
          </button>
        }

        <div class="ml-auto empty:hidden">
          <ng-content select="[slot=meta]"></ng-content>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 empty:hidden">
        <ng-content select="[slot=chips]"></ng-content>
      </div>
    </section>
  `,
})
export class FilterBarComponent {
  @Input() ariaLabel = 'Filter controls';
  @Input() activeCount = 0;
  @Input() showClear = true;
  @Output() cleared = new EventEmitter<void>();
}
