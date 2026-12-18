import { Component, CUSTOM_ELEMENTS_SCHEMA, Type } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { AuthService } from '../../../core/auth.service';
import { NewsTickerComponent } from '../../../shared/news/news-ticker.component';
import { WorkspaceToolsComponent } from '../../../shared/components/workspace-tools/workspace-tools.component';
import { WorkspaceNavigationComponent } from '../../../shared/navigation/workspace-navigation.component';
import { DataTableComponent, TableColumn } from '../../../shared/ui/data-table/data-table.component';
import { BranchLayoutComponent } from './branch-layout.component';
import { BranchSidebarComponent } from './branch-sidebar.component';
import { ContractorLayoutComponent } from '../../contractor/contractor-layout/contractor-layout.component';
import { ContractorSidebarComponent } from '../../contractor/contractor-layout/contractor-sidebar.component';
import { ClientLayoutComponent } from '../../client/client-layout/client-layout.component';
import { ClientSidebarComponent } from '../../client/client-layout/client-sidebar.component';
import { CrmLayoutComponent } from '../../crm/crm-layout/crm-layout.component';
import { CrmSidebarComponent } from '../../crm/crm-layout/crm-sidebar.component';
import { AuditorLayoutComponent } from '../../auditor/auditor-layout/auditor-layout.component';
import { AuditorSidebarComponent } from '../../auditor/auditor-layout/auditor-sidebar.component';
import { CcoLayoutComponent } from '../../cco/cco-layout/cco-layout.component';
import { CcoSidebarComponent } from '../../cco/cco-layout/cco-sidebar.component';
import { PortalPagePurposeComponent } from '../../../shared/navigation/portal-page-purpose.component';
import { ComplianceContextBootstrapService } from '../../../core/services/compliance-context-bootstrap.service';

const SIDEBAR = 248;
// A wide client logo is the tightest case: 120px at the header's 32px height.
const CLIENT_LOGO = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="32"/>');
const auth = { getUser: () => ({ name: 'Test Branch Single', clientLogoUrl: CLIENT_LOGO }), fetchMe: () => of({}), authenticateUrl: (u: string) => u, getRoleCode: () => 'CLIENT', hasModule: () => true };

describe('Portal headers on small screens', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    document.querySelectorAll('.small-screen-portal').forEach((e) => e.remove());
  });

  const layouts: [string, Type<any>, Type<any>, string][] = [
    ['BranchDesk', BranchLayoutComponent, BranchSidebarComponent, 'app-branch-layout'],
    ['ConTrack', ContractorLayoutComponent, ContractorSidebarComponent, 'app-contractor-layout'],
    ['LegitX', ClientLayoutComponent, ClientSidebarComponent, 'app-client-layout'],
    ['CRM', CrmLayoutComponent, CrmSidebarComponent, 'app-crm-layout'],
    ['AuditXpert', AuditorLayoutComponent, AuditorSidebarComponent, 'app-auditor-layout'],
    ['CCO', CcoLayoutComponent, CcoSidebarComponent, 'app-cco-layout'],
  ];
  for (const [name, layout, sidebar, tag] of layouts) {
    it.each([320, 340, 360, 375, 640, 768, 834, 1023, 1024, 1280, 1366])(`${name}: nothing covers the logo or leaves the header at %s`, async (width) => {
      await page.viewport(width, 800);
      TestBed.configureTestingModule({
        imports: [layout],
        providers: [
          provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: auth },
          { provide: ComplianceContextBootstrapService, useValue: { hydrate: () => undefined } },
        ],
      });
      TestBed.overrideComponent(layout, {
        remove: { imports: [sidebar, NewsTickerComponent, WorkspaceToolsComponent, WorkspaceNavigationComponent, PortalPagePurposeComponent] },
        add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
      });
      const f = TestBed.createComponent(layout);
      // The phone styles are keyed to the portal's own element, which TestBed does not create.
      const portal = document.createElement(tag);
      portal.className = 'workspace-ui small-screen-portal';
      portal.style.display = 'block';
      f.nativeElement.before(portal);
      portal.append(f.nativeElement);
      // From 1024px the sidebar stands beside the header.
      const room = width >= 1024 ? width - SIDEBAR : width;
      f.nativeElement.style.width = `${room}px`;
      f.detectChanges();
      // Only some portals show the client's own logo in the header.
      const client = f.nativeElement.querySelector('img[alt="Client logo"]') as HTMLImageElement | null;
      if (client) await client.decode();
      const header: HTMLElement = f.nativeElement.querySelector('header');
      const logo = header.querySelector<HTMLImageElement>('app-statco-wordmark img')!;
      // The first test can measure before the logo file has loaded.
      await logo.decode();
      const boxes = [logo, ...(client ? [client] : []), ...header.querySelectorAll('button, app-language-switcher label')]
        .map((e) => ({ name: e.getAttribute('aria-label') || e.getAttribute('title') || e.tagName, r: e.getBoundingClientRect() }))
        .filter((b) => b.r.width > 0)
        .sort((a, b) => a.r.left - b.r.left);
      for (let i = 1; i < boxes.length; i++)
        expect(boxes[i].r.left, `${boxes[i - 1].name} / ${boxes[i].name}`).toBeGreaterThanOrEqual(boxes[i - 1].r.right - 1);
      const left = header.getBoundingClientRect().left;
      expect(boxes.at(-1)!.r.right - left).toBeLessThanOrEqual(room + 1);
      expect(logo.getBoundingClientRect().width).toBeGreaterThanOrEqual(70);
      // The picker keeps its name and covers its button when only the icon shows.
      const select = header.querySelector<HTMLSelectElement>('app-language-switcher select');
      if (!select) return;
      expect(select.getAttribute('aria-label')).toContain('Language');
      if (width < 1280) expect(select.getBoundingClientRect().width).toBeGreaterThanOrEqual(40 - 0.5);
    });
  }
});

@Component({
  standalone: true,
  imports: [DataTableComponent],
  template: `<ui-data-table [columns]="columns" [data]="rows" [minWidth]="minWidth" />`,
})
class TableHost {
  minWidth = '600px';
  columns: TableColumn[] = Array.from({ length: 9 }, (_, i) => ({ key: 'c' + i, header: 'Column ' + i }));
  rows = [Object.fromEntries(this.columns.map((c) => [c.key, 'Alpha Warehouse Two']))];
}

describe('Wide tables on small screens', () => {
  afterEach(() => TestBed.resetTestingModule());
  const mount = (minWidth: string) => {
    const f = TestBed.createComponent(TableHost);
    f.componentInstance.minWidth = minWidth;
    f.detectChanges();
    return f.nativeElement as HTMLElement;
  };

  it.each([375, 768])('gives every column room and shows whole values at %s', async (width) => {
    await page.viewport(width, 800);
    const host = mount('600px');
    for (const cell of host.querySelectorAll('td')) {
      expect(cell.getBoundingClientRect().width).toBeGreaterThan(110);
      expect(cell.scrollWidth).toBeLessThanOrEqual(cell.clientWidth + 1);
    }
    const scroller = host.querySelector('.table-scroll')!;
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    expect(scroller.getBoundingClientRect().right).toBeLessThanOrEqual(width + 1);
  });

  it('keeps room for a column without a width beside columns that have one', async () => {
    await page.viewport(375, 800);
    const f = TestBed.createComponent(TableHost);
    f.componentInstance.columns = ['', '160px', '220px', '140px', '120px'].map((width, i) => ({ key: 'c' + i, header: 'Column ' + i, width: width || undefined }));
    f.detectChanges();
    expect(f.nativeElement.querySelector('td').getBoundingClientRect().width).toBeGreaterThan(110);
  });

  it('leaves opted-out tables and desktop widths alone', async () => {
    await page.viewport(375, 800);
    expect(getComputedStyle(mount('0').querySelector('table')!).minWidth).toBe('0px');
    await page.viewport(1280, 800);
    expect(getComputedStyle(mount('600px').querySelector('table')!).minWidth).toBe('600px');
  });
});

@Component({
  standalone: true,
  template: `<div class="grid grid-cols-2 gap-2" style="width: 300px">
    <label class="col-span-2">Scope</label><label class="one">Priority</label><label class="one">Hours</label>
  </div>`,
})
class FormHost {}

describe('Two-column forms on a phone', () => {
  beforeEach(() => page.viewport(375, 800));
  it('gives every field the full width when another field spans both columns', () => {
    const f = TestBed.createComponent(FormHost);
    f.detectChanges();
    for (const field of f.nativeElement.querySelectorAll('.one'))
      expect(field.getBoundingClientRect().width).toBeGreaterThan(290);
  });
});
