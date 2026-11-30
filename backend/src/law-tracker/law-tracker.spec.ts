import { readFileSync } from 'fs';
import { join } from 'path';
import { ConflictException } from '@nestjs/common';
import { ArgumentMetadata } from '@nestjs/common';
import {
  assertSafeUrl,
  guardedFetch,
  isHostAllowed,
  isPrivateAddress,
  isValidAllowHost,
  parseRobots,
  robotsAllows,
} from './law-fetch-guard';
import { locateQuote, sha256 } from './law-document-text';
import { MIN_CONFIDENCE, parseTriageResponse } from './law-triage';
import { affectedRows, LawTrackerService } from './law-tracker.service';
import { MinimumWageService } from '../contractor/contractor-employees/minimum-wage.service';
import { ApproveProposalDto } from './law-tracker.dto';
import { createGlobalValidationPipe } from '../common/validators/global-validation-pipe';
import { LAW_SOURCE_SEEDS } from './law-source-seeds';

const fx = (f: string) =>
  readFileSync(join(__dirname, '__fixtures__', f), 'utf8');
const NOTICE = fx('minimum-wage-notification.txt');
const AI_JSON = fx('ai-response-minimum-wage.json');

function response(
  body: string | Buffer,
  init: { status?: number; headers?: Record<string, string> } = {},
) {
  return new Response(typeof body === 'string' ? body : new Uint8Array(body), {
    status: init.status ?? 200,
    headers: init.headers,
  });
}
const publicDns = async () => ['164.100.1.1'];

/* ───────── SSRF / host allow-list ───────── */

describe('law tracker: SSRF guard and host allow-list', () => {
  it('allows only gov.in / nic.in hosts plus exact admin-added hosts', () => {
    expect(isHostAllowed('labour.telangana.gov.in')).toBe(true);
    expect(isHostAllowed('cglabour.nic.in')).toBe(true);
    expect(isHostAllowed('egazette.gov.in')).toBe(true);
    expect(isHostAllowed('gov.in.evil.com')).toBe(false);
    expect(isHostAllowed('evilgov.in')).toBe(false);
    expect(isHostAllowed('jklabour.com')).toBe(false);
    expect(isHostAllowed('jklabour.com', ['jklabour.com'])).toBe(true);
    expect(isHostAllowed('sub.jklabour.com', ['jklabour.com'])).toBe(false);
    expect(isHostAllowed('10.0.0.1', ['10.0.0.1'])).toBe(false);
  });

  it('rejects http, credentials, odd ports and IP literals', () => {
    expect(() => assertSafeUrl('http://labour.tn.gov.in/')).toThrow(/https/);
    expect(() => assertSafeUrl('https://u:p@labour.tn.gov.in/')).toThrow(
      /credentials/,
    );
    expect(() => assertSafeUrl('https://labour.tn.gov.in:8443/')).toThrow(
      /port/,
    );
    expect(() => assertSafeUrl('https://127.0.0.1/')).toThrow(/IP/);
    expect(() => assertSafeUrl('https://[::1]/')).toThrow(/IP/);
    expect(() => assertSafeUrl('https://example.com/')).toThrow(/allow-listed/);
    expect(assertSafeUrl('https://labour.tn.gov.in/a#frag').href).toBe(
      'https://labour.tn.gov.in/a',
    );
  });

  it('only accepts plain DNS names as admin allow-list entries', () => {
    expect(isValidAllowHost('jklabour.com')).toBe(true);
    for (const bad of [
      'localhost',
      '169.254.169.254',
      'a.local',
      'x',
      'http://a.com',
      'a.com:80',
    ])
      expect(isValidAllowHost(bad)).toBe(false);
  });

  it('classifies private and metadata addresses', () => {
    for (const ip of [
      '10.1.2.3',
      '127.0.0.1',
      '169.254.169.254',
      '172.20.0.1',
      '192.168.1.1',
      '100.64.0.1',
      '::1',
      'fd00::1',
      '::ffff:10.0.0.1',
    ])
      expect(isPrivateAddress(ip)).toBe(true);
    expect(isPrivateAddress('164.100.1.1')).toBe(false);
  });

  it('refuses a gov.in name that resolves to a private address', async () => {
    const fetchImpl = jest.fn();
    await expect(
      guardedFetch(
        'https://labour.tn.gov.in/',
        {},
        { fetchImpl: fetchImpl as any, resolve: async () => ['10.0.0.5'] },
      ),
    ).rejects.toThrow(/private/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('re-checks every redirect hop', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(
      response('', {
        status: 302,
        headers: { location: 'https://evil.example.com/' },
      }),
    );
    await expect(
      guardedFetch(
        'https://labour.tn.gov.in/',
        {},
        { fetchImpl, resolve: publicDns },
      ),
    ).rejects.toThrow(/allow-listed/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].redirect).toBe('manual');
  });

  it('caps the body size and sends conditional GET headers', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response('x'.repeat(5000)));
    await expect(
      guardedFetch(
        'https://labour.tn.gov.in/',
        { maxBytes: 1000 },
        { fetchImpl, resolve: publicDns },
      ),
    ).rejects.toThrow(/larger/);
    const f2 = jest.fn().mockResolvedValue({
      status: 304,
      ok: false,
      headers: new Headers(),
      body: null,
    });
    const r = await guardedFetch(
      'https://labour.tn.gov.in/',
      { etag: '"abc"', lastModified: 'Mon, 01 Dec 2026 00:00:00 GMT' },
      { fetchImpl: f2, resolve: publicDns },
    );
    expect(r.notModified).toBe(true);
    expect(f2.mock.calls[0][1].headers['if-none-match']).toBe('"abc"');
    expect(f2.mock.calls[0][1].headers['if-modified-since']).toMatch(/2026/);
  });

  it('honours robots.txt', () => {
    const rules = parseRobots(
      'User-agent: *\nDisallow: /admin\nAllow: /admin/public\nCrawl-delay: 5\n',
    );
    expect(robotsAllows(rules, '/admin/x')).toBe(false);
    expect(robotsAllows(rules, '/admin/public/a.pdf')).toBe(true);
    expect(robotsAllows(rules, '/notifications')).toBe(true);
    expect(rules.crawlDelaySec).toBe(5);
    expect(robotsAllows(parseRobots('User-agent: *\nDisallow: /'), '/x')).toBe(
      false,
    );
    expect(
      robotsAllows(
        parseRobots(
          'User-agent: StatCo\nDisallow:\n\nUser-agent: *\nDisallow: /',
        ),
        '/x',
      ),
    ).toBe(true);
  });

  it('seeds only allow-listed official sources', () => {
    expect(LAW_SOURCE_SEEDS.length).toBeGreaterThan(20);
    for (const s of LAW_SOURCE_SEEDS)
      expect(() => assertSafeUrl(s.url)).not.toThrow();
    expect(LAW_SOURCE_SEEDS.map((s) => s.code)).toEqual(
      expect.arrayContaining(['EPFO', 'ESIC', 'EGAZETTE_EXTRAORDINARY']),
    );
    expect(LAW_SOURCE_SEEDS.some((s) => s.code.startsWith('FSSAI'))).toBe(
      false,
    );
  });
});

/* ───────── AI parse ───────── */

describe('law tracker: AI triage parsing (minimum-wage fixture)', () => {
  it('turns the fixture response into a pending wage proposal tied to its page', () => {
    const out = parseTriageResponse(AI_JSON, NOTICE, 'TS');
    expect(out.relevant).toBe(true);
    expect(out.proposals).toHaveLength(1);
    const p = out.proposals[0];
    expect(p.status).toBe('PENDING');
    expect(p.changeType).toBe('VDA');
    expect(p.effectiveDate).toBe('2026-04-01');
    expect(p.stateCodes).toEqual(['TS']);
    expect(p.sourcePage).toBe(2); // corrected from the model's claim of page 1
    const rows = (p.payload as any).rows;
    expect(rows).toHaveLength(3); // the invalid "XX" row is dropped
    expect(rows[0]).toMatchObject({
      stateCode: 'TS',
      skillCategory: 'UNSKILLED',
      zone: 'Zone I',
      monthlyWage: 12450,
      effectiveFrom: '2026-04-01',
      rateType: 'TOTAL',
    });
    expect(rows[1].skillCategory).toBe('SEMI_SKILLED');
    expect(p.warnings).toContain('1 wage row(s) could not be read');
  });

  it('downgrades to needs-reading when the quote is not in the document', () => {
    const fake = JSON.parse(AI_JSON);
    fake.changes[0].sourceQuote =
      'minimum wages are hereby doubled for all employees across the state';
    const p = parseTriageResponse(JSON.stringify(fake), NOTICE, 'TS')
      .proposals[0];
    expect(p.confidence).toBeLessThan(MIN_CONFIDENCE);
    expect(p.status).toBe('NEEDS_READING');
    expect(p.payload).toBeNull();
    expect(p.warnings).toContain('Quoted passage not found in the document');
  });

  it('keeps low-confidence items as summary-only needs-reading', () => {
    const low = JSON.parse(AI_JSON);
    low.changes[0].confidence = 0.3;
    const p = parseTriageResponse(JSON.stringify(low), NOTICE, 'TS')
      .proposals[0];
    expect(p.status).toBe('NEEDS_READING');
    expect(p.payload).toBeNull();
    expect(p.summary).toBeTruthy();
  });

  it('handles irrelevant documents and invalid JSON', () => {
    expect(
      parseTriageResponse(
        '{"relevant":false,"summary":"Tender notice","changes":[]}',
        NOTICE,
        null,
      ),
    ).toEqual({ relevant: false, summary: 'Tender notice', proposals: [] });
    const bad = parseTriageResponse('not json', NOTICE, 'TS');
    expect(bad.proposals[0].status).toBe('NEEDS_READING');
  });

  it('locates quotes across formatting differences', () => {
    expect(
      locateQuote(
        NOTICE,
        'Revision of   Variable Dearness Allowance for the period',
      ),
    ).toEqual({ found: true, page: 1 });
  });
});

/* ───────── Service with a scripted database ───────── */

type Handler = [RegExp, (params: any[]) => any];
function fakeDs(handlers: Handler[]) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    for (const [re, fn] of handlers) if (re.test(sql)) return fn(params);
    return [];
  });
  const manager = { query };
  const ds: any = {
    query,
    transaction: jest.fn(async (cb: any) => cb(manager)),
  };
  return { ds, calls, manager };
}

function makeService(
  ds: any,
  opts: { aiReady?: boolean; aiContent?: string } = {},
) {
  const ai = {
    isReady: jest.fn().mockResolvedValue(opts.aiReady ?? true),
    completeWithTracking: jest.fn().mockResolvedValue(
      opts.aiContent
        ? {
            content: opts.aiContent,
            model: 'gpt-4.1-mini',
            promptTokens: 1,
            completionTokens: 1,
          }
        : null,
    ),
  };
  const minWages = {
    insertRevisionRows: jest
      .fn()
      .mockResolvedValue({ inserted: ['mw-1', 'mw-2', 'mw-3'], skipped: 0 }),
  };
  const email = {
    sendNotificationMail: jest.fn().mockResolvedValue({ ok: true }),
  };
  const cronLock = { runExclusive: jest.fn((_n: string, fn: any) => fn()) };
  const config = {
    get: jest.fn((k: string) =>
      k === 'LAW_TRACKER_ENABLED' ? 'true' : undefined,
    ),
  };
  const svc = new LawTrackerService(
    ds,
    ai as any,
    minWages as any,
    email as any,
    cronLock as any,
    config as any,
  );
  svc.sleep = jest.fn().mockResolvedValue(undefined);
  return { svc, ai, minWages, email };
}

const fetched = (body: string | Buffer, contentType = 'text/plain') => ({
  status: 200,
  notModified: false,
  body: Buffer.from(body),
  contentType,
  etag: '"e1"',
  lastModified: null,
  finalUrl: 'https://labour.telangana.gov.in/docs/go-999.pdf',
});

describe('law tracker: dedup by hash', () => {
  it('marks a document already stored under another URL as DUPLICATE without re-reading it', async () => {
    const { ds, calls } = fakeDs([
      [
        /SELECT id FROM law_source_items WHERE doc_hash/,
        () => [{ id: 'first-item' }],
      ],
    ]);
    const { svc } = makeService(ds);
    const out = await svc.storeContent('second-item', fetched(NOTICE) as any);
    expect(out).toBe('DUPLICATE');
    const upd = calls.find((c) => /SET status='DUPLICATE'/.test(c.sql))!;
    expect(upd.params).toEqual([
      'second-item',
      sha256(Buffer.from(NOTICE)),
      'first-item',
    ]);
    expect(calls.some((c) => /text_content=\$7/.test(c.sql))).toBe(false);
  });

  it('treats a unique-index race on doc_hash as a duplicate', async () => {
    let first = true;
    const { ds, calls } = fakeDs([
      [
        /SELECT id FROM law_source_items WHERE doc_hash=\$1 AND status <> 'DUPLICATE' AND id <> \$2/,
        () => [],
      ],
      [
        /text_content=\$7/,
        () => {
          if (first) {
            first = false;
            throw Object.assign(new Error('dup'), { code: '23505' });
          }
        },
      ],
      [
        /SELECT id FROM law_source_items WHERE doc_hash=\$1 AND status <> 'DUPLICATE' LIMIT 1/,
        () => [{ id: 'winner' }],
      ],
    ]);
    const { svc } = makeService(ds);
    expect(await svc.storeContent('loser', fetched(NOTICE) as any)).toBe(
      'DUPLICATE',
    );
    expect(
      calls.some(
        (c) => /SET status='DUPLICATE'/.test(c.sql) && c.params[2] === 'winner',
      ),
    ).toBe(true);
  });

  it('stores bytes, hash and text for a new document', async () => {
    const { ds, calls } = fakeDs([]);
    const { svc } = makeService(ds);
    expect(await svc.storeContent('item-1', fetched(NOTICE) as any)).toBe(
      'STORED',
    );
    const upd = calls.find((c) => /text_content=\$7/.test(c.sql))!;
    expect(upd.params[1]).toBe(sha256(Buffer.from(NOTICE)));
    expect(upd.params[6]).toContain('Variable Dearness Allowance');
  });

  it('records a first listing as baseline and only later links as NEW, skipping off-list hosts', async () => {
    const { ds, calls } = fakeDs([
      [/INSERT INTO law_source_items/, () => [{ id: 'x' }]],
    ]);
    const { svc } = makeService(ds);
    svc.fetchDeps = {
      resolve: publicDns,
      fetchImpl: jest.fn(async (url: string) =>
        /robots/.test(url)
          ? response('', { status: 404 })
          : response(fx('listing.html'), {
              headers: { 'content-type': 'text/html' },
            }),
      ) as any,
    };
    const src: any = {
      id: 's1',
      code: 'TS_LABOUR',
      label: 'TS',
      url: 'https://labour.telangana.gov.in/',
      kind: 'LISTING',
      state_code: 'TS',
      etag: null,
      last_modified: null,
      baseline_done: false,
    };
    const ctx: any = { extraHosts: [], robots: new Map(), lastHit: new Map() };
    expect(await svc.checkSource(src, ctx)).toBe(0);
    const inserts = calls.filter((c) =>
      /INSERT INTO law_source_items/.test(c.sql),
    );
    expect(inserts.length).toBe(2);
    expect(inserts.every((c) => c.params[4] === 'BASELINE')).toBe(true);
    expect(inserts.some((c) => /evil/.test(c.params[2]))).toBe(false);

    calls.length = 0;
    expect(await svc.checkSource({ ...src, baseline_done: true }, ctx)).toBe(2);
    expect(
      calls
        .filter((c) => /INSERT INTO law_source_items/.test(c.sql))
        .every((c) => c.params[4] === 'NEW'),
    ).toBe(true);
  });
});

describe('law tracker: AI off', () => {
  it('keeps items stored with no summary and never calls the model', async () => {
    const { ds, calls } = fakeDs([
      [
        /SELECT id FROM law_source_items WHERE status IN/,
        () => [{ id: 'i1' }, { id: 'i2' }],
      ],
    ]);
    const { svc, ai } = makeService(ds, { aiReady: false });
    expect(await svc.triagePending()).toEqual({ triaged: 0, aiOff: true });
    expect(ai.completeWithTracking).not.toHaveBeenCalled();
    const upd = calls.find((c) => /SET status='AWAITING_AI'/.test(c.sql))!;
    expect(upd.params[0]).toEqual(['i1', 'i2']);
    expect(calls.some((c) => /ai_summary/.test(c.sql))).toBe(false);
    expect(calls.some((c) => /law_change_proposals/.test(c.sql))).toBe(false);
  });
});

describe('law tracker: nothing applied without approval', () => {
  const item = {
    id: 'i1',
    url: 'https://labour.telangana.gov.in/docs/go-999.pdf',
    title: 'G.O. 999',
    text_content: NOTICE,
    source_label: 'TS Labour',
    state_code: 'TS',
  };

  it('triage only queues proposals — no minimum-wage writes, no CRM mail', async () => {
    const { ds, calls } = fakeDs([
      [/FROM law_source_items i JOIN law_sources s/, () => [item]],
    ]);
    const { svc, minWages, email } = makeService(ds, { aiContent: AI_JSON });
    expect(await svc.triageItem('i1')).toBe(true);
    expect(minWages.insertRevisionRows).not.toHaveBeenCalled();
    expect(email.sendNotificationMail).not.toHaveBeenCalled();
    expect(calls.some((c) => /minimum_wages/i.test(c.sql))).toBe(false);
    const ins = calls.find((c) =>
      /INSERT INTO law_change_proposals/.test(c.sql),
    )!;
    expect(ins.params[2]).toBe('PENDING');
    expect(JSON.parse(ins.params[11]).rows).toHaveLength(3);
    expect(
      calls.find((c) => /UPDATE law_source_items SET status=\$2/.test(c.sql))!
        .params[1],
    ).toBe('TRIAGED');
  });

  const proposalRow = (over: any = {}) => ({
    id: 'p1',
    status: 'PENDING',
    change_type: 'VDA',
    eff: '2026-04-01',
    title: 'TS VDA',
    summary: 's',
    state_codes: ['TS'],
    source_url: item.url,
    ai_payload: {
      rows: [
        {
          stateCode: 'TS',
          skillCategory: 'UNSKILLED',
          zone: 'Zone I',
          rateType: 'TOTAL',
          monthlyWage: 12450,
          effectiveFrom: '2026-04-01',
        },
      ],
    },
    ...over,
  });

  it('approval writes wage rows through MinimumWageService and notifies CRMs', async () => {
    const { ds, calls } = fakeDs([
      [/FOR UPDATE OF p/, () => [proposalRow()]],
      [
        /assigned_crm_id/,
        () => [{ email: 'crm1@example.com' }, { email: 'crm2@example.com' }],
      ],
    ]);
    const { svc, minWages, email } = makeService(ds);
    const out = await svc.approve('p1', { note: 'checked' }, { id: 'admin-1' });
    expect(minWages.insertRevisionRows).toHaveBeenCalledTimes(1);
    const [rows, opts, manager] = minWages.insertRevisionRows.mock.calls[0];
    expect(rows[0]).toMatchObject({
      stateCode: 'TS',
      monthlyWage: 12450,
      effectiveFrom: '2026-04-01',
    });
    expect(opts.source).toBe(item.url);
    expect(manager).toBeDefined(); // same transaction as the approval
    expect(out).toMatchObject({
      ok: true,
      minimumWageIds: ['mw-1', 'mw-2', 'mw-3'],
      notifiedCrms: 2,
    });
    expect(email.sendNotificationMail.mock.calls[0][0]).toEqual([
      'crm1@example.com',
      'crm2@example.com',
    ]);
    expect(
      calls.find((c) => /SET status='APPROVED'/.test(c.sql))!.params[5],
    ).toBe('admin-1');
  });

  it('edit-then-approve uses the corrected rows, not the AI ones', async () => {
    const { ds } = fakeDs([[/FOR UPDATE OF p/, () => [proposalRow()]]]);
    const { svc, minWages } = makeService(ds);
    await svc.approve('p1', {
      wageRows: [
        {
          stateCode: 'ts',
          skillCategory: 'SKILLED',
          monthlyWage: 14060,
        } as any,
      ],
      effectiveDate: '2026-04-01',
    });
    expect(minWages.insertRevisionRows.mock.calls[0][0]).toEqual([
      expect.objectContaining({
        stateCode: 'TS',
        skillCategory: 'SKILLED',
        monthlyWage: 14060,
        effectiveFrom: '2026-04-01',
      }),
    ]);
  });

  it('register/checklist changes become a content change request, never a code or data edit', async () => {
    const { ds, calls } = fakeDs([
      [
        /FOR UPDATE OF p/,
        () => [
          proposalRow({
            change_type: 'REGISTER_FORM',
            ai_payload: { description: 'Form XII gains a column' },
          }),
        ],
      ],
      [/INSERT INTO law_content_change_requests/, () => [{ id: 'ccr-1' }]],
    ]);
    const { svc, minWages } = makeService(ds);
    const out = await svc.approve('p1', {});
    expect(minWages.insertRevisionRows).not.toHaveBeenCalled();
    expect(out).toMatchObject({ contentChangeRequestId: 'ccr-1' });
    expect(
      calls.find((c) => /INSERT INTO law_content_change_requests/.test(c.sql))!
        .params[1],
    ).toBe('REGISTER');
  });

  it('refuses to approve twice and rejects without applying', async () => {
    const { ds } = fakeDs([
      [/FOR UPDATE OF p/, () => [proposalRow({ status: 'APPROVED' })]],
      [/SET status='REJECTED'/, () => [[{ id: 'p1' }], 1]],
    ]);
    const { svc, minWages } = makeService(ds);
    await expect(svc.approve('p1', {})).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(svc.reject('p1', { note: 'not applicable' })).resolves.toEqual(
      { ok: true },
    );
    expect(minWages.insertRevisionRows).not.toHaveBeenCalled();
  });

  it('a needs-reading wage proposal cannot be approved without entered rows', async () => {
    const { ds } = fakeDs([
      [
        /FOR UPDATE OF p/,
        () => [proposalRow({ status: 'NEEDS_READING', ai_payload: null })],
      ],
    ]);
    const { svc } = makeService(ds);
    await expect(svc.approve('p1', {})).rejects.toThrow(/wage rows/);
  });

  it('reads UPDATE row counts from the driver shape', () => {
    expect(affectedRows([[], 0])).toBe(0);
    expect(affectedRows([[{ id: 1 }], 1])).toBe(1);
    expect(affectedRows([{ id: 1 }])).toBe(1);
  });
});

/* ───────── Effective-dated versioning ───────── */

describe('law tracker: minimum wages are versioned, never overwritten', () => {
  function repoWith(existing: any[]) {
    const qb: any = {
      where: () => qb,
      andWhere: () => qb,
      getMany: jest.fn().mockResolvedValue(existing),
    };
    return {
      createQueryBuilder: () => qb,
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => ({ ...x, id: 'new-row' })),
    };
  }
  const row = {
    stateCode: 'TS',
    skillCategory: 'UNSKILLED',
    zone: 'Zone I',
    rateType: 'TOTAL' as const,
    monthlyWage: 12450,
    effectiveFrom: '2026-04-01',
  };

  it('adds a new effective-dated row that still needs CRM publication', async () => {
    const repo = repoWith([]);
    const svc = new MinimumWageService(repo as any);
    const out = await svc.insertRevisionRows([row], {
      source: 'https://labour.telangana.gov.in/x.pdf',
    });
    expect(out).toEqual({ inserted: ['new-row'], skipped: 0 });
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(repo.save.mock.calls[0][0]).toMatchObject({
      effectiveFrom: '2026-04-01',
      effectiveTo: null,
      publicationRequired: true,
      monthlyWage: 12450,
    });
  });

  it('skips an identical row and refuses to overwrite a different rate for the same date', async () => {
    const same = repoWith([{ id: 'old', monthlyWage: 12450, dailyWage: null }]);
    expect(
      await new MinimumWageService(same as any).insertRevisionRows([row], {}),
    ).toEqual({ inserted: [], skipped: 1 });
    expect(same.save).not.toHaveBeenCalled();

    const diff = repoWith([{ id: 'old', monthlyWage: 12000, dailyWage: null }]);
    await expect(
      new MinimumWageService(diff as any).insertRevisionRows([row], {}),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(diff.save).not.toHaveBeenCalled();
  });

  it('validates rows before writing', async () => {
    const repo = repoWith([]);
    const svc = new MinimumWageService(repo as any);
    await expect(
      svc.insertRevisionRows([{ ...row, effectiveFrom: '2026-02-30' }], {}),
    ).rejects.toThrow(/YYYY-MM-DD/);
    await expect(
      svc.insertRevisionRows([{ ...row, monthlyWage: 0 }], {}),
    ).rejects.toThrow(/positive/);
    expect(repo.save).not.toHaveBeenCalled();
  });
});

/* ───────── DTO through the real global pipe ───────── */

describe('law tracker: approve DTO survives the global ValidationPipe', () => {
  const meta: ArgumentMetadata = { type: 'body', metatype: ApproveProposalDto };
  it('keeps edited wage rows as objects', async () => {
    const out = await createGlobalValidationPipe().transform(
      {
        note: 'ok',
        wageRows: [
          {
            stateCode: 'TS',
            skillCategory: 'SKILLED',
            zone: 'Zone II',
            monthlyWage: 13520,
            effectiveFrom: '2026-04-01',
          },
        ],
      },
      meta,
    );
    expect(out.wageRows[0]).toMatchObject({
      stateCode: 'TS',
      zone: 'Zone II',
      monthlyWage: 13520,
    });
  });
  it('rejects unknown fields', async () => {
    await expect(
      createGlobalValidationPipe().transform({ apply: true }, meta),
    ).rejects.toBeDefined();
  });
});
