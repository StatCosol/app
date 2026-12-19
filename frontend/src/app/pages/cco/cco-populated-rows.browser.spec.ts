import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { page } from 'vitest/browser';
import { CcoCrmsService } from '../../core/cco-crms.service';
import { ReportsService } from '../../core/reports.service';
import { CcoCrmPerformanceComponent } from './cco-crm-performance.component';
import { CcoCrmsUnderMeComponent } from './cco-crms-under-me.component';
import { CcoRegistersComponent } from './registers/cco-registers.component';

const team = [
  { id: 'first', name: 'Test First', status: 'ACTIVE', clientCount: 4, overdueCount: 2 },
  { id: 'last', name: 'Test Last', status: 'ACTIVE', clientCount: 1, overdueCount: 9, complianceRate: 0 },
];

describe('CCO populated lists', () => {
  afterEach(() => vi.restoreAllMocks());
  for (const width of [375, 768, 1366, 1920]) {
    it('shows and exports only the selected CRM at ' + width, async () => {
      await page.viewport(width, 960);
      const selection = new BehaviorSubject(convertToParamMap({}));
      TestBed.configureTestingModule({
        imports: [CcoCrmPerformanceComponent, CcoCrmsUnderMeComponent],
        providers: [
          provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
          { provide: CcoCrmsService, useValue: { list: () => of(team) } },
          { provide: ActivatedRoute, useValue: { queryParamMap: selection } },
        ],
      });
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
      const csv = vi.spyOn(ReportsService, 'exportCsv').mockImplementation(() => {});
      const list = TestBed.createComponent(CcoCrmsUnderMeComponent);
      list.detectChanges();
      list.componentInstance.searchTerm = 'First';
      list.componentInstance.applyFilter();
      list.detectChanges();
      list.nativeElement.querySelector('tbody ui-button button').click();
      expect(navigate).toHaveBeenCalledWith(['/cco/crm-performance'], { queryParams: { crmId: 'first' } });
      list.componentInstance.exportCsv();
      expect(csv.mock.calls[0][0]).toEqual([team[0]]);
      list.destroy();

      selection.next(convertToParamMap({ crmId: 'first' }));
      const view = TestBed.createComponent(CcoCrmPerformanceComponent);
      view.detectChanges();
      const c = view.componentInstance;
      expect(c.filteredCrms).toEqual([team[0]]);
      expect(c.avgCompliance).toBeNull();
      expect(c.totalOverdue).toBe(2);
      expect(view.nativeElement.textContent).toContain('Unavailable');
      expect(view.nativeElement.textContent).not.toContain('Test Last');
      view.nativeElement.querySelector('[aria-label="Export"]').click();
      expect(csv.mock.calls[1][0]).toEqual([team[0]]);
      selection.next(convertToParamMap({ crmId: 'last' }));
      view.detectChanges();
      expect(c.avgCompliance).toBe(0);
      expect(c.totalOverdue).toBe(9);
      selection.next(convertToParamMap({ crmId: 'unknown' }));
      view.detectChanges();
      expect(c.filteredCrms).toEqual([]);
      expect(view.nativeElement.textContent).toContain('CRM unavailable');
      selection.next(convertToParamMap({}));
      view.detectChanges();
      expect(c.filteredCrms.length).toBe(2);
      expect(c.totalOverdue).toBe(11);
      view.destroy();
    });

    it('only downloads the selected approved register at ' + width, async () => {
      await page.viewport(width, 960);
      TestBed.configureTestingModule({
        imports: [CcoRegistersComponent],
        providers: [provideHttpClient(), provideHttpClientTesting()],
      });
      const fixture = TestBed.createComponent(CcoRegistersComponent);
      const http = TestBed.inject(HttpTestingController);
      fixture.detectChanges();
      http.expectOne(r => r.url.endsWith('/payroll/clients')).flush([]);
      http.expectOne(r => r.url.endsWith('/payroll/registers')).flush(
        ['DRAFT', 'APPROVED', 'REJECTED', 'APPROVED'].map((approvalStatus, id) => ({
          id: String(id), title: 'Test ' + id, fileName: 'Sample' + id + '.pdf', approvalStatus,
          periodYear: 2099, periodMonth: 1, category: 'Fixture',
        })),
      );
      fixture.detectChanges();
      expect(fixture.componentInstance.rows.map(r => r.id)).toEqual(['1', '3']);
      const clicked: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this.download);
      });
      fixture.nativeElement.querySelectorAll('tbody ui-button button')[1].click();
      http.expectOne(r => r.url.endsWith('/registers/3/download')).flush(new Blob(['test']));
      expect(clicked).toEqual(['Sample3.pdf']);
      http.verify();
      fixture.destroy();
    });
  }
});
