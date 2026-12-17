import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  CATALOGUE_VERSION,
  ENTRY_CATEGORIES,
} from './statutory-audit-entry.catalogue';
import { StatutoryEntryPointQueriesService } from './statutory-entry-point-queries.service';

describe('CRM queries on statutory checklist points', () => {
  let ncTasks: { createTaskForNc: jest.Mock; closeTasksForNc: jest.Mock };
  const category = ENTRY_CATEGORIES[0];
  const item = category.items[0];
  const crm: any = { userId: 'crm-1', roleCode: 'CRM' };
  const auditor: any = { userId: 'auditor-1', roleCode: 'AUDITOR' };
  let audit: any,
    session: any,
    answer: any,
    report: any,
    query: any,
    ncs: any[];
  let sql: string[];
  let assigned: boolean;
  let notices: any[];
  let svc: StatutoryEntryPointQueriesService;
  let field: { evidence: any[]; voice: any[]; checkins: any[] };

  beforeEach(() => {
    audit = {
      id: 'audit-1',
      status: 'SUBMITTED',
      audit_code: 'TEST-1',
      client_id: 'client-1',
      branch_id: null,
      assigned_auditor_id: 'auditor-1',
      contractor_user_id: 'vendor-1',
    };
    session = {
      audit_id: 'audit-1',
      catalogue_version: CATALOGUE_VERSION,
      categories: [category.name],
      audit_mode: 'PHYSICAL',
      submitted_at: new Date(),
    };
    answer = {
      item_id: item.id,
      answer: item.answerOptions?.[0] || 'Yes',
      status: 'NON_COMPLIED',
      remarks: 'Not displayed',
      version: 1,
    };
    report = { status: 'SUBMITTED', held_at: null };
    query = null;
    field = { evidence: [], voice: [], checkins: [] };
    ncs = [];
    sql = [];
    assigned = true;
    notices = [];
    const em = {
      query: jest.fn(async (text: string, params: any[] = []) => {
        const full = text.replace(/\s+/g, ' ').trim();
        // TypeORM answers a bare UPDATE ... RETURNING with [rows, count]; only
        // a statement read through SELECT gives plain rows.
        if (/^UPDATE .* RETURNING /.test(full))
          throw new Error(`Read changed rows through a SELECT: ${full}`);
        const q = full.replace(/^WITH changed AS \(/, '');
        sql.push(q);
        if (q.includes('FROM audits WHERE id=$1')) return [audit];
        if (q.startsWith('SELECT * FROM audit_entry_sessions'))
          return [session];
        if (q.includes('FROM audit_reports')) return report ? [report] : [];
        if (q.includes('FROM audit_entry_evidence')) return field.evidence;
        if (q.includes('content FROM audit_entry_voice_notes'))
          return field.voice.filter((v: any) => v.item_id === params[1]);
        if (q.includes('FROM audit_entry_voice_notes')) return field.voice;
        if (q.includes('FROM audit_entry_site_checkins')) return field.checkins;
        if (q.startsWith('INSERT INTO audit_entry_point_queries')) {
          if (query && query.status !== 'RESOLVED') return [];
          query = {
            id: 'query-1',
            audit_id: 'audit-1',
            item_id: params[1],
            question: params[2],
            snapshot: JSON.parse(params[3]),
            raised_by: params[4],
            status: 'OPEN',
          };
          return [{ id: 'query-1' }];
        }
        if (q.startsWith('SELECT * FROM audit_entry_point_queries'))
          return query ? [query] : [];
        if (q.startsWith('UPDATE audit_entry_answers')) {
          if (
            answer.answer === params[2] &&
            answer.status === params[3] &&
            answer.remarks === params[4]
          )
            return [];
          Object.assign(answer, {
            answer: params[2],
            status: params[3],
            remarks: params[4],
            updated_at: 2,
          });
          return [{ item_id: answer.item_id }];
        }
        if (q.startsWith("UPDATE audit_non_compliances nc SET status='NC_R")) {
          const done = ncs.filter(
            (n) => n.status !== 'NC_RAISED' && n.closed_at < answer.updated_at,
          );
          done.forEach((n) =>
            Object.assign(n, { status: 'NC_RAISED', remark: params[2] }),
          );
          return done.map(() => ({ id: 'nc-1' }));
        }
        if (q.includes('FROM audit_entry_answers')) return [answer];
        if (
          q.startsWith("UPDATE audit_entry_point_queries SET status='ANSWERED'")
        ) {
          Object.assign(query, { status: 'ANSWERED', reply: params[1] });
          return [];
        }
        if (
          q.startsWith("UPDATE audit_entry_point_queries SET status='RESOLVED'")
        ) {
          query.status = 'RESOLVED';
          return [];
        }
        if (q.startsWith('INSERT INTO audit_non_compliances')) {
          ncs.push({ item: params[1], status: 'NC_RAISED' });
          return [{ id: 'nc-1' }];
        }
        if (q.startsWith('UPDATE audit_non_compliances SET remark=$3')) {
          const open = ncs.filter((n) => n.status === 'NC_RAISED');
          open.forEach((n) => (n.remark = params[2]));
          return open.map(() => ({ id: 'nc-1' }));
        }
        if (q.startsWith('UPDATE audit_non_compliances')) {
          const open = ncs.filter((n) => n.status === 'NC_RAISED');
          open.forEach((n) => (n.status = 'CLOSED'));
          return open.map(() => ({ id: 'nc-1' }));
        }
        if (q.includes('AS ncs'))
          return [
            {
              ncs: ncs.filter((n) => n.status === 'NC_RAISED').length,
              workspace: false,
            },
          ];
        if (q.startsWith('UPDATE audits SET status')) {
          audit.status = params[1];
          return [];
        }
        return [];
      }),
    };
    const ds: any = { manager: em, transaction: (fn: any) => fn(em) };
    ncTasks = { createTaskForNc: jest.fn(), closeTasksForNc: jest.fn() };
    svc = new StatutoryEntryPointQueriesService(
      ds,
      { isClientAssignedToCrm: async () => assigned } as any,
      {
        notifyUser: async (to: string, dto: any) => {
          notices.push({ to, subject: dto.subject });
        },
      } as any,
      ncTasks as any,
    );
  });

  it('lets the assigned CRM query a point once, keeps the answer as it stood and tells the auditor', async () => {
    await svc.raise(crm, 'audit-1', item.id, 'Please recheck this point');
    expect(query.snapshot).toMatchObject({ status: 'NON_COMPLIED' });
    expect(notices).toEqual([
      { to: 'auditor-1', subject: expect.stringContaining('TEST-1') },
    ]);
    await expect(
      svc.raise(crm, 'audit-1', item.id, 'A second query'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses other roles, unassigned CRMs, short queries, foreign points and approved reports', async () => {
    await expect(
      svc.raise(auditor, 'audit-1', item.id, 'Please recheck'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    assigned = false;
    await expect(
      svc.raise(crm, 'audit-1', item.id, 'Please recheck'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    assigned = true;
    await expect(
      svc.raise(crm, 'audit-1', item.id, 'no'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.raise(crm, 'audit-1', 'not-in-scope', 'Please recheck'),
    ).rejects.toThrow('outside this audit scope');
    report.status = 'APPROVED';
    await expect(
      svc.raise(crm, 'audit-1', item.id, 'Please recheck'),
    ).rejects.toThrow('already approved');
    report.status = 'SUBMITTED';
    audit.status = 'IN_PROGRESS';
    await expect(
      svc.raise(crm, 'audit-1', item.id, 'Please recheck'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a reply alone changes nothing; a correction changes that point but no non-compliance yet', async () => {
    await svc.raise(crm, 'audit-1', item.id, 'Please recheck this point');
    await expect(
      svc.reply(
        { ...auditor, userId: 'someone-else' },
        'audit-1',
        'query-1',
        'It is right',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.reply(auditor, 'audit-1', 'query-1', 'Corrected now', {
        status: 'NOT_APPLICABLE',
        answer: answer.answer,
        remarks: '',
      }),
    ).rejects.toThrow('Explain');
    const result = await svc.reply(
      auditor,
      'audit-1',
      'query-1',
      'Corrected now',
      {
        status: 'COMPLIED',
        answer: answer.answer,
        remarks: 'Board now displayed',
      },
    );
    expect(result).toMatchObject({ status: 'ANSWERED', changed: true });
    expect(answer.status).toBe('COMPLIED');
    expect(sql.some((q) => q.includes('audit_non_compliances'))).toBe(false);
    const scored = sql.findIndex((q) =>
      q.startsWith('UPDATE audits SET score'),
    );
    expect(scored).toBeGreaterThan(-1);
    expect(
      sql.findIndex((q) =>
        q.includes("set_config('statco.audit_query_correction', id::text"),
      ),
    ).toBe(scored - 1);
    expect(notices[1]).toMatchObject({ to: 'crm-1' });
    await expect(
      svc.reply(auditor, 'audit-1', 'query-1', 'Again please'),
    ).rejects.toThrow('already been answered');
  });

  it('withdraws the non-compliance sent to the client only when the CRM accepts the correction', async () => {
    ncs = [{ item: item.id, status: 'NC_RAISED' }];
    audit.status = 'CORRECTION_PENDING';
    await svc.raise(crm, 'audit-1', item.id, 'Please recheck this point');
    await svc.reply(auditor, 'audit-1', 'query-1', 'Corrected now', {
      status: 'COMPLIED',
      answer: answer.answer,
      remarks: '',
    });
    expect(ncs[0].status).toBe('NC_RAISED');
    const result = await svc.resolve(crm, 'audit-1', 'query-1', 'Accepted');
    expect(result).toMatchObject({ changed: true, nonCompliance: 'WITHDRAWN' });
    expect(ncs[0].status).toBe('CLOSED');
    expect(audit.status).toBe('SUBMITTED');
    await expect(svc.resolve(crm, 'audit-1', 'query-1')).rejects.toThrow(
      'already resolved',
    );
  });

  it.each(['ACCEPTED', 'CLOSED'])(
    'opens an %s finding again when the auditor corrected the point and it is still Non-complied',
    async (status) => {
      ncs = [{ item: item.id, status, remark: 'settled', closed_at: 1 }];
      await svc.raise(crm, 'audit-1', item.id, 'The file is for another month');
      await svc.reply(auditor, 'audit-1', 'query-1', 'Accepted by mistake', {
        status: 'NON_COMPLIED',
        answer: answer.answer,
        remarks: 'File was for another month',
      });
      expect(ncs[0].status).toBe(status);
      expect(await svc.resolve(crm, 'audit-1', 'query-1')).toMatchObject({
        changed: true,
        nonCompliance: 'RAISED',
      });
      expect(ncs[0]).toMatchObject({
        status: 'NC_RAISED',
        remark: expect.stringContaining('File was for another month'),
      });
      expect(audit.status).toBe('CORRECTION_PENDING');
      expect(ncTasks.createTaskForNc).toHaveBeenCalledTimes(1);
      expect(sql.some((q) => q.includes('NC_RAISED_AGAIN'))).toBe(true);
    },
  );

  it('keeps an accepted correction when the query was only answered, or the point saved unchanged', async () => {
    for (const change of [
      null,
      {
        status: 'NON_COMPLIED',
        answer: answer.answer,
        remarks: answer.remarks,
      },
    ]) {
      ncs = [{ item: item.id, status: 'ACCEPTED', closed_at: 1 }];
      await svc.raise(crm, 'audit-1', item.id, 'Was this really corrected?');
      await svc.reply(auditor, 'audit-1', 'query-1', 'Yes, checked', change);
      expect(await svc.resolve(crm, 'audit-1', 'query-1')).toMatchObject({
        changed: false,
        nonCompliance: null,
      });
      expect(ncs[0].status).toBe('ACCEPTED');
      expect(audit.status).toBe('SUBMITTED');
    }
  });

  it('rewrites the open non-compliance when a Non-complied point is reworded, and leaves one settled afterwards alone', async () => {
    ncs = [{ item: item.id, status: 'NC_RAISED', remark: 'old wording' }];
    audit.status = 'CORRECTION_PENDING';
    await svc.raise(crm, 'audit-1', item.id, 'Please state what is missing');
    await svc.reply(auditor, 'audit-1', 'query-1', 'Reworded the finding', {
      status: 'NON_COMPLIED',
      answer: answer.answer,
      remarks: 'Board missing at gate 2',
    });
    expect(ncs[0].remark).toBe('old wording');
    expect(await svc.resolve(crm, 'audit-1', 'query-1')).toMatchObject({
      changed: true,
      nonCompliance: 'UPDATED',
    });
    expect(ncs[0].remark).toContain('Board missing at gate 2');
    expect(ncs[0].status).toBe('NC_RAISED');
    expect(audit.status).toBe('CORRECTION_PENDING');

    // Accepted after the auditor saved the new wording, so it is dealt with.
    ncs = [
      { item: item.id, status: 'CLOSED', remark: 'settled', closed_at: 3 },
    ];
    await svc.raise(crm, 'audit-1', item.id, 'One more wording question');
    await svc.reply(auditor, 'audit-1', 'query-1', 'Reworded again', {
      status: 'NON_COMPLIED',
      answer: answer.answer,
      remarks: 'Board missing at gates 2 and 3',
    });
    expect(await svc.resolve(crm, 'audit-1', 'query-1')).toMatchObject({
      changed: true,
      nonCompliance: null,
    });
    expect(ncs[0].remark).toBe('settled');
  });

  it('raises a non-compliance when the accepted correction is Non-complied, and none when nothing changed', async () => {
    answer.status = 'COMPLIED';
    await svc.raise(crm, 'audit-1', item.id, 'Please recheck this point');
    await svc.reply(auditor, 'audit-1', 'query-1', 'You are right', {
      status: 'NON_COMPLIED',
      answer: answer.answer,
      remarks: 'Missing',
    });
    expect(await svc.resolve(crm, 'audit-1', 'query-1')).toMatchObject({
      nonCompliance: 'RAISED',
    });
    expect(ncTasks.createTaskForNc).toHaveBeenCalledWith(
      'nc-1',
      expect.anything(),
    );
    expect(audit.status).toBe('CORRECTION_PENDING');

    await svc.raise(crm, 'audit-1', item.id, 'One more question');
    await svc.reply(auditor, 'audit-1', 'query-1', 'It stands as recorded');
    sql = [];
    expect(await svc.resolve(crm, 'audit-1', 'query-1')).toMatchObject({
      changed: false,
      nonCompliance: null,
    });
    expect(sql.some((q) => q.includes('audit_non_compliances'))).toBe(false);
  });

  describe('field evidence in the CRM view', () => {
    beforeEach(() => {
      field.evidence = [
        {
          item_id: item.id,
          filename: 'register.jpg',
          artifact_brief: 'Form 12',
          captured_at: '2026-12-11T04:32:00.000Z',
          uploaded_at: '2026-12-11T04:33:00.000Z',
          latitude: 17.385044,
          longitude: 78.486671,
          accuracy_m: 12,
        },
      ];
      field.voice = [
        {
          item_id: item.id,
          duration_s: 35,
          recorded_at: '2026-12-11T04:40:00.000Z',
          mime_type: 'audio/webm',
          content: Buffer.from('audio'),
        },
      ];
      field.checkins = [
        {
          id: 'c1',
          checked_in_at: '2026-12-11T04:00:00.000Z',
          latitude: 17.385,
          longitude: 78.4866,
          accuracy_m: 20,
          auditor_name: 'Vikram Auditor',
        },
      ];
    });
    it('shows the CRM when and where each artifact was captured, the visits, and that a voice note exists', async () => {
      const view: any = await svc.crmRead(crm, 'audit-1');
      expect(view.siteCheckins).toEqual([
        {
          id: 'c1',
          checked_in_at: '2026-12-11T04:00:00.000Z',
          latitude: 17.385,
          longitude: 78.4866,
          accuracy_m: 20,
          auditorName: 'Vikram Auditor',
        },
      ]);
      const point = view.items.find((i: any) => i.id === item.id);
      expect(point.artifact).toEqual({
        filename: 'register.jpg',
        brief: 'Form 12',
        captured_at: '2026-12-11T04:32:00.000Z',
        uploaded_at: '2026-12-11T04:33:00.000Z',
        latitude: 17.385044,
        longitude: 78.486671,
        accuracy_m: 12,
      });
      expect(point.voiceNote).toEqual({
        durationS: 35,
        recordedAt: '2026-12-11T04:40:00.000Z',
      });
      // The list never carries the recording itself.
      expect(JSON.stringify(view)).not.toContain('audio/webm');
      const other = view.items.find((i: any) => i.id !== item.id);
      expect(other.voiceNote).toBeNull();
    });
    it('lets the assigned CRM listen to a voice note, and nobody else', async () => {
      const note = await svc.crmVoiceNote(crm, 'audit-1', item.id);
      expect(note.mime_type).toBe('audio/webm');
      await expect(
        svc.crmVoiceNote(crm, 'audit-1', category.items[1].id),
      ).rejects.toThrow('Voice note not found');
      await expect(
        svc.crmVoiceNote(crm, 'audit-1', 'not-in-this-audit'),
      ).rejects.toThrow('Voice note not found');
      assigned = false;
      await expect(
        svc.crmVoiceNote(crm, 'audit-1', item.id),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
