const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const root = path.resolve(__dirname, '../..');
const workflow = yaml.load(fs.readFileSync(path.join(root, '.github/workflows/deploy-azure.yml'), 'utf8'));
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';

// Run the actual helper in an isolated shell. All Docker and sleep calls are stubs.
function exercise(mode, result, code) {
  const script = [
    'docker() {',
    '  echo "CALL $*" >&2',
    '  case "$1" in',
    '    pull|push) ' + result + ' ;;',
    '    run) return 0 ;;',
    '    exec) test "$SCENARIO" != "unready" ;;',
    '    *) return 42 ;;',
    '  esac',
    '}',
    'sleep() { echo "WAIT $*" >&2; }',
    'source scripts/ci-registry.sh "$@"',
  ].join('\n');
  const r = spawnSync(bash, ['-c', script, 'test', mode, 'example.invalid/app'], {
    cwd: root, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, POSTGRES_USER: 'postgres', POSTGRES_DB: 'statcompy_ci', SCENARIO: code || 'ready' },
  });
  assert.ifError(r.error);
  return { status: r.status, out: r.stdout + r.stderr };
}

test('a registry data limit switches to the same PostgreSQL major and checks readiness', () => {
  const r = exercise('postgres', 'if [[ $2 == public.ecr.aws/* ]]; then echo "Data limit exceeded" >&2; return 1; fi');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /CALL pull mirror\.gcr\.io\/library\/postgres:16/);
  assert.match(r.out, /CALL run .*127\.0\.0\.1:5432:5432 mirror\.gcr\.io\/library\/postgres:16/);
  assert.match(r.out, /CALL exec .*pg_isready -h 127\.0\.0\.1/);
  assert.doesNotMatch(r.out, /CALL pull docker\.io/);
});

test('failed pulls and an unready database block tests', () => {
  const failed = exercise('postgres', 'echo "429 Too Many Requests"; return 1');
  assert.equal(failed.status, 1);
  assert.equal(failed.out.match(/CALL pull/g).length, 3);
  assert.doesNotMatch(failed.out, /CALL run/);
  const unhealthy = exercise('postgres', 'return 0', 'unready');
  assert.equal(unhealthy.status, 1);
  assert.equal(unhealthy.out.match(/CALL pull/g).length, 1);
  assert.match(unhealthy.out, /did not become ready/);
});

test('an interrupted OAuth exchange retries only the same push', () => {
  const r = exercise('push', 'if [[ $delay == 5 ]]; then echo "failed to fetch oauth token: EOF" >&2; return 1; fi');
  assert.equal(r.status, 0, r.out);
  assert.equal(r.out.match(/CALL push example\.invalid\/app --all-tags/g).length, 2);
  assert.match(r.out, /WAIT 5/);
});

test('persistent transfer errors fail after bounded backoff, authorization denial fails immediately', () => {
  const failed = exercise('push', 'echo "connection reset by peer"; return 1');
  assert.equal(failed.status, 1);
  assert.equal(failed.out.match(/CALL push/g).length, 4);
  const denied = exercise('push', 'echo "denied: unauthorized"; return 1');
  assert.equal(denied.status, 1);
  assert.equal(denied.out.match(/CALL push/g).length, 1);
  assert.doesNotMatch(denied.out, /WAIT/);
});

test('both deployment images use bounded transfers only in the build job', () => {
  const build = workflow.jobs['build-and-push'];
  assert.equal(build.needs, 'checks');
  for (const name of ['backend','frontend']) {
    const step = build.steps.find(s => s.name === 'Build and push ' + name);
    assert.match(step.run, /docker build/);
    assert.match(step.run, /bash scripts\/ci-registry\.sh push/);
    assert.notEqual(step['continue-on-error'], true);
    assert.doesNotMatch(JSON.stringify(workflow.jobs['deploy-' + name]), /ci-registry/);
  }
});
