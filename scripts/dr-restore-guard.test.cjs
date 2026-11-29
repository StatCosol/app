'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { plan, assertTarget } = require('./dr-restore-guard.cjs');
const now = new Date('2026-11-30T06:00:00Z');
const subscription = '00000000-0000-0000-0000-000000000000';
const source = { id: `/subscriptions/${subscription}/resourceGroups/statcompy-rg/providers/Microsoft.DBforPostgreSQL/flexibleServers/statcompy-db`, backup: { earliestRestoreDate: '2026-10-26T06:00:00Z' } };
const group = { id: `/subscriptions/${subscription}/resourceGroups/recovery-test`, name: 'recovery-test', tags: { 'statcompy-dr': 'approved' } };
const input = { confirm: 'true', group: group.name, minutes: '15', runId: '123', attempt: '1' };
const make = (changes = {}, sourceChanges = {}, groupChanges = {}) => plan({ ...input, ...changes }, { ...source, ...sourceChanges }, { ...group, ...groupChanges }, now);
test('unique, point-in-time, explicitly isolated plan', () => {
  const p = make(); assert.equal(p.point, '2026-11-30T05:45:00.000Z');
  assert.equal(p.name, 'statcompy-dr-123-1'); assert(!p.id.includes('/resourceGroups/statcompy-rg/'));
  assert.notEqual(make({ attempt: '2' }).name, p.name);
});
for (const changes of [{ confirm: 'false' }, { group: 'STATCOMPY-RG' }, { group: '../prod' }, { group: 'prod; echo unsafe' }, { minutes: '$(echo unsafe)' }, { minutes: '9' }, { minutes: '99999' }, { runId: '../../' }, { attempt: '1;exit' }]) {
  test(`rejects unsafe dispatch ${JSON.stringify(changes)}`, () => assert.throws(() => make(changes)));
}
test('requires approved recovery group in source subscription', () => {
  assert.throws(() => make({}, {}, { tags: {} }));
  assert.throws(() => make({}, {}, { id: '/subscriptions/other/resourceGroups/recovery-test' }));
  assert.throws(() => make({}, { id: source.id.replace('statcompy-db', 'other') }));
});
test('rejects restore point outside actual retained backup window', () => {
  assert.throws(() => make({}, { backup: { earliestRestoreDate: '2026-11-30T05:50:00Z' } }));
});
test('allows deletion only for exact owned target', () => {
  const p = make(); const target = { id: p.id, name: p.name, resourceGroup: p.group, tags: { 'statcompy-dr-run': p.owner } };
  assert.doesNotThrow(() => assertTarget(p, target));
  for (const changes of [{ id: source.id }, { name: 'statcompy-db' }, { resourceGroup: 'statcompy-rg' }, { tags: {} }, { tags: { 'statcompy-dr-run': 'other' } }]) assert.throws(() => assertTarget(p, { ...target, ...changes }));
  assert.doesNotThrow(() => assertTarget(p, { ...target, tags: {} }, false));
});
test('workflow never mutates production firewall and exposes cleanup failures', () => {
  const yaml = fs.readFileSync('.github/workflows/dr-restore-drill.yml', 'utf8');
  assert(!yaml.includes('firewall-rule create \\\n            -g "$SOURCE_RG"'));
  assert(!yaml.includes('firewall-rule delete'));
  assert(!yaml.includes('set +e'));
  assert(!yaml.includes('PARITY: 100%'));
  assert(yaml.includes('ISOLATION LEVEL REPEATABLE READ READ ONLY'));
  assert(yaml.includes('node scripts/dr-restore-guard.cjs target'));
  assert(yaml.includes('if: always()'));
  assert(!yaml.includes('docker logs'));
});

test('CLI writes a safe plan and rejects unowned cleanup targets', () => {
  const os = require('node:os');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'statcompy-dr-guard-'));
  try {
    const script = path.resolve('scripts/dr-restore-guard.cjs');
    fs.writeFileSync(path.join(dir, 'source.json'), JSON.stringify({ ...source, backup: { earliestRestoreDate: new Date(Date.now() - 86400000).toISOString() } }));
    fs.writeFileSync(path.join(dir, 'group.json'), JSON.stringify(group));
    const result = spawnSync(process.execPath, [script, 'plan'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CONFIRM_RESTORE: 'true', RECOVERY_RG: group.name, RESTORE_MINUTES: '15', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', GITHUB_OUTPUT: path.join(dir, 'outputs') } });
    assert.equal(result.status, 0, result.stderr);
    const p = JSON.parse(fs.readFileSync(path.join(dir, 'dr-plan.json')));
    assert(fs.readFileSync(path.join(dir, 'outputs'), 'utf8').includes('name=statcompy-dr-123-1'));
    fs.writeFileSync(path.join(dir, 'target.json'), JSON.stringify({ id: p.id, name: p.name, resourceGroup: p.group, tags: {} }));
    const rejected = spawnSync(process.execPath, [script, 'target'], { cwd: dir, encoding: 'utf8' });
    assert.notEqual(rejected.status, 0);
    assert(rejected.stderr.includes('Target is not owned by this drill'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
