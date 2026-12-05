import { vi } from 'vitest';
import { of, Subject } from 'rxjs';
import { AuditorAuditWorkspaceComponent } from './auditor-audit-workspace.component';

function setup() {
  const observations = { create: vi.fn(() => of({})), update: vi.fn(() => of({})) };
  const draftResponse = new Subject<any>();
  const copilot = { draftObservation: vi.fn(() => draftResponse), decide: vi.fn(() => of({})) };
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
  const vm = new AuditorAuditWorkspaceComponent({} as any, {} as any, {} as any, {} as any,
    {} as any, observations as any, toast as any, {} as any, { markForCheck: vi.fn() } as any,
    {} as any, copilot as any);
  vm.auditId = 'audit';
  vm.audit = { status: 'IN_PROGRESS' };
  vm.reportStatus = 'DRAFT';
  vm.checklistItems = [{ id: 'point-b', itemLabel: 'Point B', status: 'NON_COMPLIED' }];
  vi.spyOn(vm as any, 'loadObservations').mockImplementation(() => {});
  vm.editObservation({ id: 'observation-a', observation: 'Original finding A', categoryId: 'category-a', risk: 'HIGH' });
  return { vm, observations, draftResponse };
}

describe('Observation editing and point drafts', () => {
  it('creates a finding for point B without updating observation A or carrying its category', () => {
    const h = setup();
    h.vm.copilotItemId = 'point-b';
    h.vm.draftObservationWithCopilot();
    h.draftResponse.next({ id: 'draft-b', observationTitle: 'Finding for point B', observation: 'Point B evidence', risk: 'MEDIUM' });
    h.draftResponse.complete();
    expect(h.vm.editingObservationId).toBe('');
    expect(h.vm.observationForm.categoryId).toBe('');
    h.vm.submitObservation();
    expect(h.observations.update).not.toHaveBeenCalled();
    expect(h.observations.create).toHaveBeenCalledWith(expect.objectContaining({
      checklistItemId: 'point-b', observation: 'Finding for point B',
    }));
  });

  it('preserves the original edit if the point draft request fails', () => {
    const h = setup();
    h.vm.copilotItemId = 'point-b';
    h.vm.draftObservationWithCopilot();
    h.draftResponse.error(new Error('Unavailable'));
    expect(h.vm.editingObservationId).toBe('observation-a');
    expect(h.vm.observationForm.observation).toBe('Original finding A');
  });

  it.each([['', null], ['category-b', 'category-b']])('persists category selection %s explicitly', (selection, expected) => {
    const h = setup();
    h.vm.observationForm.categoryId = selection!;
    h.vm.submitObservation();
    expect(h.observations.update).toHaveBeenCalledWith('observation-a', expect.objectContaining({ categoryId: expected }));
    expect(h.observations.create).not.toHaveBeenCalled();
  });
});
