import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { page } from 'vitest/browser';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { CrmMinimumWagesComponent } from './crm-minimum-wages.component';
import { CrmMinimumWagesService } from '../../../core/crm-minimum-wages.service';
import { AuthService } from '../../../core/auth.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';

describe('Minimum wages read-only CRM page', () => {
  const row: any = { id: 'test-rate', stateCode: 'TS', skillCategory: 'UNSKILLED', monthlyWage: 10000, effectiveFrom: '2026-11-01' };
  afterEach(() => TestBed.resetTestingModule());
  async function setup(role: string) {
    const api = { importNotified: vi.fn(() => of({ inserted: 1, skipped: 0, errors: 0, results: [] })), clients: vi.fn(() => of([])), publications: vi.fn(() => of([])), publish: vi.fn(() => of({})), list: vi.fn(() => of({ data: [row] })), create: vi.fn(() => of(row)), update: vi.fn(() => of(row)), remove: vi.fn(() => of({})) };
    const confirm = vi.fn(async () => true);
    await TestBed.configureTestingModule({ imports: [CrmMinimumWagesComponent], providers: [
      { provide: CrmMinimumWagesService, useValue: api },
      { provide: AuthService, useValue: { getRoleCode: () => role } },
      { provide: ToastService, useValue: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } },
      { provide: ConfirmDialogService, useValue: { confirm } },
    ] }).compileComponents();
    const fixture = TestBed.createComponent(CrmMinimumWagesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, api, confirm, host: fixture.nativeElement as HTMLElement };
  }
  it('previews notified grades before saving drafts and never posts them one by one', async () => {
    const { component, api, confirm } = await setup('ADMIN');
    const rate = { ...row, skillCategory: 'NOTIFIED_CATEGORY', zone: 'Centre 1', occupation: 'Grade B',
      rateType: 'TOTAL', scheduledEmployment: 'Test schedule', source: 'Test only' };
    expect(component.canPublish(rate)).toBe(true);
    for (const change of [{ zone: 'ALL' }, { occupation: '' }, { scheduledEmployment: null }, { rateType: 'BASIC_ONLY' }])
      expect(component.canPublish({ ...rate, ...change })).toBe(false);
    confirm.mockResolvedValueOnce(false);
    await (component as any).bulkUpload([rate]);
    expect(api.importNotified).toHaveBeenCalledTimes(1);
    expect(api.importNotified).toHaveBeenCalledWith([expect.objectContaining({ occupation: 'Grade B' })], true);
    await (component as any).bulkUpload([rate]);
    expect(api.importNotified).toHaveBeenLastCalledWith([expect.objectContaining({ zone: 'Centre 1' })], false);
    await (component as any).bulkUpload([row, rate]);
    expect(api.importNotified).toHaveBeenCalledTimes(3);
    expect(api.create).not.toHaveBeenCalled();
    expect(api.publish).not.toHaveBeenCalled();
  });

  it('shows rates and export without mutation controls for CRM', async () => {
    const { host, component, api } = await setup('CRM');
    expect(host.textContent).toContain('10,000.00');
    expect(host.textContent).toContain('Only Admin');
    expect(Array.from(host.querySelectorAll('button')).some(b => b.textContent?.includes('Export Rates'))).toBe(true);
    expect(host.querySelector('input[type="file"]')).toBeNull();
    expect(host.textContent).not.toContain('Add Wage');
    expect(host.querySelector('button[aria-label="Edit"]')).toBeNull();
    expect(host.querySelector('button[aria-label="Delete"]')).toBeNull();
    expect(component.visibleColumns.some(c => c.key === 'actions')).toBe(false);
    expect(api.list).toHaveBeenCalled();
  });
  it('guards mutation methods even if called outside the hidden controls', async () => {
    const { component, api, confirm } = await setup('CRM');
    component.openAdd(); component.openEdit(row);
    component.form = { ...row };
    component.save(); await component.remove(row);
    component.onBulkFile(new Event('change'));
    await (component as any).bulkUpload([row]);
    expect(component.showForm).toBe(false);
    expect(api.create).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
    expect(api.remove).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
  it('requires explicit total, zone and occupation before publication',async()=>{
    const {component,api}=await setup('ADMIN');
    component.publish(row);expect(api.publish).not.toHaveBeenCalled();
    component.publish({...row,zone:'III',occupation:'Welder',rateType:'BASIC_ONLY'});expect(api.publish).not.toHaveBeenCalled();
    component.publish({...row,zone:'III',occupation:'Welder',rateType:'TOTAL'});expect(api.publish).toHaveBeenCalledWith('test-rate');
  });
  it('preserves classification when editing a rate',async()=>{
    const {component,api}=await setup('ADMIN');
    component.openEdit({...row,zone:'III',occupation:'Welder',rateType:'TOTAL'});component.form.monthlyWage=12000;component.save();
    expect(api.update).toHaveBeenCalledWith('test-rate',expect.objectContaining({zone:'III',occupation:'Welder',rateType:'TOTAL'}));
  });
  it.each([390,768,1440])('keeps classification controls usable at %s px',async width=>{
    await page.viewport(width,900);const {fixture,host}=await setup('ADMIN');(host.querySelector('button[aria-label="Add Wage"]') as HTMLButtonElement).click();fixture.detectChanges();await fixture.whenStable();
    for(const label of ['Wage zone','Wage occupation','Wage rate basis']) {
      const control=host.querySelector('[aria-label="'+label+'"]') as HTMLElement;
      expect(control).toBeTruthy();const rect=control.getBoundingClientRect();expect(rect.width).toBeGreaterThan(0);expect(rect.right).toBeLessThanOrEqual(width);
    }
    await page.screenshot({path:'../../../../../../docs/reviews/2026-11-30/wage-classification-'+width+'.png'});
  });
  it('retains Admin editing controls and saves through the existing API', async () => {
    const { host, component, api } = await setup('ADMIN');
    expect(host.querySelector('input[type="file"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Edit"]')).not.toBeNull();
    component.openEdit(row); component.form.monthlyWage = 12000; component.save();
    expect(api.update).toHaveBeenCalledWith('test-rate', expect.objectContaining({ monthlyWage: 12000 }));
  });
});
