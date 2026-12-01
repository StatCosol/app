/* Predictive risk backtest: walk-forward precision/recall on past months.
 *
 *   PREDICTIVE_RISK_DB_URL=postgresql://... node scripts/predictive-risk-backtest.cjs --months 6 [--today YYYY-MM-DD]
 *       Read-only run against a real database (wrapped in a READ ONLY transaction).
 *   PREDICTIVE_RISK_DB_URL=postgresql://localhost/... node scripts/predictive-risk-backtest.cjs --demo
 *       Seeds synthetic demo history into TEMP tables on a LOCAL database and backtests it.
 */
const { Client } = require('pg');
require('ts-node/register/transpile-only');
const { runBacktest, formatBacktest } = require('../src/predictive-risk/predictive-risk.engine');
const { operationalDate } = require('../src/common/operational-date');
const { createSchema, seedDemoHistory } = require('./predictive-risk-fixtures.cjs');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

async function main() {
  const url = process.env.PREDICTIVE_RISK_DB_URL;
  if (!url) throw new Error('Set PREDICTIVE_RISK_DB_URL');
  const demo = process.argv.includes('--demo');
  if (demo && !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
    throw new Error('--demo only runs against a local PostgreSQL instance');
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query(`SET TIME ZONE 'UTC'`);
    if (demo) {
      await createSchema(db);
      await seedDemoHistory(db);
    } else {
      await db.query('BEGIN READ ONLY');
    }
    const report = await runBacktest((sql, params) => db.query(sql, params).then((r) => r.rows), {
      months: Number(arg('months', '6')),
      today: arg('today', demo ? '2026-12-01' : operationalDate()),
    });
    console.log(formatBacktest(report));
    if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  } finally {
    if (!demo) await db.query('ROLLBACK').catch(() => undefined);
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
