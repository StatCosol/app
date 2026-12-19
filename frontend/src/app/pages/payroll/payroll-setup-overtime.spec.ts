import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { of, Subject, throwError } from 'rxjs';
import { describe, it, expect, vi } from 'vitest';
import { PayrollSetupComponent } from './payroll-setup.component';
import { PayrollSetupApiService } from './payroll-setup-api.service';
import { PayrollApiService } from './payroll-api.service';

describe('Pay Cycle overtime', () => {
  function setup() {
    const api = {
      getSetup: vi.fn(() => of<any>({ clientId: 'a', wageBasisDays: 'CALENDAR_DAYS',
        otMultiplier: '1.00', otHoursPerDay: '8.00', otDaysInMonth: '26.00' })),
      saveSetup: vi.fn((clientId: string, body: object) => of({ clientId, ...body })),
    };
    TestBed.configureTestingModule({
      imports: [PayrollSetupComponent],
      providers: [
        provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
        { provide: PayrollSetupApiService, useValue: api },
        { provide: PayrollApiService, useValue: { getAssignedClients: () => of([{ id: 'a' }, { id: 'b' }]) } },
      ],
    });
    const fixture = TestBed.createComponent(PayrollSetupComponent);
    const page = fixture.componentInstance;
    vi.spyOn(page, 'loadComponents').mockImplementation(() => {});
    vi.spyOn(page, 'loadRulesPreview').mockImplementation(() => {});
    page.activeTab = 'pay-cycle';
    return { fixture, page, api };
  }

  it('shows the saved divisor and sends all three fields without changing calendar proration', async () => {
    const { fixture, page, api } = setup();
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('#ps-ot-summary')?.textContent).toContain('208 hours');
    expect(page.isSectionDirty('pay-cycle')).toBe(false);
    const field = root.querySelector<HTMLInputElement>('#ps-ot-hours')!;
    field.value = '8.5';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(page.isSectionDirty('pay-cycle')).toBe(true);
    expect(root.querySelector('#ps-ot-summary')?.textContent).toContain('221 hours');
    page.savePayCycle();
    expect(api.saveSetup).toHaveBeenCalledWith('a', expect.objectContaining({
      otDaysInMonth: 26, otHoursPerDay: 8.5, otMultiplier: 1, wageBasisDays: 'CALENDAR_DAYS',
    }));
    expect(page.isSectionDirty('pay-cycle')).toBe(false);
  });

  it('blocks zero and invalid rates', () => {
    const { fixture, page, api } = setup();
    fixture.detectChanges();
    for (const [otDaysInMonth, otHoursPerDay, otMultiplier] of [[0,8,1],[26,8.555,1],[26,8,0]]) {
      Object.assign(page.setup, { otDaysInMonth, otHoursPerDay, otMultiplier });
      page.savePayCycle();
    }
    expect(api.saveSetup).not.toHaveBeenCalled();
  });

  it('never saves default rates after a failed load', () => {
    const { fixture, page, api } = setup();
    api.getSetup.mockReturnValueOnce(throwError(() => new Error('offline')));
    fixture.detectChanges();
    page.savePayCycle();
    expect(api.saveSetup).not.toHaveBeenCalled();
    expect(page.setupLoadFailed).toBe(true);
    page.onClientChange();
    expect(page.setup.otMultiplier).toBe(1);
  });

  it('ignores a delayed response after switching clients', () => {
    const { fixture, page, api } = setup();
    const first = new Subject<any>();
    api.getSetup.mockReturnValueOnce(first).mockReturnValueOnce(of({
      clientId: 'b', ot_multiplier: '1.50', ot_hours_per_day: '7.50', ot_days_in_month: '24',
    }));
    fixture.detectChanges();
    expect(page.loading).toBe(true);
    page.selectedClientId = 'b';
    page.onClientChange();
    first.next({ clientId: 'a', otMultiplier: 2 });
    expect(page.setup.otMultiplier).toBe(1.5);
    expect(page.overtimeDivisor).toBe(180);
  });
});
