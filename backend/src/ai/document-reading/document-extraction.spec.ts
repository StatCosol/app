import {
  ExtractedDocumentFields,
  compareExtraction,
  namesMatch,
  normaliseDate,
  parseExtraction,
  resultFor,
} from './document-extraction';

const NOW = new Date('2026-12-01T06:00:00Z');

function reply(over: Record<string, unknown> = {}, fields = {}) {
  return JSON.stringify({
    fields: {
      documentType: { value: 'Form VI Licence (CLRA)', confidence: 0.95 },
      entityName: {
        value: 'M/s. ABC Manpower Services Pvt Ltd',
        confidence: 0.9,
      },
      registrationNumber: { value: 'CLRA/HYD/2025/123', confidence: 0.9 },
      issueDate: { value: '01/04/2025', confidence: 0.9 },
      validFrom: { value: '2025-04-01', confidence: 0.9 },
      validTo: { value: '2027-03-31', confidence: 0.95 },
      periodMonth: { value: null, confidence: 0 },
      issuingAuthority: { value: 'Licensing Officer', confidence: 0.8 },
      signaturePresent: { value: true, confidence: 0.9 },
      sealPresent: { value: true, confidence: 0.9 },
      ...fields,
    },
    expectedTypeMatch: 'YES',
    expectedTypeMatchConfidence: 0.9,
    legibility: 'CLEAR',
    summary: 'Form VI licence for ABC Manpower, valid to 2027-03-31',
    ...over,
  });
}

function parsed(over = {}, fields = {}): ExtractedDocumentFields {
  const x = parseExtraction(reply(over, fields));
  if (!x) throw new Error('parse failed');
  return x;
}

const expected = {
  expectedType: 'CLRA Licence (Form VI)',
  contractorName: 'ABC Manpower',
  clientName: 'Vedha Industries',
  branchName: 'Hyderabad Plant',
};

describe('parseExtraction', () => {
  it('normalises dates (incl. DD/MM/YYYY), clamps confidence and keeps the summary', () => {
    const x = parsed({}, { validTo: { value: '2027-03-31', confidence: 7 } });
    expect(x.issueDate.value).toBe('2025-04-01');
    expect(x.validTo.confidence).toBe(1);
    expect(x.legibility).toBe('CLEAR');
    expect(x.summary).toContain('Form VI');
  });

  it('drops impossible dates and unknown enums instead of guessing', () => {
    const x = parsed(
      { legibility: 'GREAT', expectedTypeMatch: 'maybe' },
      { validTo: { value: '2027-02-30', confidence: 0.9 } },
    );
    expect(x.validTo.value).toBeNull();
    expect(x.validTo.confidence).toBe(0);
    expect(x.legibility).toBe('PARTIAL');
    expect(x.expectedTypeMatch).toBe('UNSURE');
  });

  it('rejects non-JSON and JSON without fields', () => {
    expect(parseExtraction('not json')).toBeNull();
    expect(parseExtraction('{"summary":"x"}')).toBeNull();
    expect(parseExtraction('')).toBeNull();
  });

  it('accepts JSON wrapped in a code fence', () => {
    expect(parseExtraction('```json\n' + reply() + '\n```')).not.toBeNull();
  });

  it('only accepts real booleans for signature/seal', () => {
    const x = parsed({}, { sealPresent: { value: 'yes', confidence: 0.9 } });
    expect(x.sealPresent.value).toBeNull();
  });
});

describe('compareExtraction', () => {
  it('passes a matching, valid licence', () => {
    const issues = compareExtraction(parsed(), expected, NOW);
    expect(issues).toEqual([]);
    expect(resultFor(issues)).toBe('PASS');
  });

  it('flags a different document type (HIGH)', () => {
    const issues = compareExtraction(
      parsed(
        { expectedTypeMatch: 'NO', expectedTypeMatchConfidence: 0.9 },
        { documentType: { value: 'PF Challan', confidence: 0.9 } },
      ),
      expected,
      NOW,
    );
    expect(issues.map((i) => i.code)).toContain('AI_TYPE_MISMATCH');
    expect(resultFor(issues)).toBe('FAIL');
  });

  it('ignores a low-confidence type mismatch', () => {
    const issues = compareExtraction(
      parsed({ expectedTypeMatch: 'NO', expectedTypeMatchConfidence: 0.3 }),
      expected,
      NOW,
    );
    expect(issues).toEqual([]);
  });

  it('flags a name that matches none of contractor/client/branch', () => {
    const issues = compareExtraction(
      parsed({}, { entityName: { value: 'XYZ Securities', confidence: 0.9 } }),
      expected,
      NOW,
    );
    expect(issues.map((i) => i.code)).toEqual(['AI_NAME_MISMATCH']);
  });

  it('flags expired and expiring-soon documents', () => {
    const expired = compareExtraction(
      parsed({}, { validTo: { value: '2026-11-30', confidence: 0.9 } }),
      expected,
      NOW,
    );
    expect(expired.map((i) => i.code)).toContain('AI_DOC_EXPIRED');
    const soon = compareExtraction(
      parsed({}, { validTo: { value: '2026-12-20', confidence: 0.9 } }),
      expected,
      NOW,
    );
    expect(soon.map((i) => i.code)).toContain('AI_EXPIRING_SOON');
  });

  it('flags dates that disagree with what was recorded/typed', () => {
    const issues = compareExtraction(
      parsed({}, { periodMonth: { value: '2026-10', confidence: 0.9 } }),
      { ...expected, expiryDate: '2027-06-30', periodMonth: '2026-11' },
      NOW,
    );
    expect(issues.map((i) => i.code).sort()).toEqual([
      'AI_EXPIRY_DISAGREES',
      'AI_PERIOD_DISAGREES',
    ]);
  });

  it('stops at "unreadable" and trusts nothing else', () => {
    const issues = compareExtraction(
      parsed(
        { legibility: 'UNREADABLE' },
        { validTo: { value: '2020-01-01', confidence: 0.9 } },
      ),
      expected,
      NOW,
    );
    expect(issues.map((i) => i.code)).toEqual(['AI_UNREADABLE']);
  });

  it('notes a missing signature and seal as LOW', () => {
    const issues = compareExtraction(
      parsed(
        {},
        {
          signaturePresent: { value: false, confidence: 0.9 },
          sealPresent: { value: false, confidence: 0.9 },
        },
      ),
      expected,
      NOW,
    );
    expect(issues).toEqual([
      expect.objectContaining({ code: 'AI_NO_SIGNATURE', severity: 'LOW' }),
    ]);
    expect(resultFor(issues)).toBe('PASS');
  });
});

describe('helpers', () => {
  it('namesMatch ignores legal suffixes and punctuation', () => {
    expect(
      namesMatch('ABC Manpower', 'M/s. ABC Manpower Services Pvt. Ltd.'),
    ).toBe(true);
    expect(namesMatch('ABC Manpower', 'XYZ Securities')).toBe(false);
  });
  it('normaliseDate', () => {
    expect(normaliseDate('31.03.2027')).toBe('2027-03-31');
    expect(normaliseDate('2027-13-01')).toBeNull();
    expect(normaliseDate(20270331)).toBeNull();
  });
});
