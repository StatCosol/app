import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { StatutoryAuditEntryService } from './statutory-audit-entry.service';
import {
  CATALOGUE_VERSION,
  ENTRY_CATEGORIES,
  ENTRY_TYPES,
  entryScore,
  entryTypeOf,
} from './statutory-audit-entry.catalogue';

jest.mock('../ai/document-reading/document-content', () => ({
  readDocumentContent: jest.fn(),
}));
import { readDocumentContent } from '../ai/document-reading/document-content';
const readContent = readDocumentContent as jest.Mock;

describe('Statutory audit entry', () => {
  const auditor: any = { userId: 'auditor', roleCode: 'AUDITOR' };
  const auditee: any = {
    userId: 'auditee',
    roleCode: 'CLIENT',
    clientId: 'client',
  };
  const category = ENTRY_CATEGORIES[0];
  const point = category.items[0];
  const dto = {
    answer: 'Verified',
    status: 'COMPLIED',
    remarks: '',
    version: 0,
  };
  let service: StatutoryAuditEntryService;
  let audit: any,
    session: any,
    documents: any[],
    answers: any[],
    em: any,
    access: any;
  it('exposes draft provenance without calling supplied categories legally verified', () => {
    const categories = service.catalogue().categories;
    expect(
      categories.filter((c) => c.provenance === 'INTERNAL_DRAFT'),
    ).toHaveLength(7);
    expect(categories.filter((c) => c.provenance === 'SUPPLIED')).toHaveLength(
      18,
    );
    expect(service.catalogue().version).toBe(CATALOGUE_VERSION);
  });
  it('returns confirmed schedule membership only for assigned audits', async () => {
    em.find = jest.fn().mockResolvedValue([audit]);
    em.query.mockResolvedValue([
      { audit_id: 'audit', id: 'programme', title: 'November audit' },
    ]);
    const rows = await service.assignments(auditor);
    expect(rows[0]).toMatchObject({
      scheduleId: 'programme',
      scheduleTitle: 'November audit',
    });
    expect(em.find).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ where: { assignedAuditorId: 'auditor' } }),
    );
    expect(em.query).toHaveBeenCalledWith(
      expect.stringContaining('p.client_id=a.client_id'),
      ['auditor', ['audit']],
    );
  });
  beforeEach(() => {
    audit = {
      id: 'audit',
      auditType: 'FACTORY',
      assignedAuditorId: 'auditor',
      clientId: 'client',
      branchId: 'branch',
      status: 'IN_PROGRESS',
    };
    session = {
      categories: [category.name],
      catalogue_version: CATALOGUE_VERSION,
      audit_mode: 'PHYSICAL',
    };
    documents = [];
    answers = [];
    em = {
      findOne: jest.fn(async () => audit),
      findOneByOrFail: jest.fn(async () => audit),
      update: jest.fn(),
      query: jest.fn(async (sql: string, params: any[]) => {
        if (sql.startsWith('SELECT * FROM audit_entry_sessions'))
          return session ? [session] : [];
        if (sql.startsWith('SELECT DISTINCT ON')) return documents;
        if (sql.startsWith('SELECT version FROM audit_entry_answers'))
          return answers.filter((a) => a.item_id === params[1]);
        if (sql.startsWith('SELECT * FROM audit_entry_answers')) return answers;
        if (sql.startsWith('SELECT count(*)'))
          return [
            {
              count: answers.filter((a) => a.status === 'NON_COMPLIED').length,
            },
          ];
        if (sql.startsWith('INSERT INTO audit_entry_answers'))
          return [
            {
              item_id: params[1],
              answer: params[2],
              status: params[3],
              remarks: params[4],
              document_token: params[6],
              version: 1,
            },
          ];
        return [];
      }),
    };
    access = {
      getScope: jest.fn(async () => ({ level: 'client', clientId: 'client' })),
    };
    service = new StatutoryAuditEntryService(
      { manager: em, query: em.query, transaction: (fn: any) => fn(em) } as any,
      access,
    );
  });

  it('retains 1,722 unique points in 25 categories with valid weights', () => {
    const items = ENTRY_CATEGORIES.flatMap((c) => c.items);
    expect(ENTRY_CATEGORIES).toHaveLength(25);
    expect(items).toHaveLength(1722);
    expect(new Set(items.map((i) => i.id)).size).toBe(1722);
    expect(
      items.every(
        (i) => Number.isFinite(i.maxMarks) && i.maxMarks >= 0 && i.description,
      ),
    ).toBe(true);
  });
  it('has the three Factory categories that were once listed as missing', () => {
    const drafted = [
      ['Arms Act 2018', 'factory-arms-act-2018', 23],
      ['Dangerous Machine 2018', 'factory-dangerous-machine-2018', 16],
      ['Telengana_Fire Force_2018', 'factory-telengana-fire-force-2018', 25],
    ] as const;
    for (const [name, slug, count] of drafted) {
      const found = ENTRY_CATEGORIES.find((c) => c.name === name)!;
      expect(found.unitTypes).toEqual(['FACTORY']);
      expect(found.items).toHaveLength(count);
      // Ids are stored against saved answers: serial order must never change.
      expect(found.items.map((i) => i.id)).toEqual(
        found.items.map((_, i) => `${slug}-${i + 1}`),
      );
      expect(found.items.every((i) => [1, 2, 3].includes(i.maxMarks))).toBe(
        true,
      );
    }
    expect(service.catalogue().missingCategories).toEqual([]);
    // Each opens with a point that lets a factory the law does not reach say so.
    expect(
      ['Arms Act 2018', 'Dangerous Machine 2018'].map(
        (name) => ENTRY_CATEGORIES.find((c) => c.name === name)!.items[0].head,
      ),
    ).toEqual(['Applicability', 'Applicability']);
  });
  it('scores applicable answered points using their weights, excluding N/A', () => {
    const items = [2, 3, 8].map((maxMarks, i) => ({
      ...point,
      id: String(i),
      maxMarks,
    }));
    expect(
      entryScore(items, [
        { item_id: '0', status: 'COMPLIED' },
        { item_id: '1', status: 'NON_COMPLIED' },
        { item_id: '2', status: 'NOT_APPLICABLE' },
      ]),
    ).toEqual({ maximum: 5, obtained: 2, percentage: 40 });
    expect(entryScore(items, []).percentage).toBeNull();
  });
  it('prevents another auditor reading the audit', async () => {
    await expect(
      service.read({ ...auditor, userId: 'other' }, 'audit'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(em.query).not.toHaveBeenCalled();
  });
  it('locks the audit before saving a point and permits physical compliance without documents', async () => {
    const result = await service.save(auditor, 'audit', point.id, dto);
    expect(result.status).toBe('COMPLIED');
    expect(em.findOne.mock.calls[0][1].lock.mode).toBe('pessimistic_write');
  });
  it('rejects a point outside the selected category scope', async () => {
    await expect(
      service.save(auditor, 'audit', 'unknown-point', dto),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('adds categories to a started scope and removes only untouched ones', async () => {
    const [first, second, third] = ENTRY_CATEGORIES;
    session.categories = [first.name, second.name];
    const base = em.query.getMockImplementation();
    let used: Array<{ item_id: string }> = [];
    em.query.mockImplementation(async (sql: string, params: any[]) =>
      sql.includes('UNION SELECT') ? used : base(sql, params),
    );
    // Add one, drop an untouched one; stored in catalogue order.
    const result = await service.changeScope(auditor, 'audit', {
      categories: [third.name, first.name],
      scopeAcknowledged: true,
    });
    expect(result).toEqual({
      categories: [first.name, third.name],
      added: [third.name],
      removed: [second.name],
    });
    expect(em.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE audit_entry_sessions SET categories'),
      ['audit', JSON.stringify([first.name, third.name])],
    );
    // A category with recorded work stays.
    used = [{ item_id: String(second.items[0].id) }];
    await expect(
      service.changeScope(auditor, 'audit', {
        categories: [first.name],
        scopeAcknowledged: true,
      }),
    ).rejects.toThrow(second.name);
    // Unknown names, an empty scope and a missing acknowledgement are refused.
    for (const bad of [
      { categories: ['Not a category'], scopeAcknowledged: true },
      { categories: [], scopeAcknowledged: true },
      { categories: [first.name], scopeAcknowledged: false },
    ])
      await expect(
        service.changeScope(auditor, 'audit', bad as any),
      ).rejects.toBeInstanceOf(BadRequestException);
    // Nothing changes once the entry is submitted.
    session.submitted_at = new Date();
    await expect(
      service.changeScope(auditor, 'audit', {
        categories: [first.name, third.name],
        scopeAcknowledged: true,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('rejects overwriting an answer saved in another session', async () => {
    answers = [{ item_id: point.id, version: 2 }];
    await expect(
      service.save(auditor, 'audit', point.id, dto),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it.each(['SUBMITTED', 'CORRECTION_PENDING', 'COMPLETED'])(
    'makes %s audit answers immutable',
    async (status) => {
      audit.status = status;
      await expect(
        service.save(auditor, 'audit', point.id, dto),
      ).rejects.toBeInstanceOf(ConflictException);
    },
  );
  it.each(['NON_COMPLIED', 'NOT_APPLICABLE'])(
    'requires a reason for %s',
    async (status) => {
      await expect(
        service.save(auditor, 'audit', point.id, { ...dto, status }),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('does not configure factory points for a contractor audit', async () => {
    audit.contractorUserId = 'vendor';
    session = null;
    await expect(
      service.configure(auditor, 'audit', {
        unitType: 'FACTORY',
        auditMode: 'PHYSICAL',
        auditeeName: 'Name',
        categories: [category.name],
        scopeAcknowledged: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('gives every checklist type its own categories and keeps the factory ones first', () => {
    expect(ENTRY_TYPES.map((t) => [t.value, t.available])).toEqual([
      ['FACTORY', true],
      ['SHOPS_ESTABLISHMENT', true],
      ['WAREHOUSE', true],
      ['CONTRACTOR', true],
    ]);
    const written = (type: string) =>
      ENTRY_CATEGORIES.filter((c) => c.unitTypes?.includes(type)).map(
        (c) => c.name,
      );
    expect(written('SHOPS_ESTABLISHMENT')).toEqual([
      'Shops & Establishments',
      'Labour Laws',
    ]);
    expect(written('WAREHOUSE')).toEqual([
      'Shops & Establishments',
      'Warehouse',
      'Labour Laws',
    ]);
    expect(written('CONTRACTOR')).toEqual(['Contractor']);
    expect(written('FACTORY')).toHaveLength(21);
    expect(ENTRY_CATEGORIES.every((c) => c.unitTypes?.length)).toBe(true);
    // The catalogue tells the screen which type each category was written for.
    expect(
      service.catalogue().categories.find((c) => c.name === 'Contractor'),
    ).toEqual({
      name: 'Contractor',
      count: 66,
      unitTypes: ['CONTRACTOR'],
      provenance: 'INTERNAL_DRAFT',
    });
  });
  it('numbers the drafted points 1..n with ids that follow the serial', () => {
    for (const c of ENTRY_CATEGORIES.slice(-4)) {
      c.items.forEach((item, i) => {
        expect(item.serial).toBe(i + 1);
        expect(item.id.endsWith(`-${i + 1}`)).toBe(true);
        expect([1, 2, 3]).toContain(item.maxMarks);
        expect(item.riskType).toBe(
          { 1: 'LOW RISK', 2: 'MEDIUM RISK', 3: 'HIGH RISK' }[item.maxMarks],
        );
        expect(item.head && item.statute && item.auditParameter).toBeTruthy();
      });
    }
  });
  it('reads the checklist type from the audit', () => {
    expect(entryTypeOf({ auditType: 'FACTORY' })).toBe('FACTORY');
    expect(entryTypeOf({ auditType: 'SHOPS_ESTABLISHMENT' })).toBe(
      'SHOPS_ESTABLISHMENT',
    );
    expect(entryTypeOf({ auditType: 'WAREHOUSE' })).toBe('WAREHOUSE');
    expect(entryTypeOf({ auditType: 'CONTRACTOR' })).toBe('CONTRACTOR');
    // An audit of a contractor, whatever unit it was raised under.
    expect(
      entryTypeOf({ auditType: 'FACTORY', contractorUserId: 'vendor' }),
    ).toBe('CONTRACTOR');
    expect(entryTypeOf({ auditType: 'PAYROLL' })).toBeNull();
    expect(entryTypeOf({ auditType: null })).toBeNull();
  });
  it.each([
    [
      'SHOPS_ESTABLISHMENT',
      null,
      'SHOPS_ESTABLISHMENT',
      'Shops & Establishments',
    ],
    ['WAREHOUSE', null, 'WAREHOUSE', 'Warehouse'],
    ['CONTRACTOR', 'vendor', 'CONTRACTOR', 'Contractor'],
    ['FACTORY', 'vendor', 'CONTRACTOR', 'Contractor'],
  ])(
    'starts a %s audit (contractor %s) as %s',
    async (auditType, contractorUserId, unitType, name) => {
      audit.auditType = auditType;
      audit.contractorUserId = contractorUserId;
      session = null;
      await expect(
        service.configure(auditor, 'audit', {
          unitType,
          auditMode: 'PHYSICAL',
          auditeeName: 'Name',
          categories: [name],
          scopeAcknowledged: true,
        }),
      ).resolves.toEqual({ configured: true });
      const insert = em.query.mock.calls.find(([sql]: [string]) =>
        sql.startsWith('INSERT INTO audit_entry_sessions'),
      );
      expect(insert[1].slice(2, 5)).toEqual([
        unitType,
        'Name',
        JSON.stringify([name]),
      ]);
    },
  );
  it('refuses a scope for an audit type that has no statutory checklist', async () => {
    audit.auditType = 'PAYROLL';
    session = null;
    await expect(
      service.configure(auditor, 'audit', {
        unitType: 'FACTORY',
        auditMode: 'PHYSICAL',
        auditeeName: 'Name',
        categories: [category.name],
        scopeAcknowledged: true,
      }),
    ).rejects.toThrow('There is no statutory checklist for this type of audit');
  });
  it('refuses a unit type that is not the type of the audit', async () => {
    audit.auditType = 'WAREHOUSE';
    session = null;
    await expect(
      service.configure(auditor, 'audit', {
        unitType: 'SHOPS_ESTABLISHMENT',
        auditMode: 'PHYSICAL',
        auditeeName: 'Name',
        categories: ['Warehouse'],
        scopeAcknowledged: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('cannot submit incomplete categories', async () => {
    await expect(service.submit(auditor, 'audit')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(em.update).not.toHaveBeenCalled();
  });
  it('submits completed physical scope, creates NCs and locks the session', async () => {
    answers = category.items.map((i) => ({
      item_id: i.id,
      status: 'NOT_APPLICABLE',
      answer: 'N/A',
      remarks: 'Outside operations',
    }));
    answers[0] = {
      ...answers[0],
      status: 'NON_COMPLIED',
      answer: 'Missing',
      remarks: 'Record unavailable',
    };
    const result = await service.submit(auditor, 'audit');
    expect(result.status).toBe('CORRECTION_PENDING');
    expect(result.score).toBe(0);
    expect(
      em.query.mock.calls.filter(([sql]: any) =>
        sql.startsWith('INSERT INTO audit_non_compliances'),
      ),
    ).toHaveLength(1);
    expect(
      em.query.mock.calls.some(([sql]: any) =>
        sql.startsWith('UPDATE audit_entry_sessions SET submitted_at'),
      ),
    ).toBe(true);
  });
  describe('final submit after corrections', () => {
    // The checklist was submitted with NCs, every correction has been verified,
    // and accepting the last one put the audit back to IN_PROGRESS.
    let openNcs: number, report: any;
    beforeEach(() => {
      openNcs = 0;
      report = undefined;
      session.submitted_at = new Date();
      audit.submittedAt = new Date();
      audit.score = '87.18';
      answers = category.items.map((i) => ({
        item_id: i.id,
        status: 'COMPLIED',
      }));
      const original = em.query.getMockImplementation();
      em.query.mockImplementation((sql: string, params: any[]) => {
        if (sql.includes('FROM audit_non_compliances'))
          return Promise.resolve([{ count: openNcs }]);
        if (sql.startsWith('SELECT status,held_at FROM audit_reports'))
          return Promise.resolve(report ? [report] : []);
        if (sql.includes('FROM audit_entry_answers WHERE audit_id=$1'))
          return Promise.resolve([{ count: answers.length }]);
        return original(sql, params);
      });
    });
    const writes = () =>
      em.query.mock.calls
        .map(([sql]: [string]) => sql)
        .filter((sql: string) => /^(INSERT|UPDATE|DELETE)/.test(sql));

    it('moves the audit to SUBMITTED and leaves the checklist and its score alone', async () => {
      const result = await service.submit(auditor, 'audit', '  Closed out  ');
      expect(result).toEqual({
        auditId: 'audit',
        status: 'SUBMITTED',
        score: 87.18,
        completed: category.items.length,
        total: category.items.length,
      });
      expect(em.update).toHaveBeenCalledTimes(1);
      expect(em.update.mock.calls[0][2]).toEqual({
        status: 'SUBMITTED',
        finalRemark: 'Closed out',
      });
      // No answer, NC or session row is written a second time.
      expect(writes()).toEqual([]);
      expect(em.findOne.mock.calls[0][1].lock.mode).toBe('pessimistic_write');
    });
    it('keeps an earlier final remark when none is given', async () => {
      await service.submit(auditor, 'audit');
      expect(em.update.mock.calls[0][2]).toEqual({ status: 'SUBMITTED' });
    });
    it('goes through while the report is already with CRM for review', async () => {
      report = { status: 'SUBMITTED', held_at: null };
      await expect(service.submit(auditor, 'audit')).resolves.toMatchObject({
        status: 'SUBMITTED',
      });
    });
    it.each([
      { status: 'SUBMITTED', held_at: new Date() },
      { status: 'APPROVED', held_at: null },
      { status: 'PUBLISHED', held_at: null },
    ])('is refused while the report is $status / held', async (row) => {
      report = row;
      await expect(service.submit(auditor, 'audit')).rejects.toThrow(
        'locked for review',
      );
      expect(em.update).not.toHaveBeenCalled();
    });
    it('stays in correction when a non-compliance is still open', async () => {
      openNcs = 1;
      await expect(service.submit(auditor, 'audit')).resolves.toMatchObject({
        status: 'CORRECTION_PENDING',
      });
    });
    it('is refused while corrections are pending', async () => {
      audit.status = 'CORRECTION_PENDING';
      await expect(service.submit(auditor, 'audit')).rejects.toThrow(
        'read-only after submission',
      );
      expect(em.update).not.toHaveBeenCalled();
    });
    it.each(['SUBMITTED', 'COMPLETED', 'CLOSED', 'CANCELLED'])(
      'is refused once the audit is %s',
      async (status) => {
        audit.status = status;
        await expect(service.submit(auditor, 'audit')).rejects.toThrow(
          'read-only after submission',
        );
        expect(em.update).not.toHaveBeenCalled();
      },
    );
    it('submits the whole checklist again once the audit was reopened for re-audit', async () => {
      // Reopening clears the audit's submission; an audit reopened before
      // reopening also unlocked the checklist still has the checklist's own.
      audit.submittedAt = null;
      audit.status = 'IN_PROGRESS';
      const closed = '2026-12-01T10:00:00Z';
      const after = '2026-12-02T10:00:00Z';
      const before = '2026-11-30T10:00:00Z';
      const [unchanged, broken, fixed] = category.items.map((i) => i.id);
      const saved = category.items.map((i) => ({
        item_id: i.id,
        status: [unchanged, broken].includes(i.id)
          ? 'NON_COMPLIED'
          : 'COMPLIED',
        answer: 'Checked',
        remarks: 'Seen',
        updated_at: i.id === broken ? after : before,
      }));
      const findings = [
        { id: 'nc-1', entry_item_id: unchanged, status: 'ACCEPTED' },
        { id: 'nc-2', entry_item_id: broken, status: 'ACCEPTED' },
        { id: 'nc-3', entry_item_id: fixed, status: 'NC_RAISED' },
      ].map((n) => ({ ...n, closed_at: n.id === 'nc-3' ? null : closed }));
      const original = em.query.getMockImplementation();
      em.query.mockImplementation((sql: string, params: any[]) => {
        if (sql.startsWith('SELECT status,submitted_at FROM audits'))
          return Promise.resolve([
            { status: audit.status, submitted_at: null },
          ]);
        if (sql.startsWith('SELECT id,entry_item_id'))
          return Promise.resolve(findings);
        if (sql.startsWith('SELECT * FROM audit_entry_answers'))
          return Promise.resolve(saved);
        return original(sql, params);
      });
      openNcs = 1;
      const tasks = { createTaskForNc: jest.fn(), closeTasksForNc: jest.fn() };
      (service as any).ncEngine = tasks;
      await expect(service.submit(auditor, 'audit')).resolves.toMatchObject({
        status: 'CORRECTION_PENDING',
        total: category.items.length,
      });
      expect(em.update.mock.calls[0][2]).toMatchObject({
        submittedAt: expect.any(Date),
        score: expect.any(Number),
      });
      // Only the point saved as Non-complied again comes back, and the open
      // finding of the point now complied is withdrawn.
      const changed = em.query.mock.calls
        .filter(([sql]: [string]) =>
          sql.startsWith('UPDATE audit_non_compliances'),
        )
        .map(([sql, params]: [string, any[]]) => [
          params[0],
          sql.includes("'NC_RAISED'") ? 'raised' : 'closed',
        ]);
      expect(changed).toEqual([
        ['nc-2', 'raised'],
        ['nc-3', 'closed'],
      ]);
      expect(tasks.createTaskForNc.mock.calls.map((c) => c[0])).toEqual([
        'nc-2',
      ]);
      expect(tasks.closeTasksForNc.mock.calls.map((c) => c[0])).toEqual([
        'nc-3',
      ]);
    });
    it('is refused for another auditor and for other roles', async () => {
      await expect(
        service.submit({ ...auditor, userId: 'other' }, 'audit'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.submit(auditee, 'audit')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(em.update).not.toHaveBeenCalled();
    });
    it('still asks for evidence attached in the workspace checklist to be reviewed', async () => {
      const original = em.query.getMockImplementation();
      em.query.mockImplementation((sql: string, params: any[]) =>
        sql.startsWith('SELECT 1 FROM audit_checklist_items') &&
        !sql.includes("status='NON_COMPLIED' LIMIT 1")
          ? Promise.resolve([{}])
          : original(sql, params),
      );
      await expect(service.submit(auditor, 'audit')).rejects.toThrow(
        'workspace checklist',
      );
      expect(em.update).not.toHaveBeenCalled();
    });
  });
  it.each([undefined, 'PENDING', 'REJECTED'])(
    'blocks online compliance with document state %s',
    async (review_status) => {
      session.audit_mode = 'ONLINE';
      documents = review_status
        ? [{ id: 'doc', item_id: point.id, review_status }]
        : [];
      await expect(
        service.save(auditor, 'audit', point.id, dto),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
  it('binds online compliance to the approved document version', async () => {
    session.audit_mode = 'ONLINE';
    documents = [
      {
        id: 'doc',
        item_id: point.id,
        review_status: 'APPROVED',
        review_version: 3,
      },
    ];
    expect(
      (await service.save(auditor, 'audit', point.id, dto)).document_token,
    ).toBe('doc:3');
  });
  it('allows a reasoned missing-document NC online', async () => {
    session.audit_mode = 'ONLINE';
    expect(
      (
        await service.save(auditor, 'audit', point.id, {
          ...dto,
          status: 'NON_COMPLIED',
          remarks: 'Document not supplied',
        })
      ).status,
    ).toBe('NON_COMPLIED');
  });
  it('blocks submission if evidence was replaced after saving a conclusion', async () => {
    session.audit_mode = 'ONLINE';
    answers = category.items.map((i) => ({
      item_id: i.id,
      status: 'NOT_APPLICABLE',
      document_token: '',
    }));
    documents = [
      {
        id: 'new-document',
        item_id: point.id,
        review_status: 'APPROVED',
        review_version: 1,
      },
    ];
    await expect(service.submit(auditor, 'audit')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
  it('requires feedback when requesting a re-upload', async () => {
    documents = [{ id: 'doc', item_id: point.id, review_version: 0 }];
    await expect(
      service.reviewDocument(auditor, 'audit', 'doc', {
        status: 'REJECTED',
        remarks: '',
        version: 0,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('rejects a review of a superseded upload', async () => {
    documents = [{ id: 'new-doc', item_id: point.id, review_version: 0 }];
    await expect(
      service.reviewDocument(auditor, 'audit', 'old-doc', {
        status: 'APPROVED',
        remarks: '',
        version: 0,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('shows a physical checklist to the auditee but takes no uploads for it', async () => {
    access.getScope.mockResolvedValue({ level: 'client', clientId: 'client' });
    const result = await service.auditeeRead(auditee, 'audit');
    expect(result).toMatchObject({
      mode: 'PHYSICAL',
      readonly: true,
      submitted: false,
    });
    expect(result.items).toHaveLength(category.items.length);
    expect(result).not.toHaveProperty('answers');
    await expect(
      service.auditeeUpload(auditee, 'audit', point.id, {} as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('says plainly when the auditor has not set the checklist yet', async () => {
    session = null;
    access.getScope.mockResolvedValue({ level: 'client', clientId: 'client' });
    await expect(service.auditeeRead(auditee, 'audit')).rejects.toThrow(
      'has not set the checklist',
    );
  });
  it('asks only for corrections sent to the reader', async () => {
    access.getScope.mockResolvedValue({ level: 'client', clientId: 'client' });
    await service.auditeeRead(auditee, 'audit');
    audit.contractorUserId = 'auditee';
    await service.auditeeRead({ ...auditee, roleCode: 'CONTRACTOR' }, 'audit');
    const calls = em.query.mock.calls.filter(([sql]: [string]) =>
      sql.startsWith('SELECT nc.id'),
    );
    expect(calls[0][0]).toContain(
      "nc.requested_to_role IS DISTINCT FROM 'CONTRACTOR'",
    );
    expect(calls[1][0]).toContain('nc.requested_to_user_id=$2');
    expect(calls[1][1]).toEqual([['audit'], 'auditee']);
    for (const [sql] of calls)
      expect(sql).toContain('published_at IS NOT NULL');
  });
  it.each([
    { level: 'client', clientId: 'other' },
    { level: 'branches', clientId: 'client', branchIds: [] },
    { level: 'branches', clientId: 'client', branchIds: ['other'] },
  ])('rejects auditee access outside scope %j', async (scope) => {
    session.audit_mode = 'ONLINE';
    access.getScope.mockResolvedValue(scope);
    await expect(service.auditeeRead(auditee, 'audit')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
  it('allows a mapped branch auditee without exposing draft answers', async () => {
    session.audit_mode = 'ONLINE';
    access.getScope.mockResolvedValue({
      level: 'branches',
      clientId: 'client',
      branchIds: ['branch'],
    });
    const result = await service.auditeeRead(auditee, 'audit');
    expect(result.items).toHaveLength(category.items.length);
    expect(result).not.toHaveProperty('answers');
  });
  it('rejects a different contractor even in the same company', async () => {
    session.audit_mode = 'ONLINE';
    audit.contractorUserId = 'other';
    await expect(
      service.auditeeRead({ ...auditee, roleCode: 'CONTRACTOR' }, 'audit'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('blocks auditee uploads during review locks', async () => {
    session.audit_mode = 'ONLINE';
    audit.uploadLockFrom = '2000-01-01';
    audit.uploadLockUntil = '2099-12-31';
    await expect(
      service.auditeeUpload(auditee, 'audit', point.id, {} as any),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('blocks auditee uploads after submission', async () => {
    session.audit_mode = 'ONLINE';
    session.submitted_at = new Date();
    await expect(
      service.auditeeUpload(auditee, 'audit', point.id, {} as any),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('blocks statutory edits when a report is under review', async () => {
    const original = em.query.getMockImplementation();
    em.query.mockImplementation((sql: string, params: any[]) =>
      sql.startsWith('SELECT status,held_at FROM audit_reports')
        ? Promise.resolve([{ status: 'SUBMITTED' }])
        : original(sql, params),
    );
    await expect(
      service.save(auditor, 'audit', point.id, dto),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  describe('AI scrutiny', () => {
    // TypeORM refuses a pessimistic lock outside a transaction; the plain
    // manager here behaves the same way, so a check made on it fails.
    function scrutinyService(reply: string | null) {
      const plain = {
        ...em,
        findOne: jest.fn(async (_entity: any, options: any) => {
          if (options?.lock)
            throw new Error('PessimisticLockTransactionRequiredError');
          return audit;
        }),
      };
      const ai = {
        completeWithTracking: jest.fn(async () =>
          reply === null ? null : { content: reply, model: 'test-model' },
        ),
      };
      const svc = new StatutoryAuditEntryService(
        {
          manager: plain,
          query: em.query,
          transaction: (fn: any) => fn(em),
        } as any,
        access,
        ai as any,
      );
      return { svc, ai };
    }
    it('checks the audit is editable inside a transaction, then drafts remarks', async () => {
      const { svc, ai } = scrutinyService(
        JSON.stringify({
          suggestedStatus: 'COMPLIED',
          suggestedAnswer: 'Register seen',
          suggestedRemarks: 'Register maintained up to date',
          confidence: 'HIGH',
        }),
      );
      const result = await svc.scrutinizePoint(auditor, 'audit', point.id, {
        answer: 'Register seen onsite',
      });
      expect(ai.completeWithTracking).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        mode: 'PHYSICAL',
        suggestedStatus: 'COMPLIED',
        suggestedRemarks: 'Register maintained up to date',
      });
    });
    it('does not call the model for a submitted audit', async () => {
      audit.status = 'SUBMITTED';
      const { svc, ai } = scrutinyService('{}');
      await expect(
        svc.scrutinizePoint(auditor, 'audit', point.id, { answer: 'x' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(ai.completeWithTracking).not.toHaveBeenCalled();
    });
    it('reports an unreadable reply instead of suggesting non-compliance', async () => {
      const { svc } = scrutinyService('Sorry, I cannot help with that.');
      await expect(
        svc.scrutinizePoint(auditor, 'audit', point.id, { answer: 'x' }),
      ).rejects.toThrow('no usable draft');
    });
  });
  describe('AI drafts kept on the point', () => {
    const draftReply = JSON.stringify({
      suggestedStatus: 'COMPLIED',
      suggestedAnswer: 'Licence seen',
      suggestedRemarks: 'Licence valid for the period',
      documentFeedback: 'Clear copy',
      confidence: 'HIGH',
    });
    function withAi(reply: string | null, extra: (sql: string) => any) {
      const original = em.query.getMockImplementation();
      em.query.mockImplementation((sql: string, params: any[]) => {
        const hit = extra(sql.trim());
        return hit === undefined ? original(sql, params) : Promise.resolve(hit);
      });
      const ai = {
        completeWithTracking: jest.fn(async () =>
          reply === null ? null : { content: reply, model: 'test-model' },
        ),
      };
      const svc = new StatutoryAuditEntryService(
        {
          manager: em,
          query: em.query,
          transaction: (fn: any) => fn(em),
        } as any,
        access,
        ai as any,
      );
      const stored = () =>
        em.query.mock.calls
          .filter(([sql]: [string]) =>
            sql.trim().startsWith('INSERT INTO audit_entry_ai_drafts'),
          )
          .map(([, params]: [string, any[]]) => params);
      return { svc, ai, stored };
    }
    const document = {
      id: 'doc-1',
      item_id: point.id,
      filename: 'licence.pdf',
      content: Buffer.from('x'),
      review_version: 0,
    };
    beforeEach(() => readContent.mockReset());

    it.each(['ONLINE', 'PHYSICAL'])(
      'rejects missing or invalid verdicts in %s remarks',
      async (mode) => {
        session.audit_mode = mode;
        readContent.mockResolvedValue({
          mode: 'TEXT',
          text: 'Local sample licence',
        });
        const { svc, stored } = withAi(
          JSON.stringify({
            suggestedRemarks: 'Needs checking',
            suggestedStatus: mode === 'ONLINE' ? 'UNKNOWN' : undefined,
          }),
          (sql) =>
            sql.startsWith('SELECT id, filename') ? [document] : undefined,
        );
        await expect(
          svc.scrutinizePoint(auditor, 'audit', point.id, {
            remarks: 'Verify licence',
          }),
        ).rejects.toThrow('no usable draft');
        expect(stored()[0]).toEqual(
          expect.arrayContaining(['FAILED', 'MANUAL', 'NO_DRAFT']),
        );
      },
    );

    it('scrutinises the document as soon as the auditee uploads it', async () => {
      session.audit_mode = 'ONLINE';
      readContent.mockResolvedValue({ mode: 'TEXT', text: 'Licence valid' });
      const { svc, ai, stored } = withAi(draftReply, (sql) =>
        sql.startsWith('INSERT INTO audit_entry_documents') ||
        sql.startsWith('SELECT id, filename')
          ? [document]
          : undefined,
      );
      await svc.auditeeUpload(auditee, 'audit', point.id, {
        originalname: 'licence.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from('x'),
      } as any);
      await (svc as any).draftChain;
      expect(ai.completeWithTracking).toHaveBeenCalledTimes(1);
      // First the point is marked as queued, then the draft replaces it.
      const ready = stored().find((p: any[]) => p[2] === 'READY');
      expect(ready).toEqual(
        expect.arrayContaining([
          'audit',
          point.id,
          'READY',
          'UPLOAD',
          'doc:doc-1',
        ]),
      );
    });
    it('leaves no failure behind an upload when AI is switched off', async () => {
      session.audit_mode = 'ONLINE';
      readContent.mockResolvedValue({ mode: 'TEXT', text: 'Licence valid' });
      const { svc, stored } = withAi(null, (sql) =>
        sql.startsWith('INSERT INTO audit_entry_documents') ||
        sql.startsWith('SELECT id, filename')
          ? [document]
          : undefined,
      );
      await svc.auditeeUpload(auditee, 'audit', point.id, {
        originalname: 'licence.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from('x'),
      } as any);
      await (svc as any).draftChain;
      expect(stored().some((p: any[]) => p[2] === 'FAILED')).toBe(false);
    });
    it('does not ask the model about a document it could not read', async () => {
      session.audit_mode = 'ONLINE';
      readContent.mockResolvedValue({
        mode: 'NONE',
        reason: 'The file is password protected.',
      });
      const { svc, ai, stored } = withAi(draftReply, (sql) =>
        sql.startsWith('SELECT id, filename') ? [document] : undefined,
      );
      await expect(
        svc.scrutinizePoint(auditor, 'audit', point.id, {}),
      ).rejects.toThrow('password protected');
      expect(ai.completeWithTracking).not.toHaveBeenCalled();
      expect(stored()[0]).toEqual(
        expect.arrayContaining(['FAILED', 'MANUAL', 'UNREADABLE']),
      );
    });
    it('queues every unanswered point that has an artifact, and only those', async () => {
      readContent.mockResolvedValue({ mode: 'TEXT', text: 'Register page' });
      const evidence = {
        item_id: point.id,
        filename: 'register.jpg',
        artifact_brief: 'Form 12 register, Oct',
        uploaded_at: new Date('2026-12-01T10:00:00Z'),
        content: Buffer.from('x'),
      };
      const { svc, ai, stored } = withAi(draftReply, (sql) =>
        sql.startsWith('SELECT item_id,filename,mime_type,artifact_brief')
          ? [evidence]
          : sql.startsWith('SELECT filename, mime_type, content')
            ? [evidence]
            : undefined,
      );
      const result = await svc.scrutinizePending(auditor, 'audit');
      expect(result).toMatchObject({
        queued: 1,
        nothingToRead: category.items.length - 1,
        alreadyDrafted: 0,
      });
      await (svc as any).draftChain;
      expect(ai.completeWithTracking).toHaveBeenCalledTimes(1);
      const ready = stored().find((p: any[]) => p[2] === 'READY');
      expect(ready).toEqual(
        expect.arrayContaining([point.id, 'READY', 'BULK']),
      );
      // The queued row already carries the token the finished draft will have.
      const queuedRow = stored().find((p: any[]) => p.length === 4);
      expect(queuedRow).toEqual(['audit', point.id, 'BULK', ready[4]]);
      expect(queuedRow[3]).toMatch(/^ev:\d+:/);
    });
    describe('a run over many points', () => {
      const run = (ai: any) => {
        session.audit_mode = 'ONLINE';
        readContent.mockResolvedValue({ mode: 'TEXT', text: 'Licence valid' });
        const t = withAi(draftReply, (sql) =>
          sql.startsWith('SELECT id, filename') ? [document] : undefined,
        );
        (t.svc as any).aiCore = { completeWithTracking: ai };
        const ids = category.items.slice(0, 5).map((i: any) => i.id);
        (t.svc as any).queueDrafts('audit', ids, 'BULK', true);
        return { ...t, ids, done: (t.svc as any).draftChain as Promise<void> };
      };
      const sqlCalls = (text: string) =>
        em.query.mock.calls.filter(([sql]: [string]) => sql.includes(text));
      const refuse = (kind: string) =>
        jest.fn(async (_s: any, _u: any, _c: any, opts: any) => {
          opts.report.failure = kind;
          return null;
        });

      it('asks once when the AI account is the problem, and says so on the rest', async () => {
        const ai = refuse('ACCOUNT');
        const { ids, done } = run(ai);
        await done;
        expect(ai).toHaveBeenCalledTimes(1);
        const [, params] = sqlCalls("state='FAILED',failure_code")[0];
        expect(params.slice(0, 3)).toEqual([
          'audit',
          ids.slice(1),
          'AI_UNAVAILABLE',
        ]);
        expect(params[3]).toContain('administrator');
        expect(params[3]).not.toContain('ACCOUNT');
      });
      it('stops after two points in a row get no answer', async () => {
        const ai = refuse('TEMPORARY');
        const { ids, done } = run(ai);
        await done;
        expect(ai).toHaveBeenCalledTimes(2);
        expect(sqlCalls("state='FAILED',failure_code")[0][1][1]).toEqual(
          ids.slice(2),
        );
      });
      it('keeps the points still waiting marked as in progress', async () => {
        const { ids, done } = run(
          jest.fn(async () => ({ content: draftReply, model: 'm' })),
        );
        await done;
        const refreshed = sqlCalls('unnest($1::uuid[]').map(
          ([, p]: any) => p[1],
        );
        expect(refreshed[0]).toEqual(ids);
        expect(refreshed[4]).toEqual(ids.slice(4));
      });
    });
    it('never lets a failed retry replace a draft about the same file', async () => {
      session.audit_mode = 'ONLINE';
      readContent.mockResolvedValue({ mode: 'TEXT', text: 'Licence valid' });
      const { svc } = withAi(null, (sql) =>
        sql.startsWith('SELECT id, filename') ? [document] : undefined,
      );
      await expect(
        svc.scrutinizePoint(auditor, 'audit', point.id, {}),
      ).rejects.toThrow('not configured');
      const insert = em.query.mock.calls.find(([sql]: [string]) =>
        sql.trim().startsWith('INSERT INTO audit_entry_ai_drafts'),
      )[0];
      expect(insert).toMatch(
        /WHERE NOT \(EXCLUDED\.state='FAILED' AND audit_entry_ai_drafts\.state='READY' AND audit_entry_ai_drafts\.source_token=EXCLUDED\.source_token\)/,
      );
    });
    it.each(['ONLINE', 'PHYSICAL'])(
      'keeps the UAN in an already masked %s extract and masks new prompt fields',
      async (mode) => {
        session.audit_mode = mode;
        const row = 'Ravi | 100234567891 | XXXXXXXXXX6789 | HDFC0001234';
        readContent.mockResolvedValue({ mode: 'TEXT', text: row });
        const { svc, ai } = withAi(draftReply, (sql) =>
          sql.startsWith('SELECT id, filename') ||
          sql.startsWith('SELECT filename, mime_type')
            ? [{ ...document, filename: 'Account 50100123456789.pdf' }]
            : undefined,
        );
        await svc.scrutinizePoint(auditor, 'audit', point.id, {
          artifactBrief: 'Aadhaar 234123412346',
          remarks: 'Bank account 50100123456789',
        });
        const sent = (ai.completeWithTracking as jest.Mock).mock.calls[0][1];
        expect(sent).toContain(row);
        expect(sent).toContain('Account XXXXXXXXXX6789.pdf');
        expect(sent).not.toMatch(/50100123456789|234123412346/);
      },
    );
    it('masks an identity number in a file name and in the notes sent to the AI', async () => {
      session.audit_mode = 'ONLINE';
      readContent.mockResolvedValue({ mode: 'TEXT', text: 'Licence valid' });
      const { svc, ai } = withAi(draftReply, (sql) =>
        sql.startsWith('SELECT id, filename')
          ? [{ ...document, filename: 'Aadhaar 2341 2341 2346.pdf' }]
          : undefined,
      );
      await svc.scrutinizePoint(auditor, 'audit', point.id, {
        remarks: 'Aadhaar 2341 2341 2346 seen',
      });
      const sent = (ai.completeWithTracking as jest.Mock).mock.calls[0][1];
      expect(sent).toContain('Auditor Current Remarks');
      expect(sent).not.toContain('2341 2341');
    });
    it('shows a queued point as in progress and does not queue it twice', async () => {
      session.audit_mode = 'ONLINE';
      documents = [document];
      const { svc, ai, stored } = withAi(draftReply, (sql) =>
        sql.startsWith('SELECT item_id,state,origin')
          ? [
              {
                item_id: point.id,
                state: 'QUEUED',
                source_token: 'doc:doc-1',
                updated_at: new Date(),
              },
            ]
          : undefined,
      );
      const data: any = await svc.read(auditor, 'audit');
      expect(data.aiDrafts[0]).toMatchObject({ state: 'QUEUED', stale: false });
      expect(await svc.scrutinizePending(auditor, 'audit')).toMatchObject({
        queued: 0,
        alreadyDrafted: 1,
      });
      await (svc as any).draftChain;
      expect(ai.completeWithTracking).not.toHaveBeenCalled();
      expect(stored()).toHaveLength(0);
    });
    it('queues an upload with the token of the document just uploaded', async () => {
      session.audit_mode = 'ONLINE';
      readContent.mockResolvedValue({ mode: 'TEXT', text: 'Licence valid' });
      const { svc, stored } = withAi(draftReply, (sql) =>
        sql.startsWith('INSERT INTO audit_entry_documents') ||
        sql.startsWith('SELECT id, filename') ||
        sql.startsWith('SELECT id FROM audit_entry_documents')
          ? [document]
          : undefined,
      );
      await svc.auditeeUpload(auditee, 'audit', point.id, {
        originalname: 'licence.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from('x'),
      } as any);
      await (svc as any).draftChain;
      expect(stored().find((p: any[]) => p.length === 4)).toEqual([
        'audit',
        point.id,
        'UPLOAD',
        'doc:doc-1',
      ]);
    });
    it('marks a draft stale once its document is replaced', async () => {
      session.audit_mode = 'ONLINE';
      documents = [{ ...document, id: 'doc-2' }];
      const { svc } = withAi(draftReply, (sql) =>
        sql.startsWith('SELECT item_id,state,origin')
          ? [
              {
                item_id: point.id,
                state: 'READY',
                source_token: 'doc:doc-1',
                updated_at: new Date(),
              },
            ]
          : undefined,
      );
      const data: any = await svc.read(auditor, 'audit');
      expect(data.aiDrafts).toEqual([
        expect.objectContaining({ item_id: point.id, stale: true }),
      ]);
    });
    it('reads a queued draft that never finished as failed, so it can be retried', async () => {
      const { svc } = withAi(draftReply, (sql) =>
        sql.startsWith('SELECT item_id,state,origin')
          ? [
              {
                item_id: point.id,
                state: 'QUEUED',
                source_token: '',
                updated_at: new Date(Date.now() - 60 * 60 * 1000),
              },
            ]
          : undefined,
      );
      const data: any = await svc.read(auditor, 'audit');
      expect(data.aiDrafts[0]).toMatchObject({
        state: 'FAILED',
        failure_code: 'INTERRUPTED',
      });
    });
    it('opens the checklist even when drafts cannot be read', async () => {
      const original = em.query.getMockImplementation();
      em.query.mockImplementation((sql: string, params: any[]) =>
        sql.includes('audit_entry_ai_drafts')
          ? Promise.reject(new Error('relation does not exist'))
          : original(sql, params),
      );
      const data: any = await service.read(auditor, 'audit');
      expect(data.aiDrafts).toEqual([]);
      expect(data.items).toHaveLength(category.items.length);
    });
  });
  it('still asks for evidence attached in the workspace checklist to be reviewed', async () => {
    answers = category.items.map((i) => ({
      item_id: i.id,
      status: 'NOT_APPLICABLE',
      answer: 'N/A',
      remarks: 'Not applicable',
    }));
    const original = em.query.getMockImplementation();
    em.query.mockImplementation((sql: string, params: any[]) =>
      sql.startsWith('SELECT 1 FROM audit_checklist_items')
        ? Promise.resolve([{}])
        : original(sql, params),
    );
    await expect(service.submit(auditor, 'audit')).rejects.toThrow(
      'workspace checklist',
    );
  });
  it('does not hold a statutory audit back for an older point nobody touched', async () => {
    answers = category.items.map((i) => ({
      item_id: i.id,
      status: 'NOT_APPLICABLE',
      answer: 'N/A',
      remarks: 'Not applicable',
    }));
    await service.submit(auditor, 'audit');
    const [sql] = em.query.mock.calls.find(([q]: [string]) =>
      q.startsWith('SELECT 1 FROM audit_checklist_items'),
    );
    // An untouched (PENDING) point counts only where no statutory checklist exists.
    expect(sql).toContain("i.status='UPLOADED'");
    expect(sql).toContain(
      "i.status='PENDING' AND NOT EXISTS(SELECT 1 FROM audit_entry_sessions",
    );
  });
});
