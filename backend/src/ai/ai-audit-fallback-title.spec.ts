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
    expect(fb.confidenceScore).toBe(60);
  });

  it('shortens a long finding in the title', () => {
    const fb = fallback('x'.repeat(120));
    expect(fb.observationTitle.length).toBeLessThanOrEqual(
      'Non-Compliance: '.length + 78,
    );
    expect(fb.observationTitle.endsWith('…')).toBe(true);
  });
});
