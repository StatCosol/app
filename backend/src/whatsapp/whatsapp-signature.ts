import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Meta signs every webhook POST with the app secret:
 *   X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw request body>
 * The check must run on the exact bytes received, never on re-serialised JSON.
 */
export function verifyMetaSignature(
  rawBody: Buffer | string | undefined | null,
  header: string | string[] | undefined,
  appSecret: string,
): boolean {
  if (!appSecret || rawBody == null) return false;
  const value = Array.isArray(header) ? header[0] : header;
  if (!value || !value.startsWith('sha256=')) return false;
  const given = Buffer.from(value.slice(7), 'hex');
  const expected = createHmac('sha256', appSecret)
    .update(
      typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody,
    )
    .digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}
