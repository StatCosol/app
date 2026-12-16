const {
  BranchDocumentEntity,
} = require('../dist/src/branches/entities/branch-document.entity');
const { RoleEntity } = require('../dist/src/users/entities/role.entity');
const {
  CompliancePackageEntity,
} = require('../dist/src/masters/entities/compliance-package.entity');
const {
  UnitComplianceMasterEntity,
} = require('../dist/src/masters/entities/unit-compliance-master.entity');
const {
  UnitFactsEntity,
} = require('../dist/src/units/entities/unit-facts.entity');
const {
  UnitApplicableComplianceEntity,
} = require('../dist/src/units/entities/unit-applicable-compliance.entity');
const {
  UnitApplicabilityAuditEntity,
} = require('../dist/src/units/entities/unit-applicability-audit.entity');
const {
  PackageComplianceEntity,
} = require('../dist/src/masters/entities/package-compliance.entity');
const {
  PackageRuleEntity,
} = require('../dist/src/masters/entities/package-rule.entity');
const {
  ApplicabilityRuleEntity,
} = require('../dist/src/masters/entities/applicability-rule.entity');
const {
  ComplianceReturnMasterEntity,
} = require('../dist/src/branch-compliance/entities/compliance-return-master.entity');
const { AuditEntity } = require('../dist/src/audits/entities/audit.entity');
const {
  AuditNonComplianceEntity,
} = require('../dist/src/audits/entities/audit-non-compliance.entity');
const {
  AuditScheduleEntity,
} = require('../dist/src/automation/entities/audit-schedule.entity');
const {
  NotificationEntity,
} = require('../dist/src/notifications/entities/notification.entity');
const {
  NotificationMessageEntity,
} = require('../dist/src/notifications/entities/notification-message.entity');
const {
  ComplianceNotificationCenterEntity,
} = require('../dist/src/returns/entities/compliance-notification-center.entity');
const {
  ComplianceReturnEntity,
} = require('../dist/src/returns/entities/compliance-return.entity');
const {
  BranchRegistrationEntity,
} = require('../dist/src/branches/entities/branch-registration.entity');
const {
  ContractorDocumentEntity,
} = require('../dist/src/contractor/entities/contractor-document.entity');
const {
  ClientAssignmentCurrentEntity,
} = require('../dist/src/assignments/entities/client-assignment-current.entity');
// After backend build; disposable local database only. Never reads production credentials.
const assert = require('node:assert/strict'),
  path = require('node:path');
const { Client } = require('pg'),
  { DataSource, Table } = require('typeorm');
const { UserEntity } = require('../dist/src/users/entities/user.entity');
const { ClientEntity } = require('../dist/src/clients/entities/client.entity');
const { BranchEntity } = require('../dist/src/branches/entities/branch.entity');
const {
  SystemTaskEntity,
} = require('../dist/src/automation/entities/system-task.entity');
const {
  TaskEngineService,
} = require('../dist/src/automation/services/task-engine.service');
const connection = {
  host: '127.0.0.1',
  port: Number(process.env.AUTOMATION_TEST_PORT || 55439),
  user: process.env.AUTOMATION_TEST_USER || 'monthly_close_test',
  password: process.env.AUTOMATION_TEST_PASSWORD || undefined,
  database: process.env.AUTOMATION_TEST_DATABASE || 'postgres',
};
const schema = `automation_control_${Date.now()}`,
  id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
async function main() {
  const admin = new Client(connection);
  await admin.connect();
  let ds;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    ds = new DataSource({
      type: 'postgres',
      ...connection,
      username: connection.user,
      schema,
      extra: { options: `-c search_path=${schema},public -c timezone=UTC` },
      entities: [path.join(__dirname, '../dist/src/**/*.entity.js')],
      synchronize: false,
    });
    await ds.initialize();
    const entities = [
      RoleEntity,
      CompliancePackageEntity,
      UnitComplianceMasterEntity,
      UnitFactsEntity,
      UnitApplicableComplianceEntity,
      UnitApplicabilityAuditEntity,
      PackageComplianceEntity,
      PackageRuleEntity,
      ApplicabilityRuleEntity,
      ComplianceReturnMasterEntity,
      UserEntity,
      ClientEntity,
      BranchEntity,
      SystemTaskEntity,
      NotificationEntity,
      NotificationMessageEntity,
      ComplianceNotificationCenterEntity,
      ComplianceReturnEntity,
      BranchRegistrationEntity,
      ContractorDocumentEntity,
      BranchDocumentEntity,
      ClientAssignmentCurrentEntity,
      AuditEntity,
      AuditNonComplianceEntity,
      AuditScheduleEntity,
    ];
    const runner = ds.createQueryRunner();
    try {
      for (const entity of entities) {
        const table = Table.create(ds.getMetadata(entity), ds.driver);
        table.schema = schema;
        table.name = ds.getMetadata(entity).tableName;
        await runner.createTable(table, true);
      }
    } finally {
      await runner.release();
    }
    // Fill only required scalar fixture fields using actual metadata; no invented production columns.
    async function seed(entity, values) {
      const row = { ...values };
      for (const c of ds.getMetadata(entity).columns) {
        if (
          c.propertyName in row ||
          c.isNullable ||
          c.isGenerated ||
          c.default !== undefined ||
          c.isCreateDate ||
          c.isUpdateDate ||
          !c.isInsert
        )
          continue;
        row[c.propertyName] = c.enum
          ? c.enum[0]
          : c.type === 'uuid'
            ? id(999)
            : [
                  Number,
                  'int',
                  'integer',
                  'smallint',
                  'bigint',
                  'numeric',
                  'decimal',
                  'float',
                ].includes(c.type)
              ? 0
              : [Boolean, 'boolean'].includes(c.type)
                ? true
                : c.type === 'date'
                  ? '2026-02-01'
                  : c.isArray
                    ? []
                    : `fixture-${values.id}-${c.propertyName}`;
        if (c.length)
          row[c.propertyName] = String(row[c.propertyName]).slice(
            0,
            Number(c.length),
          );
      }
      await ds.getRepository(entity).insert(row);
    }
    const fs = require('node:fs');
    const {
      AutomationNotificationService,
    } = require('../dist/src/automation/services/automation-notification.service');
    const {
      RenewalFilingEngineService,
    } = require('../dist/src/automation/services/renewal-filing-engine.service');
    const {
      ExpiryEngineService,
    } = require('../dist/src/automation/services/expiry-engine.service');
    const {
      ReturnsFilingEngineService,
    } = require('../dist/src/automation/services/returns-filing-engine.service');
    const {
      NonComplianceEngineService,
    } = require('../dist/src/automation/services/non-compliance-engine.service');
    const {
      DueRemindersJob,
    } = require('../dist/src/automation/jobs/due-reminders.job');
    const {
      AutomationControlService,
    } = require('../dist/src/automation/control-center.service');
    const { operationalDate } = require('../dist/src/common/operational-date');
    for (const file of [
      '20260326_phase2_automation.sql',
      '20260912_automation_delivery_dedup.sql',
      '20260912b_automation_control_center.sql',
      '20260912c_automation_expansion.sql',
      '20260912d_branch_document_expiry.sql',
    ]) {
      const sql = fs.readFileSync(
        path.join(__dirname, '../migrations', file),
        'utf8',
      );
      await ds.query(sql);
      await ds.query(sql);
    }
    await ds.query(
      'ALTER TABLE audit_schedules ADD COLUMN IF NOT EXISTS auditor_slot_hours numeric',
    );
    await seed(RoleEntity, {
      id: id(998),
      code: 'ADMIN',
      name: 'Administrator',
    });
    for (const n of [1, 2])
      await seed(ClientEntity, {
        id: id(n),
        clientCode: `CTRL${n}`,
        clientName: `Company ${n}`,
      });
    for (const [n, client] of [
      [11, 1],
      [12, 1],
      [21, 2],
    ])
      await seed(BranchEntity, {
        id: id(n),
        clientId: id(client),
        branchName: `Branch ${n}`,
      });
    for (const n of [31, 32])
      await seed(UserEntity, {
        id: id(n),
        roleId: id(998),
        clientId: id(1),
        email: `control${n}@example.invalid`,
      });
    const actor = id(31),
      today = operationalDate();
    for (const [n, client, branch] of [
      [101, 1, 11],
      [102, 1, 12],
      [103, 2, 21],
      [104, 1, null],
    ])
      await seed(SystemTaskEntity, {
        id: id(n),
        module: 'COMPLIANCE',
        taskType: 'COMPLIANCE',
        title: `Task ${n}`,
        assignedRole: 'BRANCH',
        assignedUserId: id(32),
        clientId: id(client),
        branchId: branch ? id(branch) : null,
        dueDate: today,
      });
    const notifications = new AutomationNotificationService(ds),
      tasks = new TaskEngineService(ds, {});
    const renewals = new RenewalFilingEngineService(ds, tasks),
      expiry = new ExpiryEngineService(ds, tasks, notifications, renewals);
    const filing = new ReturnsFilingEngineService(ds, tasks, notifications);
    const nc = new NonComplianceEngineService(
      ds.getRepository(AuditNonComplianceEntity),
      ds.getRepository(AuditEntity),
      tasks,
      notifications,
      ds,
    );
    const due = new DueRemindersJob(tasks, notifications, ds);
    const {
      MonthlyCycleEngineService,
    } = require('../dist/src/automation/services/monthly-cycle-engine.service');
    const {
      AuditScheduleEngineService,
    } = require('../dist/src/automation/services/audit-schedule-engine.service');
    const {
      ApplicabilityEngineService,
    } = require('../dist/src/automation/services/applicability-engine.service');
    const {
      ApplicabilityEngineService: UnitEngine,
    } = require('../dist/src/units/services/applicability-engine.service');
    const {
      RuleEvaluatorService,
    } = require('../dist/src/units/services/rule-evaluator.service');
    const {
      AutomationGapReviewService,
    } = require('../dist/src/automation/automation-gap-review.service');
    const units = new UnitEngine(
      ...[
        UnitFactsEntity,
        UnitApplicableComplianceEntity,
        UnitApplicabilityAuditEntity,
        PackageComplianceEntity,
        PackageRuleEntity,
        ApplicabilityRuleEntity,
        CompliancePackageEntity,
      ].map((e) => ds.getRepository(e)),
      new RuleEvaluatorService({}),
    );
    const cycles = new MonthlyCycleEngineService(ds, tasks),
      schedules = new AuditScheduleEngineService(ds),
      applicability = new ApplicabilityEngineService(ds, units),
      gaps = new AutomationGapReviewService(ds, { isReady: async () => false });
    const service = new AutomationControlService(
      ds,
      expiry,
      renewals,
      tasks,
      filing,
      nc,
      due,
      cycles,
      applicability,
      gaps,
      notifications,
    );
    const overview = await service.overview();
    // The seeded audit_schedules control is retired: kept in the table, never listed.
    assert.equal(overview.controls.length, 8);
    assert.ok(!overview.rules.some((r) => r.key === 'audit_schedules'));
    assert.ok(!overview.controls.some((c) => c.rule_key === 'audit_schedules'));
    assert.equal(
      (
        await ds.query(
          "SELECT COUNT(*)::int AS n FROM automation_controls WHERE rule_key='audit_schedules'",
        )
      )[0].n,
      1,
    );
    for (const ruleKey of [
      'expiry',
      'filing_overdue',
      'nc_reminders',
      'monthly_filings',
      'monthly_cycles',
      'applicability',
    ]) {
      const empty = await service.preview({ ruleKey });
      assert.ok(empty.groups.every((g) => g.count === 0));
    }
    const root = overview.controls.find((c) => c.rule_key === 'task_reminders');
    const preview = await service.preview({ ruleKey: 'task_reminders' });
    assert.equal(preview.groups[0].count, 4);
    assert.equal(
      (await ds.query('SELECT COUNT(*)::int AS n FROM notifications'))[0].n,
      0,
    );
    await assert.rejects(
      service.save(
        {
          ruleKey: 'task_reminders',
          clientId: id(1),
          branchId: id(21),
          enabled: false,
          localTime: '08:00',
          version: 0,
        },
        actor,
      ),
      /Branch does not belong/,
    );
    const company = await service.save(
      {
        ruleKey: 'task_reminders',
        clientId: id(2),
        enabled: false,
        localTime: '08:00',
        version: 0,
      },
      actor,
    );
    const branch = await service.save(
      {
        ruleKey: 'task_reminders',
        clientId: id(1),
        branchId: id(12),
        enabled: false,
        localTime: '08:00',
        version: 0,
      },
      actor,
    );
    const scoped = await service.preview({ ruleKey: 'task_reminders' });
    assert.equal(scoped.groups[0].count, 2); // branch 11 and company-level task; exclusions preserve NULL branches.
    assert.equal(
      (
        await service.preview({
          ruleKey: 'task_reminders',
          clientId: id(1),
          branchId: id(12),
        })
      ).plan.enabled,
      false,
    );
    await assert.rejects(
      service.run(root.id, id(500), actor, preview.plan.digest),
      /changed/,
    );
    await assert.rejects(
      service.run(
        branch.id,
        id(501),
        actor,
        (
          await service.preview({
            ruleKey: 'task_reminders',
            clientId: id(1),
            branchId: id(12),
          })
        ).plan.digest,
      ),
      /paused/,
    );
    const first = await service.run(
      root.id,
      id(502),
      actor,
      scoped.plan.digest,
    );
    assert.equal(first.status, 'SUCCEEDED');
    assert.equal(first.result.remindersSent, 2);
    assert.equal(
      (await service.run(root.id, id(502), actor, scoped.plan.digest)).id,
      first.id,
    );
    assert.equal(
      (await ds.query('SELECT COUNT(*)::int AS n FROM notifications'))[0].n,
      2,
    );
    assert.equal(
      (await ds.query('SELECT COUNT(*)::int AS n FROM automation_runs'))[0].n,
      1,
    );
    await assert.rejects(
      service.save(
        {
          ruleKey: 'task_reminders',
          clientId: id(2),
          enabled: true,
          localTime: '09:00',
          version: 0,
        },
        actor,
      ),
      /Settings changed/,
    );
    await service.inherit(branch.id, branch.version, actor);
    assert.equal(
      (await service.preview({ ruleKey: 'task_reminders' })).groups[0].count,
      3,
    );
    await assert.rejects(
      service.inherit(root.id, root.version, actor),
      /Default settings/,
    );
    const original = due.handle.bind(due);
    let release, entered;
    const started = new Promise((resolve) => (entered = resolve));
    const gate = new Promise((resolve) => (release = resolve));
    due.handle = async (scope) => {
      entered();
      await gate;
      return { remindersSent: 0, failures: 0 };
    };
    const fresh = await service.preview({ ruleKey: 'task_reminders' });
    const pending = service.run(root.id, id(503), actor, fresh.plan.digest);
    await started;
    await assert.rejects(
      service.run(root.id, id(504), actor, fresh.plan.digest),
      /already running/,
    );
    await assert.rejects(
      service.save(
        {
          ruleKey: 'task_reminders',
          enabled: false,
          localTime: '08:00',
          version: root.version,
        },
        actor,
      ),
      /running/,
    );
    release();
    await pending;
    due.handle = async () => {
      throw new Error('fixture operation failed');
    };
    const failed = await service.run(
      root.id,
      id(505),
      actor,
      fresh.plan.digest,
    );
    assert.equal(failed.status, 'FAILED');
    assert.match(failed.error_message, /Execution failed/);
    due.handle = original;
    const retried = await service.retry(failed.id, id(506), actor);
    assert.equal(retried.status, 'SUCCEEDED');
    assert.equal(retried.retry_of, failed.id);
    assert.equal(
      (await ds.query('SELECT COUNT(*)::int AS n FROM notifications'))[0].n,
      3,
    ); // only newly inherited branch 12 is delivered.
    await assert.rejects(
      service.retry(first.id, id(507), actor),
      /Only failed/,
    );
    due.handle = async () => ({ failures: 1, remindersSent: 0 });
    const partial = await service.run(
      root.id,
      id(508),
      actor,
      fresh.plan.digest,
    );
    assert.equal(partial.status, 'PARTIAL');
    due.handle = original;
    await ds.query(
      "UPDATE automation_runs SET status='RUNNING',finished_at=NULL WHERE id=$1",
      [partial.id],
    );
    await service.run(root.id, id(509), actor, fresh.plan.digest);
    assert.equal(
      (
        await ds.query('SELECT status FROM automation_runs WHERE id=$1', [
          partial.id,
        ])
      )[0].status,
      'INTERRUPTED',
    );
    const paused = await service.save(
      {
        ruleKey: 'task_reminders',
        enabled: false,
        localTime: '00:00',
        version: root.version,
      },
      actor,
    );
    const child = await service.save(
      {
        ruleKey: 'task_reminders',
        clientId: id(1),
        branchId: id(11),
        enabled: true,
        localTime: '00:00',
        version: 0,
      },
      actor,
    );
    const childPreview = await service.preview({
      ruleKey: 'task_reminders',
      clientId: id(1),
      branchId: id(11),
    });
    assert.equal(childPreview.plan.enabled, false);
    await assert.rejects(
      service.run(child.id, id(510), actor, childPreview.plan.digest),
      /paused/,
    );
    await assert.rejects(service.retry(failed.id, id(511), actor), /paused/);
    await service.save(
      {
        ruleKey: 'task_reminders',
        enabled: true,
        localTime: '00:00',
        version: paused.version,
      },
      actor,
    );
    await service.inherit(child.id, child.version, actor);
    await assert.rejects(service.retry(failed.id, id(512), actor), /changed/);
    for (const row of (await service.overview()).controls.filter(
      (c) => !c.client_id && c.rule_key !== 'task_reminders',
    ))
      await service.save(
        {
          ruleKey: row.rule_key,
          enabled: false,
          localTime: row.local_time,
          version: row.version,
        },
        actor,
      );
    await service.tick();
    await service.tick();
    assert.equal(
      (
        await ds.query(
          "SELECT COUNT(*)::int AS n FROM automation_runs WHERE trigger_type='SCHEDULED'",
        )
      )[0].n,
      1,
    );
    assert.ok((await service.changes()).every((c) => c.actor_id === actor));
    assert.ok((await service.history()).total >= 7);
    await seed(AuditScheduleEntity, {
      id: id(700),
      clientId: id(1),
      branchId: id(11),
      auditorId: id(32),
      scheduleDate: today,
      dueDate: today,
    });
    assert.equal(
      (await due.getSchedules({ clientId: id(1), branchId: id(11) })).length,
      1,
    );
    assert.equal(
      (await due.getSchedules({ clientId: id(1), branchId: id(12) })).length,
      0,
    );
    assert.equal((await due.handle({ branchId: id(11) })).auditReminders, 1);
    assert.equal((await due.handle({ branchId: id(11) })).auditReminders, 0);
    const [year, month] = today.split('-').map(Number);
    await seed(UnitComplianceMasterEntity, {
      id: id(801),
      code: 'CONTROL_MONTHLY',
      name: 'Monthly evidence',
      frequency: 'MONTHLY',
      appliesTo: 'BOTH',
    });
    await seed(UnitApplicableComplianceEntity, {
      id: id(802),
      branchId: id(11),
      complianceId: id(801),
      isApplicable: true,
      source: 'OVERRIDE',
    });
    await seed(UnitFactsEntity, {
      id: id(803),
      branchId: id(11),
      stateCode: 'TN',
      establishmentType: 'ESTABLISHMENT',
    });
    await seed(CompliancePackageEntity, {
      id: id(804),
      code: 'DEFAULT_INDIA',
      name: 'Fixture package',
    });
    await seed(PackageComplianceEntity, {
      id: id(805),
      packageId: id(804),
      complianceId: id(801),
      includedByDefault: false,
    });
    assert.equal(
      (await applicability.recomputeAllBranches({ branchId: id(11) })).failures,
      0,
    );
    assert.equal(
      (
        await ds.query(
          'SELECT is_applicable FROM unit_applicable_compliance WHERE id=$1',
          [id(802)],
        )
      )[0].is_applicable,
      true,
    );
    assert.equal((await cycles.candidates({ branchId: id(12) })).length, 0);
    await Promise.all([
      cycles.openMonthlyCycle(month, year, { branchId: id(11) }),
      cycles.openMonthlyCycle(month, year, { branchId: id(11) }),
    ]);
    assert.equal(
      (
        await ds.query('SELECT count(*)::int n FROM monthly_compliance_items')
      )[0].n,
      1,
    );
    assert.equal(
      (
        await ds.query(
          "SELECT count(*)::int n FROM system_tasks WHERE reference_type='MONTHLY_COMPLIANCE_ITEM'",
        )
      )[0].n,
      1,
    );
    await seed(ComplianceReturnMasterEntity, {
      id: id(810),
      returnCode: 'CONTROL_RETURN',
      returnName: 'Fixture monthly return',
      lawArea: 'TEST',
      frequency: 'MONTHLY',
      dueDay: 20,
      stateCode: 'ALL',
      applicableFor: 'BOTH',
      appliesTo: 'BOTH',
    });
    await Promise.all([
      filing.generateFilings(year, month, { branchId: id(11) }),
      filing.generateFilings(year, month, { branchId: id(11) }),
    ]);
    assert.equal(
      (
        await ds.query(
          "SELECT count(*)::int n FROM compliance_returns WHERE return_type='CONTROL_RETURN'",
        )
      )[0].n,
      1,
    );
    // A filing has one task, held by whoever must act next.
    const filingTasks = async () =>
      (
        await ds.query(
          "SELECT t.assigned_role r FROM system_tasks t JOIN compliance_returns c ON c.id=t.reference_id WHERE c.return_type='CONTROL_RETURN' AND c.branch_id=$1",
          [id(11)],
        )
      ).map((x) => x.r);
    const setFiling = (status) =>
      ds.query(
        "UPDATE compliance_returns SET status=$2 WHERE return_type='CONTROL_RETURN' AND branch_id=$1",
        [id(11), status],
      );
    const regenerate = () =>
      filing.generateFilings(year, month, { branchId: id(11) });
    assert.deepEqual(await filingTasks(), ['BRANCH'], 'no CRM: branch files');
    await seed(ClientAssignmentCurrentEntity, {
      id: id(811),
      clientId: id(1),
      assignmentType: 'CRM',
      assignedToUserId: id(31),
      startDate: new Date(),
    });
    await filing.generateFilings(year, month, { branchId: id(21) });
    assert.deepEqual(await filingTasks(), ['BRANCH'], 'outside the run scope');
    await setFiling('IN_PROGRESS');
    await regenerate();
    assert.deepEqual(await filingTasks(), ['BRANCH'], 'work already started');
    await setFiling('PENDING');
    assert.equal((await regenerate()).tasksCreated, 0);
    assert.deepEqual(await filingTasks(), ['CRM'], 'moved, not duplicated');
    await ds.query('UPDATE users SET is_active=false WHERE id=$1', [id(31)]);
    await regenerate();
    assert.deepEqual(await filingTasks(), ['BRANCH'], 'inactive CRM');
    await ds.query('UPDATE users SET is_active=true WHERE id=$1', [id(31)]);
    await ds.query(
      "UPDATE compliance_return_master SET category='FACTORY', return_name='Fixture muster roll' WHERE return_code='CONTROL_RETURN'",
    );
    await regenerate();
    assert.equal(
      (
        await ds.query(
          "SELECT t.status s FROM system_tasks t JOIN compliance_returns c ON c.id=t.reference_id WHERE c.return_type='CONTROL_RETURN' AND c.branch_id=$1",
          [id(11)],
        )
      )[0].s,
      'CANCELLED',
      'a register raises no filing task',
    );
    await ds.query(
      "DELETE FROM system_tasks WHERE reference_type='COMPLIANCE_RETURN'",
    );
    assert.equal((await regenerate()).tasksCreated, 0);
    await ds.query(
      "UPDATE compliance_return_master SET category=NULL, return_name='Fixture monthly return' WHERE return_code='CONTROL_RETURN'",
    );
    await ds.query(
      "DELETE FROM system_tasks WHERE reference_type='COMPLIANCE_RETURN'",
    );
    assert.equal((await regenerate()).tasksCreated, 1);
    assert.deepEqual(await filingTasks(), ['CRM'], 'new tasks start there');
    // A manually created return may already have proof before its first task.
    for (const [status, creator, uploader, owner] of [
      ['IN_PROGRESS', 'CLIENT', 'BRANCH', 'BRANCH'],
      ['IN_PROGRESS', 'SYSTEM', 'BRANCH', 'BRANCH'],
      ['IN_PROGRESS', 'CLIENT', null, 'BRANCH'],
      ['IN_PROGRESS', 'CLIENT', 'CRM', 'CRM'],
      ['IN_PROGRESS', 'CRM', null, 'CRM'],
      ['PENDING', 'CLIENT', null, 'CRM'],
    ]) {
      await ds.query(
        `DELETE FROM system_tasks t USING compliance_returns r
         WHERE t.reference_type='COMPLIANCE_RETURN' AND t.reference_id=r.id
           AND r.branch_id=$1 AND r.return_type='CONTROL_RETURN'`,
        [id(11)],
      );
      await ds.query(
        `UPDATE compliance_returns SET status=$2, created_by_role=$3, uploaded_by_role=$4
         WHERE branch_id=$1 AND return_type='CONTROL_RETURN'`,
        [id(11), status, creator, uploader],
      );
      assert.equal((await regenerate()).tasksCreated, 1);
      assert.deepEqual(
        await filingTasks(),
        [owner],
        [status, creator, uploader].join('/'),
      );
      assert.equal((await regenerate()).tasksCreated, 0);
      assert.deepEqual(await filingTasks(), [owner]);
    }
    // A year view or a manual filing can precede its first task. Replaying
    // the original period must not replace the filing deadline or duplicate it.
    for (const code of ['FIXTURE_AP', 'FIXTURE_TS', 'FIXTURE_ESI']) {
      const annual = code !== 'FIXTURE_ESI';
      await seed(ComplianceReturnMasterEntity, {
        returnCode: code,
        returnName: annual ? 'Fixture annual return' : 'Fixture monthly challan',
        lawArea: 'TEST',
        category: annual ? 'COMBINED_RETURN' : 'LABOUR',
        frequency: annual ? 'YEARLY' : 'MONTHLY',
        dueDay: annual ? 31 : 15,
        dueDateRule: annual ? 'BEFORE_31_JAN' : null,
        stateCode: 'ALL',
        applicableFor: 'BOTH',
        appliesTo: 'BOTH',
      });
      await ds.query(
        `INSERT INTO compliance_returns
          (client_id,branch_id,law_type,return_type,period_year,period_month,
           due_date,status,created_by_role)
         VALUES ($1,$2,'TEST',$3,2026,$4,$5,'PENDING',$6)`,
        [
          id(1),
          id(11),
          code,
          annual ? null : 4,
          annual ? '2027-01-31' : '2026-05-15',
          annual ? 'SYSTEM' : 'CRM',
        ],
      );
    }
    const replay = (y) => filing.generateFilings(y, 4, { branchId: id(11) });
    await Promise.all([replay(2026), replay(2026)]);
    const deadlines = async (y) =>
      ds.query(
        `SELECT r.return_type, r.due_date::text AS filing, t.due_date::text AS task,
                t.assigned_role
         FROM compliance_returns r LEFT JOIN system_tasks t
           ON t.reference_id=r.id AND t.reference_type='COMPLIANCE_RETURN'
         WHERE r.branch_id=$1 AND r.period_year=$2 AND r.return_type LIKE 'FIXTURE%'
         ORDER BY r.return_type`,
        [id(11), y],
      );
    const expected = (y) =>
      ['FIXTURE_AP', 'FIXTURE_ESI', 'FIXTURE_TS'].map((code) => {
        const date = code === 'FIXTURE_ESI' ? `${y}-05-15` : `${y + 1}-01-31`;
        return { return_type: code, filing: date, task: date, assigned_role: 'CRM' };
      });
    assert.deepEqual(await deadlines(2026), expected(2026));
    await replay(2027);
    assert.deepEqual(await deadlines(2027), expected(2027));
    // A manual date must win even if it differs from the master.
    await ds.query(
      `INSERT INTO compliance_returns
         (client_id,branch_id,law_type,return_type,period_year,period_month,
          due_date,status,created_by_role)
       VALUES ($1,$2,'TEST','FIXTURE_ESI',2028,4,'2028-05-12','PENDING','CRM')`,
      [id(1), id(11)],
    );
    await replay(2028);
    const custom = expected(2028);
    custom[1].filing = custom[1].task = '2028-05-12';
    assert.deepEqual(await deadlines(2028), custom);
    await ds.query('DELETE FROM client_assignments_current WHERE id=$1', [
      id(811),
    ]);
    const auditInput = {
      clientId: id(1),
      branchId: id(12),
      auditType: 'BRANCH_COMPLIANCE_AUDIT',
      auditorId: id(32),
      scheduleDate: new Date(today + 'T00:00:00Z'),
    };
    await Promise.all([
      schedules.createSchedule(auditInput),
      schedules.createSchedule(auditInput),
    ]);
    assert.equal(
      (
        await ds.query(
          'SELECT count(*)::int n FROM audit_schedules WHERE branch_id=$1',
          [id(12)],
        )
      )[0].n,
      1,
    );
    await seed(ClientAssignmentCurrentEntity, {
      id: id(820),
      clientId: id(1),
      assignmentType: 'AUDITOR',
      assignedToUserId: id(32),
      startDate: new Date(),
    });
    await ds.query(
      "INSERT INTO audit_frequency_rules(id,client_id,branch_id,audit_type,frequency) VALUES($1,$2,$3,'SAFETY_AUDIT','MONTHLY')",
      [id(821), id(1), id(12)],
    );
    // The assigned user is not an auditor yet: nothing may be scheduled for them.
    const unstaffed = await schedules.generateDueSchedules({ branchId: id(12) });
    assert.equal(unstaffed.created, 0);
    assert.equal(unstaffed.failures, 1);
    assert.equal(unstaffed.activeRules, 1);
    await seed(RoleEntity, { id: id(996), code: 'AUDITOR', name: 'Auditor' });
    await ds.query('UPDATE users SET role_id=$1 WHERE id=$2', [id(996), id(32)]);
    assert.equal(
      (await schedules.generateDueSchedules({ branchId: id(12) })).created,
      1,
    );
    // UTC midnight is 05:30 in India: the same operational day must be suppressed.
    // audit_schedules.created_at is timestamp without time zone, populated in the DB session timezone.
    await ds.query('UPDATE audit_schedules SET created_at=$1::timestamptz WHERE frequency_rule_id=$2',[today+'T00:00:00Z',id(821)]);
    assert.equal(
      (await schedules.generateDueSchedules({ branchId: id(12) })).created,
      0,
    );
    await seed(UnitApplicableComplianceEntity, {
      id: id(822),
      branchId: id(12),
      complianceId: id(801),
      isApplicable: true,
      source: 'OVERRIDE',
    });
    const createTask = tasks.createTask.bind(tasks);
    tasks.createTask = async () => {
      throw new Error('fixture task failure');
    };
    await assert.rejects(
      cycles.openMonthlyCycle(month, year, { branchId: id(12) }),
      /fixture task failure/,
    );
    await assert.rejects(
      filing.generateFilings(year, month, { branchId: id(12) }),
      /fixture task failure/,
    );
    assert.equal(
      (
        await ds.query(
          'SELECT count(*)::int n FROM monthly_compliance_cycles WHERE branch_id=$1',
          [id(12)],
        )
      )[0].n,
      0,
    );
    assert.equal(
      (
        await ds.query(
          'SELECT count(*)::int n FROM compliance_returns WHERE branch_id=$1',
          [id(12)],
        )
      )[0].n,
      0,
    );
    tasks.createTask = createTask;
    await ds.query(
      "UPDATE monthly_compliance_cycles SET status='CLOSED' WHERE branch_id=$1",
      [id(11)],
    );
    assert.equal(
      (await cycles.openMonthlyCycle(month, year, { branchId: id(11) }))
        .tasksCreated,
      0,
    );
    const guidance = await gaps.review({ branchId: id(11) }, actor);
    assert.equal(guidance.mode, 'RULES');
    assert.ok(guidance.actions.length > 0);
    assert.ok(guidance.actions.every((a) => a.explanation && a.nextAction));
    const nowRoot = (await service.overview()).controls.find(
      (c) => c.id === root.id,
    );
    const updated = await service.save(
      {
        ruleKey: 'task_reminders',
        enabled: true,
        localTime: '00:00',
        version: nowRoot.version,
        frequency: 'WEEKLY',
        weekDay: 2,
        options: { taskDays: 0, recipientIds: [actor] },
      },
      actor,
    );
    assert.equal(updated.frequency, 'WEEKLY');
    assert.equal(updated.week_day, 2);
    const narrow = await service.preview({ ruleKey: 'task_reminders' });
    const summarized = await service.run(
      root.id,
      id(900),
      actor,
      narrow.plan.digest,
    );
    assert.equal(summarized.status, 'SUCCEEDED');
    assert.equal(
      (
        await ds.query(
          "SELECT count(*)::int n FROM notifications WHERE subject LIKE 'Automation %'",
        )
      )[0].n,
      1,
    );
    await service.run(root.id, id(900), actor, narrow.plan.digest);
    assert.equal(
      (
        await ds.query(
          "SELECT count(*)::int n FROM notifications WHERE subject LIKE 'Automation %'",
        )
      )[0].n,
      1,
    );
    await ds.query('CREATE TABLE user_branches(user_id uuid, branch_id uuid)');
    await seed(RoleEntity, { id: id(997), code: 'CLIENT', name: 'Client' });
    for (const [n, branch] of [
      [41, 11],
      [42, 12],
    ]) {
      await seed(UserEntity, {
        id: id(n),
        roleId: id(997),
        clientId: id(1),
        userType: 'BRANCH',
        email: 'branch' + n + '@example.invalid',
      });
      await ds.query("UPDATE users SET user_type='BRANCH' WHERE id=$1", [
        id(n),
      ]);
      await ds.query('INSERT INTO user_branches VALUES($1,$2)', [
        id(n),
        id(branch),
      ]);
    }
    for (const [n, branch, status, date] of [
      [951, 11, 'APPROVED', today],
      [952, 12, 'APPROVED', today],
      [953, 11, 'CANCELLED', today],
      [954, 11, 'APPROVED', null],
    ]) {
      await seed(BranchDocumentEntity, {
        id: id(n),
        clientId: id(1),
        branchId: id(branch),
        fileName: 'Branch certificate',
        expiryDate: date,
        status,
      });
    }
    const branchScope = {
      clientId: id(1),
      branchId: id(11),
      options: { documentDays: 0 },
    };
    assert.equal(
      (await expiry.getExpiringBranchDocuments(branchScope)).length,
      1,
    );
    assert.equal(
      (await expiry.getExpiringBranchDocuments({ excludedBranchIds: [id(11)] }))
        .length,
      1,
    );
    const expiryPreview = await service.preview({
      ruleKey: 'expiry',
      clientId: id(1),
      branchId: id(11),
    });
    assert.equal(
      expiryPreview.groups.find((g) => g.name === 'Branch document expiries')
        .count,
      1,
    );
    await Promise.all([
      expiry.generateExpiryAlerts(branchScope),
      expiry.generateExpiryAlerts(branchScope),
    ]);
    const branchTasks = await ds.query(
      "SELECT * FROM system_tasks WHERE reference_type='BRANCH_DOC_EXPIRY'",
    );
    assert.equal(branchTasks.length, 1);
    assert.equal(branchTasks[0].branch_id, id(11));
    const branchAlerts = await ds.query(
      "SELECT * FROM notifications WHERE subject='Document expiring: Branch certificate'",
    );
    assert.equal(branchAlerts.length, 1);
    assert.equal(branchAlerts[0].assigned_to_user_id, id(41));
    await ds.query("UPDATE system_tasks SET status='CLOSED' WHERE id=$1", [
      branchTasks[0].id,
    ]);
    await expiry.generateExpiryAlerts(branchScope);
    assert.equal(
      (
        await ds.query(
          "SELECT * FROM system_tasks WHERE reference_type='BRANCH_DOC_EXPIRY'",
        )
      ).length,
      1,
    );
    const nextDate = new Date(today + 'T00:00:00Z');
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    await ds.query('UPDATE branch_documents SET expiry_date=$2 WHERE id=$1', [
      id(951),
      nextDate.toISOString().slice(0, 10),
    ]);
    await expiry.generateExpiryAlerts({
      ...branchScope,
      options: { documentDays: 1 },
    });
    assert.equal(
      (
        await ds.query(
          "SELECT * FROM system_tasks WHERE reference_type='BRANCH_DOC_EXPIRY'",
        )
      ).length,
      2,
    );
    console.log(
      'PASS: branch-document scope, exclusions, preview, concurrent delivery, terminal reuse and renewed expiry occurrence.',
    );
    await ds.query('UPDATE client_branches SET deletedat=now() WHERE id=$1', [
      id(11),
    ]);
    assert.ok(
      !(await service.overview()).branches.some((b) => b.id === id(11)),
    );
    await assert.rejects(
      service.preview({
        ruleKey: 'task_reminders',
        clientId: id(1),
        branchId: id(11),
      }),
      /Branch does not belong/,
    );
    await assert.rejects(
      service.save(
        {
          ruleKey: 'task_reminders',
          clientId: id(1),
          branchId: id(11),
          enabled: true,
          localTime: '00:00',
          version: 0,
        },
        actor,
      ),
      /Branch does not belong/,
    );
    console.log(
      'PASS: deleted branches are unavailable in settings and previews.',
    );
    console.log(
      'PASS: expanded generator concurrency, actual schema, branch exclusions, manual applicability overrides, AI fallback, weekly options and administrator summaries.',
    );
    console.log(
      'PASS: preview is read-only; company/branch exclusions and NULL scope; stale preview/version rejection; real scoped delivery; manual idempotency; global pause; inherited settings; concurrent-run exclusion; failure/partial/interruption history; safe retry; once-per-day scheduler and audit attribution.',
    );
  } finally {
    if (ds?.isInitialized) await ds.destroy();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
