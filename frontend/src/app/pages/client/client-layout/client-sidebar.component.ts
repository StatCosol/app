import { MenuRegistry } from '../../../shared/navigation/menu-registry';
import { applyRememberedGroups, toggleRememberedGroup } from '../../../shared/navigation/nav-group-memory';
import { activeNavigationItem, collapsedNavigationItems } from '../../../shared/navigation/active-navigation-item';
import { ResponsiveNavigationDirective } from '../../../shared/directives/responsive-navigation.directive';
import { Component, Input, Output, EventEmitter, OnChanges, OnDestroy, OnInit, SimpleChanges, ChangeDetectionStrategy, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

import { FormsModule } from '@angular/forms';
import { Router, RouterModule, NavigationEnd } from '@angular/router';
import { Subject, of } from 'rxjs';
import { filter, takeUntil, catchError } from 'rxjs/operators';
import { AuthService } from '../../../core/auth.service';
import { ClientPayrollSettingsService } from '../../../core/client-payroll-settings.service';

interface SidebarGroup {
  label: string;
  icon?: SafeHtml;
  items: SidebarItem[];
  expanded?: boolean;
  badge?: number;
}

interface SidebarItem {
  label: string;
  route: string;
  icon: SafeHtml;
  exact?: boolean;
  badge?: number;
  badgeColor?: 'red' | 'amber' | 'blue';
  tag?: string;
}

@Component({
  selector: 'app-client-sidebar',
  standalone: true,
  imports: [ResponsiveNavigationDirective, RouterModule, FormsModule],
  template: `
    <!-- Mobile overlay -->
    @if (mobileOpen) {
<div

      class="sidebar-overlay fixed inset-0 bg-slate-900/50 z-40 lg:hidden backdrop-blur-sm transition-opacity"
      (click)="mobileOpen = false; mobileOpenChange.emit(false)"
    ></div>
}

    <!-- Sidebar -->
    <aside
      [class]="sidebarClasses"
      [class.mobile-open]="mobileOpen"
      [uiResponsiveNavigation]="mobileOpen" (navigationDismiss)="mobileOpen = false; mobileOpenChange.emit(false)"
    >
      <!-- Brand area -->
      @if (!collapsed) {
<div class="px-4 pt-5 pb-3">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-lg bg-brand-500/20 flex items-center justify-center flex-shrink-0">
            <svg class="w-4.5 h-4.5 text-brand-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/>
            </svg>
          </div>
          <div>
            <span class="text-white font-bold text-[17px] tracking-tight">LegitX</span>
            <span class="block text-white/70 text-[11px] font-medium">Client Compliance Platform</span>
          </div>
        </div>
        <!-- Sidebar search filter -->
        <div class="mt-3 relative">
          <svg class="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-white/70 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z"/>
          </svg>
          <input
            type="text"
            placeholder="Search navigation…" aria-label="Search navigation"
            [(ngModel)]="searchTerm"
            class="sidebar-search w-full pl-8 pr-3 py-1.5 text-[12px] bg-white/8 border border-white/10 rounded-lg text-white placeholder:text-white/70 focus:outline-none focus:bg-white/12 focus:border-white/20 transition-all"
          />
        </div>
      </div>
}
      @if (collapsed) {
<div class="py-4 flex flex-col items-center gap-1">
        <div class="w-8 h-8 rounded-lg bg-brand-500/20 flex items-center justify-center">
          <svg class="w-4 h-4 text-brand-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/>
          </svg>
        </div>
        <span class="text-white/60 text-[10px] font-bold tracking-widest">LX</span>
      </div>
}

      <!-- Collapse toggle (desktop only) -->
      <button
        class="sidebar-toggle hidden lg:flex"
        (click)="collapsed = !collapsed; collapsedChange.emit(collapsed)"
        [title]="collapsed ? 'Expand sidebar' : 'Collapse sidebar'"
      >
        <svg class="toggle-icon" viewBox="0 0 24 24" fill="none" stroke-width="2">
          <path [attr.d]="collapsed ? 'M9 5l7 7-7 7' : 'M15 19l-7-7 7-7'" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>

      <!-- Mobile close button -->
      <div class="flex lg:hidden items-center justify-end px-4 py-3">
        <button type="button" aria-label="Close navigation"
          (click)="mobileOpen = false; mobileOpenChange.emit(false)"
          class="p-1.5 rounded-lg text-white/70 hover:text-white/70 hover:bg-white/8 transition-colors"
        >
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
          </svg>
        </button>
      </div>

      <!-- Navigation groups -->
      <nav class="sidebar-nav flex-1 py-4 px-3 space-y-3">
        @if (collapsed) {

          <div class="collapsed-menu">
            @for (link of visibleCollapsedLinks; track link.route) {
<a

              [routerLink]="link.route"
              [class.collapsed-active]="isCurrentPage(link, true)"
              [attr.aria-current]="isCurrentPage(link, true) ? 'page' : null"
              [attr.aria-label]="link.label"
              (click)="onNavClick()"
              class="collapsed-icon"
            >
              <span class="sidebar-icon" [innerHTML]="link.icon"></span>
              <span class="collapsed-tooltip">{{ link.label }}</span>
            </a>
}
          </div>

} @else {

          @for (group of filteredNavGroups; track group.label) {
<div

          >
            <button type="button" [attr.aria-expanded]="group.expanded"
              class="sidebar-section"
              [class.active]="group.expanded"
              (click)="toggleGroup(group)"
            >
              @if (group.icon) {
<span class="sidebar-section-icon" [innerHTML]="group.icon"></span>
}
              <span class="section-label">{{ group.label }}</span>
              @if (group.badge) {
<span class="section-badge">{{ group.badge }}</span>
}
              <svg class="chevron" [class.open]="group.expanded" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </button>
            <div class="space-y-0.5 sidebar-submenu" [style.display]="group.expanded ? 'block' : 'none'">
              @for (item of group.items; track item.route) {
<a

                [routerLink]="item.route"
                [class.sidebar-active]="isCurrentPage(item)"
                [attr.aria-current]="isCurrentPage(item) ? 'page' : null"
                (click)="onNavClick()"
                class="sidebar-item"
              >
                <span class="sidebar-icon" [innerHTML]="item.icon"></span>
                <span class="sidebar-label">{{ item.label }}</span>
                @if (item.tag) {
<span class="item-tag">{{ item.tag }}</span>
}
                @if (item.badge) {
<span

                  class="item-badge"
                  [class.item-badge--red]="item.badgeColor === 'red'"
                  [class.item-badge--amber]="item.badgeColor === 'amber'"
                  [class.item-badge--blue]="item.badgeColor === 'blue' || !item.badgeColor"
                >{{ item.badge }}</span>
}
              </a>
}
            </div>
          </div>
}

}


        @if (!collapsed && searchTerm.trim() && filteredNavGroups.length === 0) {
          <p class="px-4 py-3 text-sm" role="status">No matching pages.</p>
        }
      </nav>

      <!-- Version footer -->
      @if (!collapsed) {
<div class="px-4 py-3 border-t border-white/8 text-center space-y-0.5">
        <div class="text-[10px] text-white/70">LegitX v1.0</div>
        <div class="text-[10px] text-white/75 font-medium">Designed &amp; Developed by StatCo Solutions</div>
        <a href="https://www.statcosol.com" target="_blank" rel="noopener noreferrer" class="text-[10px] text-emerald-300/80 hover:text-emerald-200">www.statcosol.com</a>
      </div>
}
    </aside>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    :host { display: contents; }

    .sidebar-panel {
      position: fixed;
      top: 0;
      left: 0;
      z-index: 50;
      height: 100vh;
      width: 16rem;
      transform: translateX(-100%);
      flex-shrink: 0;
      overflow: hidden;
    }

    .sidebar-panel.mobile-open {
      transform: translateX(0);
    }

    @media (min-width: 1024px) {
      /* Above the z-40 top bar and unclipped, so the half of the collapse button
         outside the sidebar can be seen and clicked; the panel sits beside the bar. */
      .sidebar-panel {
        position: sticky;
        z-index: 41;
        overflow: visible;
        width: 15rem;
        transform: none;
      }
      .sidebar-panel.is-collapsed {
        width: 68px;
      }
    }

    .sidebar-nav {
      overflow-y: auto;
      scrollbar-width: none;
      -ms-overflow-style: none;
    }

    .sidebar-nav::-webkit-scrollbar {
      width: 0;
      height: 0;
    }

    .sidebar-dark {
      background: linear-gradient(180deg, #0D3558 0%, #144B7A 100%);
      border-right: 1px solid rgba(255, 255, 255, 0.05);
      box-shadow: 2px 0 16px rgba(12, 47, 83, 0.18);
    }

    .sidebar-toggle {
      position: absolute;
      top: 18px;
      right: -16px;
      width: 32px;
      height: 32px;
      background: rgba(255, 255, 255, 0.08);
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 0.2s ease, border-color 0.2s ease, transform 0.2s ease;
      z-index: 60;
      color: #E8F2FF;
      padding: 0;
    }

    .sidebar-toggle:hover {
      background: rgba(255, 255, 255, 0.14);
      border-color: rgba(255, 255, 255, 0.18);
      transform: translateX(1px);
    }

    .toggle-icon {
      width: 16px;
      height: 16px;
      color: inherit;
      stroke: currentColor;
    }

    .sidebar-section {
      display: flex;
      align-items: center;
      gap: 10px;
      justify-content: flex-start;
      padding: 9px 12px;
      margin-top: 8px;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.04em;
      color: #B9D2EC;
      cursor: pointer;
      border-radius: 10px;
      transition: background 0.2s ease, color 0.2s ease;
    }

    .sidebar-section:hover {
      background: rgba(255, 255, 255, 0.06);
    }

    .sidebar-section.active {
      color: #FFFFFF;
    }

    .section-label {
      flex: 1;
    }

    .chevron {
      color: #FFFFFF;
      transition: transform 0.25s ease;
      margin-left: 4px;
    }

    .chevron.open {
      transform: rotate(90deg);
    }

    .sidebar-item {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 8px 14px;
      border-radius: 0.75rem;
      font-size: 13px;
      font-weight: 500;
      color: #CFE0F4;
      cursor: pointer;
      transition: all 0.2s ease;
      position: relative;
      text-decoration: none;
    }

    .sidebar-item:hover {
      color: #FFFFFF;
      background: #1A486F;
    }

    .sidebar-item.sidebar-active {
      color: #FFFFFF;
      background: #2267AD;
      font-weight: 600;
    }

    /* Glowing left indicator on active item */
    .sidebar-item.sidebar-active::before {
      content: '';
      position: absolute;
      left: 0;
      top: 50%;
      transform: translateY(-50%);
      width: 3px;
      height: 55%;
      border-radius: 4px;
      background: #12A8E8;
      box-shadow: 0 0 10px rgba(18, 168, 232, 0.6);
    }

    /* Item badges */
    .item-badge {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      height: 18px;
      padding: 0 4px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
      background: rgba(18,168,232,0.25);
      color: #7DD3F8;
    }
    .item-badge--red { background: rgba(239,68,68,0.25); color: #FCA5A5; }
    .item-badge--amber { background: rgba(245,158,11,0.25); color: #FCD34D; }
    .item-badge--blue { background: rgba(18,168,232,0.25); color: #7DD3F8; }
    .item-tag {
      margin-left: auto;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 1px 5px;
      border-radius: 4px;
      background: rgba(16,185,129,0.2);
      color: #6EE7B7;
      text-transform: uppercase;
    }
    .section-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 18px;
      height: 18px;
      padding: 0 4px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
      background: rgba(239,68,68,0.3);
      color: #FCA5A5;
      margin-right: 4px;
    }
    .sidebar-section-icon {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      color: #B9D2EC;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .sidebar-section-icon svg { width: 14px; height: 14px; stroke: currentColor; }
    .sidebar-search {
      background: rgba(255,255,255,0.06) !important;
      border: 1px solid rgba(255,255,255,0.10) !important;
      color: #e2e8f0;
    }
    .sidebar-search::placeholder { color: rgba(255, 255, 255, 0.72); }

    .sidebar-item.sidebar-active .sidebar-icon {
      color: #FFFFFF;
    }

    .sidebar-icon {
      width: 1.25rem;
      height: 1.25rem;
      flex-shrink: 0;
      color: #FFFFFF;
      transition: color 0.2s;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .sidebar-icon svg {
      width: 20px;
      height: 20px;
      stroke: currentColor;
    }

    .sidebar-item:hover .sidebar-icon {
      color: #FFFFFF;
    }

    .sidebar-label {
      min-width: 0;
      white-space: normal;
      overflow-wrap: anywhere;
      line-height: 1.4;
    }

    .sidebar-submenu {
      padding-left: 10px;
      margin-left: 4px;
      border-left: 1px solid rgba(255, 255, 255, 0.06);
    }

    /* Collapsed menu */
    .collapsed-menu {
      display: grid;
      grid-auto-rows: minmax(44px, auto);
      gap: 12px;
      justify-items: center;
      padding: 6px 0;
    }

    .collapsed-icon {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      display: grid;
      place-items: center;
      color: #FFFFFF;
      transition: background 0.15s ease, color 0.15s ease;
      position: relative;
    }

    .collapsed-icon:hover {
      background: rgba(255, 255, 255, 0.08);
    }

    .collapsed-active {
      background: #2267AD;
      color: #FFFFFF;
      box-shadow: inset 2px 0 0 #12A8E8;
    }

    .collapsed-active .sidebar-icon {
      color: #FFFFFF;
    }

    .collapsed-tooltip {
      position: absolute;
      left: calc(100% + 10px);
      top: 50%;
      transform: translateY(-50%);
      background: #1E293B;
      color: #FFFFFF;
      font-size: 12px;
      font-weight: 500;
      padding: 6px 12px;
      border-radius: 6px;
      white-space: nowrap;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.15s ease;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
      z-index: 100;
    }

    .collapsed-tooltip::before {
      content: '';
      position: absolute;
      right: 100%;
      top: 50%;
      transform: translateY(-50%);
      border: 5px solid transparent;
      border-right-color: #1E293B;
    }

    .collapsed-icon:hover .collapsed-tooltip {
      opacity: 1;
    }
  `]
})
export class ClientSidebarComponent implements OnInit, OnChanges, OnDestroy {
  @Input() collapsed = false;
  @Output() collapsedChange = new EventEmitter<boolean>();

  @Input() mobileOpen = false;
  @Output() mobileOpenChange = new EventEmitter<boolean>();

  @Input() navGroupsInput?: SidebarGroup[];
  @Input() collapsedLinksInput?: SidebarItem[];

  collapsedLinks: SidebarItem[] = [];
  navGroups: SidebarGroup[] = [];
  /** Shares this menu with the command palette (null when built outside DI, e.g. unit specs). */
  private readonly menuRegistry = (() => { try { return inject(MenuRegistry); } catch { return null; } })();
  searchTerm = '';

  get filteredNavGroups(): SidebarGroup[] {
    const q = this.searchTerm.trim().toLowerCase();
    if (!q) return this.navGroups;
    return this.navGroups
      .map(g => ({ ...g, items: g.label.toLowerCase().includes(q) ? g.items : g.items.filter(i => i.label.toLowerCase().includes(q)) }))
      .filter(g => g.items.length > 0)
      .map(g => ({ ...g, expanded: true }));
  }

  private readonly destroy$ = new Subject<void>();

  constructor(
    private router: Router,
    private sanitizer: DomSanitizer,
    private auth: AuthService,
    private payrollSettings: ClientPayrollSettingsService,
  ) {
    this.setNavData();
    this.syncExpandedWithRoute(this.router.url);
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      takeUntil(this.destroy$),
    ).subscribe(evt => {
      this.syncExpandedWithRoute(evt.urlAfterRedirects || evt.url);
    });
  }

  ngOnInit(): void {
    // For branch users, check if master has granted payroll access
    if (this.auth.isBranchUser() && this.auth.hasModule('PAYROLL')) {
      this.payrollSettings.get().pipe(
        takeUntil(this.destroy$),
        catchError(() => of(null)),
      ).subscribe(settings => {
        if (!settings?.allowBranchPayrollAccess) {
          this.hidePayrollSection();
        }
      });
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['navGroupsInput'] || changes['collapsedLinksInput']) {
      this.setNavData();
      this.syncExpandedWithRoute(this.router.url);
    }
  }

  get sidebarClasses(): string {
    const base = 'sidebar-panel sidebar-dark flex flex-col transition-all duration-300 ease-in-out';
    return this.collapsed ? `${base} is-collapsed` : base;
  }

  toggleGroup(group: SidebarGroup): void {
    // Groups stay open independently; the choice is remembered per portal.
    const willExpand = toggleRememberedGroup('client', group.label, !!group.expanded);
    this.navGroups.forEach(g => { g.expanded = g.label === group.label ? willExpand : false; });
  }

  onNavClick(): void {
    // Only close the mobile drawer here. Group expand/collapse is handled by
    // syncExpandedWithRoute() on NavigationEnd, which keeps the active group
    // open for the page that just loaded. (Previously this collapsed all
    // groups via setTimeout, which fired AFTER NavigationEnd and visually
    // closed the just-clicked group, making users think nothing happened
    // and click again — the "two clicks needed" bug.)
    if (this.mobileOpen) {
      setTimeout(() => {
        this.mobileOpen = false;
        this.mobileOpenChange.emit(false);
      });
    }
  }

  isActiveRoute(item: SidebarItem, collapsed = false): boolean { return this.isCurrentPage(item, collapsed); }

  private navigationUrl(url = this.router.url): string {
    return url.replace(/\/client\/returns-(?:summary|status)(?=[?#]|$)/, '/client/compliance/returns');
  }
  get visibleCollapsedLinks(): SidebarItem[] {
    return collapsedNavigationItems(this.navigationUrl(), this.collapsedLinks, this.navGroups.flatMap(group => group.items));
  }
  isCurrentPage(item: SidebarItem, collapsed = false): boolean {
    return activeNavigationItem(this.navigationUrl(), collapsed ? this.visibleCollapsedLinks : this.navGroups.flatMap(group => group.items)) === item;
  }

  private syncExpandedWithRoute(url: string): void {
    const active = activeNavigationItem(this.navigationUrl(url), this.navGroups.flatMap(group => group.items));
    applyRememberedGroups('client', this.navGroups, g => g.items.some(item => item === active));
    this.menuRegistry?.publish(this.navGroups);
  }

  private setNavData(): void {
    this.collapsedLinks = (this.collapsedLinksInput && this.collapsedLinksInput.length)
      ? this.collapsedLinksInput
      : this.defaultCollapsedLinks();

    this.navGroups = (this.navGroupsInput && this.navGroupsInput.length)
      ? this.navGroupsInput
      : this.defaultNavGroups();

    // Hide branch-only monthly uploads for master users.
    if (this.auth.isMasterUser()) {
      this.navGroups = this.navGroups.map(g => ({
        ...g,
        items: g.items.filter(i => i.route !== '/client/compliance/mcd'),
      }));
      this.collapsedLinks = this.collapsedLinks.filter(i => i.route !== '/client/compliance/mcd');
    }

    this.applyModuleAccess();
  }

  private applyModuleAccess(): void {
    if (!this.auth.getServicePackage()) return;

    const isAllowed = (route: string) => {
      const module = this.moduleForRoute(route);
      return !module || this.auth.hasAnyModule(module);
    };

    this.navGroups = this.navGroups
      .map(g => ({ ...g, items: g.items.filter(i => isAllowed(i.route)) }))
      .filter(g => g.items.length > 0);
    this.collapsedLinks = this.collapsedLinks.filter(i => isAllowed(i.route));
  }

  private moduleForRoute(route: string): string[] | null {
    if (route === '/client/dashboard') return ['EMPLOYEE_COMPLIANCE'];
    if (route.startsWith('/client/unit-documents')) return ['EMPLOYEE_COMPLIANCE'];
    if (route === '/client/profile' || route.startsWith('/client/queries')) return null;
    if (route.startsWith('/client/invoice-verification')) return ['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS', 'PAYROLL'];
    if (route.startsWith('/client/contractor-payroll')) return ['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS', 'PAYROLL'];
    if (route.startsWith('/client/contractors')) return ['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS'];
    if (route.startsWith('/client/audits') || route.startsWith('/client/audit-summaries') || route.startsWith('/client/audit-documents')) return ['CONTRACTOR_AUDIT'];
    if (route.startsWith('/client/branches')) {
      return [
        'EMPLOYEE_COMPLIANCE',
        'CONTRACTOR_AUDIT',
        'CONTRACTOR_DOCUMENTS',
        'CONTRACTOR_FACE_ATTENDANCE',
      ];
    }
    if (route.startsWith('/client/face-failures')) return ['CONTRACTOR_FACE_ATTENDANCE'];
    if (route.startsWith('/client/facedesk')) return ['CONTRACTOR_FACE_ATTENDANCE'];
    if (route.startsWith('/client/payroll') || route.startsWith('/client/ctc-summary') || route.startsWith('/client/registers')) return ['PAYROLL'];
    if (route.startsWith('/client/interns')) return ['EMPLOYEE_COMPLIANCE'];
    if (route.startsWith('/client/employees') || route.startsWith('/client/master-data')) return ['EMPLOYEE_COMPLIANCE'];
    if (route.startsWith('/client/attendance') || route.startsWith('/client/biometric') || route.startsWith('/client/holidays')) return ['EMPLOYEE_ATTENDANCE'];
    if (route.startsWith('/client/appraisal') || route.startsWith('/client/appraisals')) return ['APPRAISAL'];
    if (route.startsWith('/client/compliance') || route.startsWith('/client/branch-compliance') || route.startsWith('/client/safety') || route.startsWith('/client/returns') || route.startsWith('/client/renewals') || route.startsWith('/client/calendar') || route.startsWith('/client/reminders') || route.startsWith('/client/heatmap') || route.startsWith('/client/sla') || route.startsWith('/client/risk-trend') || route.startsWith('/client/escalations') || route.startsWith('/client/notices')) return ['EMPLOYEE_COMPLIANCE'];
    if (route.startsWith('/client/approvals') || route.startsWith('/client/settings')) return ['EMPLOYEE_COMPLIANCE'];
    return null;
  }

  /** Remove the Payroll group from sidebar (called when branch user lacks payroll access) */
  private hidePayrollSection(): void {
    this.navGroups = this.navGroups.filter(g =>
      !g.items.some(i => i.route === '/client/payroll')
    );
    this.collapsedLinks = this.collapsedLinks.filter(i => i.route !== '/client/payroll');
    this.menuRegistry?.publish(this.navGroups);
  }

  private defaultCollapsedLinks(): SidebarItem[] {
    return [
      { label: 'Overview', route: '/client/dashboard', icon: this.svg('M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6') },
      { label: 'Action Queue', route: '/client/my-work', icon: this.svg('M20.25 14.15v4.25c0 1.094-.787 2.036-1.872 2.18-2.087.277-4.216.42-6.378.42s-4.291-.143-6.378-.42c-1.085-.144-1.872-1.086-1.872-2.18v-4.25m16.5 0a2.18 2.18 0 00.75-1.661V8.706c0-1.081-.768-2.015-1.837-2.175a48.114 48.114 0 00-3.413-.387m4.5 8.006c-.194.165-.42.295-.673.38A23.978 23.978 0 0112 15.75c-2.648 0-5.195-.429-7.577-1.22a2.016 2.016 0 01-.673-.38m0 0A2.18 2.18 0 013 12.489V8.706c0-1.081.768-2.015 1.837-2.175a48.111 48.111 0 013.413-.387m7.5 0V5.25A2.25 2.25 0 0013.5 3h-3a2.25 2.25 0 00-2.25 2.25v.894m7.5 0a48.667 48.667 0 00-7.5 0') },
      { label: 'Monthly Review', route: '/client/monthly-close', icon: this.svg('M9 12l2 2 4-4M5 3h14v18H5z') },
      { label: 'Compliance', route: '/client/compliance/status', icon: this.svg('M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z') },
      { label: 'Risk', route: '/client/heatmap', icon: this.svg('M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 .5-5 2.986-7C14 5 16.09 5.777 17.656 7.343A7.975 7.975 0 0120 13a7.975 7.975 0 01-2.343 5.657z') },
      { label: 'Payroll', route: '/client/payroll', icon: this.svg('M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z') },
      { label: 'Invoice Verification', route: '/client/invoice-verification', icon: this.svg('M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-2m0-6h2a2 2 0 012 2v4a2 2 0 01-2 2h-2') },
      { label: 'Contractor Payroll', route: '/client/contractor-payroll', icon: this.svg('M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-2m0-6h2a2 2 0 012 2v4a2 2 0 01-2 2h-2') },
      { label: 'Company', route: '/client/branches', icon: this.svg('M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4') },
      { label: 'Governance', route: '/client/approvals', icon: this.svg('M3 7h18M6 3h12a2 2 0 012 2v14l-4-2-4 2-4-2-4 2V5a2 2 0 012-2z') },
      { label: 'Support', route: '/client/queries', icon: this.svg('M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z') },
      { label: 'Accounts', route: '/client/profile', icon: this.svg('M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z') },
    ];
  }

  private defaultNavGroups(): SidebarGroup[] {
    return [
      {
        label: 'Home',
        expanded: false,
        items: [
          { label: 'Dashboard', route: '/client/dashboard', icon: this.svg('M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6') },
          { label: 'Action Queue', route: '/client/my-work', icon: this.svg('M20.25 14.15v4.25c0 1.094-.787 2.036-1.872 2.18-2.087.277-4.216.42-6.378.42s-4.291-.143-6.378-.42c-1.085-.144-1.872-1.086-1.872-2.18v-4.25m16.5 0a2.18 2.18 0 00.75-1.661V8.706c0-1.081-.768-2.015-1.837-2.175a48.114 48.114 0 00-3.413-.387m4.5 8.006c-.194.165-.42.295-.673.38A23.978 23.978 0 0112 15.75c-2.648 0-5.195-.429-7.577-1.22a2.016 2.016 0 01-.673-.38m0 0A2.18 2.18 0 013 12.489V8.706c0-1.081.768-2.015 1.837-2.175a48.111 48.111 0 013.413-.387m7.5 0V5.25A2.25 2.25 0 0013.5 3h-3a2.25 2.25 0 00-2.25 2.25v.894m7.5 0a48.667 48.667 0 00-7.5 0') },
          { label: 'Monthly Review', route: '/client/monthly-close', icon: this.svg('M9 12l2 2 4-4M5 3h14v18H5z') },
          { label: 'Approvals Centre', route: '/client/approvals', icon: this.svg('M3 7h18M6 3h12a2 2 0 012 2v14l-4-2-4 2-4-2-4 2V5a2 2 0 012-2z') },
          { label: 'Compliance Calendar', route: '/client/calendar', icon: this.svg('M8 7V3m8 4V3M4 11h16M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z') },
        ],
      },
      {
        label: 'Compliance',
        expanded: false,
        items: [
          { label: 'Compliance Status', route: '/client/compliance/status', icon: this.svg('M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z') },
          { label: 'Upload Status', route: '/client/branch-compliance', icon: this.svg('M9 12h6m-6 4h6M7 20h10a2 2 0 002-2V6a2 2 0 00-2-2H7a2 2 0 00-2 2v12a2 2 0 002 2z') },
          { label: 'Monthly Uploads', route: '/client/compliance/mcd', icon: this.svg('M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12') },
          { label: 'Returns & Filings', route: '/client/compliance/returns', icon: this.svg('M9 12h6m-6 4h6M9 8h6m2-4H7l-2 2v12a2 2 0 002 2h10a2 2 0 002-2V6a2 2 0 00-2-2z') },
          { label: 'Registrations & Licences', route: '/client/compliance/registrations', icon: this.svg('M9 12l2 2 4-4M7.835 4.697a3.42 3.42 0 001.946-.806 3.42 3.42 0 014.438 0 3.42 3.42 0 001.946.806 3.42 3.42 0 013.138 3.138 3.42 3.42 0 00.806 1.946 3.42 3.42 0 010 4.438 3.42 3.42 0 00-.806 1.946 3.42 3.42 0 01-3.138 3.138 3.42 3.42 0 00-1.946.806 3.42 3.42 0 01-4.438 0 3.42 3.42 0 00-1.946-.806 3.42 3.42 0 01-3.138-3.138 3.42 3.42 0 00-.806-1.946 3.42 3.42 0 010-4.438 3.42 3.42 0 00.806-1.946 3.42 3.42 0 013.138-3.138z') },
          { label: 'Upcoming Expiries', route: '/client/renewals', icon: this.svg('M6 2h12M6 22h12M7 2v4a5 5 0 005 5 5 5 0 005-5V2M7 22v-4a5 5 0 015-5 5 5 0 015 5v4') },
          { label: 'Renewal Tasks', route: '/client/renewals-status', icon: this.svg('M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01') },
          { label: 'Compliance Reminders', route: '/client/reminders', icon: this.svg('M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9') },
          { label: 'Automation Rules', route: '/client/automation-rules', icon: this.svg('M4 6h16M4 12h10M4 18h7m9-3l-3 3-2-2') },
          { label: 'Safety', route: '/client/safety', icon: this.svg('M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z') },
        ],
      },
      {
        label: 'Documents & Audits',
        expanded: false,
        items: [
          { label: 'Compliance Documents', route: '/client/compliance/library', icon: this.svg('M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4') },
          { label: 'Unit Documents', route: '/client/unit-documents', icon: this.svg('M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z') },
          { label: 'Audits', route: '/client/audits', icon: this.svg('M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4') },
          { label: 'Audit Documents', route: '/client/audit-documents', icon: this.svg('M12 4v12m-4-4l4 4 4-4M4 17v3h16v-3') },
          { label: 'Audit Summaries', route: '/client/audit-summaries', icon: this.svg('M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z') },
          { label: 'Monthly Reports', route: '/client/monthly-reports', icon: this.svg('M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z') },
        ],
      },
      {
        label: 'Payroll & Workforce',
        expanded: false,
        items: [
          { label: 'Payroll', route: '/client/payroll', icon: this.svg('M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z') },
          { label: 'Employees', route: '/client/employees', icon: this.svg('M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z') },
          { label: 'Interns', route: '/client/interns', icon: this.svg('M12 3L2 8l10 5 10-5-10-5M5 10v7l7 4 7-4v-7') },
          { label: 'Attendance Review', route: '/client/attendance', exact: true, icon: this.svg('M15 12a3 3 0 11-6 0 3 3 0 016 0zM2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z') },
          { label: 'Daily Attendance', route: '/client/attendance/daily', icon: this.svg('M10 6H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V8a2 2 0 00-2-2h-5m-4 0V5a2 2 0 114 0v1m-4 0a2 2 0 104 0m-5 8a2 2 0 100-4 2 2 0 000 4zm0 0c1.306 0 2.417.835 2.83 2M9 14a3.001 3.001 0 00-2.83 2M15 11h3m-3 4h2') },
          { label: 'Holiday Calendar', route: '/client/holidays', icon: this.svg('M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z') },
          { label: 'Kiosk Attendance', route: '/client/facedesk', icon: this.svg('M15 10.5a3 3 0 11-6 0 3 3 0 016 0zM12 3a9 9 0 100 18 9 9 0 000-18z') },
          { label: 'Face Failures', route: '/client/face-failures', icon: this.svg('M12 9v2m0 4h.01M4.93 19h14.14c1.54 0 2.5-1.67 1.73-3L13.73 4a2 2 0 00-3.46 0L3.2 16c-.77 1.33.19 3 1.73 3z') },
          { label: 'Biometric Devices', route: '/client/biometric', icon: this.svg('M12 11c0-1.1.9-2 2-2s2 .9 2 2c0 2.5-1 4.5-2 6M8 11a4 4 0 018 0M5 11a7 7 0 0114 0M12 15v3') },
          { label: 'Registers Download', route: '/client/registers', icon: this.svg('M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4') },
          { label: 'CTC Summary', route: '/client/ctc-summary', icon: this.svg('M9 7h6m-5 4h4m-3 4h2M7 3h10a2 2 0 012 2v14a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2z') },
          { label: 'Master Data', route: '/client/master-data', icon: this.svg('M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4') },
        ],
      },
      {
        label: 'Company & Contractors',
        expanded: false,
        items: [
          { label: 'Branches', route: '/client/branches', icon: this.svg('M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4') },
          { label: 'Contractors', route: '/client/contractors', icon: this.svg('M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z') },
          { label: 'Invoice Verification', route: '/client/invoice-verification', icon: this.svg('M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-2m0-6h2a2 2 0 012 2v4a2 2 0 01-2 2h-2') },
          { label: 'Contractor Payroll', route: '/client/contractor-payroll', icon: this.svg('M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-2m0-6h2a2 2 0 012 2v4a2 2 0 01-2 2h-2') },
        ],
      },
      {
        label: 'Risk & Monitoring',
        expanded: false,
        items: [
          { label: 'Risk Heatmap', route: '/client/heatmap', icon: this.svg('M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 .5-5 2.986-7C14 5 16.09 5.777 17.656 7.343A7.975 7.975 0 0120 13a7.975 7.975 0 01-2.343 5.657z') },
          { label: 'SLA Tracker', route: '/client/sla', icon: this.svg('M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z') },
          { label: 'Risk Trend', route: '/client/risk-trend', icon: this.svg('M13 7h8m0 0v8m0-8l-8 8-4-4-6 6') },
          { label: 'Escalations', route: '/client/escalations', icon: this.svg('M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z') },
          { label: 'Notices', route: '/client/notices', icon: this.svg('M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z') },
        ],
      },
      {
        label: 'Appraisals',
        expanded: false,
        items: [
          { label: 'Appraisal Dashboard',  route: '/client/appraisal-dashboard', icon: this.svg('M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6z') },
          { label: 'Appraisals', route: '/client/appraisals',          icon: this.svg('M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2') },
          { label: 'Cycles',     route: '/client/appraisal-cycles',    icon: this.svg('M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15') },
          { label: 'Templates',  route: '/client/appraisal-templates', icon: this.svg('M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z') },
          { label: 'Appraisal Reports',    route: '/client/appraisal-reports',   icon: this.svg('M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z') },
        ],
      },
      {
        label: 'Help & Account',
        expanded: false,
        items: [
          { label: 'My Queries', route: '/client/queries', icon: this.svg('M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z') },
          { label: 'Profile', route: '/client/profile', icon: this.svg('M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z') },
          { label: 'Access Settings', route: '/client/settings/access', icon: this.svg('M12 11c0 1.657-1.343 3-3 3S6 12.657 6 11s1.343-3 3-3 3 1.343 3 3zm9 1a8.96 8.96 0 01-.5 3l2.2 1.7-2 3.464-2.6-1a9.1 9.1 0 01-2.6 1.5l-.4 2.8H9.9l-.4-2.8a9.1 9.1 0 01-2.6-1.5l-2.6 1-2-3.464L4.5 15A8.96 8.96 0 014 12c0-1.04.18-2.04.5-3L2.3 7.3l2-3.464 2.6 1A9.1 9.1 0 019.5 3.3L9.9.5h4.2l.4 2.8a9.1 9.1 0 012.6 1.5l2.6-1 2 3.464L20.5 9c.32.96.5 1.96.5 3z') },
        ],
      },
    ];
  }

  private svg(d: string): SafeHtml {
    return this.sanitizer.bypassSecurityTrustHtml(
      `<svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`
    );
  }

  private routeMatches(url: string, item: SidebarItem): boolean {
    const current = this.normalizeRoute(url);
    const route = this.normalizeRoute(item.route);
    const exact = item.exact || item.route.endsWith('dashboard');
    return exact ? current === route : current === route || current.startsWith(`${route}/`);
  }

  private normalizeRoute(route: string): string {
    return route.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  }
}
