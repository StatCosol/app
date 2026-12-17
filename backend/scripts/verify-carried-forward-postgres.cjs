/* The "carried forward" detection SQL against temporary PostgreSQL tables. Local test DB only. */
const assert = require('node:assert/strict');
const path = require('node:path');
const connectionString = process.env.CARRIED_FORWARD_TEST_URL;
if (!connectionString) throw new Error('CARRIED_FORWARD_TEST_URL is required');
const target = new URL(connectionString);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
  !/^\/statcompy_ci$/.test(target.pathname)
)
  throw new Error('Only a localhost isolated statcompy_ci database is allowed');
require('ts-node').register({
  project: path.join(__dirname, '../tsconfig.json'),
  transpileOnly: true,
});
const {
  carriedForwardDocumentSql,
} = require('../src/audits/carried-forward-document');
const { Client } = require('pg');
const client = new Client({ connectionString });
const CLIENT = '00000000-0000-0000-0000-0000000000c1';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [A1, A2, A3, VENDOR, RESUB, OTHER] = [1, 2, 3, 4, 5, 6].map(id);
(async () => {
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL search_path=pg_temp,public;
      CREATE TEMP TABLE contractor_documents(id uuid PRIMARY KEY,contractor_user_id uuid,client_id uuid,doc_type text,doc_month text,audit_id uuid,file_path text,created_at timestamptz);
      CREATE TEMP TABLE audit_resubmissions(id uuid PRIMARY KEY,audit_id uuid);
      CREATE TEMP TABLE audit_logs(entity_type varchar,entity_id uuid,action varchar,snapshot jsonb);`);
    const rows = [
      // name, id, audit, path, days ago, contractor, document type
      ['original in audit 1', 10, A1, 'contractor-documents/wages.pdf', 9],
      ['same-path copy in audit 2', 11, A2, 'contractor-documents/wages.pdf', 5],
      ['copy carried again into audit 3', 12, A3, 'contractor-documents/wages.pdf', 1],
      ['rejected in audit 1', 13, A1, 'contractor-documents/pf.pdf', 9],
      ['corrected-file copy in audit 2', 14, A2, `contractor-documents/${A2}-${RESUB}.pdf`, 5],
      ['corrected-file copy carried into audit 3', 15, A3, `contractor-documents/${A2}-${RESUB}.pdf`, 1],
      ['fresh upload in audit 2', 16, A2, 'contractor-documents/esi.pdf', 4],
      ['same file uploaded twice: first', 17, A2, 'contractor-documents/muster-a.pdf', 4],
      ['same file uploaded twice: second', 18, A2, 'contractor-documents/muster-b.pdf', 3],
      ['original re-uploaded after the carry', 19, A1, 'contractor-documents/bonus-new.pdf', 9, VENDOR, 'BONUS'],
      ['copy of the file it held before', 20, A2, 'contractor-documents/bonus-old.pdf', 5, VENDOR, 'BONUS'],
      ['another contractor holding the same file', 22, A2, 'contractor-documents/wages.pdf', 5, OTHER],
      ['another contractor holding a re-uploaded file', 23, A2, 'contractor-documents/bonus-old.pdf', 5, OTHER, 'BONUS'],
      ['copy-shaped name that is not an id', 24, A2, `contractor-documents/${A2}-not-a-correction-id-at-all-xxxxx.pdf`, 4],
      ['name shaped like a copy, no correction', 21, A2, `contractor-documents/${A2}-${id(99)}.pdf`, 4],
    ];
    for (const [, n, audit, file, ago, who = VENDOR, type = 'REGISTER'] of rows)
      await client.query(
        `INSERT INTO contractor_documents VALUES($1,$2,$3,$4,'2082-03',$5,$6,now()-make_interval(days=>$7))`,
        [id(n), who, CLIENT, type, audit, file, ago],
      );
    await client.query(`INSERT INTO audit_resubmissions VALUES($1,$2)`, [RESUB, A1]);
    await client.query(
      `INSERT INTO audit_logs VALUES('CONTRACTOR_DOCUMENT',$1,'EVIDENCE_RESUBMITTED',$2)`,
      [id(19), { previous: { filePath: 'contractor-documents/bonus-old.pdf' } }],
    );
    const found = new Set(
      (
        await client.query(
          `SELECT d.id FROM contractor_documents d WHERE ${carriedForwardDocumentSql('d')}`,
        )
      ).rows.map((r) => r.id),
    );
    const expected = [11, 12, 14, 15, 20];
    for (const [name, n] of rows)
      assert.equal(found.has(id(n)), expected.includes(n), name);
    console.log(`carried-forward detection: ${rows.length} cases passed`);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
