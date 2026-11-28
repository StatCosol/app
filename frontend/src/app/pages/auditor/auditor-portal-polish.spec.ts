import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { AuditorDashboardComponent, localDateKey } from './auditor-dashboard.component';
import { AuditorReportsComponent } from './reports/auditor-reports.component';
import { AuditorObservationsComponent } from './observations/auditor-observations.component';
import {
  aiConfidencePercent,
  aiObservationTitle,
  humanizeCode,
  titleCaseState,
} from './ai-audit/auditor-ai-audit.component';

const iso = (offsetDays: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return localDateKey(d);
};

describe('Auditor portal polish', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        AuditorDashboardComponent,
        AuditorReportsComponent,
        AuditorObservationsComponent,
        HttpClientTestingModule,
        RouterTestingModule,
      ],
    }).compileComponents();
  });

  it('shows AI confidence on a 0-100 scale, never above 100', () => {
    expect(aiConfidencePercent(60)).toBe(60);
    expect(aiConfidencePercent(0.85)).toBe(85);
    expect(aiConfidencePercent(6000)).toBe(100);
    expect(aiConfidencePercent(null)).toBe(0);
  });

  it('turns type codes and lowercase states into readable text', () => {
    expect(humanizeCode('NON_COMPLIANCE')).toBe('Non-compliance');
    expect(humanizeCode('Wage register missing')).toBe('Wage register missing');
    expect(titleCaseState('telangana')).toBe('Telangana');
    expect(titleCaseState('andhra pradesh')).toBe('Andhra Pradesh');
    expect(titleCaseState('TS')).toBe('TS');
  });

  it('names the finding when an old title only repeats its type code', () => {
    expect(
      aiObservationTitle({
        observationTitle: 'Non-Compliance: NON_COMPLIANCE',
        findingDescription: 'contract employees are not covered under PF',
      }),
    ).toBe('Non-Compliance: contract employees are not covered under PF');
    expect(aiObservationTitle({ observationTitle: 'Non-Compliance: PF_DEFAULT' })).toBe(
      'Non-Compliance: Pf default',
    );
    expect(aiObservationTitle({ observationTitle: 'Missing muster roll' })).toBe('Missing muster roll');
    expect(aiObservationTitle(null)).toBe('Observation');
  });

  it('lists only audits not yet due under Upcoming, nearest five', () => {
    const c = TestBed.createComponent(AuditorDashboardComponent).componentInstance;
    c.upcomingAudits = [
      { id: 'late', dueDate: iso(-30) },
      ...Array.from({ length: 7 }, (_, i) => ({ id: `n${i}`, dueDate: iso(i) })),
      { id: 'undated', dueDate: null },
    ];
    expect(c.upcomingDue.map((a) => a.id)).not.toContain('late');
    expect(c.upcomingDue.length).toBe(8);
    expect(c.upcomingShown.map((a) => a.id)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
  });

  it('pages the reports list and hides Preview PDF for audits not started', () => {
    const c = TestBed.createComponent(AuditorReportsComponent).componentInstance;
    c.reports = Array.from({ length: 36 }, (_, i) => ({ auditId: String(i), status: 'PLANNED' }) as any);
    c.page = 3;
    c.applyFilter();
    expect(c.page).toBe(1);
    expect(c.pagedReports.length).toBe(15);
    expect(c.hasReportContent({ status: 'PLANNED' } as any)).toBe(false);
    expect(c.hasReportContent({ status: 'PLANNED', reportStatus: 'DRAFT' } as any)).toBe(true);
    expect(c.hasReportContent({ status: 'IN_PROGRESS' } as any)).toBe(true);
    expect(c.hasReportContent({ status: 'CANCELLED' } as any)).toBe(true);
  });

  it('stops ageing a closed finding at its close, not today', () => {
    const c = TestBed.createComponent(AuditorObservationsComponent).componentInstance;
    const created = new Date(Date.now() - 205 * 86400000).toISOString();
    const closed = new Date(Date.now() - 200 * 86400000).toISOString();
    expect(c.ageDaysFor({ status: 'CLOSED', createdAt: created, updatedAt: closed })).toBe(5);
    expect(c.ageDaysFor({ status: 'OPEN', createdAt: created, updatedAt: closed })).toBe(205);
    expect(c.ageClass({ status: 'CLOSED', createdAt: created })).toBe('badge badge--good');
  });
});
