import { PostgresActionStore } from './assistant-action-store';
import { ActionProposal, AssistantActions } from './assistant-actions';

describe('Postgres action storage contract', () => {
  const actor = { userId: 'user-one', sessionId: 'opaque-session-id' };
  const proposal: ActionProposal = {
    id: 'proposal-one',
    actor,
    action: 'billing.record-payment',
    input: { amount: 100 },
    preview: {
      summary: 'Receive 100',
      revision: 'v1',
      changes: [{ label: 'Balance', before: '100', after: '0' }],
    },
    state: 'PREPARED',
    expiresAt: Date.now() + 600000,
  };

  it('uses the supplied transaction and never persists the raw session identifier', async () => {
    const tx = { query: jest.fn().mockResolvedValue([]) };
    const db = { transaction: jest.fn(async (work) => work(tx)) };
    const store = new PostgresActionStore(db as any);
    await store.transaction((manager) => store.insert(manager, proposal));
    const [sql, args] = tx.query.mock.calls[0];
    expect(sql).toContain('VALUES ($1,$2,$3');
    expect(args).not.toContain(actor.sessionId);
    expect(store.matchesSession(args[2], actor.sessionId)).toBe(true);
    expect(store.matchesSession(args[2], 'different-session')).toBe(false);
  });

  it('locks proposals and accepts JSONB property ordering without false stale errors', async () => {
    let savedState = 'PREPARED';
    let result: unknown;
    const tx = {
      query: jest.fn(async (sql: string, args: any[]) => {
        if (sql.startsWith('SELECT'))
          return [
            {
              id: proposal.id,
              user_id: actor.userId,
              session_hash: sessionHash,
              action: proposal.action,
              input: proposal.input,
              preview: {
                changes: proposal.preview.changes,
                revision: 'v1',
                summary: 'Receive 100',
              },
              expires_at: new Date(proposal.expiresAt),
              state: savedState,
              result,
            },
          ];
        if (sql.startsWith('UPDATE')) {
          savedState = args[1];
          result = JSON.parse(args[2]);
        }
        return [];
      }),
    };
    const store = new PostgresActionStore({
      transaction: async (work: any) => work(tx),
    } as any);
    // Capture the persisted hash through the public insert contract.
    await store.insert(tx as any, proposal);
    const sessionHash = tx.query.mock.calls[0][1][2];
    const execute = jest.fn(async () => ({
      status: 'COMPLETED' as const,
      summary: 'Saved',
      recordIds: ['receipt'],
    }));
    const engine = new AssistantActions(store, [
      {
        name: proposal.action,
        validate: (x) => x,
        authorize: async () => undefined,
        preview: async () => proposal.preview,
        execute,
      },
    ]);
    await engine.confirm(actor, proposal.id);
    await engine.confirm(actor, proposal.id);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(
      tx.query.mock.calls.some(([sql]) => sql.includes('FOR UPDATE')),
    ).toBe(true);
    expect(
      tx.query.mock.calls.some(([sql]) =>
        sql.startsWith('INSERT INTO assistant_action_events'),
      ),
    ).toBe(true);
  });
});
