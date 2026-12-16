import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { openCommandPalette } from '../workspace-tools/workspace-tools.component';

/** Header search box: opens the command palette (also Ctrl/⌘ K). */
@Component({
  selector: 'app-header-search',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="header-search" (click)="open()" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" aria-label="Search or jump to (Ctrl K)">
      <svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z"/></svg>
      <span class="header-search__text">Search or jump to…</span>
      <kbd class="header-search__kbd">Ctrl K</kbd>
    </button>
  `,
  styles: [`
    :host { display: flex; min-width: 0; }
    .header-search { display: inline-flex; align-items: center; gap: 8px; width: 100%; min-width: 44px; min-height: 40px; padding: 0 12px; border: 1px solid #e2e8f0; border-radius: 12px; background: #f8fafc; color: #475569; font-size: 14px; cursor: pointer; text-align: left; }
    .header-search:hover { background: #f1f5f9; border-color: #cbd5e1; }
    .header-search:focus-visible { outline: 3px solid #167c67; outline-offset: 2px; }
    .header-search__text { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .header-search__kbd { font: inherit; font-size: 11px; padding: 1px 6px; border: 1px solid #cbd5e1; border-radius: 4px; background: #fff; color: #475569; }
    @media (max-width: 1279.98px) { .header-search__kbd { display: none; } }
    @media (max-width: 767px) { .header-search { width: 44px; justify-content: center; padding: 0; } .header-search__text, .header-search__kbd { display: none; } }
    @media (prefers-color-scheme: dark) { .header-search { background: #0f172a; border-color: #334155; color: #cbd5e1; } .header-search__kbd { background: #1e293b; border-color: #334155; color: #cbd5e1; } }
  `],
})
export class HeaderSearchComponent {
  private readonly doc = inject(DOCUMENT);
  open(): void { openCommandPalette(this.doc); }
}
