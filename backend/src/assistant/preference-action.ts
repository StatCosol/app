import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ActionResult,
} from './assistant-actions';

const NO_CLIENT = '00000000-0000-0000-0000-000000000000';
const VALUES: Record<string, readonly string[]> = {
  language: ['English', 'Telugu', 'Hindi'],
  detail: ['Brief', 'Detailed'],
  presentation: ['Paragraphs', 'Bullets'],
};
type Input = { key: string; value: string };

async function identity(tx: EntityManager, userId: string, lock = false) {
  const [user] = await tx.query(
    `SELECT id,client_id FROM users WHERE id=$1 AND is_active=true AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
    [userId],
  );
  if (!user) throw new ForbiddenException('Account is no longer active');
  return { userId: user.id, client: user.client_id || NO_CLIENT };
}

export async function readPreferences(
  tx: EntityManager,
  userId: string,
): Promise<Record<string, string>> {
  const user = await identity(tx, userId);
  const rows = await tx.query(
    'SELECT preference_key,preference_value FROM assistant_user_preferences WHERE user_id=$1 AND client_scope=$2',
    [user.userId, user.client],
  );
  return Object.fromEntries(
    rows
      .filter((r: { preference_key: string; preference_value: string }) =>
        VALUES[r.preference_key]?.includes(r.preference_value),
      )
      .map((r: { preference_key: string; preference_value: string }) => [
        r.preference_key,
        r.preference_value,
      ]),
  );
}

export class PreferenceAction implements ActionAdapter<EntityManager> {
  readonly name = 'preferences.set';
  validate(raw: unknown): Input {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new BadRequestException('Preference is required');
    const input = raw as Input;
    if (
      Object.keys(input).sort().join(',') !== 'key,value' ||
      typeof input.key !== 'string' ||
      typeof input.value !== 'string' ||
      !Object.prototype.hasOwnProperty.call(VALUES, input.key) ||
      (input.value !== 'DEFAULT' && !VALUES[input.key].includes(input.value))
    )
      throw new BadRequestException(
        'Only language, detail and presentation preferences are supported',
      );
    return { key: input.key, value: input.value };
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    await identity(tx, actor.userId);
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Authenticated preview required');
    const input = this.validate(raw),
      user = await identity(tx, actor.userId, lock);
    const prefs = await readPreferences(tx, actor.userId);
    return {
      summary:
        input.value === 'DEFAULT'
          ? 'Forget this answer preference'
          : 'Remember this answer preference',
      revision: JSON.stringify([
        user.userId,
        user.client,
        input.key,
        prefs[input.key] || 'DEFAULT',
      ]),
      changes: [
        {
          label: input.key,
          before: prefs[input.key] || 'Default',
          after:
            input.value === 'DEFAULT'
              ? 'Default (saved preference removed)'
              : input.value,
        },
      ],
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const input = this.validate(raw),
      user = await identity(tx, actor.userId, true);
    if (input.value === 'DEFAULT')
      await tx.query(
        'DELETE FROM assistant_user_preferences WHERE user_id=$1 AND client_scope=$2 AND preference_key=$3',
        [user.userId, user.client, input.key],
      );
    else
      await tx.query(
        `INSERT INTO assistant_user_preferences(user_id,client_scope,preference_key,preference_value) VALUES($1,$2,$3,$4)
      ON CONFLICT(user_id,client_scope,preference_key) DO UPDATE SET preference_value=EXCLUDED.preference_value,updated_at=now()`,
        [user.userId, user.client, input.key, input.value],
      );
    return {
      status: 'COMPLETED',
      summary:
        input.value === 'DEFAULT'
          ? 'Saved preference removed.'
          : `Saved ${input.key} preference: ${input.value}.`,
      recordIds: [],
    };
  }
}
