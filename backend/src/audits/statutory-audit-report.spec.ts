import {
  captureNote,
  fieldworkAppendix,
  voiceNoteLine,
} from './audit-fieldwork-report';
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
});
