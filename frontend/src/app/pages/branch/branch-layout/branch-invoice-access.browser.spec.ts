import { Component, ViewEncapsulation } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { AuthService } from '../../../core/auth.service';
import { BranchComplianceDocService } from '../../../core/branch-compliance-doc.service';
import { ClientBranchesService } from '../../../core/client-branches.service';
import { ClientPayrollSettingsService } from '../../../core/client-payroll-settings.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { BranchSidebarComponent } from './branch-sidebar.component';
import { BRANCH_ROUTES } from '../branch.routes';

@Component({
  selector: 'app-test-invoice-host',
  standalone: true,
  imports: [RouterOutlet],
  template: '<div class="workspace-ui"><main><router-outlet /></main></div>',
  styleUrls: ['../../../../styles/compact-actions.scss'],
  encapsulation: ViewEncapsulation.None,
})
class Host {}
@Component({ selector: 'app-test-invoice-dashboard', standalone: true, template: 'Dashboard' })
class Dashboard {}

const url = '/branch/invoice-verification';
const invoice = BRANCH_ROUTES[0].children!.find((r) => r.path === 'invoice-verification')!;
function setup(modules: string[], allow = false) {
  const get = vi.fn(() => of({ allowBranchPayrollAccess: allow }));
  const auth = {
    getServicePackage: () => 'CUSTOM',
    hasModule: (m: string) => modules.includes(m),
    hasAnyModule: (ms: string[]) => ms.some((m) => modules.includes(m)),
    getBranchIds: () => ['assigned'],
    getRoleCode: () => 'CLIENT',
    isMasterUser: () => false,
  };
  TestBed.configureTestingModule({
    imports: [BranchSidebarComponent, Host],
    providers: [
      provideRouter([
        { path: 'branch', children: [invoice, { path: 'dashboard', component: Dashboard }] },
      ]),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: AuthService, useValue: auth },
      { provide: ClientBranchesService, useValue: {} },
      { provide: BranchComplianceDocService, useValue: {} },
      { provide: ProtectedFileService, useValue: {} },
      { provide: ClientPayrollSettingsService, useValue: { get } },
    ],
  });
  const host = TestBed.createComponent(Host);
  host.detectChanges();
  const sidebar = TestBed.createComponent(BranchSidebarComponent);
  // Creating the second Angular fixture detaches the previous test root.
  if (!host.nativeElement.isConnected) document.body.append(host.nativeElement);
  host.nativeElement.style.display = 'block';
  sidebar.componentInstance.mobileOpen = true;
  sidebar.componentInstance.searchTerm = 'Invoice';
  sidebar.detectChanges();
  return {
    get,
    host,
    sidebar,
    link: sidebar.nativeElement.querySelector('a[href="' + url + '"]') as HTMLAnchorElement | null,
    router: TestBed.inject(Router),
    http: TestBed.inject(HttpTestingController),
  };
}

describe('BranchDesk invoice navigation', () => {
  for (const width of [390, 768, 1366]) {
    it('opens the read-only invoice page with contractor services alone at ' + width, async () => {
      await page.viewport(width, 900);
      const { link, get, host, sidebar, router, http } = setup([
        width === 768 ? 'CONTRACTOR_DOCUMENTS' : 'CONTRACTOR_AUDIT',
      ]);
      expect(link?.textContent).toContain('Invoice Verification');
      expect(link!.getBoundingClientRect().width).toBeGreaterThan(0);
      link!.click();
      await host.whenStable();
      host.detectChanges();
      expect(router.url).toBe(url);
      expect(get).not.toHaveBeenCalled();
      http
        .expectOne('/api/v1/contractor-payroll/versions/clients')
        .flush([{ id: 'test', clientName: 'Example client' }]);
      http
        .expectOne(
          (r) => r.url === '/api/v1/invoice-verification' && r.params.get('clientId') === 'test',
        )
        .flush(
          Array.from({ length: 14 }, (_, index) => ({
            branchId: 'assigned',
            branch: 'Assigned unit',
            contractorId: 'c' + index,
            contractor: 'Example facilities and security services private limited ' + (index + 1),
            month: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' })
              .format(new Date())
              .slice(0, 7),
            status: 'Draft',
            divisor: 27,
            gross: 0,
            issues: ['Invoice upload missing'],
            history: [],
            files: [],
            workers: [],
            canApprove: false,
            canReturn: false,
            canSubmit: false,
          })),
        );
      host.detectChanges();
      await host.whenStable();
      const el = host.nativeElement as HTMLElement;
      expect(el.textContent).toContain('Assigned unit');
      expect(el.textContent).toContain('Invoice upload missing');
      expect(el.textContent).toContain('Download CSV');
      expect(el.textContent).not.toMatch(/Approve invoice|Request correction|Submit to CRM/);
      expect(el.isConnected).toBe(true);
      expect(el.clientWidth).toBeGreaterThan(300);
      expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth + 1);
      expect(sidebar.componentInstance.navItems.some((i) => i.label === 'Payroll')).toBe(false);
      const scroll = el.querySelector('.scroll') as HTMLElement;
      expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth + 1);
      expect(el.querySelector('.amounts tbody')?.textContent).not.toContain('0.00');
      const cards = Array.from(el.querySelectorAll<HTMLButtonElement>('aside button'));
      expect(cards).toHaveLength(14);
      for (const card of cards) {
        expect(card.scrollHeight).toBeLessThanOrEqual(card.clientHeight + 1);
        expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
        const bounds = card.getBoundingClientRect();
        for (const label of Array.from(card.children)) {
          expect(label.getBoundingClientRect().bottom).toBeLessThanOrEqual(bounds.bottom);
        }
      }
      cards[1].click();
      host.detectChanges();
      expect(el.querySelector('article h2')?.textContent).toContain('limited 2');
      http.verify();
    });
  }
  it('retains invoice review when branch payroll is disabled on a mixed package', async () => {
    const { link, router, get, sidebar } = setup(['PAYROLL', 'CONTRACTOR_DOCUMENTS']);
    expect(link).toBeTruthy();
    expect(
      sidebar.componentInstance.navItems
        .flatMap((i) => i.children || [])
        .some((i) => i.route === '/branch/contractor-payroll'),
    ).toBe(false);
    get.mockClear();
    await router.navigateByUrl(url);
    expect(router.url).toBe(url);
    expect(get).not.toHaveBeenCalled();
  });
  it.each([['PAYROLL'], ['CONTRACTOR_ATTENDANCE']])(
    'blocks unapproved %s-only branches in menu and direct links',
    async (m) => {
      const { link, router } = setup([m]);
      expect(link).toBeNull();
      await router.navigateByUrl(url);
      expect(router.url).toBe('/branch/dashboard');
    },
  );
  it('retains approved payroll-only invoice access', async () => {
    const { link, router } = setup(['PAYROLL'], true);
    expect(link).toBeTruthy();
    await router.navigateByUrl(url);
    expect(router.url).toBe(url);
  });
});
