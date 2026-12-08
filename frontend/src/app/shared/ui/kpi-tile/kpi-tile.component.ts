import {
  Component,
  Input,
  Output,
  EventEmitter,
  ChangeDetectionStrategy,
} from '@angular/core';
import { CommonModule } from '@angular/common';

export type KpiTileColor = 'amber' | 'blue' | 'red' | 'violet' | 'green' | 'gray' | 'emerald';

@Component({
  selector: 'ui-kpi-tile',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule],
  template: `
    <div
      class="group relative bg-white rounded-2xl p-5 flex items-start gap-4 border border-slate-200/80 shadow-sm
             transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-slate-900/5 hover:border-slate-300/90"
      [class.cursor-pointer]="hasClickListener"
      [class.cursor-default]="!hasClickListener"
      [ngClass]="accentClass"
      (click)="hasClickListener && tileClick.emit()">

      <div class="w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0 ring-1 ring-inset transition-transform duration-200 group-hover:scale-105"
           [ngClass]="iconBgClass">
        <ng-content select="[slot=icon]"></ng-content>
      </div>

      <div class="flex-1 min-w-0">
        <div class="flex items-center justify-between gap-2">
          <div class="text-[11px] font-bold text-slate-500 uppercase tracking-wider truncate">{{ label }}</div>
          @if (hasClickListener) {
            <span class="text-slate-300 group-hover:text-brand-600 group-hover:translate-x-0.5 transition-all text-xs font-bold" aria-hidden="true">→</span>
          }
        </div>
        <div class="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums leading-tight my-1"
             [ngClass]="valueColorClass">{{ value }}</div>
        @if (detail) {
          <div class="text-xs text-slate-500 leading-snug">{{ detail }}</div>
        }
        <div class="text-xs text-slate-500"><ng-content select="[slot=detail]"></ng-content></div>
      </div>
    </div>
  `,
})
export class KpiTileComponent {
  @Input() label = '';
  @Input() value: string | number = '';
  @Input() color: KpiTileColor = 'blue';
  @Input() detail = '';
  @Input() valueColor: KpiTileColor | '' = '';
  @Output() tileClick = new EventEmitter<void>();

  get hasClickListener(): boolean {
    return this.tileClick.observed;
  }

  get accentClass(): string {
    const map: Record<KpiTileColor, string> = {
      amber:   'border-l-4 border-l-amber-400',
      blue:    'border-l-4 border-l-brand-500',
      red:     'border-l-4 border-l-red-500',
      violet:  'border-l-4 border-l-violet-500',
      green:   'border-l-4 border-l-green-500',
      gray:    'border-l-4 border-l-slate-400',
      emerald: 'border-l-4 border-l-emerald-500',
    };
    return map[this.color];
  }

  get iconBgClass(): string {
    const map: Record<KpiTileColor, string> = {
      amber:   'bg-amber-50 ring-amber-200/70',
      blue:    'bg-blue-50 ring-blue-200/70',
      red:     'bg-red-50 ring-red-200/70',
      violet:  'bg-violet-50 ring-violet-200/70',
      green:   'bg-green-50 ring-green-200/70',
      gray:    'bg-slate-100 ring-slate-200/80',
      emerald: 'bg-emerald-50 ring-emerald-200/70',
    };
    return map[this.color];
  }

  get valueColorClass(): string {
    if (!this.valueColor) return '';
    const map: Record<KpiTileColor, string> = {
      amber:   'text-amber-700',
      blue:    'text-brand-700',
      red:     'text-red-600',
      violet:  'text-violet-700',
      green:   'text-green-700',
      gray:    'text-slate-600',
      emerald: 'text-emerald-700',
    };
    return map[this.valueColor];
  }
}
