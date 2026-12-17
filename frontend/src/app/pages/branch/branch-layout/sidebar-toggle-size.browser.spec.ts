import { Type } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { AuthService } from '../../../core/auth.service';
import { AuditorSidebarComponent } from '../../auditor/auditor-layout/auditor-sidebar.component';
import { CcoSidebarComponent } from '../../cco/cco-layout/cco-sidebar.component';
import { ClientSidebarComponent } from '../../client/client-layout/client-sidebar.component';
import { ContractorSidebarComponent } from '../../contractor/contractor-layout/contractor-sidebar.component';
import { CrmSidebarComponent } from '../../crm/crm-layout/crm-sidebar.component';
import { BranchSidebarComponent } from './branch-sidebar.component';

const auth = { getUser: () => ({ name: 'Test', clientId: 'c1' }), getBranchIds: () => ['b1'], getServicePackage: () => null, hasAnyModule: () => true, isBranchUser: () => true, getRoleCode: () => 'CLIENT', hasModule: () => true, isMasterUser: () => false, fetchMe: () => of({}), authenticateUrl: (u: string) => u };

describe('Sidebar collapse button at 1024px', () => {
  afterEach(() => TestBed.resetTestingModule());

  const sidebars: [string, Type<any>][] = [
    ['BranchDesk', BranchSidebarComponent],
    ['ConTrack', ContractorSidebarComponent],
    ['AuditXpert', AuditorSidebarComponent],
    ['CRM', CrmSidebarComponent],
    ['CCO', CcoSidebarComponent],
    ['LegitX', ClientSidebarComponent],
  ];
  it.each(sidebars)('%s: is at least 32px wide, expanded and collapsed', async (_name, type) => {
    await page.viewport(1024, 768);
    TestBed.configureTestingModule({
      imports: [type],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: auth }],
    });
    const fixture = TestBed.createComponent(type);
    fixture.detectChanges();
    const toggle = () => fixture.nativeElement.querySelector('.sidebar-toggle') as HTMLElement;
    expect(toggle().getBoundingClientRect().width).toBeGreaterThanOrEqual(32);
    toggle().click();
    fixture.detectChanges();
    expect(toggle().getBoundingClientRect().width).toBeGreaterThanOrEqual(32);
  });
});
