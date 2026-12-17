import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import OpenAI from 'openai';
import * as crypto from 'crypto';
import { AiConfigurationEntity } from './entities/ai-configuration.entity';
import { AiCostTrackingService } from './ai-cost-tracking.service';
import { AiFailureKind, aiFailureKind } from './ai-failure';
import { DEV_AI_ENCRYPTION_PASSPHRASE } from '../config/runtime.constants';

/**
 * Longest wait for one reply, retried twice by the client. Its own default is
 * ten minutes, which kept a user, and every queued check, waiting half an hour
 * when the provider stopped answering.
 */
export const AI_REPLY_TIMEOUT_MS = 60_000;

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

function deriveEncryptionKey(raw: string, isProd = false): Buffer {
  if (!raw) {
    if (isProd) {
      throw new Error(
        'AI_ENCRYPTION_KEY environment variable must be set in production',
      );
    }
    // Fallback key for local dev/test only
    return crypto.scryptSync(DEV_AI_ENCRYPTION_PASSPHRASE, 'salt', 32);
  }
  // Accept hex-encoded 32-byte key or derive from passphrase
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  return crypto.scryptSync(raw, 'statco-ai', 32);
}

function encrypt(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Format: base64(iv + tag + ciphertext)
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

function decrypt(encoded: string, key: Buffer): string {
  const buf = Buffer.from(encoded, 'base64');
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const enc = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString(
    'utf8',
  );
}

export interface AiCompletionResult {
  content: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

@Injectable()
export class AiCoreService {
  private readonly logger = new Logger(AiCoreService.name);
  private openaiClient: OpenAI | null = null;
  private cachedConfig: AiConfigurationEntity | null = null;
  private readonly encryptionKey: Buffer;
  private keyErrorLogged = false;

  constructor(
    @InjectRepository(AiConfigurationEntity)
    private readonly configRepo: Repository<AiConfigurationEntity>,
    private readonly costTracking: AiCostTrackingService,
    private readonly _config: ConfigService,
  ) {
    this.encryptionKey = deriveEncryptionKey(
      _config.get<string>('AI_ENCRYPTION_KEY', ''),
      _config.get<string>('NODE_ENV', '') === 'production',
    );
  }

  async getConfig(): Promise<AiConfigurationEntity | null> {
    if (this.cachedConfig) return this.cachedConfig;
    const config = await this.configRepo.findOne({ where: { isActive: true } });
    this.cachedConfig = config;
    return config;
  }

  async updateConfig(
    updates: Partial<{
      provider: string;
      modelName: string;
      apiKey: string;
      temperature: number;
      maxTokens: number;
    }>,
  ): Promise<AiConfigurationEntity> {
    let config = await this.configRepo.findOne({ where: { isActive: true } });
    if (!config) {
      config = this.configRepo.create({
        provider: 'openai',
        modelName: 'gpt-4.1-mini',
      });
    }
    let replacementKey: string | undefined;
    if (updates.apiKey !== undefined) {
      replacementKey =
        typeof updates.apiKey === 'string' ? updates.apiKey.trim() : '';
      if (!/^sk-[A-Za-z0-9_-]{16,}$/.test(replacementKey)) {
        throw new BadRequestException(
          'Enter a complete OpenAI secret key. The existing key was not changed.',
        );
      }
      try {
        const candidate = new OpenAI({
          apiKey: replacementKey,
          maxRetries: 0,
          timeout: 15000,
        });
        // Test the inference permission used by StatCo, not Models Read.
        // Fixed synthetic text only; no audit evidence is sent by this probe.
        await candidate.chat.completions.create({
          model: updates.modelName || config.modelName,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
          max_tokens: 16,
        });
      } catch (error: any) {
        const reason =
          error?.status === 401
            ? 'OpenAI rejected the new key.'
            : error?.status === 404
              ? 'The selected model is unavailable to this key.'
              : 'Could not verify the new key and model with OpenAI.';
        throw new BadRequestException(
          `${reason} The existing configuration was not changed.`,
        );
      }
    }
    if (updates.provider) config.provider = updates.provider;
    if (updates.modelName) config.modelName = updates.modelName;
    if (replacementKey)
      config.apiKeyEncrypted = encrypt(replacementKey, this.encryptionKey);
    if (updates.temperature !== undefined)
      config.temperature = updates.temperature;
    if (updates.maxTokens !== undefined) config.maxTokens = updates.maxTokens;

    const saved = await this.configRepo.save(config);
    this.cachedConfig = null;
    this.openaiClient = null; // force re-init
    return saved;
  }

  private async getClient(): Promise<OpenAI | null> {
    if (this.openaiClient) return this.openaiClient;
    const config = await this.getConfig();
    if (!config?.apiKeyEncrypted) {
      this.logger.warn('No AI API key configured. AI features unavailable.');
      return null;
    }
    let apiKey: string;
    try {
      apiKey = decrypt(config.apiKeyEncrypted, this.encryptionKey);
    } catch {
      // A key saved before encryption existed is plaintext ("sk-..."):
      // encrypt it once and use it. Anything else is ciphertext we cannot
      // read (wrong/rotated AI_ENCRYPTION_KEY) and must never be sent to
      // OpenAI as if it were a key.
      if (/^sk-[A-Za-z0-9_-]{16,}$/.test(config.apiKeyEncrypted)) {
        apiKey = config.apiKeyEncrypted;
        await this.reencryptLegacyKey(config, apiKey);
      } else {
        if (!this.keyErrorLogged) {
          this.logger.error(
            'Stored AI API key cannot be decrypted (AI_ENCRYPTION_KEY changed or missing?). ' +
              'AI features are unavailable until the key is saved again in AI settings.',
          );
          this.keyErrorLogged = true;
        }
        return null;
      }
    }
    this.keyErrorLogged = false;
    this.openaiClient = new OpenAI({ apiKey, timeout: AI_REPLY_TIMEOUT_MS });
    return this.openaiClient;
  }

  private async reencryptLegacyKey(
    config: AiConfigurationEntity,
    plaintext: string,
  ): Promise<void> {
    try {
      config.apiKeyEncrypted = encrypt(plaintext, this.encryptionKey);
      await this.configRepo.save(config);
      this.logger.warn('Legacy plaintext AI API key was encrypted at rest.');
    } catch (e) {
      // Still usable this run; it will be retried on the next restart.
      this.logger.warn(
        `Could not encrypt legacy AI API key: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * One JSON-mode completion. `images` (data: URLs) are sent as vision input
   * alongside the user prompt.
   */
  async complete(
    systemPrompt: string,
    userPrompt: string,
    // report.failure is filled in when the provider call itself fails, so a
    // caller can tell "the AI account needs attention" from "try again".
    opts: {
      images?: string[];
      maxTokens?: number;
      report?: { failure?: AiFailureKind };
    } = {},
  ): Promise<AiCompletionResult | null> {
    const client = await this.getClient();
    const config = await this.getConfig();
    if (!client || !config) return null;

    const userContent: OpenAI.Chat.Completions.ChatCompletionUserMessageParam['content'] =
      opts.images?.length
        ? [
            { type: 'text', text: userPrompt },
            ...opts.images.map((url) => ({
              type: 'image_url' as const,
              image_url: { url, detail: 'high' as const },
            })),
          ]
        : userPrompt;

    try {
      const response = await client.chat.completions.create({
        model: config.modelName,
        temperature: Number(config.temperature) || 0.3,
        max_tokens: opts.maxTokens || config.maxTokens || 2000,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
        response_format: { type: 'json_object' },
      });

      return {
        content: response.choices[0]?.message?.content || '{}',
        model: response.model,
        promptTokens: response.usage?.prompt_tokens || 0,
        completionTokens: response.usage?.completion_tokens || 0,
      };
    } catch (err: any) {
      this.logger.error(
        `AI completion failed: status=${err?.status} code=${err?.code} type=${err?.type}`,
      );
      if (opts.report) opts.report.failure = aiFailureKind(err);
      return null;
    }
  }

  /** Complete with automatic cost tracking */
  async completeWithTracking(
    systemPrompt: string,
    userPrompt: string,
    context?: { clientId?: string; userId?: string; module?: string },
    opts: {
      images?: string[];
      maxTokens?: number;
      report?: { failure?: AiFailureKind };
    } = {},
  ): Promise<AiCompletionResult | null> {
    const result = await this.complete(systemPrompt, userPrompt, opts);
    if (result) {
      this.costTracking
        .logUsage({
          clientId: context?.clientId,
          userId: context?.userId,
          module: context?.module ?? 'general',
          model: result.model,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
        })
        .catch((err) => this.logger.warn('Cost tracking log failed', err));
    }
    return result;
  }

  /**
   * One chat turn with function calling (used by Ask StatCo). Returns the
   * assistant message — which may ask for tool calls — or null when AI is
   * unavailable or the call fails. Cost is tracked like completeWithTracking.
   */
  async chatWithTools(
    messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[],
    tools: OpenAI.Chat.Completions.ChatCompletionTool[],
    context?: { clientId?: string; userId?: string; module?: string },
    // Filled in when the provider call fails, so the caller can tell a user
    // "the AI account needs attention" apart from "try again in a moment".
    report?: { failure?: AiFailureKind },
  ): Promise<{
    message: OpenAI.Chat.Completions.ChatCompletionMessage;
    model: string;
    promptTokens: number;
    completionTokens: number;
  } | null> {
    const client = await this.getClient();
    const config = await this.getConfig();
    if (!client || !config) return null;
    try {
      const response = await client.chat.completions.create({
        model: config.modelName,
        temperature: 0.2,
        max_tokens: Math.min(config.maxTokens || 1200, 1200),
        messages,
        ...(tools.length ? { tools, tool_choice: 'auto' as const } : {}),
      });
      const message = response.choices[0]?.message;
      if (!message) return null;
      const result = {
        message,
        model: response.model,
        promptTokens: response.usage?.prompt_tokens || 0,
        completionTokens: response.usage?.completion_tokens || 0,
      };
      this.costTracking
        .logUsage({
          clientId: context?.clientId,
          userId: context?.userId,
          module: context?.module ?? 'general',
          model: result.model,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
        })
        .catch((err) => this.logger.warn('Cost tracking log failed', err));
      return result;
    } catch (err: any) {
      this.logger.error(
        `AI tool chat failed: status=${err?.status} code=${err?.code}`,
      );
      if (report) report.failure = aiFailureKind(err);
      return null;
    }
  }

  /** Returns true if AI is configured and ready */
  async isReady(): Promise<boolean> {
    const config = await this.getConfig();
    if (!(config?.apiKeyEncrypted && config.isActive)) return false;
    // An undecryptable key is "not configured", not an error for callers.
    return !!(await this.getClient());
  }
}
