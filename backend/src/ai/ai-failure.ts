/**
 * Why an AI provider call failed, as far as the caller needs to know.
 *
 * ACCOUNT: the provider refused because of the account itself: no credit left,
 * a billing limit, a revoked or wrong key. Retrying cannot help; someone has to
 * fix the account. TEMPORARY: everything else (busy, timeout, network).
 */
export type AiFailureKind = 'ACCOUNT' | 'TEMPORARY';

const ACCOUNT_CODES = new Set([
  'credit_balance_exhausted',
  'insufficient_quota',
  'billing_hard_limit_reached',
  'billing_not_active',
  'account_deactivated',
  'invalid_api_key',
]);

/** The same, in words for the person who was waiting for the result. */
export function aiFailureText(kind: string): string {
  return kind === 'ACCOUNT'
    ? 'The AI service account needs attention (key or credit), so trying again will not help yet. Tell your StatCo administrator.'
    : 'The AI service did not answer. Try again in a few minutes.';
}

export function aiFailureKind(err: unknown): AiFailureKind {
  const e = (err ?? {}) as { status?: unknown; code?: unknown; type?: unknown };
  const status = Number(e.status);
  // 401/403: the key is wrong, revoked or not allowed to use the model.
  if (status === 401 || status === 403) return 'ACCOUNT';
  // A 429 is usually "slow down", so only the billing codes count here.
  for (const value of [e.code, e.type])
    if (typeof value === 'string' && ACCOUNT_CODES.has(value)) return 'ACCOUNT';
  return 'TEMPORARY';
}
