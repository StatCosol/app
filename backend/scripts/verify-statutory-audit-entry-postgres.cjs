/* Opt-in isolated PostgreSQL smoke test. Never loads application .env files. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
require('ts-node/register/transpile-only');
const { TaskCenterService } = require('../src/task-center/task-center.service');
const {
  StatutoryAuditEntryService,
} = require('../src/audits/statutory-audit-entry.service');
const {
  ENTRY_CATEGORIES,
} = require('../src/audits/statutory-audit-entry.catalogue');

async function verifyFactoryCoverage({ db, em, service, auditor, auditee }) {
  // Exercise the whole factory catalogue as one multi-category schedule.
  // The earlier lifecycle case deliberately uses only the smallest checklist.
  const factory = ENTRY_CATEGORIES.filter((c) => c.unitTypes.includes('FACTORY'));
  const names = factory.map((c) => c.name);
  for (const required of [
    'Telangana Factory_Part A_2018',
    'Telangana Factory_Part B_2018',
    'FSSAI 2018',
    'Fire Extinguisher 2018',
    'Telengana_Fire Force_2018',
  ]) {
    assert(names.includes(required), required);
  }
  const catalogue = service.catalogue().categories.filter((c) => c.unitTypes.includes('FACTORY'));
  assert.deepEqual(
    catalogue
      .filter((c) => c.provenance === 'INTERNAL_DRAFT')
      .map((c) => c.name)
      .sort(),
    ['Arms Act 2018', 'Dangerous Machine 2018', 'Telengana_Fire Force_2018'],
  );
  const points = factory.flatMap((c) =>
    c.items.map((p, index) => ({ ...p, category: c.name, index })),
  );
  assert.equal(new Set(points.map((p) => p.id)).size, points.length);
  const byPoint = (rows) => rows.map((p) => [p.id, p.category]);
  const { fieldworkAppendix } = require('../src/audits/audit-fieldwork-report');
  await db.query(`ALTER TABLE audit_checklist_items ADD COLUMN id uuid, ADD COLUMN item_label text,
        ADD COLUMN remarks text, ADD COLUMN sort_order int, ADD COLUMN created_at timestamp;
      CREATE TABLE audit_item_evidence(id uuid, item_id uuid, file_name text, uploaded_role text,
        revision int, description text, location text, created_at timestamp);`);
  for (const mode of ['PHYSICAL', 'ONLINE']) {
    const id = randomUUID();
    await db.query(
      'INSERT INTO audits(id,client_id,assigned_auditor_id,branch_id) VALUES($1,$2,$3,$4)',
      [id, auditee.clientId, auditor.userId, randomUUID()],
    );
    await service.configure(auditor, id, {
      unitType: 'FACTORY',
      auditMode: mode,
      auditeeName: 'Synthetic plant',
      categories: [names[0]],
      scopeAcknowledged: true,
    });
    await assert.rejects(
      service.save(auditor, id, factory[1].items[0].id, {
        answer: 'Out of scope',
        status: 'COMPLIED',
        remarks: '',
        version: 0,
      }),
      /outside this audit scope/,
    );
    // The additive catalogue revision kept the original IDs and version.
    // Start with the supplied categories, save real decisions, then opt into
    // the three new categories. Never transfer a decision by display order.
    const supplied = factory.filter((c) => c.provenance === 'SUPPLIED');
    const originalCount = supplied.reduce((count, c) => count + c.items.length, 0);
    assert.equal(supplied.length, 18);
    await service.changeScope(auditor, id, {
      categories: supplied.map((c) => c.name).reverse(),
      scopeAcknowledged: true,
    });
    // A changed catalogue must block writes on the old session.
    const [session] = await em.query(
      'SELECT catalogue_version FROM audit_entry_sessions WHERE audit_id=$1',
      [id],
    );
    await db.query(
      "UPDATE audit_entry_sessions SET catalogue_version='synthetic-old' WHERE audit_id=$1",
      [id],
    );
    await assert.rejects(
      service.save(auditor, id, points[0].id, {
        answer: 'Stale',
        status: 'COMPLIED',
        remarks: '',
        version: 0,
      }),
      /Checklist version changed/,
    );
    await assert.rejects(service.auditeeRead(auditee, id), /Checklist version changed/);
    await db.query('UPDATE audit_entry_sessions SET catalogue_version=$2 WHERE audit_id=$1', [
      id,
      session.catalogue_version,
    ]);
    const start = await service.read(auditor, id);
    assert.equal(start.answers.length, 0);
    const client = await service.auditeeRead(auditee, id);
    assert.deepEqual(start.session.categories, supplied.map((c) => c.name));
    assert.deepEqual(byPoint(start.items), byPoint(points.slice(0, originalCount)));
    assert.deepEqual(byPoint(client.items), byPoint(start.items));
    assert.equal(client.readonly, mode === 'PHYSICAL');
    let maximum = 0,
      obtained = 0;
    const statuses = [];
    const snapshot = () => em.query(
      'SELECT * FROM audit_entry_answers WHERE audit_id=$1 ORDER BY item_id',
      [id],
    );
    for (const [idx, point] of points.entries()) {
      if (idx === originalCount) {
        const before = await snapshot();
        assert.equal(before.length, originalCount);
        await service.changeScope(auditor, id, {
          categories: [...names].reverse(),
          scopeAcknowledged: true,
        });
        assert.deepEqual(await snapshot(), before);
        const expanded = await service.read(auditor, id);
        assert.deepEqual(expanded.session.categories, names);
        assert.deepEqual(byPoint(expanded.items), byPoint(points));
        assert.deepEqual(byPoint((await service.auditeeRead(auditee, id)).items), byPoint(points));
        assert.equal(expanded.answers.length, originalCount);
        console.log(mode, originalCount, 'answers preserved after adding three factory categories');
      }
      if (idx === points.length - 1)
        await assert.rejects(service.submit(auditor, id), /Save every point/);
      // Physical inspection covers the site. Online, sample one approved
      // document and one missing requirement per category, with the rest out of scope.
      const status =
        point.index === 1
          ? 'NON_COMPLIED'
          : point.index === 0 || (mode === 'PHYSICAL' && point.index % 5 !== 0)
            ? 'COMPLIED'
            : 'NOT_APPLICABLE';
      if (point.index === 0) {
        const file = {
          originalname: mode + '-' + idx + '.pdf',
          mimetype: 'application/pdf',
          buffer: Buffer.from('%PDF-1.7\nSynthetic evidence'),
        };
        if (mode === 'ONLINE') {
          const doc = await service.auditeeUpload(auditee, id, point.id, file);
          await service.reviewDocument(auditor, id, doc.id, {
            status: 'APPROVED',
            remarks: 'Sample verified',
            version: 0,
          });
        } else await service.upload(auditor, id, point.id, file, 'Synthetic site evidence');
      }
      await service.save(auditor, id, point.id, {
        status,
        answer: point.answerOptions?.[0] || 'Synthetic response',
        remarks: 'Synthetic decision ' + idx,
        version: 0,
      });
      statuses.push(status);
      if (status !== 'NOT_APPLICABLE') maximum += point.maxMarks;
      if (status === 'COMPLIED') obtained += point.maxMarks;
    }
    await assert.rejects(
      service.save(auditor, id, points[0].id, {
        answer: points[0].answerOptions?.[0] || 'Old browser tab',
        status: 'COMPLIED',
        remarks: 'Stale change',
        version: 0,
      }),
      /another session/,
    );
    await assert.rejects(
      service.changeScope(auditor, id, { categories: names.slice(1), scopeAcknowledged: true }),
      /cannot be removed/,
    );
    const expected = Math.round((obtained * 10000) / maximum) / 100;
    const saved = await service.read(auditor, id);
    assert.equal(saved.answers.length, points.length);
    assert.deepEqual(saved.score, { maximum, obtained, percentage: expected });
    // A version mismatch with real saved answers must not silently reinterpret
    // them. Simulate an incompatible deployment and restoration in this fixture.
    const original = await snapshot();
    assert.equal(original.length, points.length);
    await db.query(
      "UPDATE audit_entry_sessions SET catalogue_version='synthetic-previous' WHERE audit_id=$1",
      [id],
    );
    await assert.rejects(service.read(auditor, id), /Checklist version changed/);
    await assert.rejects(service.submit(auditor, id), /Checklist version changed/);
    assert.deepEqual(await snapshot(), original);
    await db.query('UPDATE audit_entry_sessions SET catalogue_version=$2 WHERE audit_id=$1', [
      id,
      session.catalogue_version,
    ]);
    const restored = await service.read(auditor, id);
    assert.deepEqual(byPoint(restored.items), byPoint(points));
    assert.deepEqual(restored.score, saved.score);
    assert.deepEqual(await snapshot(), original);
    console.log(mode, 'saved answers preserved across catalogue rejection and restoration');
    const result = await service.submit(auditor, id);
    assert.equal(result.completed, points.length);
    assert.equal(result.total, points.length);
    assert.equal(result.status, 'CORRECTION_PENDING');
    assert.equal(result.score, expected);
    const [stored] = await em.query('SELECT score,status FROM audits WHERE id=$1', [id]);
    assert.equal(Number(stored.score), expected);
    assert.equal(stored.status, result.status);
    const findings = await em.query(
      'SELECT entry_item_id FROM audit_non_compliances WHERE audit_id=$1',
      [id],
    );
    assert.deepEqual(
      findings.map((f) => f.entry_item_id).sort(),
      factory.map((c) => c.items[1].id).sort(),
    );
    const appendix = await fieldworkAppendix(em, id);
    assert.equal(appendix.length, points.length);
    for (const [idx, point] of points.entries()) {
      assert.equal(
        appendix[idx].label,
        point.category + ' / ' + point.serial + ': ' + point.description,
      );
      assert.equal(appendix[idx].status, statuses[idx]);
      assert(appendix[idx].remarks.endsWith('Synthetic decision ' + idx));
      if (point.index === 0) assert(appendix[idx].evidence.includes(mode + '-' + idx + '.pdf'));
    }
    // The correction team is simulated here. Exercise the actual final
    // submission path after all findings have been accepted.
    await db.query(
      "UPDATE audit_non_compliances SET status='ACCEPTED',closed_at=now() WHERE audit_id=$1",
      [id],
    );
    await db.query("UPDATE audits SET status='IN_PROGRESS' WHERE id=$1", [id]);
    const finished = await service.submit(auditor, id);
    assert.equal(finished.status, 'SUBMITTED');
    assert.equal(finished.score, expected);
    assert.equal(finished.completed, points.length);
    const [finalAudit] = await em.query('SELECT score,status FROM audits WHERE id=$1', [id]);
    assert.equal(Number(finalAudit.score), expected);
    assert.equal(finalAudit.status, 'SUBMITTED');
    assert.deepEqual(await fieldworkAppendix(em, id), appendix);
    console.log(
      mode,
      names.length,
      'categories,',
      points.length,
      'points,',
      findings.length,
      'findings, score',
      obtained,
      '/',
      maximum,
      '=',
      expected,
      'and report appendix passed',
    );
  }
}

async function verifyContractorMapping({ db, service, auditor, clientId }) {
  const vendor = { userId: randomUUID(), roleCode: 'CONTRACTOR', clientId };
  const other = { ...vendor, userId: randomUUID() };
  const role = randomUUID();
  await db.query("INSERT INTO roles(id,code) VALUES($1,'CONTRACTOR')", [role]);
  await db.query('INSERT INTO users(id,role_id,client_id) VALUES($1,$2,$3),($4,$2,$3)',
    [vendor.userId, role, clientId, other.userId]);
  const category = ENTRY_CATEGORIES.find(c => c.unitTypes.includes('CONTRACTOR') && c.items.length >= 2);
  assert(category);
  const [point, adjacent] = category.items;
  const [audit, sibling] = [randomUUID(), randomUUID()];
  for (const id of [audit, sibling]) {
    await db.query(
      "INSERT INTO audits(id,client_id,assigned_auditor_id,branch_id,contractor_user_id,audit_type) VALUES($1,$2,$3,$4,$5,'CONTRACTOR')",
      [id,clientId,auditor.userId,randomUUID(),vendor.userId],
    );
    await service.configure(auditor, id, {
      unitType:'CONTRACTOR', auditMode:'ONLINE', auditeeName:'Synthetic vendor',
      categories:[category.name], scopeAcknowledged:true,
    });
  }
  const evidence = { originalname:'training.pdf', mimetype:'application/pdf', buffer:Buffer.from('%PDF-1.7 synthetic') };
  await assert.rejects(service.auditeeUpload(other,audit,point.id,evidence), /Not your audit/);
  const doc = await service.auditeeUpload(vendor,audit,point.id,evidence);
  await assert.rejects(service.documentFile(other,audit,doc.id), /Not your audit/);
  await assert.rejects(service.documentFile(vendor,sibling,doc.id), /Document not found/);
  await service.reviewDocument(auditor,audit,doc.id,{status:'REJECTED',remarks:'Attach signed register',version:0});
  const feedback = await service.auditeeRead(vendor,audit);
  assert.equal(feedback.documents.length,1);
  assert.equal(feedback.documents[0].item_id,point.id);
  assert.equal(feedback.documents[0].review_remarks,'Attach signed register');
  assert.equal((await service.auditeeRead(vendor,sibling)).documents.length,0);
  const signed = await service.auditeeUpload(vendor,audit,point.id,{...evidence,buffer:Buffer.from('%PDF-1.7 signed')});
  assert.equal(signed.revision,2);
  await service.reviewDocument(auditor,audit,signed.id,{status:'APPROVED',remarks:'Verified',version:0});
  await assert.rejects(service.save(auditor,audit,adjacent.id,{
    answer:adjacent.answerOptions?.[0] || 'Checked',status:'COMPLIED',remarks:'',version:0,
  }), /approved auditee document/);
  await service.save(auditor,audit,point.id,{
    answer:point.answerOptions?.[0] || 'Checked',status:'COMPLIED',remarks:'Verified',version:0,
  });
  assert.deepEqual((await service.documentFile(vendor,audit,doc.id)).content,evidence.buffer);
  console.log('CONTRACTOR separate branches, vendor isolation, feedback, revision and point-specific approval passed');
}

async function main() {
  const url = process.env.AUDIT_ENTRY_TEST_URL;
  if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
    throw new Error(
      'Set AUDIT_ENTRY_TEST_URL to an isolated local PostgreSQL instance',
    );
  const db = new Client({ connectionString: url });
  await db.connect();
  const schema = `audit_entry_test_${randomUUID().replaceAll('-', '')}`;
  try {
    await db.query(`CREATE SCHEMA ${schema}`);
    await db.query(`SET search_path TO ${schema},public`);
    // Parent fixtures isolate this feature from unrelated application migrations.
    await db.query(`CREATE TABLE roles(id uuid PRIMARY KEY, code text NOT NULL);
      CREATE TABLE users(id uuid PRIMARY KEY, role_id uuid REFERENCES roles(id), client_id uuid, user_type varchar(20), is_active boolean DEFAULT true, deleted_at timestamptz, created_at timestamptz DEFAULT now());
      CREATE TABLE user_branches(user_id uuid REFERENCES users(id), branch_id uuid NOT NULL);
      CREATE TABLE audits(id uuid PRIMARY KEY, client_id uuid, branch_id uuid, assigned_auditor_id uuid, contractor_user_id uuid, audit_type text DEFAULT 'FACTORY', status text DEFAULT 'PLANNED', score numeric, score_calculated_at timestamptz, submitted_at timestamptz, final_remark text, notes text, audit_code text);
      CREATE TABLE compliance_returns(id uuid PRIMARY KEY, client_id uuid, branch_id uuid, return_type text, is_deleted boolean DEFAULT false);
    CREATE TABLE compliance_return_master(return_code text PRIMARY KEY, category text, return_name text);
    CREATE TABLE system_tasks(contractor_id uuid,id uuid PRIMARY KEY DEFAULT gen_random_uuid(),task_type text,module text,title text,description text,reference_id uuid,reference_type text,priority text,assigned_role text,assigned_user_id uuid,client_id uuid,branch_id uuid,due_date date,status text,closed_at timestamptz,created_at timestamp,updated_at timestamp);
      CREATE TABLE audit_reports(id uuid PRIMARY KEY, audit_id uuid REFERENCES audits(id), status text, held_at timestamptz, updated_at timestamptz DEFAULT now());
      CREATE TABLE audit_checklist_items(audit_id uuid REFERENCES audits(id),status text, automated_remarks text,automation_reviewed boolean DEFAULT false);
      CREATE TABLE audit_non_compliances(id uuid DEFAULT gen_random_uuid() PRIMARY KEY, audit_id uuid REFERENCES audits(id), document_name varchar(512), remark text, requested_to_role text, requested_to_user_id uuid, status text, published_at timestamptz, closed_at timestamptz, due_date date, vendor_window_until date, updated_at timestamptz);
      CREATE TABLE audit_logs(id uuid DEFAULT gen_random_uuid() PRIMARY KEY, entity_type text, entity_id uuid, action text, performed_by uuid, snapshot jsonb);`);
    const migration = fs.readFileSync(
      path.join(__dirname, '../migrations/20261104_statutory_audit_entry.sql'),
      'utf8',
    );
    await db.query(migration);
    await db.query(migration); // Idempotent schema application.
    // Later changes to these tables are separate files: the one above is
    // already applied in production and must not be edited.
    const artifactBrief = fs.readFileSync(
      path.join(
        __dirname,
        '../migrations/20261209_statutory_entry_artifact_brief.sql',
      ),
      'utf8',
    );
    await db.query(artifactBrief);
    await db.query(artifactBrief);
    const aiDrafts = fs.readFileSync(
      path.join(
        __dirname,
        '../migrations/20261210_statutory_entry_ai_drafts.sql',
      ),
      'utf8',
    );
    await db.query(aiDrafts);
    await db.query(aiDrafts);
    const fieldEvidence = fs.readFileSync(
      path.join(
        __dirname,
        '../migrations/20261212_statutory_entry_field_evidence.sql',
      ),
      'utf8',
    );
    await db.query(fieldEvidence);
    await db.query(fieldEvidence);
    const contractorType = fs.readFileSync(
      path.join(
        __dirname,
        '../migrations/20261211b_statutory_entry_contractor_unit_type.sql',
      ),
      'utf8',
    );
    await db.query(contractorType);
    await db.query(contractorType);
    const [{ allowed }] = (
      await db.query(
        "SELECT pg_get_constraintdef(oid) AS allowed FROM pg_constraint WHERE conname='audit_entry_sessions_unit_type_check' AND conrelid='audit_entry_sessions'::regclass",
      )
    ).rows;
    for (const type of [
      'FACTORY',
      'SHOPS_ESTABLISHMENT',
      'WAREHOUSE',
      'CONTRACTOR',
    ])
      assert(
        allowed.includes(`'${type}'`),
        `${type} must be an allowed unit type`,
      );
    const auditorRoleId = randomUUID();
    const clientRoleId = randomUUID();
    await db.query(
      "INSERT INTO roles(id, code) VALUES($1, 'AUDITOR'),($2, 'CLIENT')",
      [auditorRoleId, clientRoleId],
    );
    const auditor = { userId: randomUUID(), roleCode: 'AUDITOR' };
    const auditee = {
      userId: randomUUID(),
      roleCode: 'CLIENT',
      clientId: randomUUID(),
    };
    await db.query(
      'INSERT INTO users(id, role_id, client_id) VALUES($1, $2, NULL),($3, $4, $5)',
      [
        auditor.userId,
        auditorRoleId,
        auditee.userId,
        clientRoleId,
        auditee.clientId,
      ],
    );
    const em = {
      query: async (sql, values) => (await db.query(sql, values)).rows,
      findOne: async (_entity, options) =>
        (
          await db.query(
            `SELECT id,client_id AS "clientId",branch_id AS "branchId",assigned_auditor_id AS "assignedAuditorId",contractor_user_id AS "contractorUserId",audit_type AS "auditType",status,score,submitted_at AS "submittedAt" FROM audits WHERE id=$1${options.lock ? ' FOR UPDATE' : ''}`,
            [options.where.id],
          )
        ).rows[0],
      findOneByOrFail: async (entity, where) => em.findOne(entity, { where }),
      update: async (_entity, id, values) => {
        const columns = {
          status: 'status',
          score: 'score',
          scoreCalculatedAt: 'score_calculated_at',
          submittedAt: 'submitted_at',
          finalRemark: 'final_remark',
        };
        const entries = Object.entries(values);
        assert(entries.every(([key]) => columns[key]));
        await db.query(
          `UPDATE audits SET ${entries.map(([key], i) => `${columns[key]}=$${i + 2}`).join(',')} WHERE id=$1`,
          [id, ...entries.map(([, value]) => value)],
        );
      },
    };
    const ds = {
      manager: em,
      query: em.query,
      transaction: async (fn) => {
        await db.query('BEGIN');
        try {
          const result = await fn(em);
          await db.query('COMMIT');
          return result;
        } catch (e) {
          await db.query('ROLLBACK');
          throw e;
        }
      },
    };
    const service = new StatutoryAuditEntryService(ds, {
      getScope: async () => ({ level: 'client', clientId: auditee.clientId }),
    });
    const taskCalls = [];
    service.ncEngine = {
      createTaskForNc: async (id) => taskCalls.push(id),
      closeTasksForNc: async () => {},
    };
    const category = [...ENTRY_CATEGORIES].sort(
      (a, b) => a.items.length - b.items.length,
    )[0];
    const first = category.items[0];
    for (const mode of ['PHYSICAL', 'ONLINE']) {
      const id = randomUUID();
      const branchId = randomUUID();
      await db.query(
        'INSERT INTO audits(id,client_id,assigned_auditor_id,branch_id) VALUES($1,$2,$3,$4)',
        [id, auditee.clientId, auditor.userId, branchId],
      );
      await service.configure(auditor, id, {
        unitType: 'FACTORY',
        auditMode: mode,
        auditeeName: 'Test auditee',
        categories: [category.name],
        scopeAcknowledged: true,
      });
      await assert.rejects(
        () =>
          db.query("UPDATE audits SET status='SUBMITTED' WHERE id=$1", [id]),
        /Submit the statutory checklist/,
      );
      await assert.rejects(
        () =>
          db.query(
            "INSERT INTO audit_reports(id,audit_id,status) VALUES($1,$2,'SUBMITTED')",
            [randomUUID(), id],
          ),
        /Submit the statutory checklist/,
      );
      for (const point of category.items.slice(1))
        await service.save(auditor, id, point.id, {
          answer: 'Outside operations',
          status: 'NOT_APPLICABLE',
          remarks: 'Not applicable to this test unit',
          version: 0,
        });
      if (mode === 'ONLINE') {
        await assert.rejects(
          () =>
            service.save(auditor, id, first.id, {
              answer: 'Checked',
              status: 'COMPLIED',
              remarks: '',
              version: 0,
            }),
          /approved auditee document/,
        );
        const file = {
          originalname: 'support.pdf',
          mimetype: 'application/pdf',
          buffer: Buffer.from('%PDF-1.7\nTest fixture'),
        };
        const doc = await service.auditeeUpload(auditee, id, first.id, file);
        assert.equal(doc.revision, 1);
        await service.reviewDocument(auditor, id, doc.id, {
          status: 'APPROVED',
          remarks: 'Verified',
          version: 0,
        });
        await service.save(auditor, id, first.id, {
          answer: 'Checked',
          status: 'COMPLIED',
          remarks: '',
          version: 0,
        });
        const next = await service.auditeeUpload(auditee, id, first.id, file);
        assert.equal(next.revision, 2);
        assert.equal(
          (await service.read(auditor, id)).answers.find(
            (a) => a.item_id === first.id,
          ).stale,
          true,
        );
        await assert.rejects(
          () => service.submit(auditor, id),
          /Review the auditee document/,
        );
        await service.reviewDocument(auditor, id, next.id, {
          status: 'REJECTED',
          remarks: 'Supply a signed copy',
          version: 0,
        });
        await service.save(auditor, id, first.id, {
          answer: 'Unsigned',
          status: 'NON_COMPLIED',
          remarks: 'Required signed evidence missing',
          version: 1,
        });
        assert.deepEqual(
          (await service.documentFile(auditee, id, doc.id)).content,
          file.buffer,
        );
        assert.equal(
          (await service.auditeeRead(auditee, id)).documents[0].revision,
          2,
        );
      } else {
        await service.save(auditor, id, first.id, {
          answer: 'Inspected onsite',
          status: 'COMPLIED',
          remarks: '',
          version: 0,
        });
      }
      await db.query(
        "INSERT INTO audit_checklist_items(audit_id,status) VALUES($1,'UPLOADED')",
        [id],
      );
      await assert.rejects(
        () => service.submit(auditor, id),
        /workspace checklist/,
      );
      assert.equal(
        (
          await db.query(
            'SELECT submitted_at FROM audit_entry_sessions WHERE audit_id=$1',
            [id],
          )
        ).rows[0].submitted_at,
        null,
      );
      await db.query(
        // An older workspace point nobody touched no longer holds a statutory audit back.
        "UPDATE audit_checklist_items SET status='PENDING' WHERE audit_id=$1",
        [id],
      );
      const result = await service.submit(auditor, id);
      assert.equal(
        result.status,
        mode === 'ONLINE' ? 'CORRECTION_PENDING' : 'SUBMITTED',
      );
      assert.equal(result.score, mode === 'ONLINE' ? 0 : 100);
      await assert.rejects(() => service.submit(auditor, id), /read-only/);
      if (mode === 'ONLINE') {
        assert.equal(
          (
            await db.query(
              'SELECT count(*)::int AS n FROM audit_non_compliances WHERE audit_id=$1',
              [id],
            )
          ).rows[0].n,
          1,
        );
        assert.equal((await service.auditeeRead(auditee, id)).readonly, true);
        // Corrections verified: accepting the last one hands the audit back as
        // IN_PROGRESS, and the final submit moves it on without touching the result.
        await db.query(
          "UPDATE audit_non_compliances SET status='ACCEPTED',closed_at=now() WHERE audit_id=$1",
          [id],
        );
        await db.query("UPDATE audits SET status='IN_PROGRESS' WHERE id=$1", [
          id,
        ]);
        const finished = await service.submit(auditor, id);
        assert.equal(finished.status, 'SUBMITTED');
        assert.equal(finished.score, 0);
        // Reopened for re-audit. The checklist keeps its own submission here, as
        // for audits reopened before reopening unlocked it.
        const reopen = () => db.query("UPDATE audits SET status='IN_PROGRESS',submitted_at=NULL,score=NULL WHERE id=$1", [id]);
        const finding = async () => (await db.query('SELECT status FROM audit_non_compliances WHERE audit_id=$1', [id])).rows[0].status;
        await reopen();
        const again = await service.submit(auditor, id);
        assert.deepEqual([again.status, again.score], ['SUBMITTED', 0]);
        assert.equal(await finding(), 'ACCEPTED', 'a corrected, unchanged finding stays corrected');
        // A Non-complied workspace point raises no statutory finding, so the branch
        // is told by one task, which closes when the point is settled.
        const pointTasks = async () => (await db.query("SELECT status,assigned_role,assigned_user_id FROM system_tasks WHERE reference_type='AUDIT_CHECKPOINTS' AND reference_id=$1", [id])).rows;
        assert.deepEqual(await pointTasks(), []);
        await db.query("UPDATE audit_checklist_items SET status='NON_COMPLIED' WHERE audit_id=$1", [id]);
        for (let i = 0; i < 2; i++) {
          await reopen();
          assert.equal((await service.submit(auditor, id)).status, 'CORRECTION_PENDING');
        }
        const [pointTask, ...extra] = await pointTasks();
        // No user is mapped to this branch yet, so a company user stands in and the
        // task must be in the company queue, the only one that user can see.
        assert.deepEqual([pointTask.status, pointTask.assigned_role, extra.length], ['OPEN', 'CLIENT', 0]);
        assert.equal(pointTask.assigned_user_id, auditee.userId);
        const work = new TaskCenterService(ds);
        const visible = async (scope) => {
          const rows = await work.getMyItems({
            clientId: auditee.clientId,
            status: 'OPEN',
            ...scope,
          });
          return rows.filter((t) =>
            t.reference_type === 'AUDIT_CHECKPOINTS' && t.reference_id === id
          ).length;
        };
        const company = { role: 'CLIENT', userId: auditee.userId };
        assert.equal(await visible(company), 1);
        assert.equal(await visible({ ...company, userId: randomUUID() }), 0);
        assert.equal(await visible({ ...company, clientId: randomUUID() }), 0);
        assert.equal(await visible({ ...company, role: 'BRANCH' }), 0);

        // A separate mapped user must take priority over the company fallback.
        const branch = { role: 'BRANCH', userId: randomUUID(), branchIds: [branchId] };
        await db.query('INSERT INTO users(id, role_id, client_id) VALUES($1,$2,$3)',
          [branch.userId, clientRoleId, auditee.clientId]);
        await db.query('INSERT INTO user_branches VALUES($1,$2)', [branch.userId, branchId]);
        await db.query("DELETE FROM system_tasks WHERE reference_type='AUDIT_CHECKPOINTS' AND reference_id=$1", [id]);
        await reopen();
        assert.equal((await service.submit(auditor, id)).status, 'CORRECTION_PENDING');
        assert.deepEqual((await pointTasks()).map((t) => t.assigned_role), ['BRANCH']);
        assert.equal(await visible(branch), 1);
        assert.equal(await visible(company), 0);
        assert.equal(await visible({ ...branch, branchIds: [randomUUID()] }), 0);
        assert.equal(await visible({ ...branch, userId: randomUUID() }), 0);
        assert.equal(await visible({ ...branch, role: 'CLIENT' }), 0);
        await db.query("UPDATE audit_checklist_items SET status='COMPLIED' WHERE audit_id=$1", [id]);
        await reopen();
        assert.equal((await service.submit(auditor, id)).status, 'SUBMITTED');
        assert.deepEqual((await pointTasks()).map((t) => t.status), ['CLOSED']);
        assert.equal(await visible(branch), 0);
        await reopen();
        const saved = (await service.read(auditor, id)).answers.find((a) => a.item_id === first.id);
        await service.save(auditor, id, first.id, { answer: 'Unsigned again', status: 'NON_COMPLIED', remarks: 'Signature missing on the new copy', version: saved.version });
        assert.equal((await service.submit(auditor, id)).status, 'CORRECTION_PENDING');
        assert.equal(await finding(), 'NC_RAISED', 'a finding saved again is raised again');
        await reopen();
        const openFinding = async () => (await db.query('SELECT id,status,remark FROM audit_non_compliances WHERE audit_id=$1 AND entry_item_id=$2', [id, first.id])).rows[0];
        const previous = await openFinding();
        const tasksBefore = taskCalls.length;
        await service.save(auditor, id, first.id, { answer: 'Page 2 missing', status: 'NON_COMPLIED', remarks: 'Attach the signed second page', version: saved.version + 1 });
        assert.equal((await service.submit(auditor, id)).status, 'CORRECTION_PENDING');
        const revised = await openFinding();
        assert.equal(revised.id, previous.id);
        assert.equal(taskCalls.length, tasksBefore, 'editing an open finding must not create a second task');
        assert.equal(revised.status, previous.status);
        assert.match(revised.remark, /Page 2 missing\nAttach the signed second page/);
        assert.doesNotMatch(revised.remark, /Unsigned again/);
        await reopen();
        await service.save(auditor, id, first.id, { answer: 'Not in use', status: 'NOT_APPLICABLE', remarks: 'Point does not apply to this unit', version: saved.version + 2 });
        assert.equal((await service.submit(auditor, id)).status, 'SUBMITTED');
        assert.equal(await finding(), 'CLOSED', 'an open finding is withdrawn with its point');
        assert.deepEqual((await db.query("SELECT action FROM audit_logs WHERE entity_type='AUDIT_NC' ORDER BY action")).rows.map((r) => r.action), ['NC_RAISED_AGAIN', 'NC_WITHDRAWN']);
        assert.equal(
          (await db.query('SELECT status FROM audits WHERE id=$1', [id]))
            .rows[0].status,
          'SUBMITTED',
        );
        assert.equal(
          (
            await db.query(
              'SELECT count(*)::int AS n FROM audit_non_compliances WHERE audit_id=$1',
              [id],
            )
          ).rows[0].n,
          1,
        );
        await assert.rejects(() => service.submit(auditor, id), /read-only/);
      }
      console.log(
        `${mode}: scope, saves, submission and immutable results passed`,
      );
    }
    await verifyContractorMapping({ db, service, auditor, clientId: auditee.clientId });
    await verifyFactoryCoverage({ db, em, service, auditor, auditee });
    console.log(
      'PostgreSQL migration and document revision/review lifecycle passed',
    );
  } finally {
    await db.query('ROLLBACK');
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.end();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
