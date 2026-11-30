import { Injectable, Logger } from '@nestjs/common';
import type OpenAI from 'openai';
import { AiCoreService } from '../ai/ai-core.service';
import { AiRequestLogService } from '../ai/ai-request-log.service';
import { AiCostTrackingService } from '../ai/ai-cost-tracking.service';
import { extractForClassification } from './document-text-extract';
import {
  buildSystemPrompt,
  buildUserPrompt,
  ClassificationOptions,
  parseClassification,
  suggestFromFilename,
  Suggestion,
} from './smart-upload-classifier';

export interface ClassifyInput {
  fileName: string;
  mimetype: string;
  buffer: Buffer;
}

export interface ClassifyContext {
  clientId?: string | null;
  userId?: string | null;
}

/**
 * Asks the configured model which allowed checklist item a file is.
 * The model only ever chooses; parseClassification() validates every answer
 * against the caller's own lists. When AI is off or fails, the filename
 * fallback produces an unselected hint so the user can map it by hand.
 */
@Injectable()
export class SmartUploadClassifierService {
  private readonly logger = new Logger(SmartUploadClassifierService.name);

  constructor(
    private readonly aiCore: AiCoreService,
    private readonly requestLog: AiRequestLogService,
    private readonly costTracking: AiCostTrackingService,
  ) {}

  async isAiAvailable(): Promise<boolean> {
    try {
      return await this.aiCore.isReady();
    } catch {
      return false;
    }
  }

  async classify(
    input: ClassifyInput,
    opts: ClassificationOptions,
    ctx: ClassifyContext,
    aiAvailable: boolean,
  ): Promise<Suggestion> {
    if (!aiAvailable)
      return suggestFromFilename(input.fileName, opts, 'AI is not configured');
    if (!opts.items.length)
      return suggestFromFilename(input.fileName, opts, 'No checklist items');

    const content = await extractForClassification(
      input.buffer,
      input.mimetype,
      input.fileName,
    );
    const system = buildSystemPrompt(opts, new Date());
    const user = buildUserPrompt(
      input.fileName,
      content.text,
      !!content.imageDataUrl,
    );

    const log = await this.requestLog
      .createRequest({
        module: 'DOCUMENT',
        entityType: 'SMART_UPLOAD',
        payload: {
          fileName: input.fileName,
          mode: opts.mode,
          textChars: content.text?.length ?? 0,
          image: !!content.imageDataUrl,
          allowedItems: opts.items.length,
        },
        createdBy: ctx.userId ?? undefined,
        tenantId: ctx.clientId ?? undefined,
      })
      .catch(() => null);

    let raw: string | null = null;
    let model: string | undefined;
    let tokens = 0;
    try {
      if (content.imageDataUrl) {
        const r = await this.visionComplete(
          system,
          user,
          content.imageDataUrl,
          ctx,
        );
        raw = r?.content ?? null;
        model = r?.model;
        tokens = r?.tokens ?? 0;
      }
      if (raw === null) {
        const r = await this.aiCore.completeWithTracking(system, user, {
          clientId: ctx.clientId ?? undefined,
          userId: ctx.userId ?? undefined,
          module: 'SMART_UPLOAD',
        });
        raw = r?.content ?? null;
        model = r?.model;
        tokens = (r?.promptTokens ?? 0) + (r?.completionTokens ?? 0);
      }
    } catch (err) {
      this.logger.warn(
        `Smart upload classification failed: ${(err as Error)?.message}`,
      );
      raw = null;
    }

    if (raw === null) {
      if (log)
        this.requestLog.failRequest(log.id, 'no AI reply').catch(() => {});
      return suggestFromFilename(input.fileName, opts, 'AI did not answer');
    }

    const suggestion = parseClassification(raw, opts);
    if (log)
      this.requestLog
        .completeRequest(log.id, { ...suggestion } as never, {
          confidence: suggestion.confidence,
          tokensUsed: tokens,
          model,
        })
        .catch(() => {});
    return suggestion;
  }

  /**
   * Vision call for scanned images. AiCoreService only exposes text
   * completion today, so this reaches its OpenAI client directly.
   * TODO: switch to the shared multimodal method once the document-reading
   * change lands in ai-core.service.ts.
   */
  private async visionComplete(
    system: string,
    user: string,
    imageDataUrl: string,
    ctx: ClassifyContext,
  ): Promise<{ content: string; model: string; tokens: number } | null> {
    const core = this.aiCore as unknown as {
      getClient?: () => Promise<OpenAI | null>;
    };
    if (typeof core.getClient !== 'function') return null;
    const client = await core.getClient.call(this.aiCore);
    const config = await this.aiCore.getConfig();
    if (!client || !config) return null;
    const response = await client.chat.completions.create({
      model: config.modelName,
      temperature: 0,
      max_tokens: 400,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        {
          role: 'user',
          content: [
            { type: 'text', text: user },
            {
              type: 'image_url',
              image_url: { url: imageDataUrl, detail: 'low' },
            },
          ],
        },
      ],
    });
    const promptTokens = response.usage?.prompt_tokens ?? 0;
    const completionTokens = response.usage?.completion_tokens ?? 0;
    this.costTracking
      .logUsage({
        clientId: ctx.clientId ?? undefined,
        userId: ctx.userId ?? undefined,
        module: 'SMART_UPLOAD',
        model: response.model,
        promptTokens,
        completionTokens,
      })
      .catch(() => {});
    return {
      content: response.choices[0]?.message?.content || '{}',
      model: response.model,
      tokens: promptTokens + completionTokens,
    };
  }
}
