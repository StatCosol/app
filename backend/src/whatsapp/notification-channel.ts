/**
 * A messaging provider behind one small surface, so a second channel (SMS,
 * another WhatsApp BSP) can be added without touching the alert wiring.
 */
export interface TemplateMessage {
  /** E.164, e.g. +919876543210 */
  to: string;
  template: string;
  language: string;
  bodyParams: string[];
  /** Dynamic suffix for the template's URL button (the deep link path). */
  linkSuffix?: string | null;
}

export type ChannelSendResult =
  | { ok: true; providerMessageId: string | null }
  | { ok: false; error: string; retryable: boolean };

export interface ChannelStatus {
  channel: string;
  enabled: boolean;
  configured: boolean;
  missing: string[];
}

export interface NotificationChannel {
  readonly name: string;
  status(): ChannelStatus;
  /** Never throws: provider and network failures come back as ok:false. */
  sendTemplate(message: TemplateMessage): Promise<ChannelSendResult>;
}

/** Fetch-shaped HTTP function, injectable so tests never touch the network. */
export type HttpFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const WHATSAPP_HTTP = Symbol('WHATSAPP_HTTP');
