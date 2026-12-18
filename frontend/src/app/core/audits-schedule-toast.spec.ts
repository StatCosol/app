import { describe, it, expect, vi } from 'vitest';
import { of } from 'rxjs';
import { AuditsService } from './audits.service';
import { SKIP_ERROR_TOAST } from './interceptors/error.interceptor';

/** The CRM schedule form reports its own refusals, so the global error toast must stay out. */
describe('AuditsService CRM scheduling calls skip the global error toast', () => {
  const setup = () => {
    const http = { post: vi.fn(() => of({})) } as any;
    return { http, service: new AuditsService(http) };
  };
  const skips = (http: any) => http.post.mock.calls[0][2]?.context?.get(SKIP_ERROR_TOAST);

  it('create', () => {
    const { http, service } = setup();
    service.crmCreateAudit({});
    expect(skips(http)).toBe(true);
  });

  it('assign auditor / reschedule', () => {
    const { http, service } = setup();
    service.crmAssignAuditor('audit-1', { dueDate: '2082-12-20' });
    expect(skips(http)).toBe(true);
  });
});
