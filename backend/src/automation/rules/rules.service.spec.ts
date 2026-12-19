import { readFileSync } from 'fs';
import { join } from 'path';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { RulesService, RuleActor } from './rules.service';
import { RuleActionsService } from './rule-actions.service';
import { AUTOMATION_RULES_SCHEMA_SQL } from './rule-schema';
import { SaveRuleDto } from './rule.dto';
import { RuleSubject } from './rule.types';
import { createGlobalValidationPipe } from '../../common/validators/global-validation-pipe';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RULE_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const USER_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const USER_A = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

const crmA: RuleActor = { userId: 'crm', role: 'CRM', clientIds: [A] };
const clientA: RuleActor = { userId: 'cl', role: 'CLIENT', clientIds: [A] };
const admin: RuleActor = { userId: 'adm', role: 'ADMIN', clientIds: null };

const dto = (over: Partial<SaveRuleDto> = {}): SaveRuleDto =>
  ({
    clientId: A,
    name: 'Chase uploads',
    trigger: { type: 'UPLOAD_MISSING', dayOfMonth: 10 },
    conditions: {},
    steps: [
      {
        afterDays: 0,
        actions: [{ type: 'NOTIFY', recipientRole: 'BRANCH_USERS' }],
      },
    ],
    ...over,
  }) as SaveRuleDto;

function service() {
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    if (sql.includes('FROM clients WHERE id = $1'))
      return [A, B].includes(params[0]) ? [{ id: params[0] }] : [];
    if (sql.includes('FROM automation_rules WHERE id = $1'))
      return params[0] === RULE_B
        ? [{ id: RULE_B, client_id: B, trigger: {}, steps: [], version: 1 }]
        : [];
    if (/role_code FROM users u[\s\S]*WHERE u\.id = \$1/.test(sql))
      return params[0] === USER_B
        ? [{ id: USER_B, client_id: B, role_code: 'CLIENT' }]
        : params[0] === USER_A
          ? [{ id: USER_A, client_id: A, role_code: 'CLIENT' }]
          : [];
    if (sql.includes('FROM client_assignments_current WHERE client_id'))
      return [];
    if (sql.includes('FROM client_branches WHERE id = ANY'))
      return (params[0] as string[])
        .filter((b) => b !== B)
        .map((id) => ({ id }));
    if (sql.includes('INSERT INTO automation_rules'))
      return [{ id: 'new', client_id: params[0], version: 1 }];
    return [];
  });
  const engine: any = {
    dryRun: jest.fn(async () => ({ ok: true })),
    execute: jest.fn(),
  };
  const svc = new RulesService(
    { query } as any,
    { getScope: jest.fn() } as any,
    engine,
  );
  return { svc, query, engine };
}

describe('RulesService scope', () => {
  it('client A’s CRM cannot see, change, preview or run client B’s rule', async () => {
    const { svc, engine } = service();
    await expect(svc.get(crmA, RULE_B)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      svc.update(crmA, RULE_B, dto({ clientId: B, version: 1 })),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.setEnabled(crmA, RULE_B, true, 1)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(svc.remove(crmA, RULE_B)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(svc.dryRun(crmA, RULE_B)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(svc.run(crmA, RULE_B, 'request-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(engine.execute).not.toHaveBeenCalled();
  });

  it('cannot create, preview or list rules for another company', async () => {
    const { svc, engine } = service();
    await expect(svc.create(crmA, dto({ clientId: B }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      svc.preview(clientA, dto({ clientId: B })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.list(crmA, B)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.options(clientA, B)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(engine.dryRun).not.toHaveBeenCalled();
  });

  it('lists only rules of the actor’s companies', async () => {
    const { svc, query } = service();
    await svc.list(crmA);
    const [sql, params] = query.mock.calls.at(-1)!;
    expect(sql).toContain('r.client_id = ANY($1::uuid[])');
    expect(params).toEqual([[A]]);
  });

  it('only ADMIN may create a global rule', async () => {
    const { svc } = service();
    await expect(
      svc.create(crmA, dto({ clientId: undefined })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.create(admin, dto({ clientId: undefined })),
    ).resolves.toBeTruthy();
  });

  it('CLIENT rules can only reach the company’s own people', async () => {
    const { svc } = service();
    for (const role of ['CRM', 'ADMIN', 'AUDITOR'] as const)
      await expect(
        svc.create(
          clientA,
          dto({
            steps: [
              {
                afterDays: 0,
                actions: [{ type: 'NOTIFY', recipientRole: role }],
              },
            ],
          }),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.create(
        clientA,
        dto({
          steps: [
            {
              afterDays: 0,
              actions: [
                {
                  type: 'CREATE_TASK',
                  recipientRole: 'USER',
                  recipientUserId: USER_B,
                },
              ],
            },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.create(
        clientA,
        dto({
          steps: [
            {
              afterDays: 0,
              actions: [
                {
                  type: 'CREATE_TASK',
                  recipientRole: 'USER',
                  recipientUserId: USER_A,
                },
              ],
            },
          ],
        }),
      ),
    ).resolves.toBeTruthy();
  });

  it('a CRM cannot name a user from another company', async () => {
    const { svc } = service();
    await expect(
      svc.create(
        crmA,
        dto({
          steps: [
            {
              afterDays: 0,
              actions: [
                {
                  type: 'NOTIFY',
                  recipientRole: 'USER',
                  recipientUserId: USER_B,
                },
              ],
            },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('validates branch ids belong to the rule’s company', async () => {
    const { svc } = service();
    await expect(
      svc.create(crmA, dto({ conditions: { branchIds: [B] } })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires steps in increasing delay order and sensible actions', async () => {
    const { svc } = service();
    const steps = [
      { afterDays: 3, actions: [{ type: 'NOTIFY' as const }] },
      { afterDays: 3, actions: [{ type: 'NOTIFY' as const }] },
    ];
    await expect(svc.create(crmA, dto({ steps }))).rejects.toThrow(
      'wait longer',
    );
    await expect(
      svc.create(
        crmA,
        dto({
          steps: [
            {
              afterDays: 0,
              actions: [{ type: 'NOTIFY', recipientRole: 'AUDITOR' }],
            },
          ],
        }),
      ),
    ).rejects.toThrow('audit findings');
  });

  it('new rules always start disabled, including from templates', async () => {
    const { svc, query } = service();
    await svc.create(crmA, dto({ templateKey: 'upload-missing-chase' }));
    const insert = query.mock.calls.find(([s]) =>
      s.includes('INSERT INTO automation_rules'),
    )!;
    expect(insert[0]).toMatch(/\$8,false,\$9/);
  });

  it('templates not offered to a portal cannot be used there', async () => {
    const { svc } = service();
    await expect(
      svc.create(clientA, dto({ templateKey: 'mirror-expiry-renewals' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('RuleActionsService recipients', () => {
  const subject: RuleSubject = {
    subject_key: 'k',
    subject_type: 'TASK',
    subject_id: 'k',
    client_id: A,
    branch_id: null,
    state_code: null,
    category: null,
    document_type: null,
    priority: null,
    title: 't',
    due_date: null,
    owner_user_id: USER_B,
    auditor_user_id: null,
  };
  it('drops recipients outside the company for CLIENT-owned rules at run time', async () => {
    const ds: any = {
      query: jest.fn(async () => [
        { id: USER_B, client_id: B, role_code: 'CLIENT' },
      ]),
    };
    const svc = new RuleActionsService(
      ds,
      {} as any,
      {} as any,
      { get: () => undefined } as any,
    );
    const rule = {
      clientId: A,
      ownerRole: 'CLIENT' as const,
      name: 'r',
      trigger: { type: 'TASK_OVERDUE' as const },
    };
    expect(
      await svc.recipients(
        rule,
        { type: 'NOTIFY', recipientRole: 'OWNER' },
        subject,
      ),
    ).toEqual([]);
    expect(
      await svc.recipients(
        { ...rule, ownerRole: 'ADMIN' },
        { type: 'NOTIFY', recipientRole: 'OWNER' },
        subject,
      ),
    ).toHaveLength(1);
  });
});

describe('SaveRuleDto through the real global pipe', () => {
  const pipe = createGlobalValidationPipe();
  const run = (body: unknown) =>
    pipe.transform(JSON.parse(JSON.stringify(body)), {
      type: 'body',
      metatype: SaveRuleDto,
      data: '',
    });

  it('keeps nested steps and actions as objects', async () => {
    const out = await run({
      clientId: A,
      name: 'x',
      trigger: { type: 'AUDIT_NC_OPEN', days: 14 },
      conditions: { branchIds: [B], stateCodes: ['KA'] },
      steps: [
        {
          afterDays: 0,
          actions: [
            {
              type: 'NOTIFY',
              recipientRole: 'AUDITOR',
              channels: ['IN_APP', 'EMAIL'],
            },
          ],
        },
      ],
    });
    expect(out.steps[0].actions[0]).toEqual(
      expect.objectContaining({ type: 'NOTIFY', recipientRole: 'AUDITOR' }),
    );
    expect(out.steps[0].actions[0].channels).toEqual(['IN_APP', 'EMAIL']);
    expect(out.conditions.stateCodes).toEqual(['KA']);
  });

  it.each([
    ['unknown nested action type', { type: 'DELETE_EVERYTHING' }],
    ['unknown nested property', { type: 'NOTIFY', sql: 'x' }],
    ['unknown channel', { type: 'NOTIFY', channels: ['SMS'] }],
    [
      'bad user id',
      { type: 'NOTIFY', recipientRole: 'USER', recipientUserId: 'not-a-uuid' },
    ],
  ])('rejects %s', async (_label, action) => {
    await expect(
      run({
        clientId: A,
        name: 'x',
        trigger: { type: 'TASK_OVERDUE' },
        steps: [{ afterDays: 0, actions: [action] }],
      }),
    ).rejects.toBeTruthy();
  });

  it('rejects an empty step list, bad trigger and bad time', async () => {
    await expect(
      run({ name: 'x', trigger: { type: 'TASK_OVERDUE' }, steps: [] }),
    ).rejects.toBeTruthy();
    await expect(
      run({
        name: 'x',
        trigger: { type: 'NOPE' },
        steps: [{ afterDays: 0, actions: [{ type: 'NOTIFY' }] }],
      }),
    ).rejects.toBeTruthy();
    await expect(
      run({
        name: 'x',
        trigger: { type: 'TASK_OVERDUE' },
        runAt: '25:00',
        steps: [{ afterDays: 0, actions: [{ type: 'NOTIFY' }] }],
      }),
    ).rejects.toBeTruthy();
  });
});

describe('automation rules schema', () => {
  it('the migration file carries exactly the boot-patch SQL', () => {
    const file = readFileSync(
      join(__dirname, '../../../migrations/20261201_automation_rules.sql'),
      'utf8',
    );
    expect(file.replace(/\r\n/g, '\n')).toContain(
      AUTOMATION_RULES_SCHEMA_SQL.trim(),
    );
  });
  it('makes firings unique per rule, step and subject', () => {
    expect(AUTOMATION_RULES_SCHEMA_SQL).toContain(
      'UNIQUE (rule_id, step_index, subject_key)',
    );
  });
});
