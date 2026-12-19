import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { page } from 'vitest/browser';
import { ServiceEntitlementsApiService } from '../../../core/service-entitlements.service';
import { FilterOptionsService } from '../../../shared/filters/services/filter-options.service';
import { CcoServicePackageApprovalsComponent } from './cco-service-package-approvals.component';

describe('CCO service package review', () => {
  for (const width of [375, 768, 1366, 1920]) {
    it('keeps the decision, note and recipient together at ' + width, async () => {
      await page.viewport(width, 900);
      const requests = ['One', 'Two'].map(id => ({
        id, clientName: 'Synthetic ' + id, currentModules: [], requestedModules: [],
        status: 'PENDING_CCO', packageCode: 'Package ' + id,
      }));
      const reviewRequest = vi.fn(() => of({}));
      TestBed.configureTestingModule({
        imports: [CcoServicePackageApprovalsComponent],
        providers: [
          { provide: FilterOptionsService, useValue: { ceoClients: () => of([]) } },
          { provide: ServiceEntitlementsApiService, useValue: {
            listModules: () => of([]), listAuditLogs: () => of([]),
            listRequests: () => of(requests), reviewRequest,
          } },
        ],
      });
      const fixture = TestBed.createComponent(CcoServicePackageApprovalsComponent);
      const root = fixture.nativeElement as HTMLElement;
      fixture.detectChanges();
      const click = (label: string, index = 0) => {
        root.querySelectorAll<HTMLButtonElement>('button[aria-label="' + label + '"]')[index].click();
        fixture.detectChanges();
      };
      click('Request changes', 1);
      const submit = root.querySelector<HTMLButtonElement>('[aria-label="Send change request"]')!;
      expect(submit.title).toBe('Send change request');
      expect(submit.dataset['actionLabel']).toBe('Send change request');
      click('Send change request');
      expect(reviewRequest).not.toHaveBeenCalled();
      expect(root.textContent).toContain('Review note is required');
      const note = root.querySelector('textarea')!;
      note.value = 'Clarify scope';
      note.dispatchEvent(new Event('input'));
      click('Send change request');
      expect(reviewRequest).toHaveBeenCalledWith('Two', { action: 'CHANGES_REQUESTED', note: 'Clarify scope' });
      click('Reject');
      expect(root.querySelector('[aria-label="Send change request"]')).toBeNull();
      click('Reject request');
      expect(reviewRequest).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.reviewNote).toBe('');
      fixture.destroy();
    });
  }
});
