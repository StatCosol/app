import { WorkspaceNavigationComponent } from '../../../shared/navigation/workspace-navigation.component';
import { WorkspaceToolsComponent } from '../../../shared/components/workspace-tools/workspace-tools.component';
import { branchCompliancePurpose } from './branch-compliance-purpose';
import { Component, OnInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';

import { RouterOutlet, Router } from '@angular/router';
import { BranchSidebarComponent } from './branch-sidebar.component';
import { AuthService } from '../../../core/auth.service';
import { TranslatePipe } from '../../../core/i18n/i18n.pipes';
import { LanguageSwitcherComponent } from '../../../core/i18n/language-switcher.component';
import { NewsTickerComponent } from '../../../shared/news/news-ticker.component';
import { StatcoWordmarkComponent } from '../../../shared/components/statco-wordmark/statco-wordmark.component';

import { HeaderSearchComponent } from '../../../shared/components/header-search/header-search.component';
@Component({
  selector: 'app-branch-layout',
  standalone: true,
  host: { class: 'workspace-ui' },
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [HeaderSearchComponent, WorkspaceNavigationComponent, WorkspaceToolsComponent, RouterOutlet, BranchSidebarComponent, NewsTickerComponent, StatcoWordmarkComponent, TranslatePipe, LanguageSwitcherComponent],
  template: `
    <div class="branch-shell">
      <!-- Mobile menu toggle -->


      <!-- Sidebar -->
      <app-branch-sidebar
        [(collapsed)]="sidebarCollapsed"
        [(mobileOpen)]="mobileOpen"
      ></app-branch-sidebar>

      <!-- Main wrapper: top bar + content -->
      <div class="flex-1 flex flex-col min-h-screen min-w-0 transition-all duration-300">
        <!-- ─── Top Bar ─── -->
        <header class="bg-white border-b border-gray-200 sticky top-0 z-40" style="box-shadow:0 1px 4px rgba(0,0,0,0.06)">
          <div class="px-3 sm:px-5 lg:px-7">
            <div class="flex items-center justify-between h-[60px] gap-3">

              <!-- LEFT: Company brand -->
              <div class="flex items-center gap-3 min-w-0">
                <button
        class="portal-nav-toggle"
        (click)="sidebarCollapsed = false; mobileOpen = true" aria-label="Open navigation" [attr.aria-expanded]="mobileOpen"
      >
        <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16"/>
        </svg>
      </button>
<app-statco-wordmark></app-statco-wordmark>
                <!-- Contact links (xl+) -->
                <div class="hidden 2xl:flex flex-col items-start gap-0.5 ml-4 text-[11px] text-gray-400 border-l border-gray-100 pl-4">
                  <a href="mailto:compliance@statcosol.com" class="flex items-center gap-1 hover:text-emerald-600 transition-colors">
                    <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                    compliance&#64;statcosol.com
                  </a>
                  <a href="tel:+919000607839" class="flex items-center gap-1 hover:text-emerald-600 transition-colors">
                    <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"/></svg>
                    +91 9000607839
                  </a>
                </div>
              </div>

              <!-- RIGHT: actions + user -->
              <div class="flex items-center gap-1 sm:gap-2 flex-shrink-0">
                <app-header-search class="md:w-48 2xl:w-64"></app-header-search>

                <!-- Client logo -->
                @if (clientLogoUrl) {
<img

                  [src]="clientLogoUrl"
                  alt="Client logo"
                  class="h-8 w-auto max-w-[88px] xl:max-w-[140px] object-contain hidden sm:block mr-1"
                  (error)="onLogoError()"
                />
}

                <!-- Notification bell -->
                <button
                  (click)="goToNotifications()"
                  title="Notifications"
                  class="relative p-2 rounded-xl text-gray-500 hover:text-emerald-600 hover:bg-emerald-50 transition-all"
                >
                  <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"/>
                  </svg>
                </button>

                <!-- Helpdesk quick link -->
                <button
                  (click)="goToHelpdesk()"
                  title="Helpdesk"
                  class="hidden sm:flex p-2 rounded-xl text-gray-500 hover:text-emerald-600 hover:bg-emerald-50 transition-all"
                >
                  <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z"/>
                  </svg>
                </button>

                <!-- Divider -->
                <div class="hidden sm:block w-px h-7 bg-gray-200 mx-1"></div>

                <!-- User avatar + name -->
                <div class="hidden lg:flex items-center gap-2 px-2 py-1.5 rounded-xl hover:bg-gray-50 transition-colors cursor-default">
                  <div class="w-8 h-8 rounded-full bg-emerald-700 flex items-center justify-center flex-shrink-0 shadow-sm">
                    <span class="text-sm font-bold text-white">{{ userInitial }}</span>
                  </div>
                  <div class="hidden xl:block leading-tight">
                    <div class="text-sm font-semibold text-gray-900 leading-none">{{ userName }}</div>
                    <div class="text-[11px] text-gray-400 mt-0.5">Branch User</div>
                  </div>
                </div>

                <app-language-switcher [compact]="true"></app-language-switcher>

                <!-- Logout -->
                <button
                  (click)="logout()" [attr.aria-label]="'Logout' | t"
                  [title]="'Logout' | t"
                  class="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold text-white rounded-lg hover:opacity-90 active:scale-95 transition-all role-btn-branch"
                >
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
                  </svg>
                  <span class="hidden xl:inline">{{ 'Logout' | t }}</span>
                </button>
              </div>

            </div>
          </div>
        </header>

        <!-- News ticker ribbon -->
        <app-news-ticker></app-news-ticker>

        <!-- Page content -->
        <main class="flex-1 bg-gradient-to-br from-slate-50 via-brand-50/30 to-slate-50">
          <div class="branch-content">
            <app-workspace-tools></app-workspace-tools>
            @if (pagePurpose; as guide) {
              <aside class="page-purpose" aria-label="Page purpose">
                <strong>{{ guide.title }}</strong>
                <p>{{ guide.purpose }}</p>
              </aside>
            }
            <app-workspace-navigation></app-workspace-navigation>
            <router-outlet></router-outlet>
          </div>
        </main>
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .page-purpose { margin: 0 0 1rem; padding: 1rem; border: 1px solid #dce5df; border-left: 4px solid #176b56; border-radius: .5rem; background: #f4f8f2; color: #193e35; overflow-wrap: anywhere; }
    .page-purpose p { margin: .35rem 0 0; font-size: .875rem; line-height: 1.6; }
    .branch-shell { display: flex; min-height: 100vh; }
    .branch-content {
      min-height: calc(100vh - 56px);
      overflow-x: hidden;
      padding: 1.5rem 0.5rem;
    }
    @media (min-width: 640px) {
      .branch-content { padding: 1.5rem 1rem; }
    }
    @media (min-width: 1024px) {
      .branch-content { padding: 2rem 1.5rem; }
    }
  `]
})
export class BranchLayoutComponent implements OnInit {
  get pagePurpose() { return branchCompliancePurpose(this.router.url); }
  sidebarCollapsed = false;
  mobileOpen = false;
  userName = 'Branch User';
  userInitial = 'B';
  clientLogoUrl = '';

  constructor(
    private auth: AuthService,
    private router: Router,
    private cdr: ChangeDetectorRef,
  ) {
    const u = this.auth.getUser();
    if (u?.name) {
      this.userName = u.name;
      this.userInitial = u.name.charAt(0).toUpperCase();
    }
    const derivedLogo = u?.clientLogoUrl || u?.client?.logoUrl;
    if (derivedLogo) this.clientLogoUrl = this.auth.authenticateUrl(derivedLogo);
  }

  ngOnInit(): void {
    this.auth.fetchMe().subscribe(() => {
      const u = this.auth.getUser();
      const logo = u?.clientLogoUrl || u?.client?.logoUrl;
      if (logo) this.clientLogoUrl = this.auth.authenticateUrl(logo);
      this.cdr.markForCheck();
    });
  }

  goToNotifications(): void { void this.router.navigateByUrl('/branch/notifications'); }
  goToHelpdesk(): void { void this.router.navigateByUrl('/branch/helpdesk'); }

  onLogoError(): void { this.clientLogoUrl = ''; }
  logout(): void { this.auth.logout('User clicked logout'); }
}
