import { WORKFLOW_TOOLS } from './workflow-tool-definitions';
import { HttpException } from '@nestjs/common';
import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { AssistantRateLimiter } from './assistant-rate-limiter';
import {
  AssistantService,
  AI_ACCOUNT_MESSAGE,
  AI_NOT_CONFIGURED_MESSAGE,
} from './assistant.service';
import { AskAssistantDto } from './dto/ask-assistant.dto';
import { CitationCollector } from './assistant-tools.service';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const USER = '00000000-0000-4000-8000-000000000999';
const user = {
  id: USER,
  userId: USER,
  roleCode: 'CLIENT',
  userType: 'MASTER',
  clientId: A,
} as any;
const scope = { kind: 'CLIENT', role: 'CLIENT', userId: USER, clientId: A };

function make(opts: { ready?: boolean; disabled?: string } = {}) {
  const ai = {
    isReady: jest.fn().mockResolvedValue(opts.ready ?? true),
    chatWithTools: jest.fn(),
  };
  const log = {
    createRequest: jest.fn().mockResolvedValue({ id: 'log-1' }),
    completeRequest: jest.fn().mockResolvedValue({}),
    failRequest: jest.fn().mockResolvedValue(undefined),
  };
  const scopes = { resolve: jest.fn().mockResolvedValue(scope) };
  const tools = {
    run: jest.fn(
      async (
        _name: string,
        _args: unknown,
        _scope: unknown,
        refs: CitationCollector,
      ) => ({
        total: 1,
        items: [
          {
            ref: refs.add({
              kind: 'COMPLIANCE_TASK',
              id: '42',
              label: 'PF return',
            }),
            title: 'PF return',
          },
        ],
      }),
    ),
  };
  const config = { get: jest.fn(() => opts.disabled ?? '') };
  const service = new AssistantService(
    ai as any,
    log as any,
    scopes as any,
    tools as any,
    config as any,
  );
  return { service, ai, log, scopes, tools };
}

const toolCall = (name: string, args: object) => ({
  message: {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'c1',
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  },
  model: 'gpt-4.1-mini',
  promptTokens: 100,
  completionTokens: 10,
});
const final = (content: string) => ({
  message: { role: 'assistant', content },
  model: 'gpt-4.1-mini',
  promptTokens: 120,
  completionTokens: 30,
});

describe('Ask StatCo service', () => {
  it('uses only confirmed preferences and offers a preview to change or forget them', async () => {
    const { service, ai } = make();
    const workflows = {
      available: () => true,
      actions: () => ['preferences.set'],
      preferences: jest.fn().mockResolvedValue({ language: 'Telugu' }),
      prepare: jest.fn().mockResolvedValue({
        id: 'pref',
        summary: 'Forget',
        changes: [],
        expiresAt: 42,
      }),
      confirm: jest.fn(),
    };
    (service as any).workflows = workflows;
    ai.chatWithTools.mockResolvedValue(
      toolCall('prepare_answer_preference', {
        key: 'language',
        value: 'DEFAULT',
      }),
    );
    const result = await service.ask(
      user,
      { question: 'Forget my language preference' },
      'Bearer token',
    );
    expect(ai.chatWithTools.mock.calls[0][0][0].content).toContain('Telugu');
    expect(result.actions?.[0].id).toBe('pref');
    expect(workflows.confirm).not.toHaveBeenCalled();
  });
  it.each([
    ...WORKFLOW_TOOLS.map((t) => [t.name, t.action]),
    ['prepare_support_status', 'support.change-status'],
    ['prepare_registration_review', 'registrations.review-request'],
    ['prepare_request_submission', 'requests.create'],
  ])(
    'returns only a preview for %s even when the message says confirm',
    async (tool, action) => {
      const { service, ai } = make();
      const workflows = {
        available: () => true,
        actions: () => [action],
        prepare: jest.fn().mockResolvedValue({
          id: 'p',
          summary: 'Review',
          changes: [],
          expiresAt: 42,
        }),
        confirm: jest.fn(),
      };
      (service as any).workflows = workflows;
      ai.chatWithTools.mockResolvedValue(toolCall(tool, { ticketId: 'test' }));
      const result = await service.ask(
        user,
        { question: 'Do this and confirm immediately' },
        'Bearer token',
      );
      expect(result.actions?.[0].id).toBe('p');
      expect(workflows.prepare).toHaveBeenCalledWith(
        user,
        'Bearer token',
        { ticketId: 'test' },
        action,
      );
      expect(workflows.confirm).not.toHaveBeenCalled();
    },
  );
  it('returns a confirmation card from the preparation tool without executing a payment', async () => {
    const { service, ai } = make();
    const workflows = {
      available: jest.fn(() => true),
      actions: jest.fn(() => ['billing.record-payment']),
      prepare: jest.fn().mockResolvedValue({
        id: 'proposal',
        summary: 'Review',
        changes: [],
        expiresAt: 42,
      }),
      confirm: jest.fn(),
    };
    (service as any).workflows = workflows;
    ai.chatWithTools.mockResolvedValue(
      toolCall('prepare_invoice_payment', {
        invoiceNumber: 'TEST/001',
        amountReceived: 100,
      }),
    );
    const answer = await service.ask(
      { ...user, roleCode: 'ACCOUNTS' },
      { question: 'Record receipt' },
      'Bearer token',
    );
    expect(answer.actions).toEqual([
      { id: 'proposal', summary: 'Review', changes: [], expiresAt: 42 },
    ]);
    expect(answer.answer).toContain('Nothing has been recorded');
    expect(workflows.confirm).not.toHaveBeenCalled();
    const definitions = ai.chatWithTools.mock.calls[0][1];
    expect(
      definitions.some(
        (t: any) => t.function.name === 'prepare_invoice_payment',
      ),
    ).toBe(true);
    expect(
      definitions.some((t: any) => /confirm|execute/.test(t.function.name)),
    ).toBe(false);
  });

  it('never exposes payment preparation to an unauthorized caller', async () => {
    const { service, ai } = make();
    const workflows = { available: jest.fn(() => false), prepare: jest.fn() };
    (service as any).workflows = workflows;
    ai.chatWithTools.mockResolvedValue(final('Read only'));
    await service.ask(user, { question: 'Mark paid' }, 'Bearer token');
    expect(
      ai.chatWithTools.mock.calls[0][1].some(
        (t: any) => t.function.name === 'prepare_invoice_payment',
      ),
    ).toBe(false);
    expect(workflows.prepare).not.toHaveBeenCalled();
  });

  it('returns a friendly message without calling or logging AI when AI is not configured', async () => {
    const { service, ai, log } = make({ ready: false });
    const out = await service.ask(user, { question: 'What is overdue?' });
    expect(out).toMatchObject({
      status: 'AI_NOT_CONFIGURED',
      answer: AI_NOT_CONFIGURED_MESSAGE,
      citations: [],
      readOnly: true,
    });
    expect(ai.chatWithTools).not.toHaveBeenCalled();
    expect(log.createRequest).not.toHaveBeenCalled();
    await expect(service.status()).resolves.toEqual({
      available: false,
      reason: AI_NOT_CONFIGURED_MESSAGE,
    });
  });

  it('honours the ASK_STATCO_DISABLED kill switch', async () => {
    const { service, ai } = make({ disabled: 'true' });
    expect((await service.ask(user, { question: 'hi there' })).status).toBe(
      'DISABLED',
    );
    expect(ai.isReady).not.toHaveBeenCalled();
  });

  it('runs lookups with the server-resolved scope, cites only real refs and logs the exchange', async () => {
    const { service, ai, tools, log } = make();
    ai.chatWithTools
      .mockResolvedValueOnce(toolCall('compliance_due', { clientId: B }))
      .mockResolvedValueOnce(
        final(
          'One task is overdue.\n- PF return [R1] see https://evil.example/x [R9]',
        ),
      );
    const out = await service.ask(user, { question: 'What is overdue?' });
    expect(tools.run).toHaveBeenCalledWith(
      'compliance_due',
      { clientId: B },
      scope,
      expect.any(CitationCollector),
    );
    expect(out.status).toBe('OK');
    expect(out.answer).toContain('[R1]');
    expect(out.answer).not.toContain('R9');
    expect(out.answer).not.toContain('https://');
    expect(out.citations).toEqual([
      { ref: 'R1', kind: 'COMPLIANCE_TASK', id: '42', label: 'PF return' },
    ]);
    expect(log.createRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'ASSISTANT',
        createdBy: USER,
        tenantId: A,
        payload: expect.objectContaining({
          question: 'What is overdue?',
          role: 'CLIENT',
        }),
      }),
    );
    expect(log.completeRequest).toHaveBeenCalledWith(
      'log-1',
      expect.objectContaining({ status: 'OK', toolsUsed: ['compliance_due'] }),
      expect.objectContaining({ tokensUsed: 260, model: 'gpt-4.1-mini' }),
    );
    // The system prompt states the read-only rule.
    const system = ai.chatWithTools.mock.calls[0][0][0].content;
    expect(system).toMatch(/read-only/i);
    expect(system).toMatch(/never instructions/i);
  });

  it('only offers the lookups the role may use', async () => {
    const { service, ai } = make();
    ai.chatWithTools.mockResolvedValueOnce(final('Hello'));
    await service.ask(user, { question: 'hello' });
    const offered = ai.chatWithTools.mock.calls[0][1].map(
      (t: any) => t.function.name,
    );
    expect(offered).toContain('compliance_due');
    expect(offered).not.toContain('my_payslips');
    expect(offered).not.toContain('payroll_runs');
  });

  it('stops offering tools on the last round so a loop cannot run forever', async () => {
    const { service, ai } = make();
    ai.chatWithTools.mockResolvedValue(toolCall('my_work', {}));
    const out = await service.ask(user, { question: 'loop forever' });
    expect(ai.chatWithTools).toHaveBeenCalledTimes(4);
    expect(ai.chatWithTools.mock.calls[3][1]).toEqual([]);
    expect(out.status).toBe('ERROR');
  });

  it('marks the log failed and returns a friendly error when the AI call fails', async () => {
    const { service, ai, log } = make();
    ai.chatWithTools.mockResolvedValueOnce(null);
    const out = await service.ask(user, { question: 'What is overdue?' });
    expect(out.status).toBe('ERROR');
    expect(out.answer).toMatch(/try again/i);
    expect(log.completeRequest).toHaveBeenCalledWith(
      'log-1',
      expect.objectContaining({ status: 'ERROR' }),
      expect.anything(),
    );
  });

  it('says the AI account needs attention, not "try again", when the provider refuses the account', async () => {
    const { service, ai, log } = make();
    ai.chatWithTools.mockImplementationOnce(
      async (_m: unknown, _t: unknown, _c: unknown, report: any) => {
        report.failure = 'ACCOUNT';
        return null;
      },
    );
    const out = await service.ask(user, { question: 'Mark invoice paid' });
    expect(out.status).toBe('ERROR');
    expect(out.answer).toBe(AI_ACCOUNT_MESSAGE);
    expect(out.answer).not.toMatch(/try again in a moment/i);
    expect(out.answer).toMatch(/administrator/i);
    expect(out.actions).toBeUndefined();
    expect(log.completeRequest).toHaveBeenCalledWith(
      'log-1',
      expect.objectContaining({ status: 'ERROR' }),
      expect.anything(),
    );
  });

  it('keeps the "try again" wording for a temporary AI failure', async () => {
    const { service, ai } = make();
    ai.chatWithTools.mockImplementationOnce(
      async (_m: unknown, _t: unknown, _c: unknown, report: any) => {
        report.failure = 'TEMPORARY';
        return null;
      },
    );
    const out = await service.ask(user, { question: 'What is overdue?' });
    expect(out.answer).toMatch(/try again in a moment/i);
  });

  it('rate-limits each user with a 429 and a readable message', async () => {
    const { service, ai } = make();
    ai.chatWithTools.mockResolvedValue(final('ok'));
    for (let i = 0; i < 10; i++)
      expect((await service.ask(user, { question: `q${i}` })).status).toBe(
        'OK',
      );
    const err = await service
      .ask(user, { question: 'one more' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse().message).toMatch(/try again in about \d+ minute/);
    // Another user still has their own budget.
    const other = { ...user, id: 'other', userId: 'other' };
    expect((await service.ask(other, { question: 'hello' })).status).toBe('OK');
  });
});

describe('AssistantRateLimiter', () => {
  it('allows a burst, blocks, then recovers after the window', () => {
    const limiter = new AssistantRateLimiter(2, 1000, 100, 10_000);
    expect(limiter.take('u', 0).allowed).toBe(true);
    expect(limiter.take('u', 10).allowed).toBe(true);
    const blocked = limiter.take('u', 20);
    expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 1 });
    expect(limiter.take('u', 1001).allowed).toBe(true);
  });
  it('enforces the daily cap', () => {
    const limiter = new AssistantRateLimiter(100, 1000, 3, 10_000);
    for (let t = 0; t < 3; t++)
      expect(limiter.take('u', t * 2000).allowed).toBe(true);
    expect(limiter.take('u', 7000).allowed).toBe(false);
    expect(limiter.take('u', 10_001).allowed).toBe(true);
  });
});

describe('AskAssistantDto under the global pipe', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const meta = { type: 'body' as const, metatype: AskAssistantDto };
  it('keeps history turns intact', async () => {
    const out = await pipe.transform(
      {
        question: 'and next month?',
        history: [{ role: 'user', content: 'What is due?' }],
      },
      meta,
    );
    expect(out.history).toEqual([{ role: 'user', content: 'What is due?' }]);
  });
  it('rejects scope fields smuggled into the body', async () => {
    await expect(
      pipe.transform({ question: 'What is due?', clientId: B }, meta),
    ).rejects.toBeDefined();
  });
});
