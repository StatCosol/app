import '@angular/compiler';
import { Component, NO_ERRORS_SCHEMA, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { ComplianceChartsComponent } from '../shared/components/compliance-charts/compliance-charts.component';
import { ClientContextStripComponent } from '../shared/ui';
import { AuthService } from '../core/auth.service';
import { AuditsService } from '../core/audits.service';
import { CrmComplianceTrackerApi } from '../core/api/crm-compliance-tracker.api';
import { CrmRenewalsComponent } from './crm/renewals/crm-renewals.component';
import { CrmAuditManagementPageComponent } from './crm/audits/crm-audit-management-page.component';
import { CrmContractorsComponent } from './crm/contractors/crm-contractors.component';
import { ClientAuditsComponent } from './client/audits/client-audits.component';
import { CrmReturnsFilingsComponent } from './crm/returns/crm-returns-filings.component';
import { CrmComplianceComponent } from './crm/compliance/crm-compliance.component';
import { ClientSupportComponent } from './client/client-support.component';

// Phone and tablet checks for CRM and LegitX screens, measured in a real browser.

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
  document.querySelectorAll('.spec-portal-frame').forEach((frame) => frame.remove());
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** Mounts a page component without its start-up requests, then lets the test set its state. */
async function mountPage<T>(type: Type<T>, setup: (component: T) => void, opts: { removeImports?: any[]; portal?: boolean } = {}) {
  const proto = type.prototype as any;
  if (proto.ngOnInit) vi.spyOn(proto, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [type],
    providers: [
      provideRouter([]),
      provideHttpClient(),
      provideHttpClientTesting(),
      {
        provide: AuthService,
        useValue: { getUser: () => ({ clientId: 'c1' }), isLoggedIn: () => true, getToken: () => '', sessionReset$: new Subject<void>() },
      },
    ],
  });
  if (opts.removeImports) {
    TestBed.overrideComponent(type, { remove: { imports: opts.removeImports }, add: { schemas: [NO_ERRORS_SCHEMA] } });
  }
  await TestBed.compileComponents();
  const fixture = TestBed.createComponent(type);
  if (opts.portal) {
    // As in the app: portal pages sit in .workspace-ui main, where the shared button rules apply.
    const frame = document.createElement('div');
    frame.className = 'workspace-ui spec-portal-frame';
    frame.appendChild(document.createElement('main')).appendChild(fixture.nativeElement);
    document.body.appendChild(frame);
  }
  setup(fixture.componentInstance);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  await settle();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

@Component({
  standalone: true,
  imports: [ComplianceChartsComponent],
  template: `
    <div style="padding: 0 16px">
      <app-compliance-charts [returnTasks]="returns" [expiryTasks]="renewals" />
    </div>
  `,
})
class ChartsHost {
  returns = [{ status: 'PENDING' }, { status: 'PENDING' }, { status: 'SUBMITTED_TO_AUTHORITY' }];
  renewals = [{ status: 'OVERDUE' }, { status: 'COMPLETED' }];
}

describe('CRM dashboard status charts', () => {
  it.each([320, 375, 768, 1366])('keeps each card and its counts on screen at %s', async (width) => {
    await page.viewport(width, 800);
    const fixture = TestBed.createComponent(ChartsHost);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const cards = [...root.querySelectorAll('.chart-card')];
    expect(cards.length).toBe(2);
    for (const card of cards) {
      const box = card.getBoundingClientRect();
      expect(box.right).toBeLessThanOrEqual(window.innerWidth - 16 + 0.5);
      for (const count of card.querySelectorAll('.count')) {
        expect(count.getBoundingClientRect().right).toBeLessThanOrEqual(box.right);
      }
    }
  });
});

describe('CRM renewals tabs', () => {
  // At 375 the page content is about 320px wide once the portal and page padding are taken off.
  it.each([320, 1300])('fit a content area %spx wide', async (width) => {
    await page.viewport(1366, 800);
    const { root } = await mountPage(CrmRenewalsComponent, () => {});
    root.style.cssText = `display: block; width: ${width}px`;
    await settle();
    const edge = root.getBoundingClientRect().right;
    const strip = root.querySelector('.tab-strip')!;
    const tabs = [...strip.querySelectorAll('button')];
    expect(tabs.length).toBe(4);
    for (const tab of tabs) expect(tab.getBoundingClientRect().right).toBeLessThanOrEqual(edge);
    expect(strip.getBoundingClientRect().right).toBeLessThanOrEqual(edge);
  });
});

describe('CRM pop-up windows that are not shared dialogs', () => {
  async function expectDialog(root: HTMLElement, fixture: any, title: string, isOpen: () => boolean) {
    await settle();
    const dialog = root.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const labelledBy = dialog.getAttribute('aria-labelledby');
    const name = dialog.getAttribute('aria-label') || (labelledBy && root.querySelector('#' + labelledBy)?.textContent?.trim());
    expect(name).toBe(title);
    expect(dialog.contains(document.activeElement)).toBe(true);
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(isOpen()).toBe(false);
  }

  it('Schedule Audit is a dialog that takes focus and closes on Escape', async () => {
    const { fixture, root } = await mountPage(CrmAuditManagementPageComponent, (c: any) => {
      c.showScheduleModal = true;
    });
    await expectDialog(root, fixture, 'Schedule Audit', () => fixture.componentInstance.showScheduleModal);
  });

  it('returns focus to Schedule Audit once the list reloads after a successful schedule', async () => {
    vi.spyOn(AuditsService.prototype, 'crmAllAudits').mockReturnValue(of({ data: [] }));
    vi.spyOn(CrmComplianceTrackerApi.prototype, 'getAuditClosures').mockReturnValue(of({ data: [] }));
    const { fixture, root } = await mountPage(CrmAuditManagementPageComponent, (c: any) => {
      c.loading = false;
    });
    const view = fixture.componentInstance as any;
    const opener = [...root.querySelectorAll('button')].find((b) => /Schedule Audit/.test(b.textContent!))!;
    opener.focus();
    await view.openScheduleModal();
    view.cdr.markForCheck();
    fixture.detectChanges();
    await settle();
    expect(root.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true);
    // As the save handler does: saving is still on when the window closes, then the list reloads.
    view.scheduleSaving = true;
    view.showScheduleModal = false;
    view.cdr.markForCheck();
    fixture.detectChanges();
    view.scheduleSaving = false;
    view.refreshWorkspace(null);
    await settle();
    expect(document.activeElement).toBe(opener);
  });

  it('Branch Quotation is a dialog that takes focus and closes on Escape', async () => {
    const { fixture, root } = await mountPage(CrmContractorsComponent, (c: any) => {
      c.quoteUploadFor = { id: 'k1', name: 'Vendor One', clientName: 'Alpha' };
    });
    await expectDialog(root, fixture, 'Branch Quotation', () => !!(fixture.componentInstance as any).quoteUploadFor);
  });
});

describe('LegitX audits published report link', () => {
  // Screen width, and the width LegitX leaves for the page beside its menu (686px at 1024).
  it.each([
    [375, 0],
    [768, 0],
    [1024, 686],
    [1366, 0],
    [1920, 1582],
  ])('stays inside its table cell at %s', async (width, content) => {
    await page.viewport(width, 800);
    const { root } = await mountPage(ClientAuditsComponent, (c: any) => {
      c.loading = false;
      c.audits = [{ id: 'a1', auditCode: 'AUD-2081-0001', branchName: 'Alpha Factory One', auditType: 'FACTORY', period: 'Jan 2081', auditor: 'Auditor One', status: 'CLOSED', frequency: 'MONTHLY', publishedReportAvailable: true }];
    }, { portal: true });
    if (content) {
      root.style.cssText = `display: block; width: ${content}px`;
      await settle();
    }
    const button = root.querySelector('button[aria-label="View report (published)"]') as HTMLElement;
    expect(button).toBeTruthy();
    // Voice control users say what they see, so the spoken name must start with the visible words.
    expect(button.getAttribute('aria-label')!.startsWith(button.textContent!.trim())).toBe(true);
    button.scrollIntoView({ block: 'center', inline: 'nearest' });
    const cell = button.closest('td')!.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(cell.right + 0.5);
    // Half a pixel for layout rounding: Linux CI measured a 32px button as 31.99994px.
    expect(box.height).toBeGreaterThanOrEqual(32 - 0.5);
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    expect(button.contains(hit)).toBe(true);
    // The link must not take room from the other columns: each one without a set width keeps the same share.
    const headers = [...root.querySelectorAll('thead th')]
      .filter((th) => !/audit evidence/i.test(th.textContent!))
      .map((th) => Math.round(th.getBoundingClientRect().width));
    expect(headers.length).toBe(8);
    const report = Math.round(button.closest('td')!.getBoundingClientRect().width);
    for (const w of headers) expect(Math.abs(w - report)).toBeLessThanOrEqual(1);
  });
});

describe('Tap targets on CRM lists', () => {
  it('lets the whole 32px selection box pick a filing', async () => {
    await page.viewport(375, 800);
    const { fixture, root } = await mountPage(CrmReturnsFilingsComponent, (c: any) => {
      c.loading = false;
      c.filings = c.filteredFilings = [{ id: 'f1', returnType: 'PF ECR', lawType: 'EPF', status: 'PENDING' }];
    });
    const box = root.querySelector('tbody input[type="checkbox"]') as HTMLInputElement;
    const target = box.closest('label')!;
    expect(target).toBeTruthy();
    target.scrollIntoView({ block: 'center' });
    const r = target.getBoundingClientRect();
    expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(32);
    expect(box.getAttribute('aria-label')).toContain('PF ECR');
    // A tap on the edge of the box, away from the small checkbox itself.
    const edge = document.elementFromPoint(r.left + 2, r.top + 2) as HTMLElement;
    expect(target.contains(edge)).toBe(true);
    edge.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedTaskIds).toEqual(['f1']);
    expect(root.querySelector('tr.active')).toBeNull();
    const all = root.querySelector('thead input[type="checkbox"]') as HTMLInputElement;
    expect(Math.min(all.closest('label')!.getBoundingClientRect().width, all.closest('label')!.getBoundingClientRect().height)).toBeGreaterThanOrEqual(32);
  });

  it('gives the monthly tracker Upload button at least 32px height', async () => {
    await page.viewport(375, 800);
    const { root } = await mountPage(
      CrmComplianceComponent,
      (c: any) => {
        c.activeTab = 'MCD';
        c.mcdLoading = false;
        c.mcdRows = [{ branchId: 'b1', branchName: 'Alpha Factory One', clientName: 'Alpha', pct: 10 }];
        c.expandedMcdBranchId = 'b1';
        c.mcdItemsLoading = false;
        c.mcdItems = [{ id: 'i1', complianceName: 'Wage register', itemLabel: 'Register', status: 'PENDING' }];
      },
      { removeImports: [ClientContextStripComponent] },
    );
    const upload = [...root.querySelectorAll('label')].find((l) => l.textContent!.includes('Upload'))!;
    expect(upload).toBeTruthy();
    expect(upload.getBoundingClientRect().height).toBeGreaterThanOrEqual(32 - 0.5);
  });

  it('gives the client context Back link a 32px named target', async () => {
    await page.viewport(375, 800);
    TestBed.configureTestingModule({ imports: [ClientContextStripComponent], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(ClientContextStripComponent);
    fixture.componentInstance.clientName = 'Alpha Industries';
    fixture.componentInstance.backRoute = '/crm/clients';
    fixture.detectChanges();
    const back = fixture.nativeElement.querySelector('a.strip-back') as HTMLElement;
    const r = back.getBoundingClientRect();
    expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(32);
    expect(back.getAttribute('aria-label')).toBe('Back');
  });
});

describe('LegitX Raise Query on a phone', () => {
  it.each([375, 1366])('shows the whole query type at %s', async (width) => {
    await page.viewport(width, 800);
    const { root } = await mountPage(ClientSupportComponent, () => {});
    const select = root.querySelector('#cq-query-type') as HTMLSelectElement;
    const style = getComputedStyle(select);
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const widest = Math.max(...[...select.options].map((o) => ctx.measureText(o.text).width));
    // Room for the text plus the left padding and the drop-down arrow.
    expect(select.getBoundingClientRect().width).toBeGreaterThanOrEqual(widest + parseFloat(style.paddingLeft) + 24);
  });
});

describe('Monthly tracker lowest-coverage branch cards', () => {
  it.each([768, 1024])('show the whole branch name at %s', async (width) => {
    await page.viewport(width, 800);
    const { fixture, root } = await mountPage(
      CrmComplianceComponent,
      (c: any) => {
        c.activeTab = 'MCD';
        c.mcdLoading = false;
        c.mcdRows = [
          { branchId: 'b1', branchName: 'Alpha Warehouse Two Long Name', clientName: 'Alpha', pct: 10 },
          { branchId: 'b2', branchName: 'Alpha Head Office', clientName: 'Alpha', pct: 20 },
        ];
      },
      { removeImports: [ClientContextStripComponent] },
    );
    // The cards are built once per loaded list, so a second check finds nothing changed (NG0100 before).
    expect(fixture.componentInstance.getTopLowestMcdBranches(5)).toBe(fixture.componentInstance.getTopLowestMcdBranches(5));
    expect(() => fixture.detectChanges()).not.toThrow();
    const names = [...root.querySelectorAll('[data-testid="mcd-low-branch-name"]')] as HTMLElement[];
    expect(names.length).toBe(2);
    for (const name of names) {
      expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
      expect(name.title).toBe(name.textContent!.trim());
    }
  });
});
