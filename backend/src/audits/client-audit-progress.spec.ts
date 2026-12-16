import { isClientAuditFinished } from './client-audit-progress';

describe('Client audit progress', () => {
  it.each([
    ['COMPLETED', false, true],
    ['CLOSED', false, true],
    ['SUBMITTED', true, true],
    ['SUBMITTED', false, false],
    ['CORRECTION_PENDING', true, false],
    ['IN_PROGRESS', true, false],
  ])('%s, report published %s: finished %s', (status, published, finished) => {
    expect(
      isClientAuditFinished({ status, publishedReportAvailable: published }),
    ).toBe(finished);
  });
});
