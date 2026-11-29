import { createHash } from 'crypto';
import { readIssuedReport } from './issued-report';
import * as reportPdf from './utils/report-pdf';

describe('Issued report downloads', () => {
  it('returns the exact archived bytes without reading mutable audit data', async () => {
    const pdf = Buffer.from('%PDF-test immutable bytes');
    const db = {
      query: jest
        .fn()
        .mockResolvedValue([
          { pdf, sha256: createHash('sha256').update(pdf).digest('hex') },
        ]),
    };
    expect(await readIssuedReport(db, 'report')).toEqual(pdf);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('audit_report_publications'),
      ['report'],
    );
  });
  it('rejects a damaged archive rather than rebuilding an issued report', async () => {
    const db = {
      query: jest
        .fn()
        .mockResolvedValue([
          { pdf: Buffer.from('corrupted'), sha256: '0'.repeat(64) },
        ]),
    };
    await expect(readIssuedReport(db, 'report')).rejects.toThrow(
      'integrity check failed',
    );
  });
  it('serves a legacy report as a marked reconstruction and never archives it', async () => {
    const rendered = Buffer.from('%PDF-reconstructed');
    const render = jest
      .spyOn(reportPdf, 'generateAuditReportPdfBuffer')
      .mockResolvedValue(rendered);
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM audit_report_publications')) return [];
        if (sql.includes('FROM audit_reports r'))
          return [
            {
              audit_id: 'audit',
              status: 'PUBLISHED',
              report_type: 'CLIENT',
              selected_observation_ids: [],
            },
          ];
        return [];
      }),
    };
    expect(await readIssuedReport(db, 'legacy')).toBe(rendered);
    expect(render.mock.calls[0][0].notice).toMatch(
      /^RECONSTRUCTED \d{4}-\d{2}-\d{2} .*NOT THE ORIGINALLY ISSUED COPY$/,
    );
    expect(
      db.query.mock.calls.some(([sql]) => /INSERT|UPDATE|DELETE/i.test(sql)),
    ).toBe(false);
    render.mockRestore();
  });
});
