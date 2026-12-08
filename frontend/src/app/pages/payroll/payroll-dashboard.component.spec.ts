import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { RouterTestingModule } from '@angular/router/testing';
import { vi } from 'vitest';
import { PayrollDashboardComponent } from './payroll-dashboard.component';

describe('PayrollDashboardComponent', () => {
  let component: PayrollDashboardComponent;
  let fixture: ComponentFixture<PayrollDashboardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayrollDashboardComponent, HttpClientTestingModule, RouterTestingModule],
    }).compileComponents();

    fixture = TestBed.createComponent(PayrollDashboardComponent);
    component = fixture.componentInstance;
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should have empty state initially', () => {
    expect(component.summary).toBeNull();
    expect(component.clients).toEqual([]);
    expect(component.recentRuns).toEqual([]);
  });

  it('should compute active runs count', () => {
    component.recentRuns = [
      { status: 'PROCESSING' } as any,
      { status: 'DRAFT' } as any,
      { status: 'COMPLETED' } as any,
    ];
    expect(component.activeRunsCount).toBe(2);
  });

  it('navigates assigned client cards to the specific client overview route', () => {
    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    component.openClient({ id: 'c-42', name: 'Acme' } as any);
    expect(navSpy).toHaveBeenCalledWith(['/payroll/clients', 'c-42', 'overview']);
  });

  it('computes statutory readiness from applicable scheme memberships only', () => {
    component.summary = {
      assignedClients: 1,
      totalEmployees: 100,
      activeEmployees: 100,
      exitedEmployees: 0,
      pendingRuns: 0,
      completedThisMonth: 0,
      totalRuns: 0,
      pfRegistered: 0,
      esiRegistered: 0,
      pfPending: 10,
      esiPending: 0,
      joinersThisMonth: 0,
      leaversThisMonth: 0,
    };
    (component as any).recomputeViewModels();
    expect(component.statutoryReadinessPct).toBe(0);

    component.summary = { ...component.summary, pfPending: 0 };
    (component as any).recomputeViewModels();
    expect(component.statutoryReadinessPct).toBeNull();
  });
});
