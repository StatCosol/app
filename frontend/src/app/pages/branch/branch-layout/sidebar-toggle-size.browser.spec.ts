import { CUSTOM_ELEMENTS_SCHEMA, Type } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { AuthService } from '../../../core/auth.service';
import { NewsTickerComponent } from '../../../shared/news/news-ticker.component';
import { WorkspaceToolsComponent } from '../../../shared/components/workspace-tools/workspace-tools.component';
import { WorkspaceNavigationComponent } from '../../../shared/navigation/workspace-navigation.component';
import { PortalPagePurposeComponent } from '../../../shared/navigation/portal-page-purpose.component';
import { AuditorLayoutComponent } from '../../auditor/auditor-layout/auditor-layout.component';
import { CcoLayoutComponent } from '../../cco/cco-layout/cco-layout.component';
import { ClientLayoutComponent } from '../../client/client-layout/client-layout.component';
import { ContractorLayoutComponent } from '../../contractor/contractor-layout/contractor-layout.component';
import { CrmLayoutComponent } from '../../crm/crm-layout/crm-layout.component';
import { BranchLayoutComponent } from './branch-layout.component';

const auth = {
  getUser: () => ({ name: 'Test', clientId: 'c1' }), getBranchIds: () => ['b1'], getServicePackage: () => null, hasAnyModule: () => true,
  isBranchUser: () => true, getRoleCode: () => 'CLIENT', hasModule: () => true, isMasterUser: () => false, fetchMe: () => of({}),
  authenticateUrl: (u: string) => u, logout: () => {},
};
const overlaps = (a: DOMRect, b: DOMRect, gap = 1) =>
  a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap;

describe('Sidebar collapse button beside the top bar', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    document.querySelectorAll('.portal-under-test').forEach((e) => e.remove());
  });

  const layouts: [string, Type<any>, string][] = [
    ['BranchDesk', BranchLayoutComponent, 'app-branch-layout'],
    ['ConTrack', ContractorLayoutComponent, 'app-contractor-layout'],
    ['AuditXpert', AuditorLayoutComponent, 'app-auditor-layout'],
    ['CRM', CrmLayoutComponent, 'app-crm-layout'],
    ['CCO', CcoLayoutComponent, 'app-cco-layout'],
    ['LegitX', ClientLayoutComponent, 'app-client-layout'],
  ];
  for (const [name, layout, tag] of layouts) {
    it.each([1024, 1366])(`${name} at %spx: the whole 32px button can be clicked, expanded and collapsed, and touches nothing else`, async (width) => {
      await page.viewport(width, 768);
      TestBed.configureTestingModule({
        imports: [layout],
        providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: auth }],
      });
      TestBed.overrideComponent(layout, {
        remove: { imports: [NewsTickerComponent, WorkspaceToolsComponent, WorkspaceNavigationComponent, PortalPagePurposeComponent] },
        add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
      });
      const f = TestBed.createComponent(layout);
      const portal = document.createElement(tag);
      portal.className = 'workspace-ui portal-under-test';
      portal.style.display = 'block';
      document.body.prepend(portal);
      portal.append(f.nativeElement);
      f.detectChanges();
      await f.whenStable();
      const root: HTMLElement = f.nativeElement;
      for (const state of ['expanded', 'collapsed']) {
        if (state === 'collapsed') {
          root.querySelector<HTMLElement>('.sidebar-toggle')!.click();
          f.detectChanges();
          await new Promise((r) => setTimeout(r, 400));
        }
        const toggle = root.querySelector<HTMLElement>('.sidebar-toggle')!;
        const box = toggle.getBoundingClientRect();
        expect(box.width, state).toBeGreaterThanOrEqual(32);
        // Points across the round button, out to 80% of its radius.
        const missed: string[] = [];
        for (const fx of [-0.8, -0.4, 0, 0.4, 0.8])
          for (const fy of [-0.8, -0.4, 0, 0.4, 0.8]) {
            if (fx * fx + fy * fy > 0.65) continue;
            const x = box.left + box.width / 2 + (fx * box.width) / 2;
            const y = box.top + box.height / 2 + (fy * box.height) / 2;
            const hit = document.elementFromPoint(x, y);
            if (!toggle.contains(hit)) missed.push(`${Math.round(x)},${Math.round(y)} -> ${hit?.tagName}.${hit?.className}`);
          }
        expect(missed, `${state}: points not on the button`).toEqual([]);
        // A gap from the sidebar's logo and text, and from the top bar's own controls.
        const clash = [...root.querySelectorAll<HTMLElement>('aside :is(svg, img, span, input, a, .w-8), header :is(button, a, img, input, select, svg)')]
          .filter((e) => !toggle.contains(e) && e.getClientRects().length && overlaps(e.getBoundingClientRect(), box))
          .map((e) => `${e.tagName}.${e.getAttribute('class') || ''}`);
        expect(clash, `${state}: touches`).toEqual([]);
      }
    });
  }
});
