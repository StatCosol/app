'use strict';
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const fromEstree = createRequire(require.resolve('@typescript-eslint/typescript-estree'));
assert.equal(fromEstree('minimatch/package.json').version, '11.0.18');
const { minimatch } = fromEstree('minimatch');
// typescript-estree uses this API with dot:true for allowDefaultProject paths.
const cases = [
  ['config.ts', '*.ts', true],
  ['config.js', '*.ts', false],
  ['.config.ts', '*.ts', true],
  ['tools/config.ts', '*.ts', false],
  ['tools/config.ts', 'tools/*.ts', true],
  ['tools/deep/config.ts', 'tools/*.ts', false],
  ['config.test.ts', '*.{ts,js}', true],
  ['config.js', '*.{ts,js}', true],
  ['config.ts', '*.+(js|ts)', true],
  ['Config.ts', 'config.ts', false],
  ['a.ts', '[ab].ts', true],
  ['c.ts', '[ab].ts', false],
];
for (const [file, pattern, expected] of cases) {
  assert.equal(minimatch(file, pattern, { dot: true }), expected, file + ' / ' + pattern);
}
// Explicit options make Windows behavior reproducible on every CI host.
assert.equal(minimatch('tools\\config.ts', 'tools/*.ts', { dot: true, platform: 'win32' }), true);
console.log('PASS: typescript-estree resolves patched minimatch; 13 project path matching cases pass.');
