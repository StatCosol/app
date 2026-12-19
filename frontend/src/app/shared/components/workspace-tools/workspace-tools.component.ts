import { Component, DestroyRef, ElementRef, HostListener, Input, ViewChild, inject, signal, computed, ChangeDetectionStrategy } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Router } from '@angular/router';
import { Subject, of } from 'rxjs';
import { catchError, debounceTime, distinctUntilChanged, map, switchMap } from 'rxjs/operators';
import { environment } from '../../../../environments/environment';
import { MenuRegistry } from '../../navigation/menu-registry';

interface ModuleLink { label: string; url: string; group?: string }
export type PaletteKind = 'page' | 'recent' | 'client' | 'branch' | 'employee' | 'contractor' | 'document' | 'audit' | 'ticket' | 'invoice';
export interface PaletteOption { id: string; kind: PaletteKind; label: string; detail: string | null; url: string }
export interface PaletteSection { key: string; title: string; options: PaletteOption[] }
interface SearchResult { type: Exclude<PaletteKind, 'page' | 'recent'>; id: string; title: string; subtitle: string | null; route: string }

/** Event any header control can dispatch on `document` to open the palette. */
export const OPEN_COMMAND_PALETTE_EVENT = 'statco-command-palette';
export function openCommandPalette(doc: Document = document): void { doc.dispatchEvent(new CustomEvent(OPEN_COMMAND_PALETTE_EVENT)); }

const TYPE_TITLES: Record<SearchResult['type'], string> = {
  client: 'Clients', branch: 'Branches', employee: 'Employees', contractor: 'Contractors',
  document: 'Documents', audit: 'Audits', ticket: 'Requests & tickets', invoice: 'Invoices',
};
const RECENT_LIMIT = 6;
const PAGE_LIMIT = 8;

@Component({
  selector: 'app-workspace-tools',
  host: { class: 'bs-surface' },
  standalone: true,
  template: `
    @if (showToolbar) {
    <div class="workspace-tools" aria-label="Workspace tools">
      <div class="workspace-tools__identity">
        <span class="workspace-tools__mark" aria-hidden="true">S<span>↗</span></span>
        <div><span class="workspace-tools__label">STATCO · WORKSPACE</span><strong>{{ workspaceName }}</strong></div>
      </div>
      <div class="workspace-tools__actions">
        <button class="btn btn-primary workspace-tool-button" #trigger type="button" (click)="open()" aria-haspopup="dialog"><span aria-hidden="true">⌕</span> Search or jump to <kbd>Ctrl / ⌘ K</kbd></button>
        <button class="btn btn-outline-secondary workspace-tool-button" type="button" (click)="toggleDensity()" [attr.aria-pressed]="compact()" title="Switch table spacing">{{ compact() ? 'Compact view' : 'Comfortable view' }}</button>
      </div>
    </div>
    }
    <dialog #finder class="module-finder" aria-labelledby="module-finder-title" (close)="restoreFocus()" (click)="backdrop($event)">
      <div class="module-finder__heading"><h2 id="module-finder-title">Search or jump to</h2><button class="workspace-tool-button module-finder__close" type="button" (click)="close()" aria-label="Close search">✕</button></div>
      <label class="sr-only" for="module-finder-search">Search pages and records</label>
      <input class="form-control" #search id="module-finder-search" type="text" role="combobox"
        aria-autocomplete="list" aria-controls="module-finder-listbox" [attr.aria-expanded]="flat().length > 0"
        [attr.aria-activedescendant]="activeOption()?.id ?? null"
        placeholder="Type a page, client, employee, code…" autocomplete="off" spellcheck="false"
        [value]="query()" (input)="onInput(search.value)" (keydown)="onKeydown($event)" />
      <p class="module-finder__count" aria-live="polite">{{ statusText() }}</p>
      <div class="module-finder__results" id="module-finder-listbox" role="listbox" aria-label="Pages and records">
        @for (section of sections(); track section.key) {
          <div role="group" [attr.aria-labelledby]="'pal-sec-' + section.key">
            <div class="module-finder__section" [id]="'pal-sec-' + section.key" role="presentation">{{ section.title }}</div>
            @for (option of section.options; track option.id) {
              <div class="module-finder__option" role="option" [id]="option.id"
                [attr.aria-selected]="activeOption()?.id === option.id"
                [class.is-active]="activeOption()?.id === option.id"
                (mousemove)="setActive(option)" (click)="choose(option)">
                <span class="module-finder__label">{{ option.label }}</span>
                @if (option.detail) { <span class="module-finder__detail">{{ option.detail }}</span> }
              </div>
            }
          </div>
        }
        @if (!flat().length) { <p class="module-finder__empty">{{ query().trim() ? 'No matches. Try a different name or code.' : 'Start typing to search.' }}</p> }
      </div>
      @if (error()) { <p role="alert">{{ error() }}</p> }
      <footer><span><kbd>↑</kbd><kbd>↓</kbd> to move</span> <span><kbd>Enter</kbd> to open</span> <span><kbd>Esc</kbd> to close</span></footer>
    </dialog>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './workspace-tools.component.scss',
})
export class WorkspaceToolsComponent {
  @Input() showToolbar = false;
  private readonly doc = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly http = inject(HttpClient, { optional: true });
  private readonly registry = inject(MenuRegistry);
  @ViewChild('finder', { static: true }) finder!: ElementRef<HTMLDialogElement>;
  @ViewChild('search', { static: true }) search!: ElementRef<HTMLInputElement>;
  private previousFocus: HTMLElement | null = null;
  readonly compact = signal(false);
  readonly query = signal('');
  readonly links = signal<ModuleLink[]>([]);
  readonly error = signal('');
  readonly results = signal<SearchResult[]>([]);
  readonly searching = signal(false);
  readonly recents = signal<PaletteOption[]>([]);
  readonly activeIndex = signal(0);
  private readonly search$ = new Subject<string>();

  /** Menu pages matching the query (all pages when the query is empty). */
  readonly filtered = computed(() => {
    const q = this.query().trim().toLocaleLowerCase();
    return this.links().filter(link => !q || link.label.toLocaleLowerCase().includes(q) || (link.group ?? '').toLocaleLowerCase().includes(q));
  });

  readonly sections = computed<PaletteSection[]>(() => {
    const q = this.query().trim();
    const out: PaletteSection[] = [];
    if (!q && this.recents().length) out.push({ key: 'recent', title: 'Recent', options: this.recents().map((r, i) => ({ ...r, id: `pal-recent-${i}` })) });
    const pages = this.filtered()
      .slice()
      .sort((a, b) => q ? this.pageRank(a, q) - this.pageRank(b, q) : 0)
      .slice(0, q ? PAGE_LIMIT : PAGE_LIMIT)
      .map((link, i): PaletteOption => ({ id: `pal-page-${i}`, kind: 'page', label: link.label, detail: link.group || null, url: link.url }));
    if (pages.length) out.push({ key: 'pages', title: q ? 'Go to page' : 'Pages', options: pages });
    const byType = new Map<SearchResult['type'], PaletteOption[]>();
    this.results().forEach((r, i) => {
      const list = byType.get(r.type) ?? [];
      list.push({ id: `pal-${r.type}-${i}`, kind: r.type, label: r.title, detail: r.subtitle, url: r.route });
      byType.set(r.type, list);
    });
    for (const [type, options] of byType) out.push({ key: type, title: TYPE_TITLES[type] ?? type, options });
    return out;
  });
  readonly flat = computed(() => this.sections().flatMap(s => s.options));
  readonly activeOption = computed(() => this.flat()[Math.min(this.activeIndex(), this.flat().length - 1)] ?? null);
  readonly statusText = computed(() => {
    if (this.searching()) return 'Searching records…';
    const n = this.flat().length;
    return n === 1 ? '1 result' : `${n} results`;
  });

  get workspaceName(): string {
    const names: Record<string, string> = { admin: 'Administration', accounts: 'Accounts & billing', sales: 'Sales', auditor: 'Audit & assurance', contractor: 'Contractor operations', 'pf-team': 'PF & ESI operations', client: 'Client operations', ess: 'Employee self service', ceo: 'Executive overview', cco: 'Compliance oversight', branch: 'Branch operations', payroll: 'Payroll operations', crm: 'Client relationships' };
    return names[this.portal] || 'Your workspace';
  }
  private get portal(): string { return this.router.url.split(/[/?#]/).filter(Boolean)[0] ?? ''; }

  constructor() {
    try { this.compact.set(this.doc.defaultView?.localStorage.getItem('statco.ui.density') === 'compact'); } catch { /* Storage can be disabled. */ }
    this.applyDensity();
    const sub = this.search$.pipe(
      map(q => q.trim()),
      debounceTime(200),
      distinctUntilChanged(),
      switchMap(q => {
        if (q.length < 2 || !this.http) { this.searching.set(false); return of([] as SearchResult[]); }
        this.searching.set(true);
        const params = new HttpParams().set('q', q.slice(0, 80));
        return this.http.get<{ results: SearchResult[] }>(`${environment.apiBaseUrl || ''}/api/v1/search`, { params }).pipe(
          map(res => Array.isArray(res?.results) ? res.results : []),
          catchError(() => of([] as SearchResult[])),
        );
      }),
    ).subscribe(results => { this.results.set(results); this.searching.set(false); this.clampActive(); });
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
  }

  toggleDensity(): void {
    this.compact.update(value => !value);
    this.applyDensity();
    try { this.doc.defaultView?.localStorage.setItem('statco.ui.density', this.compact() ? 'compact' : 'comfortable'); } catch { /* Preference remains available for this session. */ }
  }
  private applyDensity(): void { this.doc.documentElement.dataset['uiDensity'] = this.compact() ? 'compact' : 'comfortable'; }

  @HostListener('document:keydown', ['$event']) shortcut(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || event.altKey) return;
    if (this.doc.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]')) return;
    event.preventDefault(); this.open();
  }
  @HostListener(`document:${OPEN_COMMAND_PALETTE_EVENT}`) openFromHeader(): void { this.open(); }

  open(): void {
    if (this.finder.nativeElement.open) return;
    this.links.set(this.collectLinks());
    this.recents.set(this.loadRecents());
    this.query.set(''); this.error.set(''); this.results.set([]); this.activeIndex.set(0); this.search$.next('');
    this.previousFocus = this.doc.activeElement instanceof HTMLElement ? this.doc.activeElement : null;
    this.finder.nativeElement.showModal(); this.search.nativeElement.focus();
  }

  /** The role's menu from the sidebar registry, else the links rendered in this portal's navigation. */
  private collectLinks(): ModuleLink[] {
    const prefix = '/' + this.portal + '/';
    const unique = new Map<string, ModuleLink>();
    for (const entry of this.registry.entries()) {
      if (entry.route.startsWith(prefix)) unique.set(entry.route, { label: entry.label, url: entry.route, group: entry.group });
    }
    const shell = this.host.nativeElement.closest('.workspace-ui');
    const base = new URL(this.doc.baseURI);
    shell?.querySelectorAll<HTMLAnchorElement>('aside a[href], nav a[href]').forEach(anchor => {
      const url = new URL(anchor.href, base);
      if (url.origin !== base.origin) return;
      const route = base.pathname !== '/' && url.pathname.startsWith(base.pathname)
        ? '/' + url.pathname.slice(base.pathname.length) : url.pathname;
      if (!route.startsWith(prefix)) return;
      const label = (anchor.getAttribute('aria-label') || anchor.getAttribute('data-tip') || anchor.getAttribute('title') || anchor.textContent || '').replace(/\s+/g, ' ').trim();
      const key = route + url.search;
      if (label && !unique.has(key)) unique.set(key, { label, url: key });
    });
    return [...unique.values()];
  }

  private pageRank(link: ModuleLink, q: string): number {
    const label = link.label.toLocaleLowerCase(); const needle = q.toLocaleLowerCase();
    return label === needle ? 0 : label.startsWith(needle) ? 1 : label.includes(needle) ? 2 : 3;
  }

  onInput(value: string): void {
    this.query.set(value); this.activeIndex.set(0); this.error.set('');
    if (value.trim().length < 2) this.results.set([]);
    this.search$.next(value);
  }

  onKeydown(event: KeyboardEvent): void {
    const count = this.flat().length;
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); if (count) this.activeIndex.set((this.currentIndex() + 1) % count); break;
      case 'ArrowUp': event.preventDefault(); if (count) this.activeIndex.set((this.currentIndex() - 1 + count) % count); break;
      case 'Home': if (count) { event.preventDefault(); this.activeIndex.set(0); } break;
      case 'End': if (count) { event.preventDefault(); this.activeIndex.set(count - 1); } break;
      case 'Enter': event.preventDefault(); this.openFirst(); break;
      default: return;
    }
    this.scrollActiveIntoView();
  }
  private currentIndex(): number { return Math.min(this.activeIndex(), Math.max(this.flat().length - 1, 0)); }
  private clampActive(): void { if (this.activeIndex() >= this.flat().length) this.activeIndex.set(0); }
  private scrollActiveIntoView(): void {
    const id = this.activeOption()?.id; if (!id) return;
    queueMicrotask(() => this.doc.getElementById(id)?.scrollIntoView?.({ block: 'nearest' }));
  }
  setActive(option: PaletteOption): void { const i = this.flat().findIndex(o => o.id === option.id); if (i >= 0) this.activeIndex.set(i); }

  close(): void { this.finder.nativeElement.close(); }
  restoreFocus(): void { if (this.previousFocus?.isConnected) this.previousFocus.focus(); }
  backdrop(event: MouseEvent): void {
    if (event.target !== this.finder.nativeElement) return;
    const box = this.finder.nativeElement.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) this.close();
  }
  /** Open the highlighted option (the first one unless the user moved). */
  openFirst(): void { const option = this.activeOption(); if (option) void this.choose(option); }
  choose(option: PaletteOption): Promise<void> {
    return this.navigate({ label: option.label, url: option.url }, option);
  }
  async navigate(link: ModuleLink, option?: PaletteOption): Promise<void> {
    try {
      if (await this.router.navigateByUrl(link.url)) {
        this.remember(option ?? { id: '', kind: 'page', label: link.label, detail: link.group ?? null, url: link.url });
        this.close();
      } else this.error.set('This page is unavailable. Please choose another one.');
    }
    catch { this.error.set('Unable to open this page. Please try again.'); }
  }

  private recentKey(): string { return 'statco.palette.recent.' + this.portal; }
  private loadRecents(): PaletteOption[] {
    try {
      const raw = this.doc.defaultView?.localStorage.getItem(this.recentKey());
      const parsed = raw ? JSON.parse(raw) : [];
      return (Array.isArray(parsed) ? parsed : [])
        .filter((r: any) => r && typeof r.label === 'string' && typeof r.url === 'string' && r.url.startsWith('/' + this.portal + '/'))
        .slice(0, RECENT_LIMIT)
        .map((r: any): PaletteOption => ({ id: '', kind: 'recent', label: r.label, detail: typeof r.detail === 'string' ? r.detail : null, url: r.url }));
    } catch { return []; }
  }
  /**
   * Remembers menu pages only. Records (employee, client, invoice names) are
   * personal or business data and are never written to browser storage, nor
   * is the search text.
   */
  private remember(option: PaletteOption): void {
    if (option.kind !== 'page' && option.kind !== 'recent') return;
    try {
      const next = [{ label: option.label, detail: option.detail, url: option.url }, ...this.loadRecents().filter(r => r.url !== option.url).map(r => ({ label: r.label, detail: r.detail, url: r.url }))].slice(0, RECENT_LIMIT);
      this.doc.defaultView?.localStorage.setItem(this.recentKey(), JSON.stringify(next));
    } catch { /* Recent items are a convenience only. */ }
  }
}
