import { toCamel } from './ceo-dashboard.controller';

describe('CeoDashboardController toCamel()', () => {
  it('converts digit-prefixed snake_case keys such as _30d and _90d', () => {
    const out = toCamel({
      compliance_score_30d: 88.5,
      audit_completion_rate_90d: 92.1,
    }) as Record<string, unknown>;
    expect(out.complianceScore30d).toBe(88.5);
    expect(out.auditCompletionRate90d).toBe(92.1);
  });

  it('preserves Date instances as ISO strings instead of empty objects', () => {
    const ts = new Date('2026-12-01T10:00:00.000Z');
    const out = toCamel([
      {
        created_at: ts,
        updated_at: ts,
        nested: { due_date: ts },
      },
    ]) as Array<Record<string, any>>;
    expect(out[0].createdAt).toBe('2026-12-01T10:00:00.000Z');
    expect(out[0].updatedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(out[0].nested.dueDate).toBe('2026-12-01T10:00:00.000Z');
  });
});
