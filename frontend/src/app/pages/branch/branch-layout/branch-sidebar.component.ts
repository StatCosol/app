import { hasContractorInvoices } from '../branch-invoice-access';
import { MenuRegistry } from '../../../shared/navigation/menu-registry';
import { loadOpenGroups, toggleRememberedGroup } from '../../../shared/navigation/nav-group-memory';
import { branchNavigationUrl } from '../../../shared/navigation/detail-page-purpose';
import { ResponsiveNavigationDirective } from '../../../shared/directives/responsive-navigation.directive';
import { activeNavigationRoute } from '../../../shared/navigation/active-route';
import { Component, Input, Output, EventEmitter, OnDestroy, OnInit, ChangeDetectionStrategy, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

import { FormsModule } from '@angular/forms';
import { Router, RouterModule, NavigationEnd } from '@angular/router';
import { Subject, of, forkJoin } from 'rxjs';
import { filter, takeUntil, catchError } from 'rxjs/operators';
import { AuthService } from '../../../core/auth.service';
import { BranchComplianceDocService, SidebarBadges } from '../../../core/branch-compliance-doc.service';
import { ClientBranchesService } from '../../../core/client-branches.service';
import { ClientPayrollSettingsService } from '../../../core/client-payroll-settings.service';

interface SidebarItem {
  label: string;
  route: string;
  icon: SafeHtml;
  badge?: number;
  children?: SidebarItem[];
  expanded?: boolean;
}

@Component({
  selector: 'app-branch-sidebar',
  standalone: true,
  imports: [ResponsiveNavigationDirective, RouterModule, FormsModule],
  template: `
    <!-- Mobile overlay -->
    @if (mobileOpen) {
<div

      class="sidebar-overlay fixed inset-0 bg-slate-900/50 z-40 lg:hidden backdrop-blur-sm transition-opacity"
      (click)="closeMobile()"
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
          <div class="w-8 h-8 rounded-lg bg-emerald-500/20 flex items-center justify-center flex-shrink-0">
            <svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"/>
            </svg>
          </div>
          <div>
            <span class="text-white font-bold text-[17px] tracking-tight">BranchDesk</span>
            <span class="block text-white/70 text-[11px] font-medium">Compliance Execution Portal</span>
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
        <div class="w-8 h-8 rounded-lg bg-emerald-500/20 flex items-center justify-center">
          <svg class="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"/>
          </svg>
        </div>
        <span class="text-white/60 text-[10px] font-bold tracking-widest">BD</span>
      </div>
}

      <!-- Collapse toggle (desktop only) -->
      <button
        class="sidebar-toggle hidden lg:flex"
        (click)="toggleCollapse()"
        [title]="collapsed ? 'Expand sidebar' : 'Collapse sidebar'"
      >
        <svg class="toggle-icon" viewBox="0 0 24 24" fill="none" stroke-width="2">
          <path [attr.d]="collapsed ? 'M9 5l7 7-7 7' : 'M15 19l-7-7 7-7'" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>

      <!-- Mobile close button -->
      <div class="flex lg:hidden items-center justify-end px-4 py-3">
        <button type="button" aria-label="Close navigation" (click)="closeMobile()" class="p-1.5 rounded-lg text-white/70 hover:text-white/70 hover:bg-white/8 transition-colors">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
          </svg>
        </button>
      </div>

      <!-- Navigation -->
      <nav class="sidebar-nav flex-1 py-4 px-3 space-y-1">
        @if (collapsed) {

          <div class="collapsed-menu">
            @for (link of navItems; track link) {

              @if (!link.children) {
<a

                [routerLink]="link.route"
                [class.collapsed-active]="isCurrentPage(link.route)"
                [attr.aria-current]="isCurrentPage(link.route) ? 'page' : null"
                [attr.aria-label]="link.label"
                (click)="onNavClick()"
                class="collapsed-icon"
              >
                <span class="sidebar-icon" [innerHTML]="link.icon"></span>
                @if (link.badge) {
<span class="badge-dot">{{ link.badge }}</span>
}
                <span class="collapsed-tooltip">{{ link.label }}</span>
              </a>
}
              @if (link.children) {

                @for (child of link.children; track child) {
<a

                  [routerLink]="child.route"
                  [class.collapsed-active]="isCurrentPage(child.route)"
                  [attr.aria-current]="isCurrentPage(child.route) ? 'page' : null"
                  [attr.aria-label]="child.label"
                  (click)="onNavClick()"
                  class="collapsed-icon"
                >
                  <span class="sidebar-icon" [innerHTML]="child.icon"></span>
                  @if (child.badge) {
<span class="badge-dot">{{ child.badge }}</span>
}
                  <span class="collapsed-tooltip">{{ child.label }}</span>
                </a>
}

}

}
          </div>

} @else {

          @for (item of filteredNavItems; track item.label) {

            <!-- Regular nav item (no children) -->
            @if (!item.children) {
<a

              [routerLink]="item.route"
              [class.sidebar-active]="isCurrentPage(item.route)"
              [attr.aria-current]="isCurrentPage(item.route) ? 'page' : null"
              (click)="onNavClick()"
              class="sidebar-item"
            >
              <span class="sidebar-icon" [innerHTML]="item.icon"></span>
              <span class="sidebar-label">{{ item.label }}</span>
              @if (item.badge) {
<span class="badge-pill">{{ item.badge }}</span>
}
            </a>
}

            <!-- Collapsible group (has children) -->
            @if (item.children) {
<div class="sidebar-group">
              <!-- title: .sidebar-label ellipsises at 15rem, so "Reports &
                   Communication" renders as "Reports & Commu…" with no way to
                   read the rest. Applied to every label rather than shortening
                   this one, since the next long label would hit it too. -->
              <button type="button" [attr.aria-expanded]="item.expanded" class="sidebar-item sidebar-group-toggle" (click)="toggleGroup(item)" [title]="item.label">
                <span class="sidebar-icon" [innerHTML]="item.icon"></span>
                <span class="sidebar-label">{{ item.label }}</span>
                @if (totalBadge(item)) {
<span class="badge-pill badge-pill--red">{{ totalBadge(item) }}</span>
}
                <svg class="w-4 h-4 ml-auto transition-transform" [class.rotate-90]="item.expanded" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/>
                </svg>
              </button>
              <div class="sidebar-children" [attr.inert]="item.expanded ? null : ''" [class.sidebar-children--open]="item.expanded">
                <div class="sidebar-children-inner">
                @for (child of item.children; track child.route) {
<a

                  [routerLink]="child.route"
                  [class.sidebar-active]="isCurrentPage(child.route)"
                  [attr.aria-current]="isCurrentPage(child.route) ? 'page' : null"
                  (click)="onNavClick()"
                  class="sidebar-item sidebar-child"
                  [title]="child.label"
                >
                  <span class="sidebar-icon" [innerHTML]="child.icon"></span>
                  <span class="sidebar-label">{{ child.label }}</span>
                  @if (child.badge) {
<span class="badge-pill badge-pill--red">{{ child.badge }}</span>
}
                </a>
}
                </div>
              </div>
            </div>
}

}

}


        @if (!collapsed && searchTerm.trim() && filteredNavItems.length === 0) {
          <p class="px-4 py-3 text-sm" role="status">No matching pages.</p>
        }
      </nav>

      <!-- Version footer -->
      @if (!collapsed) {
<div class="px-4 py-3 border-t border-white/8 text-center space-y-0.5">
        <div class="text-[10px] text-white/70">BranchDesk v1.0</div>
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
    .sidebar-nav::-webkit-scrollbar { width: 0; height: 0; }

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
    .toggle-icon { width: 16px; height: 16px; color: inherit; stroke: currentColor; }

    .sidebar-item {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 10px 14px;
      border-radius: 0.75rem;
      font-size: 13px;
      font-weight: 500;
      color: #CFE0F4;
      cursor: pointer;
      transition: all 0.2s ease;
      position: relative;
      text-decoration: none;
    }
    .sidebar-item:hover { color: #FFFFFF; background: #1A486F; }
    .sidebar-item.sidebar-active {
      color: #FFFFFF;
      background: #2267AD;
      font-weight: 600;
    }
    .sidebar-item.sidebar-active::before {
      content: '';
      position: absolute;
      left: 0;
      top: 50%;
      transform: translateY(-50%);
      width: 3px;
      height: 55%;
      border-radius: 4px;
      background: #10b981;
      box-shadow: 0 0 10px rgba(16, 185, 129, 0.6);
    }
    .sidebar-item.sidebar-active .sidebar-icon { color: #FFFFFF; }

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
    .sidebar-icon svg { width: 20px; height: 20px; stroke: currentColor; }
    .sidebar-item:hover .sidebar-icon { color: #FFFFFF; }
    .sidebar-label { min-width: 0; white-space: normal; overflow-wrap: anywhere; line-height: 1.35; }

    /* Collapsed menu */
    .collapsed-menu {
      display: grid;
      grid-auto-rows: minmax(44px, auto);
      gap: 8px;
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
    .collapsed-icon:hover { background: rgba(255, 255, 255, 0.08); }
    .collapsed-active {
      background: #2267AD;
      color: #FFFFFF;
      box-shadow: inset 2px 0 0 #10b981;
    }
    .collapsed-active .sidebar-icon { color: #FFFFFF; }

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

    /* Badge styles */
    .badge-pill {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 20px;
      height: 20px;
      padding: 0 5px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
      background: rgba(255,255,255,0.12);
      color: #CFE0F4;
      margin-left: auto;
    }
    .badge-pill--red {
      background: #ef4444;
      color: #fff;
    }
    .badge-dot {
      position: absolute;
      top: 4px;
      right: 4px;
      min-width: 16px;
      height: 16px;
      padding: 0 3px;
      border-radius: 999px;
      font-size: 9px;
      font-weight: 700;
      background: #ef4444;
      color: #fff;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    /* Collapsible group */
    .sidebar-group { margin-bottom: 2px; }
    .sidebar-group-toggle {
      width: 100%;
      border: none;
      text-align: left;
    }
    /* Height follows the content instead of a fixed cap.
     *
     * This was max-height: 400px with overflow: hidden. Compliance has twelve
     * children — about 408px of rows — so its last item was clipped, invisible
     * and unclickable, and Workforce at nine sat close enough to the line to
     * behave differently depending on row height. A magic number here breaks
     * silently every time someone adds a menu item, and the failure looks like
     * a routing bug rather than a CSS one.
     *
     * The 0fr/1fr grid animates to natural height, so nothing is ever clipped
     * and no number needs maintaining. The inner wrapper is required: the
     * transition works on the row track, so the overflow must be hidden on the
     * child, not on the grid itself. */
    .sidebar-children {
      display: grid;
      grid-template-rows: 0fr;
      transition: grid-template-rows 0.3s ease;
    }
    .sidebar-children-inner {
      overflow: hidden;
      min-height: 0;
    }
    .sidebar-children--open {
      grid-template-rows: 1fr;
    }
    .sidebar-child {
      padding-left: 2.5rem;
      font-size: 12.5px;
    }

    /* Sidebar search */
    .sidebar-search {
      background: rgba(255,255,255,0.06) !important;
      border: 1px solid rgba(255,255,255,0.10) !important;
      color: #e2e8f0;
    }
    .sidebar-search::placeholder { color: rgba(255, 255, 255, 0.72); }
    .sidebar-search:focus {
      background: rgba(255,255,255,0.10) !important;
      border-color: rgba(16,185,129,0.40) !important;
    }
  `]
})
export class BranchSidebarComponent implements OnInit, OnDestroy {
  @Input() collapsed = false;
  @Output() collapsedChange = new EventEmitter<boolean>();

  @Input() mobileOpen = false;
  @Output() mobileOpenChange = new EventEmitter<boolean>();

  navItems: SidebarItem[] = [];
  searchTerm = '';
  private badges: SidebarBadges | null = null;

  get filteredNavItems(): SidebarItem[] {
    const q = this.searchTerm.trim().toLowerCase();
    if (!q) return this.navItems;
    return this.navItems.map(item => {
      if (!item.children) {
        return item.label.toLowerCase().includes(q) ? item : null;
      }
      const matchedChildren = item.children.filter(c => c.label.toLowerCase().includes(q));
      if (matchedChildren.length) return { ...item, children: matchedChildren, expanded: true };
      if (item.label.toLowerCase().includes(q)) return { ...item, expanded: true };
      return null;
    }).filter(Boolean) as SidebarItem[];
  }

  private readonly destroy$ = new Subject<void>();
  /** Shares this menu with the command palette (null outside DI). */
  private readonly menuRegistry = (() => { try { return inject(MenuRegistry); } catch { return null; } })();

  constructor(
    private router: Router,
    private sanitizer: DomSanitizer,
    private auth: AuthService,
    private complianceDocs: BranchComplianceDocService,
    private branchesService: ClientBranchesService,
    private payrollSettings: ClientPayrollSettingsService,
  ) {
    this.navItems = this.buildNav();
    this.applyModuleAccess();
  }

  ngOnInit(): void {
    this.loadBadges();
    this.checkPayrollAccess();

    // Auto-expand compliance group if currently on a compliance route
    this.router.events
      .pipe(filter(e => e instanceof NavigationEnd), takeUntil(this.destroy$))
      .subscribe(() => this.autoExpandCompliance());

    this.autoExpandCompliance();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Load sidebar badge counts from API */
  private loadBadges(): void {
    if (!this.auth.hasModule('EMPLOYEE_COMPLIANCE')) return;

    const ids = [...new Set(this.auth.getBranchIds().map(String))];
    if (!ids.length) return;
    forkJoin(ids.map(branchId => this.complianceDocs.getSidebarBadges({ branchId, year: new Date().getFullYear() })))
      .pipe(takeUntil(this.destroy$), catchError(() => of(null)))
      .subscribe(rows => {
        if (!rows) return;
        const totals = {} as SidebarBadges;
        for (const key of ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'] as const) {
          totals[key] = { overdue: 0, reupload: 0 };
          for (const row of rows) {
            totals[key].overdue += Number(row[key]?.overdue || 0);
            totals[key].reupload += Number(row[key]?.reupload || 0);
          }
        }
        this.badges = totals;
        this.applyBadges();
      });
  }

  // Factory and office branches share Monthly Compliance, which filters by
  // branch type; /branch/compliance/factory|office redirect there.

  /** Hide Payroll nav if branch user lacks payroll access */
  private checkPayrollAccess(): void {
    if (!this.auth.hasModule('PAYROLL')) return;

    this.payrollSettings.get().pipe(
      takeUntil(this.destroy$),
      catchError(() => of(null)),
    ).subscribe(settings => {
      if (!settings?.allowBranchPayrollAccess) {
        const keep = (route: string) => route !== '/branch/contractor-payroll'
          && (route !== '/branch/invoice-verification' || hasContractorInvoices(this.auth));
        this.navItems = this.navItems
          .map(item => {
            if (!item.children) return item;
            const children = item.children.filter(child => keep(child.route));
            return { ...item, children };
          })
          .filter(item => item.children ? item.children.length > 0 && item.label !== 'Payroll' : keep(item.route));
        this.menuRegistry?.publish(this.navItems);
      }
    });
  }

  private applyModuleAccess(): void {
    const hasServicePackage = !!this.auth.getServicePackage();
    const isAllowed = (route: string) => {
      if (route === '/branch/invoice-verification') return hasContractorInvoices(this.auth) || this.auth.hasModule('PAYROLL');
      if (!hasServicePackage) return true;
      const module = this.moduleForRoute(route);
      return !module || this.auth.hasAnyModule(module);
    };

    this.navItems = this.navItems
      .map(item => {
        if (!item.children) return isAllowed(item.route) ? item : null;
        const children = item.children.filter(child => isAllowed(child.route));
        return children.length ? { ...item, children } : null;
      })
      .filter(Boolean) as SidebarItem[];
  }

  private moduleForRoute(route: string): string[] | null {
    if (route === '/branch/dashboard' || route.startsWith('/branch/notifications') || route.startsWith('/branch/helpdesk')) return null;
    if (route.startsWith('/branch/reports')) return ['EMPLOYEE_COMPLIANCE', 'CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS'];
    if (route.startsWith('/branch/contractor-payroll')) return ['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS', 'PAYROLL'];
    if (route.startsWith('/branch/contractors')) return ['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS'];
    if (route.startsWith('/branch/audits') || route.startsWith('/branch/audit-non-compliances') || route.startsWith('/branch/audit-documents')) return ['CONTRACTOR_AUDIT'];
    if (route.startsWith('/branch/attendance/contractor')) return ['CONTRACTOR_ATTENDANCE'];
    if (route.startsWith('/branch/facedesk-enrollment')) return ['CONTRACTOR_FACE_ATTENDANCE'];
    if (route.startsWith('/branch/face-failures')) return ['CONTRACTOR_FACE_ATTENDANCE'];
    if (route.startsWith('/branch/payroll') || route.startsWith('/branch/branch-ctc') || route.startsWith('/branch/registers')) return ['PAYROLL'];
    if (route.startsWith('/branch/interns')) return ['EMPLOYEE_COMPLIANCE'];
    if (route.startsWith('/branch/employees')) return ['EMPLOYEE_COMPLIANCE'];
    if (route.startsWith('/branch/attendance')) return ['EMPLOYEE_ATTENDANCE'];
    if (route.startsWith('/branch/appraisal') || route.startsWith('/branch/appraisals')) return ['APPRAISAL'];
    if (route.startsWith('/branch/compliance') || route.startsWith('/branch/uploads') || route.startsWith('/branch/returns-filings') || route.startsWith('/branch/calendar') || route.startsWith('/branch/registrations') || route.startsWith('/branch/safety') || route.startsWith('/branch/unit-documents') || route.startsWith('/branch/documents') || route.startsWith('/branch/notices')) return ['EMPLOYEE_COMPLIANCE'];
    return null;
  }

  /** Apply badge counts to compliance nav items */
  private applyBadges(): void {
    if (!this.badges) return;
    const complianceGroup = this.navItems.find(i => i.children);
    if (!complianceGroup?.children) return;

    // Compute aggregate compliance badge from all frequencies
    let totalBadges = 0;
    for (const key of ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'] as const) {
      const b = this.badges[key as keyof SidebarBadges];
      if (b) totalBadges += b.overdue + b.reupload;
    }

    // Apply aggregate badge to periodic uploads child
    const uploadsChild = complianceGroup.children.find(c => c.route === '/branch/uploads');
    if (uploadsChild) {
      uploadsChild.badge = totalBadges > 0 ? totalBadges : undefined;
    }
  }

  /** Auto-expand group when on a matching child route */
  isCurrentPage(route: string): boolean {
    const routes = this.navItems.flatMap(item => item.children ? item.children.map(child => child.route) : [item.route]);
    return route === activeNavigationRoute(branchNavigationUrl(this.router.url), routes);
  }

  private autoExpandCompliance(): void {
    const openGroups = loadOpenGroups('branch');
    const activeItem = this.navItems.find(
      item => item.children?.some(c => this.isCurrentPage(c.route)),
    );
    const remembered = !activeItem
      ? this.navItems.find(item => item.children && openGroups.has(item.label))
      : undefined;
    const target = activeItem || remembered;
    for (const item of this.navItems) {
      if (!item.children) continue;
      item.expanded = item === target;
    }
    this.menuRegistry?.publish(this.navItems);
  }

  /** Toggle a collapsible group (collapse others) */
  toggleGroup(item: SidebarItem): void {
    const willExpand = toggleRememberedGroup('branch', item.label, !!item.expanded);
    for (const nav of this.navItems) {
      if (nav.children) nav.expanded = nav.label === item.label ? willExpand : false;
    }
  }

  /** Sum all badges for a group */
  totalBadge(item: SidebarItem): number {
    if (!item.children) return 0;
    return item.children.reduce((sum, c) => sum + (c.badge || 0), 0);
  }

  get sidebarClasses(): string {
    const base = 'sidebar-panel sidebar-dark flex flex-col transition-all duration-300 ease-in-out';
    return this.collapsed ? `${base} is-collapsed` : base;
  }

  toggleCollapse(): void {
    this.collapsed = !this.collapsed;
    this.collapsedChange.emit(this.collapsed);
  }

  closeMobile(): void {
    this.mobileOpen = false;
    this.mobileOpenChange.emit(false);
  }

  onNavClick(): void {
    // Only close the mobile drawer; navItem expand/collapse should not be
    // forced here (it visually hides the just-clicked item after navigation).
    if (this.mobileOpen) {
      setTimeout(() => this.closeMobile());
    }
  }

  private buildNav(): SidebarItem[] {
    return [
      { label: 'Dashboard',              route: '/branch/dashboard',           icon: this.svg('M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6') },

      { label: 'My Work',              route: '/branch/my-work',           icon: this.svg('M20.25 14.15v4.25c0 1.094-.787 2.036-1.872 2.18-2.087.277-4.216.42-6.378.42s-4.291-.143-6.378-.42c-1.085-.144-1.872-1.086-1.872-2.18v-4.25m16.5 0a2.18 2.18 0 00.75-1.661V8.706c0-1.081-.768-2.015-1.837-2.175a48.114 48.114 0 00-3.413-.387m4.5 8.006c-.194.165-.42.295-.673.38A23.978 23.978 0 0112 15.75c-2.648 0-5.195-.429-7.577-1.22a2.016 2.016 0 01-.673-.38m0 0A2.18 2.18 0 013 12.489V8.706c0-1.081.768-2.015 1.837-2.175a48.111 48.111 0 013.413-.387m7.5 0V5.25A2.25 2.25 0 0013.5 3h-3a2.25 2.25 0 00-2.25 2.25v.894m7.5 0a48.667 48.667 0 00-7.5 0') },
      { label: 'Monthly Review', route: '/branch/monthly-close', icon: this.svg('M9 12l2 2 4-4M5 3h14v18H5z') },
      {
        label: 'Compliance',
        route: '',
        icon: this.svg('M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z'),
        expanded: false,
        children: [
          { label: 'Compliance Dashboard', route: '/branch/compliance/status',       icon: this.svg('M3 13h4v8H3v-8zm7-5h4v13h-4V8zm7-5h4v18h-4V3z') },
          { label: 'Monthly Compliance',   route: '/branch/compliance/monthly',      icon: this.svg('M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z') },
          { label: 'Periodic Uploads',     route: '/branch/uploads',                 icon: this.svg('M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12') },
          { label: 'Returns & Filings',    route: '/branch/returns-filings',         icon: this.svg('M9 12h6m-6 4h6M9 8h6m2-4H7l-2 2v12a2 2 0 002 2h10a2 2 0 002-2V6a2 2 0 00-2-2z') },
          { label: 'Compliance Items',     route: '/branch/compliance-items',        icon: this.svg('M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4') },
          { label: 'Compliance Calendar',  route: '/branch/calendar',                icon: this.svg('M8 7V3m8 4V3M4 11h16M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z') },
          { label: 'Registrations',        route: '/branch/registrations',           icon: this.svg('M9 12h6m-6 4h6M9 8h6m2-4H7l-2 2v12a2 2 0 002 2h10a2 2 0 002-2V6a2 2 0 00-2-2z') },
          { label: 'Safety',              route: '/branch/safety',                  icon: this.svg('M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z') },
          { label: 'Audits & Evidence', route: '/branch/audits', icon: this.svg('M8 16l2.879-2.879m0 0a3 3 0 104.243-4.242 3 3 0 00-4.243 4.242zM21 12a9 9 0 11-18 0 9 9 0 0118 0z') },
          { label: 'Audit Observations',   route: '/branch/audits/observations',     icon: this.svg('M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2') },
          { label: 'Audit Documents', route: '/branch/audit-documents', icon: this.svg('M12 4v12m-4-4l4 4 4-4M4 17v3h16v-3') },
          { label: 'Review / Reupload',    route: '/branch/compliance-docs',         icon: this.svg('M9 12h6m-6 4h6M7 20h10a2 2 0 002-2V6a2 2 0 00-2-2H7a2 2 0 00-2 2v12a2 2 0 002 2z') },
          { label: 'Unit Documents',       route: '/branch/unit-documents',          icon: this.svg('M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4') },
          { label: 'Document Repository',            route: '/branch/documents',               icon: this.svg('M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z') },
          { label: 'Notices',              route: '/branch/notices',                 icon: this.svg('M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z') },
        ],
      },
      {
        label: 'Workforce',
        route: '',
        icon: this.svg('M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z'),
        expanded: false,
        children: [
          { label: 'Interns', route: '/branch/interns', icon: this.svg('M12 3L2 8l10 5 10-5-10-5M5 10v7l7 4 7-4v-7') },
          { label: 'Employees',         route: '/branch/employees',          icon: this.svg('M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z') },
          { label: 'Attendance Review', route: '/branch/attendance', icon: this.svg('M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z') },
          { label: 'Mark Attendance',   route: '/branch/attendance/mark',  icon: this.svg('M12 4v16m8-8H4') },
          { label: 'Daily Attendance',  route: '/branch/attendance/daily', icon: this.svg('M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z') },
          { label: 'Contractor Attendance', route: '/branch/attendance/contractor', icon: this.svg('M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z') },
          { label: 'FaceDesk Enrollment', route: '/branch/facedesk-enrollment', icon: this.svg('M9 12a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H2zm15-3l2 2 4-4') },
          { label: 'Face Failures',     route: '/branch/face-failures',     icon: this.svg('M12 9v2m0 4h.01M4.93 19h14.14c1.54 0 2.5-1.67 1.73-3L13.73 4a2 2 0 00-3.46 0L3.2 16c-.77 1.33.19 3 1.73 3z') },
          { label: 'Contractors',       route: '/branch/contractors',        icon: this.svg('M10 6H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V8a2 2 0 00-2-2h-5m-4 0V5a2 2 0 114 0v1m-4 0a2 2 0 104 0m-5 8a2 2 0 100-4 2 2 0 000 4zm0 0c1.306 0 2.417.835 2.83 2M9 14a3.001 3.001 0 00-2.83 2M15 11h3m-3 4h2') },
          { label: 'Invoice Verification', route: '/branch/invoice-verification', icon: this.svg('M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-2m0-6h2a2 2 0 012 2v4a2 2 0 01-2 2h-2') },
          { label: 'Contractor Payroll', route: '/branch/contractor-payroll', icon: this.svg('M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-2m0-6h2a2 2 0 012 2v4a2 2 0 01-2 2h-2') },
        ],
      },
      {
        label: 'Payroll',
        route: '',
        icon: this.svg('M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z'),
        expanded: false,
        children: [
          { label: 'Payroll',       route: '/branch/payroll',     icon: this.svg('M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z') },
          { label: 'Registers Download', route: '/branch/registers', icon: this.svg('M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4') },
          { label: 'Branch CTC',    route: '/branch/branch-ctc',  icon: this.svg('M9 7h6m-5 4h4m-3 4h2M7 3h10a2 2 0 012 2v14a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2z') },
        ],
      },
      {
        label: 'Appraisals',
        route: '',
        icon: this.svg('M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z'),
        expanded: false,
        children: [
          { label: 'Dashboard',    route: '/branch/appraisal-dashboard', icon: this.svg('M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6z') },
          { label: 'Appraisals',   route: '/branch/appraisals',          icon: this.svg('M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z') },
          { label: 'Cycles',       route: '/branch/appraisal-cycles',    icon: this.svg('M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15') },
        ],
      },
      {
        label: 'Reports & Communication',
        route: '',
        icon: this.svg('M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z'),
        expanded: false,
        children: [
          { label: 'Branch Reports',        route: '/branch/reports',       icon: this.svg('M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z') },
          { label: 'Notifications',  route: '/branch/notifications', icon: this.svg('M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9') },
          { label: 'Helpdesk',       route: '/branch/helpdesk',      icon: this.svg('M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z') },
        ],
      },
    ];
  }

  private svg(d: string): SafeHtml {
    return this.sanitizer.bypassSecurityTrustHtml(
      `<svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`
    );
  }
}
