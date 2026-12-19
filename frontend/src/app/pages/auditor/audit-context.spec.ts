import { describe, expect, it } from 'vitest';
import { auditContext } from './audit-context';

describe('auditContext', () => {
  it('shows the audit stage in words, not the stored code', () => {
    expect(auditContext({ status: 'IN_PROGRESS' }).status).toBe('In progress');
    expect(auditContext({ status: 'CORRECTION_PENDING' }).status).toBe('Correction pending');
    expect(auditContext({}).status).toBe('Not specified');
  });
});
