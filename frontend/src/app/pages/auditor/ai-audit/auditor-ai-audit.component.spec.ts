import { describe, expect, it, vi } from 'vitest';
import { of, Subject, throwError } from 'rxjs';
import { AuditorAiAuditComponent } from './auditor-ai-audit.component';

function setup() {
  const api = { generateAuditObservation: vi.fn((_body: unknown) => of({ id: 'observation' } as any)) };
  const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn() };
  const observations = { create: vi.fn((_body: unknown) => of({ id: 'saved' } as any)) };
  const audits = { auditorListAllAudits: vi.fn((_scope: unknown, _filters: unknown) => of([{ id: 'audit-1', auditCode: 'AUD-1', branchName: 'Pune', auditType: 'FACTORY', clientId: 'company' }])) };
  const component = new AuditorAiAuditComponent(api as any, { markForCheck: vi.fn() } as any, toast as any, {} as any, observations as any, audits as any);
  component.showGenerate = true;
  component.genForm = { clientId: 'company', auditId: 'audit', findingType: '', findingDescription: '  Test finding  ', applicableState: '' };
  return { component, api, toast, observations, audits };
}

describe('AI observation generation form', () => {
  it('prevents overlapping submissions and trims the finding', () => {
    const { component, api } = setup();
    const pending = new Subject<any>(); api.generateAuditObservation.mockReturnValue(pending);
    component.generate(); component.generate();
    expect(api.generateAuditObservation).toHaveBeenCalledExactlyOnceWith({ clientId: 'company', auditId: 'audit', findingDescription: 'Test finding' });
    expect(component.generating).toBe(true);
    pending.next({ id: 'result' }); pending.complete();
    expect(component.generating).toBe(false);
    expect(component.observations).toHaveLength(1);
    expect(component.showGenerate).toBe(false);
    component.ngOnDestroy();
  });

  it('shows a reference rejection and retains the form for correction and retry', () => {
    const { component, api, toast } = setup();
    api.generateAuditObservation.mockReturnValueOnce(throwError(() => ({ error: { message: 'Audit does not belong to the selected company' } })));
    component.generate();
    expect(toast.error).toHaveBeenCalledWith('Audit does not belong to the selected company');
    expect(component.genForm.auditId).toBe('audit');
    expect(component.showGenerate).toBe(true);
    expect(component.generating).toBe(false);
    expect(component.observations).toHaveLength(0);
    component.genForm.auditId = 'corrected'; component.generate();
    expect(api.generateAuditObservation).toHaveBeenLastCalledWith(expect.objectContaining({ auditId: 'corrected' }));
    component.ngOnDestroy();
  });

  it.each([{}, { message: ['Unexpected', 'payload'] }])('shows a usable fallback for an unavailable message: %j', error => {
    const { component, api, toast } = setup();
    api.generateAuditObservation.mockReturnValue(throwError(() => ({ error })));
    component.generate();
    expect(toast.error).toHaveBeenCalledWith('Failed to generate observation.');
    component.ngOnDestroy();
  });

  it('says plainly when the result is a template, not an AI analysis', () => {
    const { component, api, toast } = setup();
    api.generateAuditObservation.mockReturnValue(of({ id: 't', aiModel: null, riskRating: 'MEDIUM' } as any));
    component.generate();
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('No AI analysis was available'));
    expect(toast.success).not.toHaveBeenCalled();
    expect(component.isTemplate(component.observations[0])).toBe(true);
    expect(component.sourceLabel(component.observations[0])).toBe('Template, no AI analysis');
    expect(component.sourceLabel({ aiModel: 'library:9' } as any)).toBe('Approved remark library');
    expect(component.isTemplate({ aiModel: 'gpt-4o' } as any)).toBe(false);
    // Older saved templates carry invented legal text: recognised so it is not shown or copied.
    expect(component.isPlaceholderTemplate({ aiModel: null, sectionReference: 'Applicable section under relevant labour law' } as any)).toBe(true);
    expect(component.isPlaceholderTemplate({ aiModel: null, sectionReference: 'Section 92, Factories Act, 1948' } as any)).toBe(false);
    expect(component.isPlaceholderTemplate({ aiModel: 'gpt-4o', sectionReference: 'Applicable section under relevant labour law' } as any)).toBe(false);
    component.ngOnDestroy();
  });

  it('offers the auditor their audits for the chosen client instead of a typed id', () => {
    const { component, audits } = setup();
    component.genForm.clientId = 'company'; component.onClientChange();
    // Every page, not the first one: the list replaces a typed audit id.
    expect(audits.auditorListAllAudits).toHaveBeenCalledWith('ACTUAL', { clientId: 'company' });
    expect(component.genForm.auditId).toBe('');
    expect(component.clientAudits).toHaveLength(1);
    expect(component.auditLabel(component.clientAudits[0])).toBe('AUD-1 · Pune · Factory');
    component.ngOnDestroy();
  });

  it('adds a linked draft to its audit once, without a risk for a template', () => {
    const { component, observations } = setup();
    const draft: any = { id: 'd1', auditId: 'audit-1', aiModel: null, riskRating: 'MEDIUM', observationTitle: 'Non-Compliance: Fire NOC expired', findingDescription: 'Fire NOC expired', observationText: 'During the audit…', sectionReference: '', correctiveAction: '' };
    component.addToAudit(draft); component.addToAudit(draft);
    expect(observations.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ auditId: 'audit-1', observation: 'Fire NOC expired', elaboration: 'During the audit…', risk: undefined, clause: undefined }));
    expect(component.addedAudit(draft)).toBe('audit-1');
    component.addToAudit({ id: 'd2', auditId: null } as any);
    expect(observations.create).toHaveBeenCalledTimes(1);
    // An older template with a real coded section keeps the section, never its boilerplate steps.
    const coded: any = { ...draft, id: 'd4', sectionReference: 'Section 14B, EPF Act', consequence: 'Damages', correctiveAction: '1. Immediately address the identified non-compliance.', stateSpecificRules: 'Refer to Telangana Shops & Establishments Act' };
    component.addToAudit(coded);
    expect(observations.create).toHaveBeenLastCalledWith(expect.objectContaining({ clause: 'Section 14B, EPF Act', consequences: 'Damages', recommendation: undefined, complianceRequirements: undefined }));
    const ai: any = { ...draft, id: 'd3', aiModel: 'gpt-4o', riskRating: 'HIGH', correctiveAction: 'Renew the NOC' };
    component.addToAudit(ai);
    expect(observations.create).toHaveBeenLastCalledWith(expect.objectContaining({ risk: 'HIGH', recommendation: 'Renew the NOC' }));
    component.ngOnDestroy();
  });

  it('does not submit whitespace-only findings', () => {
    const { component, api } = setup(); component.genForm.findingDescription = ' \n ';
    component.generate(); expect(api.generateAuditObservation).not.toHaveBeenCalled();
    component.ngOnDestroy();
  });
});
