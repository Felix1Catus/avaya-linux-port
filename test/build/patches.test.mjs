import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const P = require(path.join(root, 'linux', 'patches.js'));

// Vendor bundle extracted in phase 0 (git-ignored). Tests that need it skip if absent.
const vendorMain = path.join(root, 'work', 'asar', 'dist', 'main', 'main.js');
const haveVendor = fs.existsSync(vendorMain);

test('every patch has id, file, find, replace and why', () => {
  const ids = new Set();
  for (const p of P.PATCHES) {
    for (const k of ['id', 'file', 'find', 'replace', 'why']) assert.equal(typeof p[k], 'string', `${p.id}.${k}`);
    assert.ok(p.find.length > 20, `${p.id}: find string too short to be unique`);
    assert.notEqual(p.find, p.replace);
    assert.ok(!ids.has(p.id), `duplicate id ${p.id}`);
    ids.add(p.id);
  }
});

test('countOccurrences counts non-overlapping matches', () => {
  assert.equal(P.countOccurrences('abcabcab', 'abc'), 2);
  assert.equal(P.countOccurrences('aaaa', 'aa'), 2);
  assert.equal(P.countOccurrences('x', ''), 0);
});

test('applyPatches applies a single match and reports 0 or 2 matches as failures', () => {
  const patches = [{ id: 't', file: 'dist/main/main.js', find: 'THROW_HERE();', replace: 'ok();', why: 'test' }];
  const one = P.applyPatches('a;THROW_HERE();b', 'dist/main/main.js', patches);
  assert.deepEqual(one.applied, ['t']);
  assert.equal(one.source, 'a;ok();b');
  const none = P.applyPatches('a;b', 'dist/main/main.js', patches);
  assert.deepEqual(none.failed, [{ id: 't', matches: 0 }]);
  assert.equal(none.source, 'a;b');
  const two = P.applyPatches('THROW_HERE();THROW_HERE();', 'dist/main/main.js', patches);
  assert.deepEqual(two.failed, [{ id: 't', matches: 2 }]);
  assert.equal(two.source, 'THROW_HERE();THROW_HERE();', 'ambiguous patch must leave source unchanged');
  const other = P.applyPatches('THROW_HERE();', 'dist/main/other.js', patches);
  assert.deepEqual(other, { source: 'THROW_HERE();', applied: [], failed: [] });
});

test('applyPatches treats $ in replacement literally', () => {
  const patches = [{ id: 'd', file: 'f.js', find: 'XYZ_TARGET', replace: 'a$&b$1', why: 'test' }];
  assert.equal(P.applyPatches('XYZ_TARGET', 'f.js', patches).source, 'a$&b$1');
});

test('vendor main.js: every patch matches exactly once', { skip: !haveVendor && 'work/asar not extracted' }, () => {
  const src = fs.readFileSync(vendorMain, 'utf8');
  const r = P.applyPatches(src, 'dist/main/main.js');
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.applied, P.PATCHES.filter((p) => p.file === 'dist/main/main.js').map((p) => p.id));
  assert.ok(!r.source.includes('throw Error("Unsupported platform for Outlook integration")'));
});

test('vendor main.js: patched source still compiles', { skip: !haveVendor && 'work/asar not extracted' }, () => {
  const src = P.applyPatches(fs.readFileSync(vendorMain, 'utf8'), 'dist/main/main.js').source;
  // Compile only (CommonJS wrapper); nothing is executed.
  assert.doesNotThrow(() => new vm.Script(`(function (exports, require, module, __filename, __dirname) {${src}\n})`));
});

test('installCompileHook patches only the target file and uninstalls cleanly', () => {
  const seen = [];
  class FakeModule {}
  FakeModule.prototype._compile = function (content, filename) {
    seen.push([filename, content]);
    return 'compiled';
  };
  const original = FakeModule.prototype._compile;
  const appRoot = path.join(path.sep, 'opt', 'avaya-cloud', 'resources', 'app.asar');
  const patches = [{ id: 'p', file: 'dist/main/main.js', find: 'BAD_CALL();', replace: 'GOOD_CALL();', why: 'test' }];
  const logs = [];
  const uninstall = P.installCompileHook(FakeModule, appRoot, patches, (lvl, msg) => logs.push(`${lvl}:${msg}`));
  const m = new FakeModule();
  assert.equal(m._compile('x;BAD_CALL();', path.join(appRoot, 'dist', 'main', 'main.js')), 'compiled');
  m._compile('BAD_CALL();', path.join(appRoot, 'dist', 'renderer', 'preload.js'));
  assert.equal(seen[0][1], 'x;GOOD_CALL();');
  assert.equal(seen[1][1], 'BAD_CALL();', 'non-target file untouched');
  assert.ok(logs.some((l) => l.startsWith('info:applied p')));
  // Installing twice is a no-op.
  P.installCompileHook(FakeModule, appRoot, patches);
  m._compile('BAD_CALL();', path.join(appRoot, 'dist', 'main', 'main.js'));
  assert.equal(seen[2][1], 'GOOD_CALL();', 'applied once, not twice');
  uninstall();
  assert.equal(FakeModule.prototype._compile, original);
});

test('installCompileHook logs an error and leaves source unchanged when a patch does not match', () => {
  class FakeModule {}
  let got;
  FakeModule.prototype._compile = function (content) {
    got = content;
  };
  const appRoot = '/app';
  const logs = [];
  const uninstall = P.installCompileHook(
    FakeModule,
    appRoot,
    [{ id: 'gone', file: 'dist/main/main.js', find: 'NOT_PRESENT_ANYMORE', replace: 'x', why: 't' }],
    (lvl, msg) => logs.push(`${lvl}:${msg}`),
  );
  new FakeModule()._compile('vendor v2 code', path.join(appRoot, 'dist', 'main', 'main.js'));
  assert.equal(got, 'vendor v2 code');
  assert.ok(logs.some((l) => l.startsWith('error:NOT applied gone') && l.includes('found 0')));
  uninstall();
});
