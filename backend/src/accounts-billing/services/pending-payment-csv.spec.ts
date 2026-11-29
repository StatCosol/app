import { PendingPaymentFollowupsService } from './pending-payment-followups.service';

describe('Pending-payment CSV email validation', () => {
  function setup() {
    const repo = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((data) => data),
      save: jest.fn(async (data) => ({ id: 'test-payment', ...data })),
    };
    const email = { sendNotificationMail: jest.fn() };
    const service = new PendingPaymentFollowupsService(
      repo as any,
      {} as any,
      email as any,
      {} as any,
      {} as any,
    );
    const upload = (rows: string[], autoSend = false) =>
      service.uploadAndSend(
        {
          originalname: 'test-only.csv',
          buffer: Buffer.from(
            'invoiceNumber,clientName,clientEmail,ccEmail,amount,invoiceDate,dueDate,notes\n' +
              rows.join('\n'),
          ),
        } as Express.Multer.File,
        'test-user',
        { autoSend },
      );
    return { repo, email, upload };
  }

  const invalid = [
    ['oversized backtracking input', '!@'.repeat(50_000)],
    ['oversized otherwise plausible address', 'a'.repeat(255) + '@example.com'],
    ['multiple at signs', 'accounts@invalid@example.com'],
    ['multiple recipients', 'one@example.com;two@example.com'],
    ['whitespace', 'accounts team@example.com'],
    ['missing domain', 'accounts@'],
  ];

  describe.each(['clientEmail', 'ccEmail'])('%s', (field) => {
    it.each(invalid)(
      'rejects %s before persistence or mail queuing',
      async (_, value) => {
        const { upload, repo, email } = setup();
        const to = field === 'clientEmail' ? value : 'accounts@example.com';
        const cc = field === 'ccEmail' ? value : '';
        const result = await upload(
          [`TEST-1,Test Client,${to},${cc},100,,,,`],
          true,
        );
        expect(result).toMatchObject({ created: 0, sent: 0, queued: 0 });
        expect(result.parseErrors).toEqual([
          {
            line: 2,
            reason: `invalid ${field}: enter one valid email address (maximum 254 characters)`,
          },
        ]);
        expect(repo.find).not.toHaveBeenCalled();
        expect(repo.save).not.toHaveBeenCalled();
        expect(email.sendNotificationMail).not.toHaveBeenCalled();
      },
    );
  });

  it('preserves valid quoted fields, amounts and dates with optional CC', async () => {
    const { upload, repo, email } = setup();
    const result = await upload([
      'TEST-1,"Test, Client", accounts+finance@example.com ,review@example.org,"1,234.50",01/11/2026,30/11/2026,"Test ""only"""',
      'TEST-2,Test Client,accounts@example.com,,0,,,,',
    ]);
    expect(result).toMatchObject({
      created: 2,
      sent: 0,
      queued: 0,
      parseErrors: [],
    });
    expect(repo.save).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        clientName: 'Test, Client',
        clientEmail: 'accounts+finance@example.com',
        ccEmail: 'review@example.org',
        amount: 1234.5,
        invoiceDate: '2026-11-01',
        dueDate: '2026-11-30',
        notes: 'Test "only"',
      }),
    );
    expect(repo.save).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ ccEmail: null, amount: 0 }),
    );
    expect(email.sendNotificationMail).not.toHaveBeenCalled();
  });

  it('imports valid rows while identifying the rejected row', async () => {
    const { upload, repo } = setup();
    const result = await upload([
      'TEST-BAD,Test Client,a@b@example.com,,100,,,,',
      'TEST-GOOD,Test Client,accounts@example.com,,200,,,,',
    ]);
    expect(result.created).toBe(1);
    expect(result.parseErrors).toEqual([expect.objectContaining({ line: 2 })]);
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceNumber: 'TEST-GOOD', amount: 200 }),
    );
  });

  it('accepts an email at the 254-character boundary', async () => {
    const { upload } = setup();
    const address = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;
    expect(address.length).toBe(254);
    expect(
      await upload([`TEST-LIMIT,Test Client,${address},${address},100,,,,`]),
    ).toMatchObject({ created: 1, parseErrors: [] });
  });
});
