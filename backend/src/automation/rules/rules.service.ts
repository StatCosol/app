import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccessScopeService, ReqUser } from '../../access/access-scope.service';
import { RuleEngineService, toRule } from './rule-engine.service';
import { RULE_TEMPLATES } from './rule-templates';
import { SaveRuleDto } from './rule.dto';
import {
  CLIENT_RECIPIENT_ROLES,
  RECIPIENT_ROLES,
  RULE_RUN_KEY,
  RuleDefinition,
  RuleOwnerRole,
  StoredRule,
  TRIGGER_CATALOG,
} from './rule.types';

/** Who is asking, reduced to what rule permissions need. */
export interface RuleActor {
  userId: string;
  role: RuleOwnerRole;
  /** null = every client (ADMIN). */
  clientIds: string[] | null;
}

@Injectable()
export class RulesService {
  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessScopeService,
    private readonly engine: RuleEngineService,
  ) {}

  /**
   * ADMIN: every client and global rules. CRM: assigned clients only.
   * CLIENT: master (company-level) users of their own client only; branch
   * users cannot manage rules.
   */
  async actor(user: ReqUser): Promise<RuleActor> {
    const userId = user.userId || user.id;
    if (!userId) throw new ForbiddenException('User identity required');
    if (user.roleCode === 'ADMIN')
      return { userId, role: 'ADMIN', clientIds: null };
    const scope = await this.access.getScope(user);
    if (user.roleCode === 'CRM' && scope.level === 'clients')
      return {
        userId,
        role: 'CRM',
        clientIds: (scope.clientIds || []).map((c) => c.toLowerCase()),
      };
    if (
      user.roleCode === 'CLIENT' &&
      scope.level === 'client' &&
      scope.clientId
    )
      return {
        userId,
        role: 'CLIENT',
        clientIds: [scope.clientId.toLowerCase()],
      };
    throw new ForbiddenException(
      'Automation rules are not available for this account',
    );
  }

  private assertClient(actor: RuleActor, clientId: string | null) {
    if (actor.clientIds === null) return;
    if (!clientId || !actor.clientIds.includes(clientId.toLowerCase()))
      throw new ForbiddenException('Company not in your scope');
  }

  private async load(actor: RuleActor, id: string): Promise<StoredRule> {
    const [row] = await this.ds.query(
      'SELECT * FROM automation_rules WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    // Out-of-scope rules are reported as missing so ids cannot be probed.
    if (
      !row ||
      (actor.clientIds !== null && !actor.clientIds.includes(row.client_id))
    )
      throw new NotFoundException('Rule not found');
    return toRule(row);
  }

  /** Validate every id and every role in a definition against the actor's scope. */
  async validate(actor: RuleActor, dto: SaveRuleDto): Promise<RuleDefinition> {
    const clientId = dto.clientId?.toLowerCase() || null;
    if (!clientId && actor.role !== 'ADMIN')
      throw new BadRequestException('Choose a company for this rule');
    this.assertClient(actor, clientId);
    if (clientId) {
      const ok = await this.ds.query(
        'SELECT id FROM clients WHERE id = $1 AND is_deleted = false',
        [clientId],
      );
      if (!ok.length) throw new BadRequestException('Company is unavailable');
    }
    const conditions = dto.conditions || {};
    const branchIds = [
      ...new Set((conditions.branchIds || []).map((b) => b.toLowerCase())),
    ];
    if (branchIds.length) {
      if (!clientId)
        throw new BadRequestException(
          'Choose a company before filtering by branch',
        );
      const rows = await this.ds.query(
        `SELECT id FROM client_branches WHERE id = ANY($1::uuid[]) AND clientid = $2 AND isactive = true AND deletedat IS NULL`,
        [branchIds, clientId],
      );
      if (rows.length !== branchIds.length)
        throw new BadRequestException(
          'A selected branch does not belong to this company or is inactive',
        );
    }
    const meta = TRIGGER_CATALOG[dto.trigger.type];
    const trigger =
      meta.param === 'days'
        ? {
            type: dto.trigger.type,
            days: dto.trigger.days ?? meta.defaultValue,
          }
        : {
            type: dto.trigger.type,
            dayOfMonth: dto.trigger.dayOfMonth ?? meta.defaultValue,
          };

    let previous = -1;
    for (const step of dto.steps) {
      if (step.afterDays <= previous)
        throw new BadRequestException(
          'Each step must wait longer than the one before it',
        );
      previous = step.afterDays;
      for (const action of step.actions) {
        const role =
          action.recipientRole || (action.recipientUserId ? 'USER' : 'OWNER');
        if (!(RECIPIENT_ROLES as readonly string[]).includes(role))
          throw new BadRequestException('Unknown recipient');
        if (actor.role === 'CLIENT' && !CLIENT_RECIPIENT_ROLES.includes(role))
          throw new ForbiddenException(
            'Company rules can only reach your own users',
          );
        if (role === 'USER' && !action.recipientUserId)
          throw new BadRequestException('Choose the user to notify');
        if (role !== 'USER' && action.recipientUserId)
          throw new BadRequestException(
            'A named user needs the "a specific user" recipient',
          );
        if (role === 'AUDITOR' && dto.trigger.type !== 'AUDIT_NC_OPEN')
          throw new BadRequestException(
            '"The auditor" only applies to audit findings',
          );
        if (
          role === 'BRANCH_USERS' &&
          dto.trigger.type === 'PAYROLL_NOT_RELEASED'
        )
          throw new BadRequestException(
            'Payroll is tracked per company; choose company users or the CRM',
          );
        if (action.type === 'CREATE_TASK' && action.channels?.length)
          throw new BadRequestException(
            'Tasks are not sent on channels; add a notify step instead',
          );
        if (action.type !== 'CREATE_TASK' && action.dueInDays !== undefined)
          throw new BadRequestException('Only tasks have a due date');
        if (action.recipientUserId) {
          action.recipientUserId = action.recipientUserId.toLowerCase();
          await this.assertRecipientUser(
            actor,
            clientId,
            action.recipientUserId,
          );
        }
      }
    }
    return {
      clientId,
      name: dto.name.trim(),
      description: dto.description?.trim() || null,
      trigger,
      conditions: { ...conditions, branchIds },
      steps: dto.steps.map((s) => ({
        afterDays: s.afterDays,
        actions: s.actions.map((a) => ({ ...a })),
      })),
      runAt: dto.runAt || '09:00',
      maxActionsPerRun: dto.maxActionsPerRun || 100,
    };
  }

  /**
   * A named recipient must be active and belong to the rule's company — or,
   * for ADMIN/CRM rules, be an administrator or a CRM/auditor currently
   * assigned to that company. Global (ADMIN) rules may name any active user.
   */
  private async assertRecipientUser(
    actor: RuleActor,
    clientId: string | null,
    userId: string,
  ) {
    const [u] = await this.ds.query(
      `SELECT u.id, u.client_id, r.code AS role_code FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1 AND u.is_active = true AND u.deleted_at IS NULL`,
      [userId],
    );
    if (!u)
      throw new BadRequestException(
        'The selected user is inactive or does not exist',
      );
    if (!clientId) return;
    if (u.client_id === clientId) return;
    if (actor.role === 'CLIENT')
      throw new ForbiddenException(
        'Company rules can only reach your own users',
      );
    if (u.role_code === 'ADMIN') return;
    const assigned = await this.ds.query(
      `SELECT 1 FROM client_assignments_current WHERE client_id = $1 AND assigned_to_user_id = $2 LIMIT 1`,
      [clientId, userId],
    );
    if (!assigned.length)
      throw new BadRequestException(
        'The selected user does not work on this company',
      );
  }

  async list(actor: RuleActor, clientId?: string) {
    if (clientId) this.assertClient(actor, clientId);
    const params: unknown[] = [];
    const where = ['r.deleted_at IS NULL'];
    if (actor.clientIds !== null) {
      params.push(actor.clientIds);
      where.push(`r.client_id = ANY($${params.length}::uuid[])`);
    }
    if (clientId) {
      params.push(clientId.toLowerCase());
      where.push(`r.client_id = $${params.length}`);
    }
    const rows = await this.ds.query(
      `SELECT r.*, c.client_name,
         (SELECT row_to_json(x) FROM (SELECT ar.id, ar.status, ar.started_at, ar.result FROM automation_runs ar
            WHERE ar.control_id = r.id AND ar.rule_key = '${RULE_RUN_KEY}' ORDER BY ar.started_at DESC LIMIT 1) x) AS last_run
       FROM automation_rules r LEFT JOIN clients c ON c.id = r.client_id
       WHERE ${where.join(' AND ')} ORDER BY c.client_name NULLS FIRST, r.name`,
      params,
    );
    return rows.map((r: any) => ({
      ...toRule(r),
      clientName: r.client_name,
      lastRun: r.last_run,
      updatedAt: r.updated_at,
    }));
  }

  async get(actor: RuleActor, id: string) {
    return this.load(actor, id);
  }

  async create(actor: RuleActor, dto: SaveRuleDto) {
    const def = await this.validate(actor, dto);
    const template = dto.templateKey
      ? RULE_TEMPLATES.find((t) => t.key === dto.templateKey)
      : null;
    if (dto.templateKey && !template)
      throw new BadRequestException('Unknown template');
    if (template && !template.roles.includes(actor.role))
      throw new ForbiddenException(
        'This template is not available in your portal',
      );
    const [row] = await this.ds.query(
      `INSERT INTO automation_rules (client_id, name, description, trigger, conditions, steps, run_at,
         max_actions_per_run, enabled, owner_role, template_key, created_by, updated_by)
       VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,false,$9,$10,$11,$11) RETURNING *`,
      [
        def.clientId,
        def.name,
        def.description,
        JSON.stringify(def.trigger),
        JSON.stringify(def.conditions),
        JSON.stringify(def.steps),
        def.runAt,
        def.maxActionsPerRun,
        actor.role,
        template?.key || null,
        actor.userId,
      ],
    );
    return toRule(row);
  }

  async update(actor: RuleActor, id: string, dto: SaveRuleDto) {
    const current = await this.load(actor, id);
    if (!dto.version || dto.version !== current.version)
      throw new ConflictException('This rule changed. Reload before saving.');
    if ((dto.clientId?.toLowerCase() || null) !== current.clientId)
      throw new BadRequestException(
        'A rule cannot move to another company; create a new rule instead',
      );
    const def = await this.validate(actor, dto);
    const [row] = await this.ds.query(
      `WITH changed AS (UPDATE automation_rules SET name=$3, description=$4, trigger=$5::jsonb, conditions=$6::jsonb,
         steps=$7::jsonb, run_at=$8, max_actions_per_run=$9, owner_role=$10, updated_by=$11,
         version=version+1, updated_at=now()
       WHERE id=$1 AND version=$2 AND deleted_at IS NULL RETURNING *) SELECT * FROM changed`,
      [
        id,
        dto.version,
        def.name,
        def.description,
        JSON.stringify(def.trigger),
        JSON.stringify(def.conditions),
        JSON.stringify(def.steps),
        def.runAt,
        def.maxActionsPerRun,
        actor.role,
        actor.userId,
      ],
    );
    if (!row)
      throw new ConflictException('This rule changed. Reload before saving.');
    return toRule(row);
  }

  async setEnabled(
    actor: RuleActor,
    id: string,
    enabled: boolean,
    version: number,
  ) {
    const current = await this.load(actor, id);
    // Re-check the stored definition against the actor: a CLIENT user cannot
    // switch on a rule an administrator pointed at people outside the company.
    if (enabled)
      await this.validate(actor, {
        ...current,
        clientId: current.clientId || undefined,
        description: current.description || undefined,
      } as SaveRuleDto);
    const [row] = await this.ds.query(
      `WITH changed AS (UPDATE automation_rules SET enabled=$3, updated_by=$4, version=version+1, updated_at=now()
       WHERE id=$1 AND version=$2 AND deleted_at IS NULL RETURNING *) SELECT * FROM changed`,
      [id, version, enabled, actor.userId],
    );
    if (!row)
      throw new ConflictException('This rule changed. Reload before saving.');
    return toRule(row);
  }

  async remove(actor: RuleActor, id: string) {
    await this.load(actor, id);
    await this.ds.query(
      'UPDATE automation_rules SET deleted_at=now(), enabled=false, updated_by=$2, updated_at=now() WHERE id=$1',
      [id, actor.userId],
    );
    return { deleted: true };
  }

  async preview(actor: RuleActor, dto: SaveRuleDto) {
    const def = await this.validate(actor, dto);
    return this.engine.dryRun({ ...def, ownerRole: actor.role });
  }

  async dryRun(actor: RuleActor, id: string) {
    return this.engine.dryRun(await this.load(actor, id));
  }

  async run(actor: RuleActor, id: string, requestId: string) {
    const rule = await this.load(actor, id);
    return this.engine.execute(
      rule.id,
      'MANUAL',
      `rule:${rule.id}:request:${requestId}`,
      actor.userId,
    );
  }

  async runs(actor: RuleActor, id: string) {
    const rule = await this.load(actor, id);
    const [runs, firings] = await Promise.all([
      this.ds.query(
        `SELECT r.id, r.trigger_type, r.status, r.result, r.error_message, r.started_at, r.finished_at, u.name AS actor_name
         FROM automation_runs r LEFT JOIN users u ON u.id = r.actor_id
         WHERE r.control_id = $1 AND r.rule_key = $2 ORDER BY r.started_at DESC LIMIT 30`,
        [rule.id, RULE_RUN_KEY],
      ),
      this.ds.query(
        `SELECT f.id, f.step_index, f.subject_key, f.subject_type, f.outcome, f.fired_at, f.run_id, b.branchname AS branch_name
         FROM automation_rule_firings f LEFT JOIN client_branches b ON b.id = f.branch_id
         WHERE f.rule_id = $1 ORDER BY f.fired_at DESC LIMIT 100`,
        [rule.id],
      ),
    ]);
    return { runs, firings };
  }

  /** Builder options: companies, branches, people and states within scope. */
  async options(actor: RuleActor, clientId?: string) {
    const params: unknown[] = [];
    let clientWhere = 'is_deleted = false';
    if (actor.clientIds !== null) {
      params.push(actor.clientIds);
      clientWhere += ` AND id = ANY($1::uuid[])`;
    }
    const companies = await this.ds.query(
      `SELECT id, client_name AS name FROM clients WHERE ${clientWhere} ORDER BY client_name`,
      params,
    );
    let branches: unknown[] = [],
      users: unknown[] = [];
    if (clientId) {
      this.assertClient(actor, clientId);
      branches = await this.ds.query(
        `SELECT id, branchname AS name, statecode AS "stateCode" FROM client_branches
         WHERE clientid = $1 AND isactive = true AND deletedat IS NULL ORDER BY branchname`,
        [clientId],
      );
      users = await this.ds.query(
        `SELECT u.id, u.name, r.code AS role FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = true AND u.deleted_at IS NULL AND (u.client_id = $1
           ${actor.role === 'CLIENT' ? '' : `OR u.id IN (SELECT assigned_to_user_id FROM client_assignments_current WHERE client_id = $1) OR r.code = 'ADMIN'`})
         ORDER BY u.name LIMIT 500`,
        [clientId],
      );
    } else if (actor.role === 'ADMIN') {
      users = await this.ds.query(
        `SELECT u.id, u.name, r.code AS role FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = true AND u.deleted_at IS NULL AND r.code IN ('ADMIN','CRM','AUDITOR') ORDER BY u.name`,
      );
    }
    return {
      role: actor.role,
      triggers: TRIGGER_CATALOG,
      recipientRoles:
        actor.role === 'CLIENT' ? CLIENT_RECIPIENT_ROLES : RECIPIENT_ROLES,
      templates: RULE_TEMPLATES.filter((t) => t.roles.includes(actor.role)),
      companies,
      branches,
      users,
      timeZone: 'Asia/Kolkata',
    };
  }
}
