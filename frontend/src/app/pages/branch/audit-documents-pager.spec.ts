import { CUSTOM_ELEMENTS_SCHEMA, Type } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditeeAuditDocumentsComponent } from '../../shared/statutory-audit-entry/auditee-audit-documents.component';
import { of } from 'rxjs';
import { page } from 'vitest/browser';
import { AuthService } from '../../core/auth.service';
import { NewsTickerComponent } from '../../shared/news/news-ticker.component';
import { WorkspaceToolsComponent } from '../../shared/components/workspace-tools/workspace-tools.component';
import { WorkspaceNavigationComponent } from '../../shared/navigation/workspace-navigation.component';
import { PortalPagePurposeComponent } from '../../shared/navigation/portal-page-purpose.component';
import { ContractorLayoutComponent } from '../contractor/contractor-layout/contractor-layout.component';
import { BranchLayoutComponent } from './branch-layout/branch-layout.component';

const auth = {
  getUser: () => ({ name: 'Test', clientId: 'c1' }), getBranchIds: () => ['b1'], getServicePackage: () => null, hasAnyModule: () => true,
  isBranchUser: () => true, getRoleCode: () => 'CLIENT', hasModule: () => true, isMasterUser: () => false, fetchMe: () => of({}),
  authenticateUrl: (u: string) => u, logout: () => {},
};

describe('Audit documents: checklist pages', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    document.querySelectorAll('app-auditee-audit-documents, .pager-portal').forEach((e) => e.remove());
  });

  const layouts: [string, Type<any>, string][] = [
    ['BranchDesk', BranchLayoutComponent, 'app-branch-layout'],
    ['ConTrack', ContractorLayoutComponent, 'app-contractor-layout'],
  ];

  for (const [name, layout, tag] of layouts) {
    it.each([[375, 812], [768, 1024], [1024, 768], [1366, 768]])(
      `${name} at %spx keeps the focused requirement below the header in both directions`,
      async (width, height) => {
        await page.viewport(width, height);
        vi.spyOn(AuditeeAuditDocumentsComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
        TestBed.configureTestingModule({
          imports: [layout, AuditeeAuditDocumentsComponent],
          providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: auth }],
        });
        TestBed.overrideComponent(layout, {
          remove: { imports: [NewsTickerComponent, WorkspaceToolsComponent, WorkspaceNavigationComponent, PortalPagePurposeComponent] },
          add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
        });
        const shell = TestBed.createComponent(layout);
        const fixture = TestBed.createComponent(AuditeeAuditDocumentsComponent);
        const portal = document.createElement(tag);
        portal.className = 'workspace-ui pager-portal';
        portal.style.display = 'block';
        document.body.prepend(portal);
        portal.append(shell.nativeElement);
        shell.detectChanges();
        portal.querySelector('router-outlet')!.after(fixture.nativeElement);
        Object.assign(fixture.componentInstance, {
          loading: false,
          audits: [{ id: 'a1', auditCode: 'AUD-1', periodCode: '2078-03' }],
          auditId: 'a1',
          items: Array.from({ length: 40 }, (_, i) => ({
            id: 'p' + i, serial: i + 1, category: 'General', description: 'Requirement ' + (i + 1), statute: 'Act',
          })),
        });
        fixture.detectChanges();
        await fixture.whenStable();
        const header = portal.querySelector('header.sticky')!;
        for (const [label, serial] of [['Next', 21], ['Previous', 1]] as const) {
          const button = Array.from(portal.querySelectorAll<HTMLButtonElement>('nav.pagination button'))
            .find((b) => b.textContent?.trim() === label)!;
          button.focus();
          button.click();
          fixture.detectChanges();
          await vi.waitFor(() => expect(document.activeElement).toBe(portal.querySelector('article.point')));
          const first = portal.querySelector('article.point')!;
          const bar = header.getBoundingClientRect();
          expect(bar.height).toBeGreaterThan(0);
          expect(bar.top).toBeCloseTo(0, 0);
          expect(first.querySelector('.eyebrow')?.textContent).toContain('POINT ' + serial);
          expect(first.getBoundingClientRect().top, label).toBeGreaterThanOrEqual(bar.bottom + 8);
          expect(first.querySelector('h2')!.getBoundingClientRect().bottom, label).toBeLessThanOrEqual(window.innerHeight);
        }
      },
    );
  }

  it.each(['Next', 'Previous'])('brings the first point of the new page into view after %s', async (label) => {
    vi.spyOn(AuditeeAuditDocumentsComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    TestBed.configureTestingModule({
      imports: [AuditeeAuditDocumentsComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(AuditeeAuditDocumentsComponent);
    Object.assign(fixture.componentInstance, {
      loading: false,
      audits: [{ id: 'a1', auditCode: 'AUD-1', periodCode: '2078-03' }],
      auditId: 'a1',
      page: label === 'Next' ? 1 : 2,
      items: Array.from({ length: 25 }, (_, i) => ({ id: 'p' + (i + 1), serial: i + 1, category: 'General', description: 'Point ' + (i + 1), statute: 'Act' })),
    });
    fixture.detectChanges();
    const button = [...fixture.nativeElement.querySelectorAll('nav.pagination button')].find(
      (b: HTMLButtonElement) => b.textContent?.trim() === label,
    ) as HTMLButtonElement;
    button.focus();
    button.click();
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 20));
    const expected = label === 'Next' ? 'POINT 21' : 'POINT 1';
    const first = fixture.nativeElement.querySelector('article.point');
    expect(scrolled.length).toBe(1);
    expect(scrolled[0].textContent).toContain(expected);
    expect(scrolled[0]).toBe(first);
    // Keyboard focus follows: not left on Next, not lost when Previous becomes disabled.
    expect(document.activeElement).toBe(first);
  });
});
