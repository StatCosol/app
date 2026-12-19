import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AI_REPLY_TIMEOUT_MS, AiCoreService } from './ai-core.service';
import { AiConfigurationEntity } from './entities/ai-configuration.entity';
import { AiCostTrackingService } from './ai-cost-tracking.service';
import { ConfigService } from '@nestjs/config';

describe('AiCoreService', () => {
  let service: AiCoreService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AiCoreService,
        {
          provide: getRepositoryToken(AiConfigurationEntity),
          useValue: {
            find: jest.fn().mockResolvedValue([]),
            findOne: jest.fn().mockResolvedValue(null),
          },
        },
        { provide: AiCostTrackingService, useValue: { track: jest.fn() } },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(
              (_key: string, defaultValue?: unknown) => defaultValue,
            ),
          },
        },
      ],
    }).compile();

    service = module.get<AiCoreService>(AiCoreService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});

jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation((opts: { apiKey: string }) => ({
    apiKey: opts.apiKey,
    models: { retrieve: jest.fn().mockResolvedValue({ id: 'test-model' }) },
    chat: {
      completions: { create: jest.fn().mockResolvedValue({ choices: [] }) },
    },
  })),
}));

// Fake keys built at runtime so they never look like credentials in source.
const fakeOpenAiKey = (tag: string) => ['sk', tag, 'x'.repeat(24)].join('-');
const LEGACY_KEY = fakeOpenAiKey('legacy');
const NEW_KEY = fakeOpenAiKey('new');

describe('AiCoreService API key handling', () => {
  function build(stored: string) {
    const config: any = {
      isActive: true,
      apiKeyEncrypted: stored,
      modelName: 'gpt-4.1-mini',
    };
    const repo = {
      findOne: jest.fn().mockResolvedValue(config),
      save: jest.fn(async (c) => c),
      create: jest.fn((c) => c),
    };
    const svc = new AiCoreService(
      repo as any,
      { logUsage: jest.fn() } as any,
      { get: (_k: string, d?: unknown) => d } as any,
    );
    const errors = jest
      .spyOn((svc as any).logger, 'error')
      .mockImplementation(() => undefined);
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
    return { svc, repo, config, errors };
  }

  it('treats an undecryptable key as unavailable instead of sending the ciphertext', async () => {
    const { svc, errors } = build(Buffer.alloc(48, 7).toString('base64'));
    await expect(svc.isReady()).resolves.toBe(false);
    await expect(svc.complete('s', 'u')).resolves.toBeNull();
    const OpenAI = jest.requireMock('openai').default;
    expect(OpenAI).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledTimes(1); // logged once, not per call
  });

  it('encrypts a legacy plaintext sk- key once and uses it', async () => {
    const plain = LEGACY_KEY;
    const { svc, repo, config } = build(plain);
    await expect(svc.isReady()).resolves.toBe(true);
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(config.apiKeyEncrypted).not.toBe(plain);
    expect(config.apiKeyEncrypted).not.toContain('sk-');
    const OpenAI = jest.requireMock('openai').default;
    expect(OpenAI).toHaveBeenLastCalledWith({
      apiKey: plain,
      timeout: AI_REPLY_TIMEOUT_MS,
    });
  });

  it('decrypts a key saved through updateConfig', async () => {
    const { svc, repo } = build('');
    repo.findOne.mockResolvedValue(null);
    const saved = await svc.updateConfig({ apiKey: NEW_KEY });
    repo.findOne.mockResolvedValue({ ...saved, isActive: true });
    await expect(svc.isReady()).resolves.toBe(true);
    const OpenAI = jest.requireMock('openai').default;
    expect(OpenAI).toHaveBeenLastCalledWith({
      apiKey: NEW_KEY,
      timeout: AI_REPLY_TIMEOUT_MS,
    });
  });

  it('preserves the exact stored key when only model settings change', async () => {
    const { svc, config } = build('');
    await svc.updateConfig({ apiKey: NEW_KEY });
    const encrypted = config.apiKeyEncrypted;
    await svc.updateConfig({ modelName: 'gpt-4o-mini' });
    expect(config.apiKeyEncrypted).toBe(encrypted);
    await svc.isReady();
    expect(jest.requireMock('openai').default).toHaveBeenLastCalledWith({
      apiKey: NEW_KEY,
      timeout: AI_REPLY_TIMEOUT_MS,
    });
  });

  it.each(['password123', 'sk-...masked', '', 'sk-short'])(
    'rejects invalid replacement without saving: %s',
    async (apiKey) => {
      const { svc, repo, config } = build(LEGACY_KEY);
      await expect(
        svc.updateConfig({ apiKey, modelName: 'changed' }),
      ).rejects.toThrow('complete OpenAI secret key');
      expect(repo.save).not.toHaveBeenCalled();
      expect(config.apiKeyEncrypted).toBe(LEGACY_KEY);
      expect(config.modelName).toBe('gpt-4.1-mini');
    },
  );

  it('keeps the existing configuration if OpenAI rejects a replacement', async () => {
    const { svc, repo, config } = build(LEGACY_KEY);
    jest.requireMock('openai').default.mockImplementationOnce(() => ({
      chat: {
        completions: { create: jest.fn().mockRejectedValue({ status: 401 }) },
      },
    }));
    await expect(
      svc.updateConfig({ apiKey: NEW_KEY, modelName: 'changed' }),
    ).rejects.toThrow('existing configuration was not changed');
    expect(repo.save).not.toHaveBeenCalled();
    expect(config.apiKeyEncrypted).toBe(LEGACY_KEY);
    expect(config.modelName).toBe('gpt-4.1-mini');
  });

  it('accepts an inference-only key without requesting Models Read', async () => {
    const { svc, repo, config } = build(LEGACY_KEY);
    const retrieve = jest.fn().mockRejectedValue({ status: 403 });
    const create = jest
      .fn()
      .mockResolvedValue({ choices: [{ message: { content: 'OK' } }] });
    jest.requireMock('openai').default.mockImplementationOnce(() => ({
      models: { retrieve },
      chat: { completions: { create } },
    }));
    await svc.updateConfig({ apiKey: NEW_KEY, modelName: 'gpt-4o-mini' });
    expect(retrieve).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      max_tokens: 16,
    });
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(config.apiKeyEncrypted).not.toBe(LEGACY_KEY);
  });

  it.each([403, 404, 429, 500])(
    'preserves configuration when inference validation fails with %s',
    async (status) => {
      const { svc, repo, config } = build(LEGACY_KEY);
      jest.requireMock('openai').default.mockImplementationOnce(() => ({
        chat: {
          completions: { create: jest.fn().mockRejectedValue({ status }) },
        },
      }));
      await expect(
        svc.updateConfig({ apiKey: NEW_KEY, modelName: 'changed' }),
      ).rejects.toThrow('existing configuration was not changed');
      expect(repo.save).not.toHaveBeenCalled();
      expect(config.apiKeyEncrypted).toBe(LEGACY_KEY);
      expect(config.modelName).toBe('gpt-4.1-mini');
    },
  );

  it('sends images as vision content parts', async () => {
    const { svc } = build(LEGACY_KEY);
    await svc.isReady();
    const client = (svc as any).openaiClient;
    client.chat.completions.create.mockResolvedValue({
      choices: [{ message: { content: '{}' } }],
      model: 'm',
      usage: {},
    });
    await svc.complete('s', 'u', { images: ['data:image/png;base64,AA'] });
    const msg = client.chat.completions.create.mock.calls[0][0].messages[1];
    expect(msg.content[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,AA', detail: 'high' },
    });
  });
});
