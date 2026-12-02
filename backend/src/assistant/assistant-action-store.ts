import { createHash } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { ActionProposal, ActionStore } from './assistant-actions';

/** Internal durable store. Never expose rows or session fingerprints as API responses. */
export class PostgresActionStore implements ActionStore<EntityManager> {
  constructor(private readonly db: DataSource) {}

  transaction<T>(work: (tx: EntityManager) => Promise<T>): Promise<T> {
    return this.db.transaction(work);
  }

  private sessionHash(session: string): string {
    return createHash('sha256').update(session).digest('hex');
  }

  async insert(tx: EntityManager, p: ActionProposal): Promise<void> {
    await tx.query(
      `INSERT INTO assistant_action_proposals
       (id,user_id,session_hash,action,input,preview,expires_at,state)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8)`,
      [
        p.id,
        p.actor.userId,
        this.sessionHash(p.actor.sessionId),
        p.action,
        JSON.stringify(p.input),
        JSON.stringify(p.preview),
        new Date(p.expiresAt),
        p.state,
      ],
    );
  }

  async lock(tx: EntityManager, id: string): Promise<ActionProposal | null> {
    const [row] = await tx.query(
      'SELECT * FROM assistant_action_proposals WHERE id=$1 FOR UPDATE',
      [id],
    );
    if (!row) return null;
    return {
      id: row.id,
      actor: { userId: row.user_id, sessionId: row.session_hash },
      action: row.action,
      input: row.input,
      preview: row.preview,
      expiresAt: new Date(row.expires_at).getTime(),
      state: row.state,
      result: row.result ?? undefined,
    };
  }

  /** Compare opaque authenticated session identifiers without storing credentials. */
  matchesSession(stored: string, supplied: string): boolean {
    return stored === this.sessionHash(supplied);
  }

  async save(tx: EntityManager, p: ActionProposal): Promise<void> {
    await tx.query(
      `UPDATE assistant_action_proposals SET state=$2,result=$3::jsonb,updated_at=now()
       WHERE id=$1`,
      [p.id, p.state, p.result ? JSON.stringify(p.result) : null],
    );
  }

  async audit(
    tx: EntityManager,
    p: ActionProposal,
    event: 'CONFIRMED' | 'CANCELLED',
  ): Promise<void> {
    await tx.query(
      'INSERT INTO assistant_action_events (proposal_id,user_id,event) VALUES ($1,$2,$3)',
      [p.id, p.actor.userId, event],
    );
  }
}
