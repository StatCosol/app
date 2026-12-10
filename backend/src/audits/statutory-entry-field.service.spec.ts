import { BadRequestException, ConflictException } from '@nestjs/common';
import { StatutoryAuditEntryService } from './statutory-audit-entry.service';
import {
  CATALOGUE_VERSION,
  ENTRY_CATEGORIES,
} from './statutory-audit-entry.catalogue';

describe('Statutory audit entry: field evidence', () => {
  const auditor: any = { userId: 'auditor', roleCode: 'AUDITOR' };
  const category = ENTRY_CATEGORIES[0];
  const point = category.items[0];
  const photo: any = {
    originalname: 'register page.jpg',
    mimetype: 'image/jpeg',
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  };
  const webm: any = {
    originalname: 'voice-note.webm',
    mimetype: 'audio/webm',
    buffer: Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      Buffer.alloc(64),
    ]),
  };
  let session: any, calls: Array<{ sql: string; params: any[] }>, recent: any[];
  let failFieldReads: boolean;
  let service: StatutoryAuditEntryService;

  beforeEach(() => {
    session = {
      categories: [category.name],
      catalogue_version: CATALOGUE_VERSION,
      audit_mode: 'PHYSICAL',
    };
    calls = [];
    recent = [];
    failFieldReads = false;
    const audit = {
      id: 'audit',
      auditType: 'FACTORY',
      assignedAuditorId: 'auditor',
      clientId: 'client',
      branchId: 'branch',
      status: 'IN_PROGRESS',
    };
    const em: any = {
      findOne: jest.fn(async () => audit),
      findOneByOrFail: jest.fn(async () => audit),
      query: jest.fn(async (sql: string, params: any[] = []) => {
        calls.push({ sql, params });
        if (sql.startsWith('SELECT * FROM audit_entry_sessions'))
          return [session];
        if (sql.startsWith('SELECT artifact_brief,uploaded_at'))
          return [
            {
              artifact_brief: '',
              uploaded_at: 'server-time',
              captured_at: params ? 'stored' : null,
              latitude: 17.3,
              longitude: 78.4,
              accuracy_m: 9,
            },
          ];
        if (sql.includes('FROM audit_entry_site_checkins')) {
          if (sql.includes('u.name') && failFieldReads)
            throw new Error('relation does not exist');
          return recent;
        }
        if (sql.includes('FROM audit_entry_voice_notes')) {
          if (failFieldReads) throw new Error('relation does not exist');
          return sql.startsWith('SELECT mime_type,content')
            ? []
            : [{ item_id: point.id, mime_type: 'audio/webm', duration_s: 12 }];
        }
        if (sql.includes('INSERT INTO audit_entry_site_checkins'))
          return [{ id: 'new-checkin', latitude: params[2] }];
        if (sql.includes('INSERT INTO audit_entry_voice_notes'))
          return [
            { item_id: params[1], mime_type: params[2], duration_s: params[4] },
          ];
        return [];
      }),
    };
    service = new StatutoryAuditEntryService(
      { manager: em, query: em.query, transaction: (fn: any) => fn(em) } as any,
      {
        getScope: jest.fn(async () => ({
          level: 'client',
          clientId: 'client',
        })),
      } as any,
    );
  });

  const insert = (table: string) =>
    calls.find((c) => c.sql.includes(`INSERT INTO ${table}`));

  it('stores when and where an onsite artifact was captured', async () => {
    const capturedAt = new Date(Date.now() - 60000).toISOString();
    const result = await service.upload(auditor, 'audit', point.id, photo, '', {
      capturedAt,
      latitude: '17.385',
      longitude: '78.4867',
      accuracyM: '8.4',
    });
    const row = insert('audit_entry_evidence')!;
    expect(row.params.slice(7)).toEqual([
      new Date(capturedAt),
      17.385,
      78.4867,
      8,
    ]);
    // A replacement overwrites the old stamp, including with "none".
    expect(row.sql).toContain('captured_at=EXCLUDED.captured_at');
    expect(row.sql).toContain('latitude=EXCLUDED.latitude');
    expect(result).toEqual(
      expect.objectContaining({ latitude: 17.3, uploaded_at: 'server-time' }),
    );
  });

  it('saves the artifact without a stamp when none, or a wrong one, is sent', async () => {
    await service.upload(auditor, 'audit', point.id, photo);
    expect(insert('audit_entry_evidence')!.params.slice(7)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    calls.length = 0;
    await service.upload(auditor, 'audit', point.id, photo, '', {
      capturedAt: 'not a date',
      latitude: '200',
      longitude: '78',
    });
    expect(insert('audit_entry_evidence')!.params.slice(7)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('does not record the position of an auditor working online', async () => {
    session.audit_mode = 'ONLINE';
    await service.upload(auditor, 'audit', point.id, photo, '', {
      capturedAt: new Date().toISOString(),
      latitude: '17.385',
      longitude: '78.4867',
    });
    expect(insert('audit_entry_evidence')!.params.slice(7)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('records a site check-in, and treats a second tap as the same visit', async () => {
    const dto = { latitude: 17.385, longitude: 78.4867, accuracyM: 14.6 };
    expect(await service.checkIn(auditor, 'audit', dto)).toEqual(
      expect.objectContaining({ id: 'new-checkin' }),
    );
    expect(insert('audit_entry_site_checkins')!.params).toEqual([
      'audit',
      'auditor',
      17.385,
      78.4867,
      15,
    ]);
    calls.length = 0;
    recent = [{ id: 'earlier' }];
    expect(await service.checkIn(auditor, 'audit', dto)).toEqual({
      id: 'earlier',
    });
    expect(insert('audit_entry_site_checkins')).toBeUndefined();
  });

  it('refuses check-ins and voice notes on an online audit, and anything after submission', async () => {
    session.audit_mode = 'ONLINE';
    await expect(
      service.checkIn(auditor, 'audit', { latitude: 1, longitude: 1 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.saveVoiceNote(auditor, 'audit', point.id, webm, '10'),
    ).rejects.toBeInstanceOf(BadRequestException);
    session.audit_mode = 'PHYSICAL';
    session.submitted_at = new Date();
    await expect(
      service.checkIn(auditor, 'audit', { latitude: 1, longitude: 1 }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.saveVoiceNote(auditor, 'audit', point.id, webm, '10'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.deleteVoiceNote(auditor, 'audit', point.id),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(insert('audit_entry_site_checkins')).toBeUndefined();
    expect(insert('audit_entry_voice_notes')).toBeUndefined();
  });

  it('stores a voice note under the format its bytes show, not the one claimed', async () => {
    const result = await service.saveVoiceNote(
      auditor,
      'audit',
      point.id,
      { ...webm, mimetype: 'audio/mp4' },
      '999',
    );
    const row = insert('audit_entry_voice_notes')!;
    expect(row.params[2]).toBe('audio/webm');
    expect(row.params[4]).toBe(180);
    expect(result.mime_type).toBe('audio/webm');
  });

  it('refuses a voice note that is not audio, is too large, or is outside the scope', async () => {
    await expect(
      service.saveVoiceNote(auditor, 'audit', point.id, {
        ...webm,
        buffer: Buffer.from('<script>alert(1)</script> padding'),
      }),
    ).rejects.toThrow('could not be read as audio');
    await expect(
      service.saveVoiceNote(auditor, 'audit', point.id, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.saveVoiceNote(auditor, 'audit', point.id, {
        ...webm,
        buffer: Buffer.concat([webm.buffer, Buffer.alloc(2 * 1024 * 1024)]),
      }),
    ).rejects.toThrow('over 2 MB');
    await expect(
      service.saveVoiceNote(auditor, 'audit', 'not-a-point', webm),
    ).rejects.toThrow('outside this audit scope');
    expect(insert('audit_entry_voice_notes')).toBeUndefined();
  });

  it('lists check-ins and voice notes with the checklist, and still opens without them', async () => {
    recent = [{ id: 'visit', user_name: 'Auditor' }];
    const data: any = await service.read(auditor, 'audit');
    expect(data.siteCheckins).toEqual([{ id: 'visit', user_name: 'Auditor' }]);
    expect(data.voiceNotes).toEqual([
      { item_id: point.id, mime_type: 'audio/webm', duration_s: 12 },
    ]);
    failFieldReads = true;
    const without: any = await service.read(auditor, 'audit');
    expect(without.siteCheckins).toEqual([]);
    expect(without.voiceNotes).toEqual([]);
    expect(without.items.length).toBeGreaterThan(0);
  });

  it('refuses another auditor the recording', async () => {
    await expect(
      service.voiceNote({ ...auditor, userId: 'other' }, 'audit', point.id),
    ).rejects.toThrow();
    await expect(service.voiceNote(auditor, 'audit', point.id)).rejects.toThrow(
      'Voice note not found',
    );
  });
});
