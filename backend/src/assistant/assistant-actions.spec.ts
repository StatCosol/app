/* eslint-disable @typescript-eslint/unbound-method -- Jest assertions inspect mock methods; they never invoke them unbound. */
import {
  AssistantActions,
  ActionAdapter,
  ActionProposal,
  ActionStore,
} from './assistant-actions';

describe('Assistant action confirmation protocol', () => {
  const actor = { userId: 'accounts-user', sessionId: 'session-one' };
  let rows: Map<string, ActionProposal>;
  let store: ActionStore<object>;
  let adapter: ActionAdapter<object>;
  let engine: AssistantActions<object>;
  let now: number;
  let tail: Promise<unknown>;
  beforeEach(() => {
    rows = new Map();
    now = 1000;
    tail = Promise.resolve();
    store = {
      // Serialized transactional fake. Real DB locking and rollback need integration tests.
      transaction: (work) => {
        const run = tail.then(async () => {
          const before = structuredClone(rows);
          try {
            return await work({});
          } catch (error) {
            rows = before;
            throw error;
          }
        });
        tail = run.catch(() => undefined);
        return run;
      },
      insert: jest.fn(async (_tx, p) => {
        rows.set(p.id, structuredClone(p));
      }),
      lock: jest.fn(async (_tx, id) => structuredClone(rows.get(id) || null)),
      save: jest.fn(async (_tx, p) => {
        rows.set(p.id, structuredClone(p));
      }),
      audit: jest.fn(async () => undefined),
    };
    adapter = {
      name: 'billing.record-payment',
      validate: jest.fn((input) => input),
      authorize: jest.fn(async () => undefined),
      preview: jest.fn(async () => ({
        summary: 'Receive 100',
        revision: 'v1',
        changes: [{ label: 'Outstanding', before: '100', after: '0' }],
      })),
      execute: jest.fn(async () => ({
        status: 'COMPLETED' as const,
        summary: 'Receipt saved',
        recordIds: ['receipt-one'],
      })),
    };
    engine = new AssistantActions(store, [adapter], () => now);
  });

  it('previews without executing and freezes caller input', async () => {
    const input = { amount: 100 };
    const p = await engine.prepare(actor, adapter.name, input);
    input.amount = 200;
    p.input = { amount: 999 };
    expect(adapter.execute).not.toHaveBeenCalled();
    await engine.confirm(actor, p.id);
    expect(adapter.execute).toHaveBeenCalledWith(expect.anything(), actor, {
      amount: 100,
    });
    expect(store.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ state: 'COMPLETED' }),
      'CONFIRMED',
    );
  });

  it('returns the saved receipt on concurrent confirmation instead of paying twice', async () => {
    const p = await engine.prepare(actor, adapter.name, {});
    const results = await Promise.all([
      engine.confirm(actor, p.id),
      engine.confirm(actor, p.id),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(adapter.execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    { userId: 'other', sessionId: 'session-one' },
    { userId: 'accounts-user', sessionId: 'other' },
  ])('hides proposals from a different actor or session', async (other) => {
    const p = await engine.prepare(actor, adapter.name, {});
    await expect(engine.confirm(other, p.id)).rejects.toThrow(
      'Action not found',
    );
    expect(adapter.execute).not.toHaveBeenCalled();
  });

  it('rechecks revoked permissions', async () => {
    const p = await engine.prepare(actor, adapter.name, {});
    (adapter.authorize as jest.Mock).mockRejectedValue(
      new Error('Access revoked'),
    );
    await expect(engine.confirm(actor, p.id)).rejects.toThrow('Access revoked');
    expect(adapter.execute).not.toHaveBeenCalled();
  });

  it('rejects a stale or expired preview without a write', async () => {
    const p = await engine.prepare(actor, adapter.name, {});
    (adapter.preview as jest.Mock).mockResolvedValue({
      summary: 'Changed',
      revision: 'v2',
      changes: [],
    });
    await expect(engine.confirm(actor, p.id)).rejects.toThrow(
      'Records changed',
    );
    now += 600_000;
    await expect(engine.confirm(actor, p.id)).rejects.toThrow(
      'Preview expired',
    );
    expect(adapter.execute).not.toHaveBeenCalled();
  });

  it('cancels idempotently and prevents later execution', async () => {
    const p = await engine.prepare(actor, adapter.name, {});
    await engine.cancel(actor, p.id);
    await engine.cancel(actor, p.id);
    await expect(engine.confirm(actor, p.id)).rejects.toThrow('cancelled');
    expect(store.audit).toHaveBeenCalledTimes(1);
    expect(adapter.execute).not.toHaveBeenCalled();
  });

  it('preserves required approval instead of reporting completion', async () => {
    (adapter.execute as jest.Mock).mockResolvedValue({
      status: 'AWAITING_APPROVAL',
      summary: 'Sent to CCO',
      recordIds: ['request-one'],
    });
    const p = await engine.prepare(actor, adapter.name, {});
    expect((await engine.confirm(actor, p.id)).status).toBe(
      'AWAITING_APPROVAL',
    );
  });

  it('rolls back proposal completion when audit logging fails', async () => {
    const p = await engine.prepare(actor, adapter.name, {});
    (store.audit as jest.Mock).mockRejectedValue(
      new Error('Audit unavailable'),
    );
    await expect(engine.confirm(actor, p.id)).rejects.toThrow(
      'Audit unavailable',
    );
    expect(rows.get(p.id)?.state).toBe('PREPARED');
  });

  it('rejects unsupported actions and unauthenticated callers', async () => {
    await expect(engine.prepare(actor, 'arbitrary-sql', {})).rejects.toThrow(
      'not supported',
    );
    await expect(
      engine.prepare({ ...actor, sessionId: '' }, adapter.name, {}),
    ).rejects.toThrow('Sign in again');
    expect(store.insert).not.toHaveBeenCalled();
  });
});
