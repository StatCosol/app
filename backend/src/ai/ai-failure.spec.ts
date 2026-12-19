import { aiFailureKind } from './ai-failure';

describe('aiFailureKind', () => {
  it.each([
    // What production returned on 2026-12-03 when the account ran dry.
    { status: 429, code: 'credit_balance_exhausted' },
    { status: 429, code: 'insufficient_quota' },
    { status: 429, type: 'insufficient_quota' },
    { status: 400, code: 'billing_hard_limit_reached' },
    { status: 401, code: 'invalid_api_key' },
    { status: 401 },
    { status: 403 },
  ])('treats %j as an account problem', (err) => {
    expect(aiFailureKind(err)).toBe('ACCOUNT');
  });

  it.each([
    { status: 429, code: 'rate_limit_exceeded' },
    { status: 429 },
    { status: 500 },
    { status: 503, code: 'server_error' },
    { code: 'ETIMEDOUT' },
    new Error('socket hang up'),
    null,
    undefined,
    'boom',
  ])('treats %j as temporary', (err) => {
    expect(aiFailureKind(err)).toBe('TEMPORARY');
  });
});
