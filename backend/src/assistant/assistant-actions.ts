import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

/** Domain adapters must use the supplied transaction for every write. */
export interface ActionActor {
  userId: string;
  sessionId: string;
}

export interface ActionPreview {
  summary: string;
  changes: Array<{ label: string; before: string; after: string }>;
  /** Domain revision covering every record and value the user confirmed. */
  revision: string;
}

export interface ActionResult {
  status: 'COMPLETED' | 'AWAITING_APPROVAL';
  summary: string;
  recordIds: string[];
}

/**
 * What execute may hand back besides the stored result: work that must only
 * run once the transaction has committed (notifications, follow-up checks).
 * It is never stored, and a failure in it never undoes the committed action.
 */
export type ExecutedAction = ActionResult & {
  afterCommit?: () => Promise<void>;
};

export interface ActionProposal {
  id: string;
  actor: ActionActor;
  action: string;
  input: unknown;
  preview: ActionPreview;
  expiresAt: number;
  state: 'PREPARED' | 'COMPLETED' | 'CANCELLED';
  result?: ActionResult;
}

export interface ActionAdapter<Tx> {
  name: string;
  /** Strict domain validation: reject unknown properties, never trust AI input. */
  validate(input: unknown): unknown;
  /** Recheck live role, tenant, branch and record permissions; fail closed. */
  authorize(tx: Tx, actor: ActionActor, input: unknown): Promise<void>;
  /** Lock affected records when lock=true; preserve lock order across adapters. */
  preview(
    tx: Tx,
    input: unknown,
    lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview>;
  /** Invoke domain logic, retaining approval requirements and balance invariants. */
  execute(tx: Tx, actor: ActionActor, input: unknown): Promise<ExecutedAction>;
}

export interface ActionStore<Tx> {
  matchesSession?(stored: string, supplied: string): boolean;
  transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  insert(tx: Tx, proposal: ActionProposal): Promise<void>;
  /** Must acquire a database row lock, not a process-local mutex. */
  lock(tx: Tx, id: string): Promise<ActionProposal | null>;
  save(tx: Tx, proposal: ActionProposal): Promise<void>;
  /** Audit write participates in the same transaction as the domain mutation. */
  audit(
    tx: Tx,
    proposal: ActionProposal,
    event: 'CONFIRMED' | 'CANCELLED',
  ): Promise<void>;
}

/**
 * Shared execution protocol behind authenticated workflow endpoints.
 * Models may prepare proposals; only an authenticated user confirmation may
 * call confirm. No SQL, arbitrary URLs or arbitrary methods are model tools.
 */
export class AssistantActions<Tx> {
  private readonly adapters = new Map<string, ActionAdapter<Tx>>();

  constructor(
    private readonly store: ActionStore<Tx>,
    adapters: ActionAdapter<Tx>[],
    private readonly now: () => number = Date.now,
  ) {
    for (const adapter of adapters) {
      if (this.adapters.has(adapter.name))
        throw new Error('Duplicate action registration');
      this.adapters.set(adapter.name, adapter);
    }
  }

  private adapter(name: string): ActionAdapter<Tx> {
    const adapter = this.adapters.get(name);
    if (!adapter)
      throw new BadRequestException('This action is not supported yet');
    return adapter;
  }

  private actor(actor: ActionActor): void {
    if (!actor.userId || !actor.sessionId)
      throw new ForbiddenException('Sign in again');
  }

  private async owned(
    tx: Tx,
    id: string,
    actor: ActionActor,
  ): Promise<ActionProposal> {
    this.actor(actor);
    const proposal = await this.store.lock(tx, id);
    if (
      !proposal ||
      proposal.actor.userId !== actor.userId ||
      !(this.store.matchesSession
        ? this.store.matchesSession(proposal.actor.sessionId, actor.sessionId)
        : proposal.actor.sessionId === actor.sessionId)
    ) {
      throw new NotFoundException('Action not found');
    }
    return proposal;
  }

  async prepare(
    actor: ActionActor,
    name: string,
    rawInput: unknown,
  ): Promise<ActionProposal> {
    this.actor(actor);
    const adapter = this.adapter(name);
    const input = structuredClone(adapter.validate(rawInput));
    return this.store.transaction(async (tx) => {
      await adapter.authorize(tx, actor, input);
      const preview = await adapter.preview(tx, input, false, actor);
      if (!preview.revision || !preview.summary || !preview.changes.length) {
        throw new BadRequestException('A complete change preview is required');
      }
      const proposal: ActionProposal = {
        id: randomUUID(),
        actor: { ...actor },
        action: name,
        input,
        preview: structuredClone(preview),
        expiresAt: this.now() + 10 * 60_000,
        state: 'PREPARED',
      };
      await this.store.insert(tx, proposal);
      return structuredClone(proposal);
    });
  }

  /** No replacement payload is accepted here: execute exactly the saved proposal. */
  async confirm(actor: ActionActor, id: string): Promise<ActionResult> {
    let afterCommit: (() => Promise<void>) | undefined;
    const outcome = await this.store.transaction(async (tx) => {
      const proposal = await this.owned(tx, id, actor);
      const adapter = this.adapter(proposal.action);
      await adapter.authorize(tx, actor, proposal.input);
      if (proposal.state === 'COMPLETED' && proposal.result)
        return proposal.result;
      if (proposal.state !== 'PREPARED')
        throw new ConflictException('Action was cancelled');
      if (proposal.expiresAt <= this.now())
        throw new ConflictException('Preview expired; prepare it again');
      const current = await adapter.preview(tx, proposal.input, true, actor);
      const previewKey = (p: ActionPreview) =>
        JSON.stringify([
          p.summary,
          p.revision,
          p.changes.map((change) => [
            change.label,
            change.before,
            change.after,
          ]),
        ]);
      if (previewKey(current) !== previewKey(proposal.preview)) {
        throw new ConflictException('Records changed; review a fresh preview');
      }
      const { afterCommit: later, ...result } = await adapter.execute(
        tx,
        actor,
        proposal.input,
      );
      afterCommit = later;
      if (!['COMPLETED', 'AWAITING_APPROVAL'].includes(result.status)) {
        throw new Error('Invalid action result');
      }
      proposal.state = 'COMPLETED';
      proposal.result = result;
      await this.store.save(tx, proposal);
      await this.store.audit(tx, proposal, 'CONFIRMED');
      return result;
    });
    // Only reached when this call committed the action (a replay returns the
    // stored result above without executing, so nothing is sent twice).
    if (afterCommit) await afterCommit().catch(() => undefined);
    return outcome;
  }

  async cancel(actor: ActionActor, id: string): Promise<void> {
    await this.store.transaction(async (tx) => {
      const proposal = await this.owned(tx, id, actor);
      if (proposal.state === 'COMPLETED')
        throw new ConflictException('Action already completed');
      if (proposal.state === 'CANCELLED') return;
      proposal.state = 'CANCELLED';
      await this.store.save(tx, proposal);
      await this.store.audit(tx, proposal, 'CANCELLED');
    });
  }
}
