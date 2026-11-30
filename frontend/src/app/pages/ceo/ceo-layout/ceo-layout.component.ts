import { WorkspaceToolsComponent } from '../../../shared/components/workspace-tools/workspace-tools.component';
import { Component , ChangeDetectionStrategy} from '@angular/core';

import { RouterOutlet } from '@angular/router';
import { CeoSidebarComponent } from './ceo-sidebar.component';
import { AuthService } from '../../../core/auth.service';
import { NewsTickerComponent } from '../../../shared/news/news-ticker.component';
import { StatcoWordmarkComponent } from '../../../shared/components/statco-wordmark/statco-wordmark.component';

import { HeaderSearchComponent } from '../../../shared/components/header-search/header-search.component';
@Component({
  selector: 'app-ceo-layout',
  standalone: true,
  host: { class: 'workspace-ui' },
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [HeaderSearchComponent, WorkspaceToolsComponent, RouterOutlet, CeoSidebarComponent, NewsTickerComponent, StatcoWordmarkComponent],
  template: `
    <div class="ceo-shell">
      <!-- Mobile menu toggle -->
      <button
        class="lg:hidden fixed bottom-6 right-6 z-50 p-3.5 text-white rounded-full shadow-xl hover:shadow-2xl transition-all duration-300 ring-4 ring-white/80 role-fab-ceo"
        (click)="mobileOpen = true" aria-label="Open navigation" [attr.aria-expanded]="mobileOpen"
      >
        <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16"/>
        </svg>
      </button>

      <!-- Sidebar -->
      <app-ceo-sidebar
        [(collapsed)]="sidebarCollapsed"
        [(mobileOpen)]="mobileOpen"
      ></app-ceo-sidebar>

      <!-- Main wrapper: top bar + content -->
      <div class="flex-1 flex flex-col min-h-screen min-w-0 transition-all duration-300">
        <!-- Slim top bar -->
        <header class="bg-white border-b border-gray-200 sticky top-0 z-40 shadow-sm">
          <div class="px-4 sm:px-6 lg:px-8">
            <div class="flex items-center justify-between h-14">
              <!-- Company brand -->
              <div class="flex items-center gap-5">
                <app-statco-wordmark></app-statco-wordmark>
                <!-- Contact (xl+) -->
                <div class="hidden xl:flex flex-col items-start gap-1 ml-6 text-xs text-gray-400">
                  <a href="mailto:compliance@statcosol.com" class="flex items-center gap-1.5 hover:text-brand-800 transition-colors">
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                    compliance&#64;statcosol.com
                  </a>
                  <a href="tel:+919000607839" class="flex items-center gap-1.5 hover:text-brand-800 transition-colors">
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"/></svg>
                    +91 9000607839
                  </a>
                </div>
              </div>

              <!-- User + Logout -->
              <div class="flex items-center gap-4">
                <app-header-search class="md:w-64"></app-header-search>
                @if (clientLogoUrl) {
<img

                  [src]="clientLogoUrl"
                  alt="Client logo"
                  class="h-10 w-auto hidden sm:block"
                  (error)="onLogoError()"
                />
}
                <div class="hidden sm:block text-sm font-semibold text-gray-900">{{ userName }}</div>
                <button
                  (click)="logout()"
                  class="inline-flex items-center gap-2 px-3.5 py-1.5 text-sm font-medium text-white rounded-lg hover:opacity-90 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 role-btn-ceo"
                >
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
                  </svg>
                  <span class="hidden sm:inline">Logout</span>
                </button>
              </div>
            </div>
          </div>
        </header>

        <!-- News ticker ribbon -->
        <app-news-ticker></app-news-ticker>

        <!-- Page content -->
        <main class="flex-1 bg-gradient-to-br from-slate-50 via-emerald-50/30 to-slate-50">
          <div class="ceo-content">
            <app-workspace-tools></app-workspace-tools><router-outlet></router-outlet>
          </div>
        </main>
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .ceo-shell { display: flex; min-height: 100vh; }
    .ceo-content {
      min-height: calc(100vh - 56px);
      width: 100%;
      max-width: 80rem;
      margin: 0 auto;
      padding: 1.25rem 0.75rem;
    }
    @media (min-width: 640px) { .ceo-content { padding: 1.5rem 1rem; } }
    @media (min-width: 1024px) { .ceo-content { padding: 2rem 1.5rem; } }
  `]
})
export class CeoLayoutComponent {
  sidebarCollapsed = false;
  mobileOpen = false;
  userName = 'CEO User';
  clientLogoUrl = '';

  constructor(private auth: AuthService) {
    const u = this.auth.getUser();
    if (u?.name) this.userName = u.name;
    const derivedLogo = u?.clientLogoUrl || u?.client?.logoUrl;
    if (derivedLogo) this.clientLogoUrl = this.auth.authenticateUrl(derivedLogo);
  }

  onLogoError(): void {
    this.clientLogoUrl = '';
  }

  logout(): void {
    this.auth.logout('User clicked logout');
  }
}
