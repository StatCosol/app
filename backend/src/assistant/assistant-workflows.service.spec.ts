import { AssistantWorkflowsService } from './assistant-workflows.service';

describe('Assistant workflow boundaries', () => {
  const user = { id: 'u', userId: 'u', roleCode: 'ACCOUNTS' } as any;
  function make(enabled = 'true') {
    const db = { query: jest.fn().mockResolvedValue([{ id: 'invoice' }]) };
    const config = {
      get: (key: string) =>
        key === 'ASK_STATCO_ACTIONS_ENABLED' ? enabled : 'false',
    };
    const service = new AssistantWorkflowsService(
      db as any,
      {} as any,
      config as any,
    );
    const engine = {
      prepare: jest.fn().mockResolvedValue({
        id: 'p',
        preview: { summary: 'Review', changes: [] },
        expiresAt: 42,
      }),
      confirm: jest.fn(),
      cancel: jest.fn(),
    };
    (service as any).engine = engine;
    return { service, db, engine };
  }
  it('does not look up invoices when disabled or unauthorized', async () => {
    const { service, db } = make('false');
    await expect(
      service.prepare(user, 'Bearer secret', { invoiceNumber: 'INV' }),
    ).rejects.toThrow('not enabled');
    expect(db.query).not.toHaveBeenCalled();
    const next = make();
    await expect(
      next.service.prepare({ ...user, roleCode: 'CRM' }, 'Bearer secret', {
        invoiceNumber: 'INV',
      }),
    ).rejects.toThrow('not enabled');
    expect(next.db.query).not.toHaveBeenCalled();
  });
  it('binds preparation to authenticated identity without returning session material', async () => {
    const { service, db, engine } = make();
    const result = await service.prepare(user, 'Bearer secret', {
      invoiceNumber: ' INV ',
      amountReceived: 100,
    });
    expect(db.query.mock.calls[0][1]).toEqual(['INV']);
    expect(engine.prepare.mock.calls[0][0]).toEqual({
      userId: 'u',
      sessionId: expect.any(String),
    });
    expect(engine.prepare.mock.calls[0][0].sessionId).not.toContain('secret');
    expect(result).toEqual({
      id: 'p',
      summary: 'Review',
      changes: [],
      expiresAt: 42,
    });
  });
  it('passes only the proposal id at confirmation', async () => {
    const { service, engine } = make();
    await service.confirm(user, 'Bearer secret', 'proposal-id');
    expect(engine.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u' }),
      'proposal-id',
    );
  });
});
