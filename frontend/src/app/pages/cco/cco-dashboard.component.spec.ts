import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { CcoDashboardComponent } from './cco-dashboard.component';

describe('CcoDashboardComponent', () => {
  let component: CcoDashboardComponent;
  let fixture: ComponentFixture<CcoDashboardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CcoDashboardComponent, HttpClientTestingModule, RouterTestingModule],
    }).compileComponents();

    fixture = TestBed.createComponent(CcoDashboardComponent);
    component = fixture.componentInstance;
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should start in loading state', () => {
    expect(component.loading).toBe(true);
  });

  it('should have default data values', () => {
    expect(component.data.pendingApprovals).toBe(0);
    expect(component.data.totalCrms).toBe(0);
    expect(component.crms).toEqual([]);
  });

  it('should have table column definitions', () => {
    expect(component.crmColumns.length).toBeGreaterThan(0);
    expect(component.overdueColumns.length).toBeGreaterThan(0);
    expect(component.oversightColumns.length).toBeGreaterThan(0);
  });

  it('handles null branch and email safely during applySearch()', () => {
    component.crms = [
      { name: 'Alice', email: null as any, status: 'ACTIVE', clientCount: 1, overdueCount: 0, lastLogin: '' },
    ];
    component.oversight = [
      { id: '1', client: 'Acme Corp', branch: null as any, dueDate: '2026-12-01', status: 'OVERDUE', escalatedAt: '2026-12-02' },
    ];
    component.searchTerm = 'acme';
    expect(() => component.applySearch()).not.toThrow();
    expect(component.filteredOversight.length).toBe(1);
    expect(component.filteredCrms.length).toBe(0);
  });
});
