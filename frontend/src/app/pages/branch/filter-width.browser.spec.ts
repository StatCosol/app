import { Component, Type } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { AuthService } from '../../core/auth.service';
import { MyWorkComponent } from '../../shared/my-work/my-work.component';
import { ContractorTasksComponent } from '../contractor/tasks/contractor-tasks.component';

@Component({ standalone: true, template: '' })
class BlankPage {}

// The portal sidebar is 15rem (240px) wide from 1024px.
const SIDEBAR = 240;
const auth = { getUser: () => ({ clientId: 'c1', name: 'Test' }), getBranchIds: () => ['b1'], isMasterUser: () => false, getRoleCode: () => 'CRM', hasModule: () => true, fetchMe: () => of({}) };

/** Width the chosen option's text needs, against the select's real width. */
function cut(root: HTMLElement): string[] {
  const ctx = document.createElement('canvas').getContext('2d')!;
  return ([...root.querySelectorAll('select')] as HTMLSelectElement[])
    .filter((s) => s.getClientRects().length)
    .map((s) => {
      const css = getComputedStyle(s);
      ctx.font = css.font;
      const text = s.selectedOptions[0]?.textContent?.trim() || '';
      const need = ctx.measureText(text).width + parseFloat(css.paddingLeft) + parseFloat(css.paddingRight);
      return s.getBoundingClientRect().width < need ? `${text}: ${Math.round(s.getBoundingClientRect().width)}px < ${Math.ceil(need)}px` : '';
    })
    .filter(Boolean);
}

async function mount<T>(type: Type<T>, url: string, width: number, state: Record<string, unknown> = {}) {
  await page.viewport(width, 800);
  vi.spyOn(type.prototype as any, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [type],
    providers: [provideRouter([{ path: '**', component: BlankPage }]), provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: auth }],
  });
  await TestBed.inject(Router).navigateByUrl(url);
  const fixture = TestBed.createComponent(type);
  Object.assign(fixture.componentInstance as any, state);
  // From 1024px the portal sidebar stands beside the page.
  fixture.nativeElement.style.display = 'block';
  fixture.nativeElement.style.width = `${width >= 1024 ? width - SIDEBAR : width}px`;
  document.body.append(fixture.nativeElement);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  fixture.nativeElement.querySelectorAll('details').forEach((d: HTMLDetailsElement) => (d.open = true));
  return fixture.nativeElement as HTMLElement;
}

describe('Filters keep their chosen value readable beside the sidebar', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    document.querySelectorAll('app-my-work, app-contractor-tasks').forEach((e) => e.remove());
  });

  for (const portal of ['crm', 'contractor', 'branch', 'auditor', 'cco', 'client']) {
    it.each([768, 1024, 1180, 1366])(`My Work (${portal}) at %spx`, async (width) => {
      const root = await mount(MyWorkComponent, `/${portal}/my-work`, width);
      expect(root.querySelectorAll('.filters select').length).toBeGreaterThanOrEqual(2);
      expect(cut(root.querySelector('.filters')!)).toEqual([]);
    });
  }

  it.each([768, 1024, 1279, 1366])('ConTrack audit task filters at %spx', async (width) => {
    const root = await mount(ContractorTasksComponent, '/contractor/audit-documents', width, { typeFilter: 'AUDIT' });
    expect(root.querySelector('#ct-freq')).toBeTruthy();
    expect(cut(root.querySelector('.filter-grid')!)).toEqual([]);
  });
});
