import { createHmac } from 'node:crypto';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../auth/roles.guard';
import { normaliseE164, maskPhone } from './phone';
import { WhatsAppService, cleanTemplateParam } from './whatsapp.service';
import { WhatsAppConfig, readWhatsAppConfig } from './whatsapp.config';
import { HttpFetch } from './notification-channel';
import {
  WhatsAppNotifierService,
  consentAllows,
} from './whatsapp-notifier.service';
import { verifyMetaSignature } from './whatsapp-signature';
import {
  WhatsAppAdminController,
  WhatsAppWebhookController,
} from './whatsapp.controller';

const ON: WhatsAppConfig = {
  ...readWhatsAppConfig({}),
  enabled: true,
  phoneNumberId: '1234567890',
  accessToken: 'test-token',
  appSecret: 'app-secret',
  verifyToken: 'verify-me',
};

function httpOk(id = 'wamid.1') {
  return jest
    .fn<ReturnType<HttpFetch>, Parameters<HttpFetch>>()
    .mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id }] }),
    });
}

describe('normaliseE164', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['98765 43210', '+919876543210'],
    ['+91-98765-43210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['0091 98765 43210', '+919876543210'],
    ['+44 20 7946 0958', '+442079460958'],
  ])('%s -> %s', (raw, e164) => expect(normaliseE164(raw)).toBe(e164));

  it.each([
    null,
    '',
    '12345',
    '1234567890',
    'not a phone',
    '98765x43210',
    '+0123456789',
  ])('rejects %p', (raw) => expect(normaliseE164(raw as string)).toBeNull());

  it('masks to the last four digits', () => {
    expect(maskPhone('+919876543210')).toBe('••••3210');
  });
});

describe('WhatsAppService (Cloud API adapter)', () => {
  const msg = {
    to: '+919876543210',
    template: 't',
    language: 'en',
    bodyParams: ['a\nb'],
    linkSuffix: '/ess/payslips',
  };

  it('is a no-op when disabled: no HTTP call, no throw', async () => {
    const http = httpOk();
    const svc = new WhatsAppService(http, { ...ON, enabled: false });
    await expect(svc.sendTemplate(msg)).resolves.toEqual({
      ok: false,
      error: 'DISABLED',
      retryable: false,
    });
    expect(http).not.toHaveBeenCalled();
    expect(svc.isReady()).toBe(false);
  });

  it('is a no-op when enabled but misconfigured', async () => {
    const http = httpOk();
    const svc = new WhatsAppService(http, { ...ON, accessToken: '' });
    const res = await svc.sendTemplate(msg);
    expect(res).toMatchObject({ ok: false, error: 'NOT_CONFIGURED' });
    expect(svc.status().missing).toContain('WHATSAPP_ACCESS_TOKEN');
    expect(http).not.toHaveBeenCalled();
  });

  it('ships switched off by default', () => {
    expect(readWhatsAppConfig({}).enabled).toBe(false);
  });

  it('sends a template with body params and the link button', async () => {
    const http = httpOk('wamid.X');
    const svc = new WhatsAppService(http, ON);
    await expect(svc.sendTemplate(msg)).resolves.toEqual({
      ok: true,
      providerMessageId: 'wamid.X',
    });
    const [url, init] = http.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v21.0/1234567890/messages');
    expect(init.headers.Authorization).toBe('Bearer test-token');
    const body = JSON.parse(init.body);
    expect(body.to).toBe('919876543210');
    expect(body.template.components).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: 'a b' }] },
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: 'ess/payslips' }],
      },
    ]);
  });

  it('returns provider errors instead of throwing, retryable only for 429/5xx', async () => {
    const bad = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        error: { message: 'bad template', code: 132001 },
      }),
    });
    expect(await new WhatsAppService(bad, ON).sendTemplate(msg)).toMatchObject({
      ok: false,
      retryable: false,
    });
    const busy = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    expect(await new WhatsAppService(busy, ON).sendTemplate(msg)).toMatchObject(
      { ok: false, retryable: true },
    );
    const down = jest.fn().mockRejectedValue(new Error('ECONNRESET'));
    expect(await new WhatsAppService(down, ON).sendTemplate(msg)).toMatchObject(
      { ok: false, retryable: true },
    );
  });

  it('cleans template params (no newlines, capped)', () => {
    expect(cleanTemplateParam('x'.repeat(300)).length).toBe(120);
    expect(cleanTemplateParam('')).toBe('-');
  });
});

/** In-memory stand-in for the handful of tables the notifier touches. */
function fakeDb(opts: {
  clientEnabled?: boolean;
  users: Array<{
    id: string;
    role: string;
    mobile: string | null;
    opted_in?: boolean | null;
  }>;
  optOuts?: string[];
  claimed?: string[];
}) {
  const receipts = new Set(opts.claimed ?? []);
  const optOuts = new Set(opts.optOuts ?? []);
  const log: Array<Record<string, unknown>> = [];
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    if (sql.includes('FROM whatsapp_client_settings'))
      return [{ enabled: opts.clientEnabled ?? true }];
    if (
      sql.includes('FROM users u') &&
      sql.includes('whatsapp_user_preferences')
    )
      return opts.users
        .filter((u) => params[0].includes(u.id))
        .map((u) => ({
          ...u,
          employee_phone: null,
          opted_in: u.opted_in ?? null,
        }));
    if (sql.includes('FROM whatsapp_phone_opt_outs'))
      return params[0]
        .filter((p: string) => optOuts.has(p))
        .map((p: string) => ({ phone_e164: p }));
    if (
      sql.startsWith('INSERT INTO automation_delivery_receipts') ||
      sql.includes('INSERT INTO automation_delivery_receipts')
    ) {
      if (receipts.has(params[0])) return [];
      receipts.add(params[0]);
      return [{ delivery_key: params[0] }];
    }
    if (sql.includes('DELETE FROM automation_delivery_receipts')) {
      receipts.delete(params[0]);
      return [];
    }
    if (sql.includes('INSERT INTO whatsapp_delivery_log')) {
      log.push({
        id: `log${log.length}`,
        alert: params[0],
        user: params[2],
        status: 'SENDING',
      });
      return [{ id: `log${log.length - 1}` }];
    }
    if (sql.includes('UPDATE whatsapp_delivery_log')) {
      const row = log.find((r) => r.id === params[0]);
      if (row) row.status = sql.includes("'SENT'") ? 'SENT' : 'FAILED';
      return [];
    }
    return [];
  });
  return { ds: { query } as any, query, receipts, log };
}

describe('WhatsAppNotifierService', () => {
  const staff = { id: 'u-staff', role: 'CLIENT', mobile: '9876543210' };
  const ess = { id: 'u-ess', role: 'EMPLOYEE', mobile: '9876500000' };
  const req = (userIds: string[]) => ({
    alert: 'DOCUMENT_EXPIRY' as const,
    userIds,
    clientId: 'c1',
    params: ['Shops licence', '2026-12-31'],
    dedup: ['document-expiry', 'doc-1'],
  });

  it('does nothing (not even a query) when the channel is off', async () => {
    const db = fakeDb({ users: [staff] });
    const http = httpOk();
    const n = new WhatsAppNotifierService(
      db.ds,
      new WhatsAppService(http, { ...ON, enabled: false }),
    );
    const res = await n.notify(req([staff.id]));
    expect(res).toEqual({ sent: 0, skipped: 1, failed: 0 });
    expect(db.query).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
  });

  it('skips clients that have not been enabled', async () => {
    const db = fakeDb({ users: [staff], clientEnabled: false });
    const http = httpOk();
    const res = await new WhatsAppNotifierService(
      db.ds,
      new WhatsAppService(http, ON),
    ).notify(req([staff.id]));
    expect(res.sent).toBe(0);
    expect(http).not.toHaveBeenCalled();
  });

  it('sends to staff by default, records the send, and normalises the number', async () => {
    const db = fakeDb({ users: [staff] });
    const http = httpOk();
    const res = await new WhatsAppNotifierService(
      db.ds,
      new WhatsAppService(http, ON),
    ).notify(req([staff.id]));
    expect(res.sent).toBe(1);
    expect(JSON.parse(http.mock.calls[0][1].body).to).toBe('919876543210');
    expect(db.log).toEqual([
      expect.objectContaining({
        alert: 'DOCUMENT_EXPIRY',
        user: staff.id,
        status: 'SENT',
      }),
    ]);
  });

  it('keeps ESS employees off until they opt in', async () => {
    expect(consentAllows('EMPLOYEE', null)).toBe(false);
    expect(consentAllows('EMPLOYEE', true)).toBe(true);
    const http = httpOk();
    const off = fakeDb({ users: [ess] });
    expect(
      (
        await new WhatsAppNotifierService(
          off.ds,
          new WhatsAppService(http, ON),
        ).notify(req([ess.id]))
      ).sent,
    ).toBe(0);
    const on = fakeDb({ users: [{ ...ess, opted_in: true }] });
    expect(
      (
        await new WhatsAppNotifierService(
          on.ds,
          new WhatsAppService(http, ON),
        ).notify(req([ess.id]))
      ).sent,
    ).toBe(1);
  });

  it('always respects an opt-out (user preference or STOP on the number)', async () => {
    const http = httpOk();
    const pref = fakeDb({ users: [{ ...staff, opted_in: false }] });
    expect(
      (
        await new WhatsAppNotifierService(
          pref.ds,
          new WhatsAppService(http, ON),
        ).notify(req([staff.id]))
      ).sent,
    ).toBe(0);
    const stop = fakeDb({
      users: [{ ...ess, opted_in: true }],
      optOuts: ['+919876500000'],
    });
    expect(
      (
        await new WhatsAppNotifierService(
          stop.ds,
          new WhatsAppService(http, ON),
        ).notify(req([ess.id]))
      ).sent,
    ).toBe(0);
    expect(http).not.toHaveBeenCalled();
  });

  it('de-duplicates through the shared delivery receipts', async () => {
    const db = fakeDb({ users: [staff] });
    const http = httpOk();
    const n = new WhatsAppNotifierService(db.ds, new WhatsAppService(http, ON));
    expect((await n.notify(req([staff.id]))).sent).toBe(1);
    expect((await n.notify(req([staff.id]))).sent).toBe(0);
    expect(http).toHaveBeenCalledTimes(1);
    expect(
      db.receipts.has(n.dedupKey(['document-expiry', 'doc-1'], staff.id)),
    ).toBe(true);
  });

  it('releases the claim on a transient failure so the next run retries', async () => {
    const db = fakeDb({ users: [staff] });
    const http = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    const n = new WhatsAppNotifierService(db.ds, new WhatsAppService(http, ON));
    expect((await n.notify(req([staff.id]))).failed).toBe(1);
    expect(db.receipts.size).toBe(0);
    expect(db.log[0].status).toBe('FAILED');
  });

  it('never throws into the calling job', async () => {
    const ds = {
      query: jest.fn().mockRejectedValue(new Error('db down')),
    } as any;
    const n = new WhatsAppNotifierService(
      ds,
      new WhatsAppService(httpOk(), ON),
    );
    await expect(n.notify(req([staff.id]))).resolves.toBeDefined();
  });

  it('records STOP as an opt-out by number and for matching users', async () => {
    const query = jest.fn(async (sql: string, _params?: unknown[]) =>
      sql.includes('regexp_replace')
        ? [{ id: staff.id, mobile: staff.mobile, employee_phone: null }]
        : [],
    );
    const n = new WhatsAppNotifierService(
      { query } as any,
      new WhatsAppService(httpOk(), ON),
    );
    const res = await n.handleWebhook({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: '919876543210',
                    type: 'text',
                    text: { body: ' Stop ' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(res.optOuts).toBe(1);
    const sqls = query.mock.calls.map((c) => [c[0], c[1]]);
    expect(sqls).toContainEqual([
      expect.stringContaining('INSERT INTO whatsapp_phone_opt_outs'),
      ['+919876543210'],
    ]);
    expect(sqls).toContainEqual([
      expect.stringContaining('INSERT INTO whatsapp_user_preferences'),
      [staff.id, false, 'WHATSAPP'],
    ]);
  });
});

describe('webhook signature', () => {
  const body = Buffer.from('{"entry":[]}');
  const sig =
    'sha256=' + createHmac('sha256', 'app-secret').update(body).digest('hex');

  it('accepts the exact Meta HMAC and rejects anything else', () => {
    expect(verifyMetaSignature(body, sig, 'app-secret')).toBe(true);
    expect(verifyMetaSignature(body, sig, 'other-secret')).toBe(false);
    expect(
      verifyMetaSignature(Buffer.from('{"entry":[1]}'), sig, 'app-secret'),
    ).toBe(false);
    expect(verifyMetaSignature(body, undefined, 'app-secret')).toBe(false);
    expect(verifyMetaSignature(body, 'sha256=zz', 'app-secret')).toBe(false);
    expect(verifyMetaSignature(body, sig, '')).toBe(false);
  });

  it('controller refuses unsigned posts and only processes signed ones', async () => {
    const notifier = {
      handleWebhook: jest
        .fn()
        .mockResolvedValue({ statuses: 0, optOuts: 0, optIns: 0 }),
    } as any;
    const ctl = new WhatsAppWebhookController(
      new WhatsAppService(httpOk(), ON),
      notifier,
    );
    await expect(
      ctl.receive({ rawBody: body, body: {} }, 'sha256=00'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(notifier.handleWebhook).not.toHaveBeenCalled();
    await expect(
      ctl.receive({ rawBody: body, body: { entry: [] } }, sig),
    ).resolves.toMatchObject({ ok: true });
    expect(() => ctl.verify('subscribe', 'wrong', '123')).toThrow(
      ForbiddenException,
    );
    expect(ctl.verify('subscribe', 'verify-me', '123')).toBe('123');
  });
});

describe('admin endpoints are ADMIN only', () => {
  const guard = new RolesGuard(new Reflector());
  const ctx = (roleCode: string, handler: keyof WhatsAppAdminController) =>
    ({
      getHandler: () => WhatsAppAdminController.prototype[handler],
      getClass: () => WhatsAppAdminController,
      switchToHttp: () => ({ getRequest: () => ({ user: { roleCode } }) }),
    }) as unknown as ExecutionContext;

  it.each(['status', 'clients', 'setClient', 'deliveries', 'test'] as const)(
    '%s',
    (h) => {
      expect(guard.canActivate(ctx('ADMIN', h))).toBe(true);
      for (const role of ['CRM', 'CLIENT', 'EMPLOYEE', 'AUDITOR'])
        expect(() => guard.canActivate(ctx(role, h))).toThrow(
          ForbiddenException,
        );
    },
  );
});
