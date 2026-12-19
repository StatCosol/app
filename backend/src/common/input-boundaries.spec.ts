import { PendingPaymentFollowupsService } from '../accounts-billing/services/pending-payment-followups.service';
import { AdminMastersService } from '../admin/admin-masters.service';
import { CompliancePortalTasksService } from '../compliance/compliance-portal-tasks.service';
import { documentIntent } from '../legitx/assistant-document-intent';

describe('Bounded input handling', () => {
  const parse = (csv: string) =>
    PendingPaymentFollowupsService.prototype['parseCsv'](Buffer.from(csv));
  const header = 'invoiceNumber,clientName,clientEmail,amount';
  const row = 'A1,"Example, Ltd",test@example.org,"1,234"';
  it('keeps quoted and formatted amounts, BOM and CRLF', () => {
    expect(parse('\uFEFF' + header + '\r\n' + row + '\r\n').rows).toMatchObject(
      [{ amount: 1234, clientName: 'Example, Ltd' }],
    );
  });
  it('rejects oversized files, rows and batches instead of partially processing them', () => {
    expect(() => parse('x'.repeat(5242881))).toThrow('5 MB');
    expect(() =>
      parse(header + '\n' + row + '\n' + 'x'.repeat(131073)),
    ).toThrow('131,072');
    expect(() => parse(header + ('\n' + row).repeat(10001))).toThrow('10,000');
    expect(() => parse(header + '\n'.repeat(10002) + row)).toThrow('10,000');
    expect(parse(header + ('\n' + row).repeat(10000)).rows).toHaveLength(10000);
  });
  it('preserves the whole advisory lock key for valid monthly scopes', () => {
    const key = CompliancePortalTasksService.prototype['computeAutoGenLockKey'];
    const id = '22222222-2222-4222-8222-222222222222';
    const expected = Array.from('autogen:' + id + ':' + id + ':2026:11').reduce(
      (a, c) => (a * 31 + c.charCodeAt(0)) | 0,
      0,
    );
    expect(key(id, id, 2026, 11)).toBe(expected);
    expect(key(id, id, 2026, 12)).not.toBe(expected);
    expect(() => key(id, id + 'x', 2026, 11)).toThrow('Invalid monthly');
    expect(() => key(id, id, 2026, 13)).toThrow('Invalid monthly');
  });
  it('normalizes long separator runs without changing the code', () => {
    expect(
      AdminMastersService.prototype['normalizeComplianceCode'](
        '__PF & ESI' + '_'.repeat(10000),
      ),
    ).toBe('PF_AND_ESI');
  });
  it('matches named contractors and branch-specific requests with irregular spacing', () => {
    expect(
      documentIntent("show contractor Alpha's\t pending documents"),
    ).toMatchObject({
      kind: 'CONTRACTOR',
      contractorName: 'Alpha',
      pending: true,
    });
    expect(
      documentIntent(
        'open shops & establishment registration for North\t Yard branch',
      ),
    ).toMatchObject({ kind: 'LIBRARY', branchName: 'North Yard' });
    expect(
      documentIntent('open the PF challan for West branch for November 2026'),
    ).toMatchObject({ branchName: 'West', month: 11, year: 2026 });
    expect(
      documentIntent('open the PF challan for West branch for East branch'),
    ).toBeNull();
    expect(
      documentIntent('find contractor ' + 'x'.repeat(4100) + ' documents'),
    ).toBeNull();
  });
});
