import { InvoicePaymentAction } from './invoice-payment-action';

describe('Invoice payment assistant action', () => {
  const input = {
    invoiceId: '123e4567-e89b-42d3-a456-426614174000',
    paymentDate: '2026-12-02',
    amountReceived: 100,
    paymentMode: 'NEFT',
    referenceNumber: 'test-reference',
  };
  const actor = { userId: 'account-user', sessionId: 'session' };
  const payments = {
    recordPayment: jest.fn(async () => ({
      id: 'receipt',
      receiptNumber: 'TEST/001',
    })),
  };
  let action: InvoicePaymentAction;
  beforeEach(() => {
    jest.clearAllMocks();
    action = new InvoicePaymentAction(payments as any);
  });
  it.each([
    { amountReceived: NaN },
    { amountReceived: Infinity },
    { amountReceived: 0 },
    { amountReceived: 1.001 },
    { paymentDate: '2026-02-30' },
    { paymentDate: '2026-12-02T12:00:00Z' },
    { referenceNumber: '' },
    { invoiceId: 'anything' },
    { tdsAmount: 101 },
    { unrecognized: 'field' },
  ])('rejects invalid or ambiguous input %p', (patch) => {
    expect(() => action.validate({ ...input, ...patch })).toThrow();
  });
  it('rechecks the active accounting role through the transaction', async () => {
    const tx = { query: jest.fn().mockResolvedValue([]) };
    await expect(action.authorize(tx as any, actor)).rejects.toThrow(
      'cannot record',
    );
    expect(tx.query.mock.calls[0][1]).toEqual([actor.userId]);
    tx.query.mockResolvedValue([{ id: actor.userId }]);
    await expect(action.authorize(tx as any, actor)).resolves.toBeUndefined();
  });
  it('shows gross, deductions and net cash; locks the invoice for confirmation', async () => {
    const invoice = {
      id: input.invoiceId,
      invoiceNumber: 'TEST/INV/001',
      invoiceType: 'TAX_INVOICE',
      invoiceStatus: 'APPROVED',
      grandTotal: 200,
      amountReceived: 50,
    };
    const qb = {
      where: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(invoice),
    };
    const tx = { getRepository: () => ({ createQueryBuilder: () => qb }) };
    const preview = await action.preview(
      tx as any,
      { ...input, tdsAmount: 10 },
      true,
    );
    expect(preview.changes).toContainEqual({
      label: 'Net cash received (INR)',
      before: '',
      after: '90.00',
    });
    expect(preview.changes).toContainEqual({
      label: 'Outstanding (INR)',
      before: '150.00',
      after: '50.00',
    });
    expect(qb.setLock).toHaveBeenCalledWith('pessimistic_write');
    await expect(
      action.preview(tx as any, { ...input, amountReceived: 151 }, false),
    ).rejects.toThrow('exceeds');
    invoice.invoiceStatus = 'DRAFT';
    await expect(action.preview(tx as any, input, false)).rejects.toThrow(
      'issued',
    );
    expect(payments.recordPayment).not.toHaveBeenCalled();
  });
  it('uses the same transaction for payment, proposal completion and audit event', async () => {
    const tx = { queryRunner: { isTransactionActive: true } };
    const result = await action.execute(tx as any, actor, input);
    expect(payments.recordPayment).toHaveBeenCalledWith(
      input.invoiceId,
      {
        paymentDate: input.paymentDate,
        amountReceived: 100,
        paymentMode: 'NEFT',
        referenceNumber: 'test-reference',
      },
      actor.userId,
      tx,
    );
    expect(result.recordIds).toEqual(['receipt']);
  });
});
