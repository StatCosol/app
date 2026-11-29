'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SOURCE_GROUP = 'statcompy-rg';
const SOURCE_NAME = 'statcompy-db';
function plan(input, source, group, now = new Date()) {
  assert.equal(input.confirm, 'true', 'Explicit isolated-restore confirmation is required');
  assert.match(input.group || '', /^[A-Za-z0-9][A-Za-z0-9_-]{0,89}$/, 'Invalid recovery resource group');
  assert.notEqual(input.group.toLowerCase(), SOURCE_GROUP, 'Production resource group is forbidden');
  assert.equal(group.name.toLowerCase(), input.group.toLowerCase(), 'Recovery group mismatch');
  assert.equal(group.tags?.['statcompy-dr'], 'approved', 'Recovery group must have statcompy-dr=approved');
  assert.match(input.minutes || '', /^\d{1,5}$/, 'Restore minutes must be numeric');
  const minutes = Number(input.minutes);
  assert(minutes >= 10 && minutes <= 35 * 24 * 60, 'Restore minutes outside permitted range');
  assert.match(input.runId || '', /^\d{1,20}$/);
  assert.match(input.attempt || '', /^\d{1,3}$/);
  const match = source.id.match(/^\/subscriptions\/([0-9a-f-]+)\/resourceGroups\/statcompy-rg\/providers\/Microsoft.DBforPostgreSQL\/flexibleServers\/statcompy-db$/i);
  assert(match, 'Unexpected production source identity');
  assert.equal(group.id.toLowerCase(), `/subscriptions/${match[1]}/resourceGroups/${input.group}`.toLowerCase(), 'Recovery group subscription mismatch');
  const point = new Date(now.getTime() - minutes * 60_000);
  const earliest = new Date(source.backup?.earliestRestoreDate);
  assert(Number.isFinite(earliest.getTime()) && point >= earliest, 'Restore point precedes available backups');
  const name = `statcompy-dr-${input.runId}-${input.attempt}`;
  return { sourceId: source.id, sourceGroup: SOURCE_GROUP, sourceName: SOURCE_NAME,
    group: input.group, name, point: point.toISOString(), owner: `${input.runId}:${input.attempt}`,
    id: `/subscriptions/${match[1]}/resourceGroups/${input.group}/providers/Microsoft.DBforPostgreSQL/flexibleServers/${name}` };
}
function assertTarget(p, target, requireOwner = true) {
  assert(p.group.toLowerCase() !== SOURCE_GROUP && p.name.startsWith('statcompy-dr-'), 'Unsafe target plan');
  assert.equal(target.id.toLowerCase(), p.id.toLowerCase(), 'Target resource identity mismatch');
  assert.equal(target.name.toLowerCase(), p.name.toLowerCase(), 'Target name mismatch');
  assert.equal(target.resourceGroup.toLowerCase(), p.group.toLowerCase(), 'Target group mismatch');
  if (requireOwner) assert.equal(target.tags?.['statcompy-dr-run'], p.owner, 'Target is not owned by this drill');
}
if (require.main === module) {
  const command = process.argv[2];
  if (command === 'plan') {
    const p = plan({ confirm: process.env.CONFIRM_RESTORE, group: process.env.RECOVERY_RG,
      minutes: process.env.RESTORE_MINUTES, runId: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT },
    JSON.parse(fs.readFileSync('source.json')), JSON.parse(fs.readFileSync('group.json')));
    fs.writeFileSync('dr-plan.json', JSON.stringify(p, null, 2));
    fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(p).map(([key, value]) => `${key}=${value}`).join('\n') + '\n');
  } else if (command === 'target') {
    const p = JSON.parse(fs.readFileSync('dr-plan.json'));
    const target = JSON.parse(fs.readFileSync('target.json'));
    assertTarget(p, target, process.argv[3] !== 'before-tag');
  } else throw new Error('Unknown guard command');
}
module.exports = { plan, assertTarget };
