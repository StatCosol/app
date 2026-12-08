import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { RouterModule } from '@angular/router';

export interface Breadcrumb {
  label: string;
  route?: string;
}

export type PageHeaderBadgeTone = 'default' | 'emerald' | 'amber' | 'red' | 'sky';

@Component({
  selector: 'ui-page-header',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterModule],
  template: `
    <div class="page-heading mb-6 pb-5 border-b border-slate-200/80">
      <!-- Breadcrumbs -->
      @if (breadcrumbs.length) {
        <nav class="flex mb-2.5" aria-label="Breadcrumb">
          <ol class="inline-flex flex-wrap items-center gap-1 text-xs font-medium">
            @for (crumb of breadcrumbs; track crumb; let last = $last) {
              <li class="inline-flex items-center">
                @if (!last && crumb.route) {
                  <a [routerLink]="crumb.route"
                     class="text-slate-500 hover:text-brand-700 transition-colors">
                    {{ crumb.label }}
                  </a>
                  <svg class="w-3.5 h-3.5 mx-1.5 text-slate-300" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                    <path fill-rule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clip-rule="evenodd"></path>
                  </svg>
                }
                @if (!last && !crumb.route) {
                  <span class="text-slate-500">{{ crumb.label }}</span>
                  <svg class="w-3.5 h-3.5 mx-1.5 text-slate-300" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                    <path fill-rule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clip-rule="evenodd"></path>
                  </svg>
                }
                @if (last) {
                  <span aria-current="page" class="text-slate-700 font-semibold">{{ crumb.label }}</span>
                }
              </li>
            }
          </ol>
        </nav>
      }

      <!-- Header Row -->
      <div class="flex flex-wrap items-start sm:items-center justify-between gap-4">
        <div class="min-w-0 flex-1 basis-60">
          @if (eyebrow) {
            <p class="text-[11px] font-bold uppercase tracking-[0.09em] text-brand-700 mb-1">{{ eyebrow }}</p>
          }
          <div class="flex flex-wrap items-center gap-2.5">
            <h1 class="text-2xl font-bold text-slate-900 tracking-tight leading-tight break-words">{{ title }}</h1>
            @if (badge) {
              <span [class]="'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ' + badgeClasses">
                {{ badge }}
              </span>
            }
          </div>
          @if (subtitle) {
            <p class="mt-1 text-sm text-slate-500">{{ subtitle }}</p>
          }
        </div>
        <div class="flex flex-wrap items-center gap-2.5 max-w-full min-w-0">
          <ng-content></ng-content>
        </div>
      </div>
    </div>
  `,
})
export class PageHeaderComponent {
  @Input() title = '';
  @Input() subtitle = '';
  @Input() eyebrow = '';
  @Input() badge = '';
  @Input() badgeTone: PageHeaderBadgeTone = 'default';
  @Input() breadcrumbs: Breadcrumb[] = [];

  /** Alias so both `subtitle` and `description` work in templates */
  @Input()
  set description(val: string) { this.subtitle = val; }

  get badgeClasses(): string {
    const map: Record<PageHeaderBadgeTone, string> = {
      default: 'bg-slate-100 text-slate-700 border border-slate-200/80',
      emerald: 'bg-emerald-50 text-emerald-700 border border-emerald-200/80',
      amber: 'bg-amber-50 text-amber-800 border border-amber-200/80',
      red: 'bg-red-50 text-red-700 border border-red-200/80',
      sky: 'bg-sky-50 text-sky-700 border border-sky-200/80',
    };
    return map[this.badgeTone] || map.default;
  }
}
