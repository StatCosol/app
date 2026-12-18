'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');

const consumers = ['@jest/reporters', 'jest-config', 'jest-runtime'];
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'statcompy-jest-glob-'));
try {
  const files = ['source/widget.ts', 'source/widget.js', 'source/nested/worker.ts', 'projects/api/jest.config.ts', 'projects/web/jest.config.js', 'coverage/with space.ts'];
  for (const file of files) {
    const target = path.join(fixture, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '// isolated discovery fixture\n');
  }
  const cases = [
    ['source/widget.*', ['source/widget.js', 'source/widget.ts']],
    ['source/**/*.ts', ['source/nested/worker.ts', 'source/widget.ts']],
    ['projects/*/jest.config.*', ['projects/api/jest.config.ts', 'projects/web/jest.config.js']],
    ['coverage/*.ts', ['coverage/with space.ts']],
    ['missing/**', []],
  ];
  for (const consumer of consumers) {
    const fromConsumer = createRequire(require.resolve(consumer));
    assert.equal(fromConsumer('glob/package.json').version, '14.0.6', `${consumer} must use the tested patched glob`);
    const glob = fromConsumer('glob');
    const fromGlob = createRequire(fromConsumer.resolve('glob'));
    const matcherVersion = fromGlob('minimatch/package.json').version.split('.').map(Number);
    assert(matcherVersion[0] > 11 || (matcherVersion[0] === 11 && (matcherVersion[1] > 0 || matcherVersion[2] >= 10)), `${consumer} still resolves a vulnerable minimatch`);
    for (const [pattern, expected] of cases) {
      const actual = glob.glob.sync(path.join(fixture, pattern), { windowsPathsNoEscape: true })
        .map(file => path.relative(fixture, file).split(path.sep).join('/')).sort();
      assert.deepEqual(actual, expected, `${consumer}: ${pattern}`);
    }
  }
  // Exercise the actual coverage consumer. TestExclude 8 uses glob's modern API.
  const fromIstanbul = createRequire(require.resolve('babel-plugin-istanbul'));
  const fromTestExclude = createRequire(fromIstanbul.resolve('test-exclude'));
  assert.equal(fromTestExclude('glob/package.json').version, '14.0.6');
  assert.equal(fromTestExclude('minimatch/package.json').version, '11.0.18');
  const TestExclude = fromIstanbul('test-exclude');
  const filter = new TestExclude({
    cwd: fixture, extension: ['.ts', '.js'], include: ['source/**'], exclude: ['**/widget.js'],
  });
  const covered = filter.globSync().map(file => file.split(path.sep).join('/')).sort();
  assert.deepEqual(covered, ['source/nested/worker.ts', 'source/widget.ts']);
  // Retain the legacy callback guard if the cleanup package is installed.
  let rimrafPath = null;
  try {
    rimrafPath = require.resolve('rimraf');
  } catch {
    rimrafPath = null;
  }
  if (rimrafPath) {
    const fromRimraf = createRequire(rimrafPath);
    assert.equal(fromRimraf('glob/package.json').version, '7.2.3', 'rimraf must retain its compatible glob API');
  }
  console.log('PASS: all three Jest consumers resolve patched glob/minimatch; 15 discovery, module and coverage cases pass; coverage file selection verified.');
} finally {
  const resolved = path.resolve(fixture);
  const tempRoot = path.resolve(os.tmpdir()) + path.sep;
  assert(resolved.startsWith(tempRoot) && path.basename(resolved).startsWith('statcompy-jest-glob-'));
  fs.rmSync(resolved, { recursive: true, force: true });
}
