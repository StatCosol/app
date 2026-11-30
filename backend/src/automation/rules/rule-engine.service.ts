import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import {
  addCalendarDays,
  operationalDate,
} from '../../common/operational-date';
import { buildTriggerQuery } from './rule-triggers';
import {
  ActionOutcome,
  AfterCommit,
  RuleActionsService,
} from './rule-actions.service';
import {
  MAX_ACTIONS_PER_RUN,
  MAX_SUBJECTS_PER_EVALUATION,
  RULE_RUN_KEY,
  RuleDefinition,
  RuleOwnerRole,
  RuleSubject,
  StoredRule,
} from './rule.types';

export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}

/** Current wall-clock HH:MM in India, for comparing with a rule's runAt. */
export function istTime(now = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
}

/** Map an automation_rules row to the domain shape. */
export function toRule(row: any): StoredRule {
  return {
    id: row.id,
    clientId: row.client_id,
    name: row.name,
    description: row.description,
    trigger: row.trigger,
    conditions: row.conditions || {},
    steps: row.steps || [],
    runAt: row.run_at,
    maxActionsPerRun: row.max_actions_per_run,
    enabled: row.enabled,
    ownerRole: row.owner_role,
    templateKey: row.template_key,
    version: row.version,
  };
}

type EvaluableRule = RuleDefinition & { id?: string; ownerRole: RuleOwnerRole };

export interface PlannedFiring {
  subjectKey: string;
  subjectTitle: string;
  clientName?: string;
  branchName?: string | null;
  dueDate: string | null;
  stepIndex: number;
  afterDays: number;
  actions: ActionOutcome[];
}

@Injectable()
export class RuleEngineService {
  private readonly logger = new Logger(RuleEngineService.name);
  constructor(
    private readonly ds: DataSource,
    private readonly actions: RuleActionsService,
  ) {}

  /** Records the trigger + conditions match today, within the rule's scope. */
  async evaluate(
    rule: EvaluableRule,
    today = operationalDate(),
  ): Promise<RuleSubject[]> {
    const q = buildTriggerQuery(
      rule.trigger,
      rule.conditions || {},
      rule.clientId,
      today,
    );
    if (!q) return [];
    return this.ds.query(q.sql, q.params);
  }

  private async history(ruleId: string | undefined) {
    if (!ruleId)
      return { firstSeen: new Map<string, string>(), fired: new Set<string>() };
    const [seen, fired] = await Promise.all([
      this.ds.query(
        'SELECT subject_key, first_matched_on::text AS first FROM automation_rule_subjects WHERE rule_id = $1',
        [ruleId],
      ),
      this.ds.query(
        'SELECT step_index, subject_key FROM automation_rule_firings WHERE rule_id = $1',
        [ruleId],
      ),
    ]);
    return {
      firstSeen: new Map<string, string>(
        seen.map((r: any) => [r.subject_key, r.first]),
      ),
      fired: new Set<string>(
        fired.map((r: any) => `${r.step_index}|${r.subject_key}`),
      ),
    };
  }

  /**
   * What a run today WOULD do. Only SELECTs: no firing, subject, task,
   * notification or run row is written. Works for unsaved definitions too.
   */
  async dryRun(rule: EvaluableRule, today = operationalDate()) {
    const subjects = await this.evaluate(rule, today);
    const { firstSeen, fired } = await this.history(rule.id);
    const limit = Math.min(rule.maxActionsPerRun || 100, MAX_ACTIONS_PER_RUN);
    const planned: PlannedFiring[] = [];
    const upcoming: { subjectTitle: string; stepIndex: number; on: string }[] =
      [];
    let actionCount = 0,
      limited = false;
    for (const s of subjects) {
      const first = firstSeen.get(s.subject_key) || today;
      const age = daysBetween(first, today);
      for (const [i, step] of rule.steps.entries()) {
        if (fired.has(`${i}|${s.subject_key}`)) continue;
        if (step.afterDays > age) {
          if (upcoming.length < 50)
            upcoming.push({
              subjectTitle: s.title,
              stepIndex: i,
              on: addCalendarDays(first, step.afterDays),
            });
          continue;
        }
        if (actionCount + step.actions.length > limit) {
          limited = true;
          continue;
        }
        actionCount += step.actions.length;
        if (planned.length < 200)
          planned.push({
            subjectKey: s.subject_key,
            subjectTitle: s.title,
            clientName: s.client_name,
            branchName: s.branch_name,
            dueDate: s.due_date,
            stepIndex: i,
            afterDays: step.afterDays,
            actions: await Promise.all(
              step.actions.map((a) => this.actions.describe(rule, a, s)),
            ),
          });
      }
    }
    return {
      asOf: today,
      matched: subjects.length,
      matchedCapped: subjects.length >= MAX_SUBJECTS_PER_EVALUATION,
      records: subjects.slice(0, 50).map((s) => ({
        key: s.subject_key,
        type: s.subject_type,
        title: s.title,
        clientName: s.client_name,
        branchName: s.branch_name,
        dueDate: s.due_date,
        firstMatchedOn: firstSeen.get(s.subject_key) || null,
      })),
      wouldFire: planned,
      actionCount,
      limitedByMaxActions: limited,
      upcoming,
      note: 'Preview only — nothing was created or sent. Records can change before the rule runs.',
    };
  }

  /**
   * Execute a saved rule. Holds a per-rule session lock, records the run in
   * automation_runs (the Control Centre history) and fires each due step at
   * most once per subject.
   */
  async execute(
    ruleId: string,
    trigger: 'MANUAL' | 'SCHEDULED',
    requestKey: string,
    actorId: string | null,
    today = operationalDate(),
  ) {
    const runner = this.ds.createQueryRunner();
    await runner.connect();
    const lockKey = 'automation-rule:' + ruleId;
    let locked = false;
    try {
      [{ locked }] = await runner.query(
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
        [lockKey],
      );
      if (!locked) throw new ConflictException('This rule is already running.');
      const [row] = await runner.query(
        `SELECT r.* FROM automation_rules r LEFT JOIN clients c ON c.id = r.client_id
         WHERE r.id = $1 AND r.deleted_at IS NULL AND (r.client_id IS NULL OR c.is_deleted = false)`,
        [ruleId],
      );
      if (!row) throw new NotFoundException('Rule not found');
      const rule = toRule(row);
      const [existing] = await runner.query(
        'SELECT * FROM automation_runs WHERE request_key = $1',
        [requestKey],
      );
      if (existing) return existing;
      if (!rule.enabled)
        throw new ConflictException(
          'Enable the rule before running it. Use the preview to test a disabled rule.',
        );
      // Holding the rule lock proves no earlier worker for this rule is still alive.
      await runner.query(
        `UPDATE automation_runs SET status = 'INTERRUPTED', finished_at = now(),
           error_message = 'Worker stopped before completion. Fired steps are not repeated.'
         WHERE control_id = $1 AND rule_key = $2 AND status = 'RUNNING'`,
        [rule.id, RULE_RUN_KEY],
      );
      let [run] = await runner.query(
        `INSERT INTO automation_runs (control_id, rule_key, request_key, trigger_type, actor_id, status, snapshot)
         VALUES ($1, $2, $3, $4, $5, 'RUNNING', $6::jsonb) RETURNING *`,
        [
          rule.id,
          RULE_RUN_KEY,
          requestKey,
          trigger,
          actorId,
          JSON.stringify({
            ruleId: rule.id,
            name: rule.name,
            version: rule.version,
            scope: { clientId: rule.clientId || undefined },
            trigger: rule.trigger,
            conditions: rule.conditions,
            steps: rule.steps,
          }),
        ],
      );
      try {
        const result = await this.fire(rule, run.id, today);
        [run] = await runner.query(
          `WITH changed AS (UPDATE automation_runs SET status = $2, result = $3::jsonb, finished_at = now() WHERE id = $1 RETURNING *) SELECT * FROM changed`,
          [
            run.id,
            result.failures ? 'PARTIAL' : 'SUCCEEDED',
            JSON.stringify(result),
          ],
        );
        await runner.query(
          'UPDATE automation_rules SET last_run_at = now() WHERE id = $1',
          [rule.id],
        );
      } catch (error) {
        this.logger.error(
          `Rule ${rule.id} run ${run.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        [run] = await runner.query(
          `WITH changed AS (UPDATE automation_runs SET status = 'FAILED', finished_at = now(),
             error_message = 'Execution failed. Steps that already fired are not repeated; inspect server logs.'
           WHERE id = $1 RETURNING *) SELECT * FROM changed`,
          [run.id],
        );
      }
      return run;
    } finally {
      try {
        if (locked)
          await runner.query(
            'SELECT pg_advisory_unlock(hashtextextended($1,0))',
            [lockKey],
          );
      } finally {
        await runner.release();
      }
    }
  }

  private async fire(rule: StoredRule, runId: string, today: string) {
    const subjects = await this.evaluate(rule, today);
    // Remember when each subject first matched; step delays count from then.
    if (subjects.length)
      await this.ds.query(
        `INSERT INTO automation_rule_subjects (rule_id, subject_key, first_matched_on, last_matched_on)
         SELECT $1, k, $3::date, $3::date FROM unnest($2::text[]) k
         ON CONFLICT (rule_id, subject_key) DO UPDATE SET last_matched_on = EXCLUDED.last_matched_on`,
        [rule.id, subjects.map((s) => s.subject_key), today],
      );
    const { firstSeen, fired } = await this.history(rule.id);
    const limit = Math.min(rule.maxActionsPerRun || 100, MAX_ACTIONS_PER_RUN);
    const result = {
      asOf: today,
      matched: subjects.length,
      stepsFired: 0,
      actions: 0,
      tasksCreated: 0,
      notified: 0,
      skippedActions: 0,
      alreadyFired: 0,
      waitingForDelay: 0,
      failures: 0,
      limitedByMaxActions: false,
    };
    for (const s of subjects) {
      const age = daysBetween(firstSeen.get(s.subject_key) || today, today);
      for (const [i, step] of rule.steps.entries()) {
        if (fired.has(`${i}|${s.subject_key}`)) {
          result.alreadyFired++;
          continue;
        }
        if (step.afterDays > age) {
          result.waitingForDelay++;
          continue;
        }
        if (result.actions + step.actions.length > limit) {
          result.limitedByMaxActions = true;
          continue;
        }
        try {
          const outcome = await this.fireStep(rule, i, s, runId, today);
          if (!outcome) {
            result.alreadyFired++;
            continue;
          }
          result.stepsFired++;
          result.actions += step.actions.length;
          for (const o of outcome.outcomes) {
            if (o.skipped) result.skippedActions++;
            else if (o.type === 'CREATE_TASK') result.tasksCreated++;
            else result.notified += o.recipients.length;
          }
          result.failures += outcome.deliveryFailures;
        } catch (error) {
          result.failures++;
          this.logger.warn(
            `Rule ${rule.id} step ${i} on ${s.subject_key}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    return result;
  }

  /**
   * Claim (rule, step, subject) and perform its actions in one transaction.
   * Returns null when another run already fired it.
   */
  async fireStep(
    rule: StoredRule,
    stepIndex: number,
    s: RuleSubject,
    runId: string,
    today: string,
  ) {
    const after: AfterCommit[] = [];
    const outcomes = await this.ds.transaction(
      'READ COMMITTED',
      async (manager) => {
        const [claim] = await manager.query(
          `INSERT INTO automation_rule_firings (rule_id, step_index, subject_key, subject_type, subject_id, client_id, branch_id, run_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (rule_id, step_index, subject_key) DO NOTHING RETURNING id`,
          [
            rule.id,
            stepIndex,
            s.subject_key,
            s.subject_type,
            s.subject_id,
            s.client_id,
            s.branch_id,
            runId,
          ],
        );
        if (!claim) return null;
        const results: ActionOutcome[] = [];
        for (const [a, action] of rule.steps[stepIndex].actions.entries()) {
          const done = await this.actions.apply(
            manager,
            rule,
            stepIndex,
            a,
            action,
            s,
            claim.id,
            today,
          );
          results.push(done.outcome);
          after.push(...done.after);
        }
        await manager.query(
          'UPDATE automation_rule_firings SET outcome = $2::jsonb WHERE id = $1',
          [claim.id, JSON.stringify(results)],
        );
        return results;
      },
    );
    if (!outcomes) return null;
    // External channels run after commit. A failed e-mail is counted, not retried:
    // the in-app record already exists and retrying would duplicate it.
    let deliveryFailures = 0;
    for (const send of after)
      try {
        await send();
      } catch (error) {
        deliveryFailures++;
        this.logger.warn(
          `Rule ${rule.id} delivery failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    return { outcomes, deliveryFailures };
  }

  /** One IST cron: every five minutes, run each enabled rule once a day at or after its time. */
  @Cron('0 */5 * * * *', { timeZone: 'Asia/Kolkata' })
  async tick(now = new Date()) {
    const today = operationalDate(now);
    const due: { id: string }[] = await this.ds.query(
      `SELECT r.id FROM automation_rules r LEFT JOIN clients c ON c.id = r.client_id
       WHERE r.enabled = true AND r.deleted_at IS NULL AND r.run_at <= $1
         AND (r.client_id IS NULL OR c.is_deleted = false)
         AND NOT EXISTS (SELECT 1 FROM automation_runs ar WHERE ar.request_key = 'rule:' || r.id || ':schedule:' || $2)
       ORDER BY r.run_at, r.id LIMIT 50`,
      [istTime(now), today],
    );
    for (const { id } of due)
      try {
        await this.execute(
          id,
          'SCHEDULED',
          `rule:${id}:schedule:${today}`,
          null,
          today,
        );
      } catch (error) {
        if (!(error instanceof ConflictException))
          this.logger.error(
            `Scheduled rule ${id}: ${error instanceof Error ? error.message : String(error)}`,
          );
      }
  }
}
