import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { AuthService } from '../../../core/auth.service';
import { ClientComplianceService } from '../../../core/client-compliance.service';
import { ExpiryTasksService } from '../../../core/expiry-tasks.service';
import { ReturnsService } from '../../../core/returns.service';
import { BranchRegistrationsComponent } from '../../branch/branch-registrations/branch-registrations.component';
import { CrmExpiryTasksComponent } from '../../crm/expiry/crm-expiry-tasks.component';
import { ClientRenewalsPageComponent } from './client-renewals-page.component';

const rows = [
  { registration_name: 'Fire NOC', branch_name: 'Pune', expiry_date: '2026-12-21', days_before_expiry: 5, status: 'PENDING' },
  { registration_name: 'Trade licence', branch_name: 'Nashik', expiry_date: '2026-12-10', days_before_expiry: -6, status: 'OVERDUE' },
];

describe('Registration renewal lists', () => {
  beforeEach(() => TestBed.resetTestingModule());

  const client = (response: () => unknown) => {
    TestBed.configureTestingModule({
      imports: [ClientRenewalsPageComponent],
      providers: [
        { provide: ActivatedRoute, useValue: { parent: null, snapshot: { params: {} } } },
        { provide: ReturnsService, useValue: { getClientExpiryTasks: response } },
        { provide: AuthService, useValue: { getUser: () => ({ clientId: 'c' }) } },
        { provide: ClientComplianceService, useValue: { getBranches: () => of([]) } },
      ],
    });
    const f = TestBed.createComponent(ClientRenewalsPageComponent);
    f.detectChanges();
    return f;
  };

  it('shows pending renewals under the Open tab', () => {
    const f = client(() => of(rows));
    const open = [...f.nativeElement.querySelectorAll('button')].find((b: any) => b.textContent.trim() === 'OPEN') as HTMLButtonElement;
    open.click();
    f.detectChanges();
    expect(f.componentInstance.filtered.map((r) => r.registration_name)).toEqual(['Fire NOC']);
  });

  it('does not report a failed request as nothing to renew', () => {
    const f = client(() => throwError(() => new Error('offline')));
    const text = f.nativeElement.textContent;
    expect(text).toContain('could not be loaded');
    expect(text).not.toContain('No renewals found');
  });

  it('tells the CRM the same', () => {
    TestBed.configureTestingModule({
      imports: [CrmExpiryTasksComponent],
      providers: [{ provide: ExpiryTasksService, useValue: { crmKpi: () => of(null), crmList: () => throwError(() => new Error('offline')) } }],
    });
    const f = TestBed.createComponent(CrmExpiryTasksComponent);
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('could not be loaded');
    expect(f.nativeElement.textContent).not.toContain('No expiry tasks found');
  });
});

describe('BranchDesk registrations', () => {
  it('keeps the renew-by date and licensed worker limit the server sends', () => {
    const map = (BranchRegistrationsComponent.prototype as any).mapRegistration;
    expect(map({ id: 'r', renewalDueDate: '2026-11-21', licensedWorkerLimit: 120 })).toMatchObject({ renewalDueDate: '2026-11-21', licensedWorkerLimit: 120 });
    expect(map({ id: 'r' })).toMatchObject({ renewalDueDate: null, licensedWorkerLimit: null });
  });
});
