import {
  captureNote,
  fieldworkAppendix,
  siteVisitLines,
  voiceNoteLine,
} from './audit-fieldwork-report';
import { generateAuditReportPdfBuffer } from './utils/report-pdf';
import { ENTRY_CATEGORIES } from './statutory-audit-entry.catalogue';

describe('Statutory report appendix', () => {
  it('retains existing fieldwork and includes statutory results and document revision', async () => {
    const point = ENTRY_CATEGORIES[0].items[0];
    const original = {
      label: 'Existing inspection',
      status: 'COMPLIED',
      remarks: 'Verified',
      evidence: 'site.jpg',
    };
    const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce([original])
        .mockResolvedValueOnce([
          {
            item_id: point.id,
            answer: 'Verified online',
            status: 'COMPLIED',
            remarks: 'Signed copy',
            evidence: 'inspection.jpg',
            document: 'register.pdf',
            revision: 2,
            review_status: 'APPROVED',
          },
        ]),
    };
    const rows = await fieldworkAppendix(db, 'audit');
    expect(rows[0]).toEqual(original);
    expect(rows[1].label).toContain(point.description);
    expect(rows[1].evidence).toContain(
      'register.pdf [Auditee, version 2, APPROVED]',
    );
    expect(rows[1].remarks).toContain('Signed copy');
  });
  it('keeps legacy report results when no statutory answers exist', async () => {
    const legacy = [
      {
        label: 'Legacy',
        status: 'COMPLIED',
        remarks: 'Checked',
        evidence: 'photo.jpg',
      },
    ];
    const db = {
      query: jest.fn().mockResolvedValueOnce(legacy).mockResolvedValueOnce([]),
    };
    expect(await fieldworkAppendix(db, 'audit')).toEqual(legacy);
  });
  it('prints when and where an onsite artifact was captured, and that a voice note exists', async () => {
    const [first, second] = ENTRY_CATEGORIES[0].items;
    const answer = (item: any, evidence: string | null) => ({
      item_id: item.id,
      answer: 'Seen',
      status: 'COMPLIED',
      remarks: '',
      evidence,
      document: null,
    });
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM audit_checklist_items')) return [];
      if (sql.includes('FROM audit_entry_answers'))
        return [answer(first, 'register.jpg'), answer(second, null)];
      if (sql.includes('FROM audit_entry_evidence'))
        return [
          {
            item_id: first.id,
            captured_at: '2026-12-11T04:32:00.000Z',
            latitude: 17.385044,
            longitude: '78.486671',
            accuracy_m: 12,
          },
        ];
      if (sql.includes('FROM audit_entry_voice_notes'))
        return [
          { item_id: first.id, duration_s: 35 },
          { item_id: second.id, duration_s: null },
        ];
      return [];
    });
    const rows = await fieldworkAppendix({ query }, 'audit');
    expect(rows[0].evidence).toBe(
      "register.jpg [captured onsite 11 Dec 2026, 10:02 IST at 17.38504, 78.48667 (within 12 m)]; Auditor's voice note recorded onsite (35 s)",
    );
    // No artifact: the voice note is still mentioned, with no invented length.
    expect(rows[1].evidence).toBe("Auditor's voice note recorded onsite");
  });
  it('adds nothing when the device recorded neither time nor place', () => {
    expect(captureNote(undefined)).toBe('');
    expect(captureNote({ captured_at: null, latitude: null })).toBe('');
    expect(captureNote({ captured_at: 'not a date', latitude: 17.4 })).toBe('');
    // Time without a position, and a position without an accuracy.
    expect(captureNote({ captured_at: '2026-12-11T04:32:00.000Z' })).toBe(
      ' [captured onsite 11 Dec 2026, 10:02 IST]',
    );
    expect(captureNote({ latitude: 17.385044, longitude: 78.486671 })).toBe(
      ' [captured onsite at 17.38504, 78.48667]',
    );
    expect(voiceNoteLine(undefined)).toBeNull();
  });
  it('does not look for field facts on an audit with no statutory answers', async () => {
    const query = jest.fn(async () => []);
    await fieldworkAppendix({ query }, 'audit');
    expect(query).toHaveBeenCalledTimes(2);
  });
  describe('site visits', () => {
    const visits = [
      {
        checked_in_at: '2026-12-11T04:00:00.000Z',
        latitude: 17.385,
        longitude: '78.4866',
        accuracy_m: 20,
        auditor_name: 'Vikram Auditor',
      },
      {
        checked_in_at: '2026-12-12T05:15:00.000Z',
        latitude: 17.3851,
        longitude: 78.4867,
        accuracy_m: null,
        auditor_name: null,
      },
    ];
    it('prints each check-in with its time, the auditor and the reported position', async () => {
      const query = jest.fn(async () => visits);
      expect(await siteVisitLines({ query }, 'audit')).toEqual([
        '11 Dec 2026, 09:30 IST - Vikram Auditor - at 17.38500, 78.48660 (within 20 m)',
        '12 Dec 2026, 10:45 IST - at 17.38510, 78.48670',
      ]);
      expect(query.mock.calls[0]).toEqual([
        expect.stringContaining('ORDER BY c.checked_in_at'),
        ['audit'],
      ]);
    });
    it('gives no lines for an audit with no check-in', async () => {
      expect(await siteVisitLines({ query: async () => [] }, 'a')).toEqual([]);
      expect(
        await siteVisitLines({ query: async () => undefined }, 'a'),
      ).toEqual([]);
    });
    const report = (over: object) =>
      generateAuditReportPdfBuffer({
        auditId: 'audit',
        auditCode: 'TEST-2099',
        clientName: 'TEST Client',
        branchName: null,
        contractorName: null,
        auditType: 'FACTORY',
        periodCode: '2099-12',
        version: 'INTERNAL',
        stage: 'FINAL',
        executiveSummary: 'TEST summary',
        scope: '',
        methodology: '',
        findings: '',
        recommendations: '',
        observations: [],
        ...over,
      } as any);
    // pdf-parse cannot run inside jest, so the printed text is checked by
    // scripts outside it; here the section must render in each shape.
    it('renders the section with visits and points, with visits only, and without either', async () => {
      const lines = await siteVisitLines({ query: async () => visits }, 'a');
      const point = {
        label: 'TEST point one',
        status: 'COMPLIED',
        remarks: 'Seen',
        evidence: 'register.jpg',
      };
      const plain = await report({});
      const pointsOnly = await report({ fieldwork: [point] });
      const both = await report({ siteVisits: lines, fieldwork: [point] });
      const visitsOnly = await report({ siteVisits: lines });
      const empty = await report({ siteVisits: [] });
      for (const pdf of [plain, pointsOnly, both, visitsOnly, empty])
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(both.length).toBeGreaterThan(pointsOnly.length);
      expect(visitsOnly.length).toBeGreaterThan(plain.length);
      // No visits: the report is the same size as one that was given none.
      expect(Math.abs(empty.length - plain.length)).toBeLessThan(64);
    }, 30000);
  });
});
