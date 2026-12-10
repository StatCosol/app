#!/usr/bin/env node
/**
 * Remove ALL AuditXpert working data, for every client, so auditing starts
 * from empty: audits, the old schedule rows, checklist answers, observations,
 * non-compliances and their correction tasks, reports and issued PDFs,
 * Co-pilot and AI notes, and the documents contractors uploaded against an
 * audit.
 *
 * Kept: clients, branches, users, auditor assignments, observation
 * categories, remark master, frequency rules, the activity log (audit_logs),
 * branch documents, and contractor documents that are not tied to an audit.
 *
 * Without --execute it only counts. Nothing is deleted.
 *
 * Usage:
 *   node scripts/reset-auditxpert-data.mjs
 *   node scripts/reset-auditxpert-data.mjs --files-out /tmp/audit-files.txt
 *   node scripts/reset-auditxpert-data.mjs --execute --confirm=DELETE-ALL-AUDIT-DATA
 *
 * Database guards that refuse deletes (issued report PDFs, observations of a
 * closed audit) are switched off inside the transaction and back on before
 * it commits, so the database user must own those tables.
 *
 * The deletion runs in one transaction: either every table is cleared or
 * nothing changes. It cannot be undone afterwards except from a database
 * backup, so take one first. Stored files (uploads, evidence) are not removed
 * from storage; --files-out writes their paths so they can be cleaned later.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: join(__dirname, '..', '.env') });

const CONFIRM_PHRASE = 'DELETE-ALL-AUDIT-DATA';
const args = process.argv.slice(2);
const execute = args.includes('--execute');
const valueOf = (name) => {
  const inline = args.find((a) => a.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : null;
};
const confirm = valueOf('confirm');
const filesOut = valueOf('files-out');

/** Contractor uploads made against an audit; the only documents removed. */
const AUDIT_DOCS = 'audit_id IS NOT NULL';

/**
 * Children first. Every step names its own rows; nothing relies on ON DELETE
 * CASCADE, because the constraints differ between databases built by
 * migrations and by schema sync. `where` is null for "the whole table".
 */
const STEPS = [
  { table: 'audit_copilot_suggestions', where: null },
  { table: 'ai_audit_observations', where: null },
  {
    table: 'ai_document_checks',
    label: 'ai_document_checks (for the removed documents)',
    where: `source = 'CONTRACTOR' AND document_id IN (SELECT id FROM contractor_documents WHERE ${AUDIT_DOCS})`,
    needs: ['contractor_documents'],
  },
  { table: 'audit_follow_up_jobs', where: null },
  { table: 'audit_action_requests', where: null },
  { table: 'audit_report_publications', where: null },
  { table: 'audit_report_qa_reviews', where: null },
  { table: 'audit_reports', where: null },
  { table: 'audit_entry_point_queries', where: null },
  { table: 'audit_entry_ai_drafts', where: null },
  { table: 'audit_entry_site_checkins', where: null },
  { table: 'audit_entry_voice_notes', where: null },
  { table: 'audit_entry_answers', where: null },
  { table: 'audit_entry_evidence', where: null },
  { table: 'audit_entry_documents', where: null },
  { table: 'audit_entry_cross_checks', where: null },
  { table: 'audit_entry_sessions', where: null },
  { table: 'audit_item_evidence', where: null },
  { table: 'audit_item_reviews', where: null },
  { table: 'audit_resubmissions', where: null },
  {
    table: 'system_tasks',
    label: 'system_tasks (correction tasks raised by audits)',
    where: `reference_type = 'AUDIT_NON_COMPLIANCE'`,
  },
  { table: 'audit_non_compliances', where: null },
  { table: 'audit_document_reviews', where: null },
  { table: 'audit_observations', where: null },
  { table: 'audit_checklist_items', where: null },
  { table: 'audit_programme_members', where: null },
  { table: 'audit_programmes', where: null },
  {
    table: 'contractor_documents',
    label: 'contractor_documents (uploaded against an audit)',
    where: AUDIT_DOCS,
    protectReferenced: true,
  },
  { table: 'audits', where: null },
  { table: 'audit_schedules', where: null },
];

/** Columns that hold a stored file's location, for --files-out. */
const FILE_COLUMNS = [
  ['contractor_documents', 'file_path', AUDIT_DOCS],
  ['audit_resubmissions', 'file_path', null],
  ['audit_item_evidence', 'stored_name', null],
  ['audit_observations', 'evidence_file_paths', null],
];

const client = new pg.Client({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASS || '',
  database: process.env.DB_NAME || 'statcompy',
  ssl:
    String(process.env.DB_SSL || '').toLowerCase() === 'true'
      ? { rejectUnauthorized: false }
      : undefined,
});

const rows = async (sql, params) => (await client.query(sql, params)).rows;

async function existingTables(names) {
  const found = await rows(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name = ANY($1)`,
    [names],
  );
  return new Set(found.map((r) => r.table_name));
}

/**
 * Row triggers that fire on DELETE for these tables. Some are guards that
 * refuse the delete outright (an issued report PDF is immutable; observations
 * of a closed audit are read-only), so a reset has to switch them off for its
 * own transaction.
 */
async function deleteTriggers(tables) {
  return rows(
    `SELECT c.relname AS "table", t.tgname AS name
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relname = ANY($1)
        AND NOT t.tgisinternal AND t.tgenabled <> 'D' AND (t.tgtype & 8) <> 0
      ORDER BY 1, 2`,
    [tables],
  );
}

async function hasColumn(table, column) {
  const [r] = await rows(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
    [table, column],
  );
  return Boolean(r);
}

/** Foreign keys that point INTO `tables` from a table outside `inside`. */
async function outsideReferences(tables, inside = tables) {
  return rows(
    `SELECT child.relname AS child, parent.relname AS parent,
            (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
               FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS columns
       FROM pg_constraint con
       JOIN pg_class child ON child.oid = con.conrelid
       JOIN pg_class parent ON parent.oid = con.confrelid
       JOIN pg_namespace n ON n.oid = parent.relnamespace
      WHERE con.contype = 'f' AND n.nspname = current_schema()
        AND parent.relname = ANY($1) AND NOT (child.relname = ANY($2))`,
    [tables, inside],
  );
}

async function main() {
  await client.connect();
  const [{ db }] = await rows('SELECT current_database() AS db');
  console.log(`Database: ${db} on ${process.env.DB_HOST || 'localhost'}`);
  console.log(
    execute ? 'Mode: DELETE' : 'Mode: count only (nothing is deleted)',
  );

  const present = await existingTables(STEPS.map((s) => s.table));
  const steps = STEPS.filter(
    (s) => present.has(s.table) && (s.needs || []).every((t) => present.has(t)),
  );
  const skipped = STEPS.filter((s) => !steps.includes(s)).map((s) => s.table);
  if (skipped.length)
    console.log(`Not in this database: ${skipped.join(', ')}`);
  if (!present.has('audits'))
    throw new Error('No audits table here: wrong database?');

  // Nothing outside this list may reference the rows being removed, or the
  // delete would fail part-way or orphan another module's rows. Contractor
  // documents are handled separately below.
  const stepTables = steps.map((s) => s.table);
  const unexpected = await outsideReferences(
    stepTables.filter((t) => t !== 'contractor_documents'),
    stepTables,
  );
  if (unexpected.length) {
    for (const r of unexpected)
      console.error(`  ${r.child}.${r.columns} references ${r.parent}`);
    throw new Error(
      'Tables outside this script reference audit data (listed above). Nothing was deleted; the script needs updating first.',
    );
  }

  // Audit-linked contractor documents that payroll or attendance also use
  // are kept, and only lose their link to the deleted audit.
  let sharedDocs = '';
  if (present.has('contractor_documents')) {
    const users = await outsideReferences(['contractor_documents'], stepTables);
    if (users.some((r) => r.columns.includes(',')))
      throw new Error(
        'A multi-column reference to contractor_documents is not handled.',
      );
    if (users.length) {
      sharedDocs = users
        .map(
          (r) =>
            `SELECT "${r.columns}" FROM "${r.child}" WHERE "${r.columns}" IS NOT NULL`,
        )
        .join(' UNION ');
      console.log(
        `Documents also used by ${users.map((r) => r.child).join(', ')} are kept and unlinked from their audit.`,
      );
    }
  }
  const whereOf = (s) => {
    const parts = [];
    if (s.where) parts.push(`(${s.where})`);
    if (s.protectReferenced && sharedDocs)
      parts.push(`id NOT IN (${sharedDocs})`);
    return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
  };
  // The AI checks of a kept document stay with it.
  if (sharedDocs)
    for (const s of steps)
      if (s.table === 'ai_document_checks')
        s.where = `source = 'CONTRACTOR' AND document_id IN (SELECT id FROM contractor_documents WHERE ${AUDIT_DOCS} AND id NOT IN (${sharedDocs}))`;

  const count = async (s) =>
    (await rows(`SELECT count(*)::int AS n FROM "${s.table}"${whereOf(s)}`))[0]
      .n;

  console.log('\nRows that would be deleted:');
  let total = 0;
  for (const s of steps) {
    const n = await count(s);
    total += n;
    console.log(`  ${String(n).padStart(8)}  ${s.label || s.table}`);
  }
  console.log(`  ${String(total).padStart(8)}  total`);
  if (sharedDocs) {
    const [{ n }] = await rows(
      `SELECT count(*)::int AS n FROM contractor_documents WHERE ${AUDIT_DOCS} AND id IN (${sharedDocs})`,
    );
    console.log(
      `  ${String(n).padStart(8)}  contractor documents kept and unlinked`,
    );
  }

  const guards = await deleteTriggers(stepTables);
  if (guards.length)
    console.log(
      `\nDelete guards switched off for the reset's own transaction and back on before it commits:\n${guards.map((g) => `  ${g.table}.${g.name}`).join('\n')}`,
    );

  if (filesOut) {
    const paths = [];
    for (const [table, column, base] of FILE_COLUMNS) {
      if (!present.has(table) || !(await hasColumn(table, column))) continue;
      // A kept document keeps its file: leave it out of the cleanup list.
      const where =
        table === 'contractor_documents' && sharedDocs
          ? `${base} AND id NOT IN (${sharedDocs})`
          : base;
      const found = await rows(
        `SELECT "${column}"::text AS v FROM "${table}" WHERE "${column}" IS NOT NULL${where ? ` AND ${where}` : ''}`,
      );
      for (const r of found) if (r.v.trim()) paths.push(`${table}\t${r.v}`);
    }
    writeFileSync(filesOut, paths.join('\n') + (paths.length ? '\n' : ''));
    console.log(
      `\nWrote ${paths.length} stored-file reference(s) to ${filesOut}`,
    );
  }

  if (!execute) {
    console.log(
      `\nNothing was deleted. To delete, take a backup, then run with:\n  --execute --confirm=${CONFIRM_PHRASE}`,
    );
    return;
  }
  if (confirm !== CONFIRM_PHRASE)
    throw new Error(`Refusing to delete without --confirm=${CONFIRM_PHRASE}`);

  await client.query('BEGIN');
  try {
    await client.query(`SET LOCAL lock_timeout = '15s'`);
    // ALTER TABLE is transactional: a rollback restores every guard as well.
    for (const g of guards)
      await client.query(
        `ALTER TABLE "${g.table}" DISABLE TRIGGER "${g.name}"`,
      );
    console.log('\nDeleting:');
    for (const s of steps) {
      if (s.protectReferenced && sharedDocs) {
        const cleared = (await hasColumn(s.table, 'observation_id'))
          ? 'audit_id = NULL, observation_id = NULL'
          : 'audit_id = NULL';
        const kept = await client.query(
          `UPDATE "${s.table}" SET ${cleared} WHERE ${AUDIT_DOCS} AND id IN (${sharedDocs})`,
        );
        const gone = await client.query(
          `DELETE FROM "${s.table}"${whereOf(s)}`,
        );
        console.log(
          `  ${String(gone.rowCount).padStart(8)}  ${s.label || s.table}`,
        );
        console.log(
          `  ${String(kept.rowCount).padStart(8)}  ${s.table} kept and unlinked`,
        );
        continue;
      }
      const gone = await client.query(`DELETE FROM "${s.table}"${whereOf(s)}`);
      console.log(
        `  ${String(gone.rowCount).padStart(8)}  ${s.label || s.table}`,
      );
    }
    for (const s of steps) {
      const left = await count(s);
      if (left)
        throw new Error(`${s.table} still has ${left} row(s); rolling back`);
    }
    for (const g of guards)
      await client.query(`ALTER TABLE "${g.table}" ENABLE TRIGGER "${g.name}"`);
    const stillOff = (await deleteTriggers(stepTables)).length;
    if (stillOff !== guards.length)
      throw new Error('A delete guard was not switched back on; rolling back');
    await client.query('COMMIT');
    console.log('\nDone. All AuditXpert working data is removed.');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('\nRolled back: nothing was deleted.');
    throw error;
  }
}

main()
  .catch((error) => {
    console.error('ERROR:', error.message);
    process.exitCode = 1;
  })
  .finally(() => client.end());
