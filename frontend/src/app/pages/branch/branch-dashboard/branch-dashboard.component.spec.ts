import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { BranchDashboardComponent } from './branch-dashboard.component';

describe('BranchDashboardComponent', () => {
  let component: BranchDashboardComponent;
  let fixture: ComponentFixture<BranchDashboardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BranchDashboardComponent, HttpClientTestingModule, RouterTestingModule],
    }).compileComponents();

    fixture = TestBed.createComponent(BranchDashboardComponent);
    component = fixture.componentInstance;
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should start in loading state', () => {
    expect(component.loading).toBe(true);
  });

  it('should have default KPI values', () => {
    expect(component.employeeTotal).toBe(0);
    expect(component.compliancePercent).toBe(0);
    expect(component.pfPending).toBe(0);
  });

  it('shows face attendance widgets for employee mobile attendance access', () => {
    sessionStorage.setItem(
      'user',
      JSON.stringify({
        roleCode: 'CLIENT',
        userType: 'BRANCH',
        servicePackage: 'CUSTOM_SERVICES',
        enabledModules: ['CONTRACTOR_FACE_ATTENDANCE'],
      }),
    );

    expect(component.hasContractorFaceAttendanceModule).toBe(true);
  });

  it('hides payroll widgets when branchPayrollAllowed is false', () => {
    sessionStorage.setItem(
      'user',
      JSON.stringify({
        roleCode: 'CLIENT',
        userType: 'BRANCH',
        servicePackage: 'CUSTOM_SERVICES',
        enabledModules: ['PAYROLL'],
      }),
    );
    component.branchPayrollAllowed = false;
    expect(component.hasPayrollModule).toBe(false);
    component.branchPayrollAllowed = true;
    expect(component.hasPayrollModule).toBe(true);
  });
});
