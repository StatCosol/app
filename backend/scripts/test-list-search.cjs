// Read-only PostgreSQL regression checks using synthetic VALUES, never app tables.
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { applySearch } = require('../dist/src/common/db/paginate-qb');
const url = new URL(
  process.env.LIST_SEARCH_TEST_DB_URL ||
    'postgresql://reminder_test@127.0.0.1:55439/postgres',
);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
  throw new Error('This test requires an isolated loopback database');
}

async function main() {
  const db = new Client({ connectionString: url.toString() });
  await db.connect();
  try {
    await db.query('BEGIN READ ONLY');
    const cases = [
      ['AUD_2026', 'prefix AUD_2026 suffix', 'AUDX2026'],
      ['folder\\file', 'folder\\file', 'folderfile'],
      ['folder\\', 'folder\\receipt', 'folder%'],
      ['50%', '50% discount', '500 discount'],
      ['\\%_', 'prefix\\%_suffix', '\\abcZ'],
      ['  invoice  ', 'INVOICE 123', 'receipt'],
      ["O'Brien", "O'Brien", 'Other'],
      ['వేతనం', 'వేతనం', 'Other'],
      ["' OR 1=1 --", "' OR 1=1 --", 'Other'],
    ];
    for (const [term, match, nonMatch] of cases) {
      let condition, params;
      applySearch(
        {
          andWhere(sql, args) {
            condition = sql;
            params = args;
          },
        },
        term,
        ['r.title', 'r.notes'],
      );
      const sql = `WITH r(id, client, title, notes) AS (
        VALUES (1, 'allowed', $2::text, ''),
               (2, 'allowed', $3::text, ''),
               (3, 'other', $2::text, ''),
               (4, 'allowed', '', $2::text)
      ) SELECT id FROM r WHERE r.client = 'allowed' AND
        ${condition.replaceAll(':__q', '$1')} ORDER BY id`;
      const result = await db.query(sql, [params.__q, match, nonMatch]);
      assert.deepEqual(
        result.rows.map((r) => r.id),
        [1, 4],
        term,
      );
    }
    console.log(
      JSON.stringify({
        passed: cases.length,
        readOnly: true,
        fixtures: 'Inline VALUES only',
        scope: 'Other-client matching row excluded',
      }),
    );
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
