import { AiAuditService, titleCaseState } from './ai-audit.service';

describe('titleCaseState', () => {
  it('capitalises each word, including states containing "s"', () => {
    expect(titleCaseState('telangana')).toBe('Telangana');
    expect(titleCaseState('maharashtra')).toBe('Maharashtra');
    expect(titleCaseState('assam')).toBe('Assam');
    expect(titleCaseState('west bengal')).toBe('West Bengal');
    expect(titleCaseState(' andhra pradesh ')).toBe('Andhra Pradesh');
  });

  it('keeps codes and mixed case as typed', () => {
    expect(titleCaseState('TS')).toBe('TS');
    expect(titleCaseState('Tamil Nadu')).toBe('Tamil Nadu');
  });
});

describe('AI audit fallback observation', () => {
  const svc = new AiAuditService({} as any, {} as any, {} as any);
  const fallback = (finding: string, type?: string, state = 'Telangana') =>
    (svc as any).generateFallbackObservation(finding, type, state);

  it('names the finding instead of repeating the type code', () => {
    const fb = fallback(
      'contract employees are not covered under PF',
      'NON_COMPLIANCE',
    );
    expect(fb.observationTitle).toBe(
      'Non-Compliance: contract employees are not covered under PF',
    );
    expect(fb.confidenceScore).toBeNull();
  });

  it('states nothing legal when no rule covers the finding type', () => {
    const fb = fallback('Fire NOC expired in March 2026', 'NON_COMPLIANCE');
    expect(fb.observationText).toBe(
      'During the audit, the following was identified:\n\nFire NOC expired in March 2026',
    );
    expect(fb.sectionReference).toBe('');
    expect(fb.consequence).toBe('');
    expect(fb.fineEstimationMin).toBeNull();
    expect(fb.fineEstimationMax).toBeNull();
    expect(fb.correctiveAction).toBe('');
    expect(fb.stateSpecificRules).toBe('');
    expect(fb.timelineDays).toBeNull();
    expect(fb.confidenceScore).toBeNull();
    expect(fb.aiModel).toBeUndefined();
  });

  it('keeps the coded section and penalty for a finding type it has a rule for', () => {
    const fb = fallback('PF remitted short for October', 'PF_SHORT_REMITTANCE');
    expect(fb.sectionReference).toContain('Section 14B');
    expect(fb.fineEstimationMax).toBe(500000);
    expect(fb.observationText).toContain('Section 14B');
    expect(fb.riskRating).toBe('MEDIUM');
    expect(fb.correctiveAction).toBe('');
    expect(fb.confidenceScore).toBeNull();
  });

  it('shortens a long finding in the title', () => {
    const fb = fallback('x'.repeat(120));
    expect(fb.observationTitle.length).toBeLessThanOrEqual(
      'Non-Compliance: '.length + 78,
    );
    expect(fb.observationTitle.endsWith('…')).toBe(true);
  });
});
