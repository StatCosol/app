import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { addCalendarDays } from '../../common/operational-date';
import { EmailService } from '../../email/email.service';
import { NotificationEntity } from '../../notifications/entities/notification.entity';
import { NotificationMessageEntity } from '../../notifications/entities/notification-message.entity';
import { TaskEngineService } from '../services/task-engine.service';
import { channelsOf } from './rule.dto';
import {
  RecipientRole,
  RuleAction,
  RuleSubject,
  StoredRule,
  TRIGGER_CATALOG,
} from './rule.types';

/**
 * Optional extra delivery channels (e.g. WhatsApp). A module that provides
 * this token with `{ provide: AUTOMATION_EXTRA_CHANNELS, useValue/useClass }`
 * and exports it is picked up automatically: every NOTIFY/ESCALATE action also
 * goes out on each registered channel, after the in-app record commits.
 * The channel owns its own opt-in, templates and per-recipient dedup.
 */
export const AUTOMATION_EXTRA_CHANNELS = 'AUTOMATION_EXTRA_CHANNELS';
export interface AutomationExtraChannel {
  name: string;
  send(message: {
    userId: string;
    clientId: string | null;
    branchId: string | null;
    title: string;
    message: string;
    sourceKey: string;
  }): Promise<unknown>;
}

export interface Recipient {
  id: string;
  name: string | null;
  email: string | null;
  role_code: string;
  user_type: string | null;
  client_id: string | null;
}

export type RuleLike = Pick<
  StoredRule,
  'clientId' | 'ownerRole' | 'name' | 'trigger'
> & { id?: string };

/** Work to do once the firing transaction has committed (external channels). */
export type AfterCommit = () => Promise<void>;

export interface ActionOutcome {
  type: RuleAction['type'];
  recipientRole?: RecipientRole;
  recipients: { id: string; name: string | null }[];
  taskId?: string;
  taskAssignedRole?: string;
  channels?: string[];
  skipped?: string;
}

const USER_COLS = `u.id, u.name, u.email, r.code AS role_code, u.user_type, u.client_id`;
const ACTIVE = `u.is_active = true AND u.deleted_at IS NULL`;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&'
      ? '&amp;'
      : c === '<'
        ? '&lt;'
        : c === '>'
          ? '&gt;'
          : c === '"'
            ? '&quot;'
            : '&#39;',
  );
}

/** Deterministic UUID-shaped id for system_tasks.reference_id (uuid column). */
export function ruleReferenceId(...parts: (string | number)[]): string {
  const h = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function taskRole(
  r: Recipient,
): 'CRM' | 'AUDITOR' | 'CLIENT' | 'BRANCH' | 'CONTRACTOR' | 'ADMIN' {
  switch (r.role_code) {
    case 'CRM':
    case 'AUDITOR':
    case 'ADMIN':
    case 'CONTRACTOR':
      return r.role_code;
    case 'BRANCH':
    case 'BRANCH_DESK':
      return 'BRANCH';
    default:
      return r.user_type === 'BRANCH' ? 'BRANCH' : 'CLIENT';
  }
}

@Injectable()
export class RuleActionsService {
  private readonly logger = new Logger(RuleActionsService.name);
  constructor(
    private readonly ds: DataSource,
    private readonly tasks: TaskEngineService,
    private readonly email: EmailService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private extraChannels(): AutomationExtraChannel[] {
    try {
      const found = this.moduleRef.get<
        AutomationExtraChannel | AutomationExtraChannel[]
      >(AUTOMATION_EXTRA_CHANNELS, { strict: false });
      return Array.isArray(found) ? found : found ? [found] : [];
    } catch {
      return [];
    }
  }

  /**
   * Resolve who an action reaches for one subject. Read-only, so dry runs use
   * it too. Rules written in the CLIENT portal only ever reach that client's
   * own users, whatever the stored definition says.
   */
  async recipients(
    rule: RuleLike,
    action: RuleAction,
    subject: RuleSubject,
    q: Pick<DataSource, 'query'> = this.ds,
  ): Promise<Recipient[]> {
    const role =
      action.recipientRole || (action.recipientUserId ? 'USER' : 'OWNER');
    let rows: Recipient[] = [];
    const one = async (id: string | null | undefined) =>
      id
        ? await q.query(
            `SELECT ${USER_COLS} FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1 AND ${ACTIVE}`,
            [id],
          )
        : [];
    switch (role) {
      case 'OWNER':
        rows = await one(subject.owner_user_id);
        break;
      case 'AUDITOR':
        rows = await one(subject.auditor_user_id);
        break;
      case 'USER':
        rows = await one(action.recipientUserId);
        break;
      case 'CRM':
        rows = await q.query(
          `SELECT ${USER_COLS} FROM client_assignments_current ca
           JOIN users u ON u.id = ca.assigned_to_user_id JOIN roles r ON r.id = u.role_id
           WHERE ca.client_id = $1 AND ca.assignment_type = 'CRM' AND ${ACTIVE} LIMIT 1`,
          [subject.client_id],
        );
        break;
      case 'CLIENT_ADMIN':
        rows = await q.query(
          `SELECT ${USER_COLS} FROM users u JOIN roles r ON r.id = u.role_id
           WHERE u.client_id = $1 AND r.code = 'CLIENT' AND COALESCE(u.user_type, '') <> 'BRANCH' AND ${ACTIVE}
           ORDER BY u.name LIMIT 20`,
          [subject.client_id],
        );
        break;
      case 'BRANCH_USERS':
        rows = subject.branch_id
          ? await q.query(
              `SELECT DISTINCT ${USER_COLS} FROM users u JOIN roles r ON r.id = u.role_id
               JOIN user_branches ub ON ub.user_id = u.id
               WHERE ub.branch_id = $1 AND u.client_id = $2 AND ${ACTIVE}
                 AND (r.code IN ('BRANCH','BRANCH_DESK') OR (r.code = 'CLIENT' AND u.user_type = 'BRANCH'))
               LIMIT 20`,
              [subject.branch_id, subject.client_id],
            )
          : [];
        break;
      case 'ADMIN':
        rows = await q.query(
          `SELECT ${USER_COLS} FROM users u JOIN roles r ON r.id = u.role_id
           WHERE r.code = 'ADMIN' AND ${ACTIVE} ORDER BY u.name LIMIT 20`,
        );
        break;
    }
    if (rule.ownerRole === 'CLIENT')
      rows = rows.filter((r) => r.client_id === rule.clientId);
    return rows;
  }

  private text(rule: RuleLike, action: RuleAction, subject: RuleSubject) {
    const where = [subject.client_name, subject.branch_name]
      .filter(Boolean)
      .join(' / ');
    const due = subject.due_date ? ` (date: ${subject.due_date})` : '';
    const escalate = action.type === 'ESCALATE';
    const title =
      `${escalate ? 'Escalation' : 'Reminder'}: ${subject.title}`.slice(0, 250);
    const message =
      `${escalate ? 'Escalated by' : 'Sent by'} automation rule "${rule.name}".\n` +
      `${TRIGGER_CATALOG[rule.trigger.type].label}: ${subject.title}${due}\n` +
      (where ? `Where: ${where}\n` : '') +
      (action.message ? `\n${action.message}` : '');
    return { title, message };
  }

  /** What the action would do, without writing anything. */
  async describe(
    rule: RuleLike,
    action: RuleAction,
    subject: RuleSubject,
  ): Promise<ActionOutcome> {
    const people = await this.recipients(rule, action, subject);
    const out: ActionOutcome = {
      type: action.type,
      recipientRole: action.recipientRole,
      recipients: people.map((p) => ({ id: p.id, name: p.name })),
    };
    if (action.type === 'CREATE_TASK') {
      const assignment = this.assignment(action, subject, people);
      if (!assignment) out.skipped = 'No one to assign the task to';
      else out.taskAssignedRole = assignment.role;
    } else {
      out.channels = channelsOf(action);
      if (!people.length) out.skipped = 'No recipient found';
    }
    return out;
  }

  private assignment(
    action: RuleAction,
    subject: RuleSubject,
    people: Recipient[],
  ) {
    const role =
      action.recipientRole || (action.recipientUserId ? 'USER' : 'OWNER');
    // Shared queues: the whole company or branch sees the task.
    if (role === 'CLIENT_ADMIN')
      return { role: 'CLIENT' as const, userId: null };
    if (role === 'BRANCH_USERS')
      return subject.branch_id
        ? { role: 'BRANCH' as const, userId: null }
        : null;
    if (role === 'ADMIN') return { role: 'ADMIN' as const, userId: null };
    return people[0]
      ? { role: taskRole(people[0]), userId: people[0].id }
      : null;
  }

  /**
   * Perform one action inside the firing transaction. Database effects (task,
   * in-app notification) commit together with the firing record; e-mail and
   * extra channels are returned as after-commit work so a rollback never leaves
   * a message sent for a firing that did not happen.
   */
  async apply(
    manager: EntityManager,
    rule: RuleLike & { id: string },
    stepIndex: number,
    actionIndex: number,
    action: RuleAction,
    subject: RuleSubject,
    firingId: string,
    today: string,
  ): Promise<{ outcome: ActionOutcome; after: AfterCommit[] }> {
    const people = await this.recipients(rule, action, subject, manager);
    const outcome: ActionOutcome = {
      type: action.type,
      recipientRole: action.recipientRole,
      recipients: people.map((p) => ({ id: p.id, name: p.name })),
    };
    const after: AfterCommit[] = [];
    if (action.type === 'CREATE_TASK') {
      const assignment = this.assignment(action, subject, people);
      if (!assignment) {
        outcome.skipped = 'No one to assign the task to';
        return { outcome, after };
      }
      const task = await this.tasks.createTask(
        {
          module: TRIGGER_CATALOG[rule.trigger.type].module,
          title: `${rule.name}: ${subject.title}`.slice(0, 250),
          description:
            `Created by automation rule "${rule.name}" (${rule.id}).\n` +
            `${TRIGGER_CATALOG[rule.trigger.type].label}: ${subject.title}` +
            (subject.due_date ? ` — ${subject.due_date}` : '') +
            (action.message ? `\n\n${action.message}` : ''),
          referenceId: ruleReferenceId(
            rule.id,
            stepIndex,
            actionIndex,
            subject.subject_key,
          ),
          referenceType: 'AUTOMATION_RULE',
          priority: action.priority || 'MEDIUM',
          assignedRole: assignment.role,
          assignedUserId: assignment.userId,
          clientId: subject.client_id,
          branchId: subject.branch_id,
          dueDate: new Date(
            `${addCalendarDays(today, action.dueInDays ?? 7)}T00:00:00Z`,
          ),
        },
        manager,
      );
      outcome.taskId = task?.id;
      outcome.taskAssignedRole = assignment.role;
      return { outcome, after };
    }

    const channels = channelsOf(action);
    outcome.channels = channels;
    if (!people.length) {
      outcome.skipped = 'No recipient found';
      return { outcome, after };
    }
    const { title, message } = this.text(rule, action, subject);
    const escalate = action.type === 'ESCALATE';
    for (const person of people) {
      const sourceKey = `automation-rule:${firingId}:${actionIndex}:${person.id}`;
      if (channels.includes('IN_APP')) {
        const ticket = await manager.save(
          NotificationEntity,
          manager.create(NotificationEntity, {
            createdByUserId: person.id,
            createdByRole: 'SYSTEM',
            assignedToUserId: person.id,
            assignedToRole: person.role_code,
            clientId: subject.client_id,
            branchId: subject.branch_id,
            queryType:
              rule.trigger.type === 'AUDIT_NC_OPEN' ? 'AUDIT' : 'COMPLIANCE',
            subject: title,
            status: 'OPEN',
            priority: escalate ? 1 : 2,
            sourceKey,
          }),
        );
        await manager.save(
          NotificationMessageEntity,
          manager.create(NotificationMessageEntity, {
            notificationId: ticket.id,
            senderUserId: person.id,
            message,
            attachmentPath: null,
          }),
        );
      }
      if (channels.includes('EMAIL') && person.email) {
        const to = person.email;
        after.push(async () => {
          const html = esc(message).replace(/\n/g, '<br>');
          await this.email.send(to, title, title, `<p>${html}</p>`);
        });
      }
      for (const channel of this.extraChannels())
        after.push(async () => {
          await channel.send({
            userId: person.id,
            clientId: subject.client_id,
            branchId: subject.branch_id,
            title,
            message,
            sourceKey,
          });
        });
    }
    return { outcome, after };
  }
}
