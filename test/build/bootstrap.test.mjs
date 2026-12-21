// node --test test/build/bootstrap.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const boot = require(path.join(repo, 'linux', 'bootstrap.js'));
const mainJsPath = path.join(repo, 'work', 'asar', 'dist', 'main', 'main.js');
const haveMainJs = fs.existsSync(mainJsPath);
const mainJs = haveMainJs ? fs.readFileSync(mainJsPath, 'utf8') : '';

// Every temp dir this file creates, removed when the tests finish.
const tmpDirs = [];
function tmpDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

// Mock of Electron's app.commandLine with Chromium semantics: a repeated
// switch keeps only the last value.
function makeCommandLine(initial = {}) {
  const switches = new Map(Object.entries(initial));
  const cl = {
    switches,
    hasSwitch: (n) => switches.has(n),
    getSwitchValue: (n) => (switches.has(n) ? switches.get(n) : ''),
    appendSwitch(n, v) {
      switches.set(n, v === undefined ? '' : String(v));
    },
    appendArgument() {},
    removeSwitch: (n) => switches.delete(n),
  };
  return cl;
}

function makeApp(opts = {}) {
  const app = new EventEmitter();
  app.commandLine = makeCommandLine(opts.switches);
  app.isPackaged = opts.isPackaged ?? true;
  app.desktopName = null;
  app.setDesktopName = (n) => {
    app.desktopName = n;
  };
  app.defaults = new Set(opts.defaults || []);
  app.isDefaultProtocolClient = (s) => app.defaults.has(s);
  app.setAsDefaultProtocolClient = (s) => {
    app.defaults.add(s);
    return true;
  };
  app.lock = opts.lock ?? true;
  app.hasSingleInstanceLock = () => app.lock;
  return app;
}

function makeAppRoot(pkg) {
  const dir = tmpDir('avaya-boot-');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  return dir;
}

// Stand-in for Node's Module so run() never hooks the real loader in tests.
function makeModuleImpl() {
  class FakeModule {}
  FakeModule.prototype._compile = function (content) {
    return content;
  };
  return FakeModule;
}

function runWith({ platform = 'linux', argv = ['/opt/avaya-cloud/avaya-cloud'], env = {}, app = makeApp(), pkg, resourcesPath, fsImpl, moduleImpl = makeModuleImpl() } = {}) {
  const appRoot = makeAppRoot(pkg || { name: 'AvayaCloud', main: 'linux/bootstrap.js', avayaOriginalMain: './dist/main/main.js' });
  const required = [];
  const proc = { platform, argv, env: { ...env }, resourcesPath };
  const requireFn = (id) => {
    if (id === 'electron') return { app };
    required.push(id);
    return {};
  };
  const summary = boot.run({ proc, appRoot, requireFn, electron: { app }, fsImpl, moduleImpl });
  return { summary, app, proc, required, appRoot, moduleImpl };
}

test('run on Linux installs the in-memory vendor patch hook before loading main.js', () => {
  const { summary, moduleImpl, appRoot } = runWith();
  assert.ok(summary.steps.includes('patches'), `steps: ${summary.steps}`);
  assert.ok(moduleImpl.prototype._compile.__linuxshimPatches, 'hook installed on the injected Module');
  const target = path.join(appRoot, 'dist', 'main', 'main.js');
  const out = new moduleImpl()._compile(
    'x;if(!e)throw Error("Unsupported platform for Outlook integration");return new OutlookControllerInfo(e)',
    target,
  );
  assert.ok(!out.includes('throw Error("Unsupported platform for Outlook integration")'), 'Outlook throw patched out');
  assert.ok(summary.patchLog.some((l) => l.startsWith('info: applied outlook-inert-config-on-linux')));
});

test('run off Linux does not install the patch hook', () => {
  const { summary, moduleImpl } = runWith({ platform: 'win32' });
  assert.ok(!summary.steps.includes('patches'));
  assert.equal(moduleImpl.prototype._compile.__linuxshimPatches, undefined);
});

test('exports the helpers the build and tests rely on', () => {
  for (const k of ['CONFIG', 'splitList', 'mergeList', 'installSwitchMerger', 'extractDeepLinks', 'loadEnableFeatures', 'claimedSchemes', 'registerProtocolClients', 'run']) {
    assert.ok(k in boot, k);
  }
  assert.equal(boot.CONFIG.desktopName, 'avaya-cloud.desktop');
  assert.equal(boot.CONFIG.wmClass, 'AvayaCloud');
});

test('requiring bootstrap under plain Node does not run it', () => {
  // If run() had executed it would have thrown (no electron) or required main.js.
  assert.equal(typeof boot.run, 'function');
});

test('mergeList keeps order and removes duplicates', () => {
  assert.deepEqual(boot.mergeList('A,B', 'B,C', ['C', 'D']), ['A', 'B', 'C', 'D']);
  assert.deepEqual(boot.mergeList('', ' A , ,B '), ['A', 'B']);
});

test('switch merger: a later main.js enable-features does not drop ours', () => {
  const cl = makeCommandLine({ 'enable-features': 'FromCmdLine' });
  assert.equal(boot.installSwitchMerger(cl), true);
  cl.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
  // what main.js does on Linux (_getEnableFeatures)
  cl.appendSwitch('enable-features', 'DocumentPolicyIncludeJSCallStacksInCrashReports');
  assert.deepEqual(cl.getSwitchValue('enable-features').split(','), ['FromCmdLine', 'WebRTCPipeWireCapturer', 'DocumentPolicyIncludeJSCallStacksInCrashReports']);
  // non-list switches keep Chromium semantics
  cl.appendSwitch('log-level', '2');
  cl.appendSwitch('log-level', '3');
  assert.equal(cl.getSwitchValue('log-level'), '3');
  // installing twice is a no-op
  assert.equal(boot.installSwitchMerger(cl), true);
});

test('switch merger reports failure on a frozen commandLine', () => {
  const cl = Object.freeze(makeCommandLine());
  assert.equal(boot.installSwitchMerger(cl), false);
  assert.equal(boot.installSwitchMerger(null), false);
});

test('extractDeepLinks finds brand schemes only, skips argv[0] and switches', () => {
  const schemes = [...boot.CONFIG.defaultSchemes, ...boot.CONFIG.candidateSchemes];
  const argv = ['/opt/avaya-cloud/avaya-cloud', '--no-sandbox', 'rcapp://open?x=1', 'TEL:+15551234', 'https://example.com', 'callto:alice', '/home/u/file.pdf', 'fax:+1'];
  assert.deepEqual(boot.extractDeepLinks(argv, schemes), ['rcapp://open?x=1', 'TEL:+15551234', 'callto:alice', 'fax:+1']);
  assert.deepEqual(boot.extractDeepLinks(undefined, schemes), []);
});

test('loadEnableFeatures: flags.json wins, invalid names dropped, defaults otherwise', () => {
  const dir = tmpDir('avaya-flags-');
  assert.deepEqual(boot.loadEnableFeatures(dir), [...boot.CONFIG.enableFeatures]);
  fs.writeFileSync(path.join(dir, 'flags.json'), JSON.stringify({ enableFeatures: ['WebRTCPipeWireCapturer', 'bad name', 42] }));
  assert.deepEqual(boot.loadEnableFeatures(dir), ['WebRTCPipeWireCapturer']);
  fs.writeFileSync(path.join(dir, 'flags.json'), '{not json');
  assert.deepEqual(boot.loadEnableFeatures(dir), [...boot.CONFIG.enableFeatures]);
});

test('run on Linux: updater off, switches, desktop name, then original main', () => {
  const { summary, app, proc, required, appRoot } = runWith({ env: { APPIMAGE: '/home/u/Avaya.AppImage' } });
  assert.equal(proc.env._NO_UPDATE_, 'true');
  assert.equal(proc.env.APPIMAGE, undefined, 'APPIMAGE hidden from electron-updater');
  assert.equal(proc.env.AVAYA_APPIMAGE, '/home/u/Avaya.AppImage');
  assert.equal(app.commandLine.getSwitchValue('ozone-platform-hint'), 'auto');
  assert.ok(summary.mergerInstalled);
  const feats = app.commandLine.getSwitchValue('enable-features').split(',');
  for (const f of summary.enableFeatures) assert.ok(feats.includes(f), f);
  // main.js later appends its own feature; ours must survive
  app.commandLine.appendSwitch('enable-features', 'DocumentPolicyIncludeJSCallStacksInCrashReports');
  const after = app.commandLine.getSwitchValue('enable-features').split(',');
  for (const f of summary.enableFeatures) assert.ok(after.includes(f), `${f} survives`);
  assert.equal(app.desktopName, 'avaya-cloud.desktop');
  assert.deepEqual(required, [path.join(appRoot, './dist/main/main.js')]);
  assert.equal(summary.claimed, undefined, 'no scheme claimed without opt-in');
});

test('run keeps APPIMAGE when AVAYA_ALLOW_APPIMAGE_UPDATE=1', () => {
  const { proc } = runWith({ env: { APPIMAGE: '/x.AppImage', AVAYA_ALLOW_APPIMAGE_UPDATE: '1' } });
  assert.equal(proc.env.APPIMAGE, '/x.AppImage');
});

test('run respects an ozone platform chosen on the command line', () => {
  const app = makeApp({ switches: { 'ozone-platform': 'x11' } });
  runWith({ app });
  assert.equal(app.commandLine.hasSwitch('ozone-platform-hint'), false);
});

test('run forwards a cold-start deep link as open-url after ready', async () => {
  const app = makeApp();
  const got = [];
  app.on('open-url', (e, url) => {
    e.preventDefault();
    got.push(url);
  });
  const { summary } = runWith({ app, argv: ['/opt/avaya-cloud/avaya-cloud', '--no-sandbox', 'rcvdt://meeting/123'] });
  assert.deepEqual(summary.deepLinks, ['rcvdt://meeting/123']);
  assert.deepEqual(got, [], 'nothing before ready');
  app.emit('ready');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, ['rcvdt://meeting/123']);
});

test('run does not forward deep links in a second instance (no lock)', async () => {
  const app = makeApp({ lock: false });
  const got = [];
  app.on('open-url', (_e, url) => got.push(url));
  runWith({ app, argv: ['avaya-cloud', 'tel:+1555'] });
  app.emit('ready');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, []);
});

test('run does not replay the original deep link after a main.js self-relaunch', async () => {
  const app = makeApp();
  const got = [];
  app.on('open-url', (_e, url) => got.push(url));
  // app.relaunch({args}) = process.argv.slice(1) + "--relaunch"
  const { summary } = runWith({ app, argv: ['/opt/avaya-cloud/avaya-cloud', '--no-sandbox', 'tel:+1555', '--relaunch'] });
  assert.deepEqual(summary.deepLinks, []);
  app.emit('ready');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, []);
});

test('AVAYA_CLAIM_SCHEMES claims only known schemes, only when packaged', () => {
  let { app, summary } = runWith({ env: { AVAYA_CLAIM_SCHEMES: 'tel, callto ,https,TEL' } });
  assert.deepEqual(summary.claimed, ['tel', 'callto']);
  assert.ok(app.defaults.has('tel') && app.defaults.has('callto') && !app.defaults.has('https'));
  ({ app, summary } = runWith({ app: makeApp({ isPackaged: false }), env: { AVAYA_CLAIM_SCHEMES: 'tel' } }));
  assert.equal(summary.claimed, undefined);
  assert.equal(app.defaults.has('tel'), false);
});

test('registerProtocolClients survives a throwing Electron call', () => {
  const app = makeApp();
  app.setAsDefaultProtocolClient = () => {
    throw new Error('xdg-settings missing');
  };
  assert.deepEqual(boot.registerProtocolClients(app, ['tel']), []);
});

test('window icon is set on new BrowserWindows when the png exists', () => {
  const res = tmpDir('avaya-res-');
  const icon = path.join(res, boot.CONFIG.windowIcon);
  fs.mkdirSync(path.dirname(icon), { recursive: true });
  fs.writeFileSync(icon, 'png');
  const { app, summary } = runWith({ resourcesPath: res });
  assert.ok(summary.steps.includes('window-icon'));
  let set = null;
  app.emit('browser-window-created', {}, { setIcon: (p) => (set = p) });
  assert.equal(set, icon);
  // missing icon: no listener
  const r2 = runWith({ resourcesPath: path.join(res, 'nope') });
  assert.ok(!r2.summary.steps.includes('window-icon'));
});

test('run on non-Linux only loads the original main', () => {
  const app = makeApp();
  const { summary, proc, required } = runWith({ platform: 'win32', app, argv: ['x', 'tel:1'] });
  assert.equal(summary.linux, false);
  assert.equal(proc.env._NO_UPDATE_, undefined);
  assert.equal(app.commandLine.switches.size, 0);
  assert.equal(required.length, 1);
});

test('run falls back to ./dist/main/main.js without avayaOriginalMain', () => {
  const { required, appRoot } = runWith({ pkg: { name: 'AvayaCloud', main: 'linux/bootstrap.js' } });
  assert.deepEqual(required, [path.join(appRoot, './dist/main/main.js')]);
});

test('errors from the vendor main propagate', () => {
  const appRoot = makeAppRoot({ avayaOriginalMain: './dist/main/main.js' });
  const app = makeApp();
  assert.throws(
    () =>
      boot.run({
        proc: { platform: 'linux', argv: ['x'], env: {} },
        appRoot,
        electron: { app },
        requireFn: () => {
          throw new Error('boom');
        },
      }),
    /boom/,
  );
});

// ---- evidence checks against the vendor bundle (skipped without work/) ----

test('scheme lists match the brand config in main.js (module 28434)', { skip: !haveMainJs && 'work/ not present' }, () => {
  const m = /"protocols":\[\{"name":"ringcentral-deep-linking","schemes":(\[[^\]]*\])/.exec(mainJs);
  assert.ok(m, 'brand protocols found');
  const schemes = JSON.parse(m[1]);
  const defaults = schemes.filter((s) => s.setAsDefault).map((s) => s.scheme);
  const candidates = schemes.filter((s) => !s.setAsDefault).map((s) => s.scheme);
  assert.deepEqual([...defaults].sort(), [...boot.CONFIG.defaultSchemes].sort());
  assert.deepEqual([...candidates].sort(), [...boot.CONFIG.candidateSchemes].sort());
});

test('main.js honors _NO_UPDATE_ and only reads isMSI.json on win32', { skip: !haveMainJs && 'work/ not present' }, () => {
  assert.ok(mainJs.includes('"true"===process.env._NO_UPDATE_'));
  const reads = [...mainJs.matchAll(/isMSI\.json/g)].map((m) => mainJs.slice(m.index - 300, m.index));
  assert.ok(reads.length >= 2);
  for (const ctx of reads) assert.ok(ctx.includes('"win32"===A().platform()'), 'isMSI read is win32-gated');
});

test('main.js electron-updater selects a deb/rpm updater only via resources/package-type', { skip: !haveMainJs && 'work/ not present' }, () => {
  assert.ok(mainJs.includes('c.join(process.resourcesPath,"package-type")'));
  assert.ok(mainJs.includes('isUpdaterActive(){return null!=process.env.APPIMAGE||this.forceDevUpdateConfig'));
});

test('main.js appends enable-features itself (merger needed)', { skip: !haveMainJs && 'work/ not present' }, () => {
  assert.ok(mainJs.includes('e.length>0&&eH.app.commandLine.appendSwitch("enable-features",e.join(","))'));
  assert.ok(mainJs.includes('_getEnableFeatures(){let e=["DocumentPolicyIncludeJSCallStacksInCrashReports"]'));
});

test('main.js reads argv deep links only on win32; open-url handler is generic', { skip: !haveMainJs && 'work/ not present' }, () => {
  assert.ok(mainJs.includes('if("win32"===process.platform){let e=[T.ei,T.io,A.zx]'));
  assert.ok(mainJs.includes('eH.app.on("will-finish-launching",()=>{eH.app.on("open-url"'));
  assert.ok(mainJs.includes('[k]({event:e,url:r}){e.preventDefault(),this.sendURLScheme(r'));
});

test('main.js self-relaunch re-passes argv with --relaunch (bootstrap skips replay)', { skip: !haveMainJs && 'work/ not present' }, () => {
  assert.ok(mainJs.includes('let a=(r?[]:process.argv.slice(1))'));
  assert.ok(mainJs.includes(`a.includes("${boot.RELAUNCH_FLAG}")||a.push("${boot.RELAUNCH_FLAG}")`));
});

test('main.js derives appName from app.name: bootstrap must not rename the app', { skip: !haveMainJs && 'work/ not present' }, () => {
  assert.ok(mainJs.includes('R="browser"===process.type?n(84157).app.name:f.appName'));
  const code = fs
    .readFileSync(path.join(repo, 'linux', 'bootstrap.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.ok(!/\.setName\(/.test(code), 'bootstrap code calls setName');
});

test('main.js asset paths resolve outside the asar (resources/assets)', { skip: !haveMainJs && 'work/ not present' }, () => {
  assert.ok(mainJs.includes('tp.join(process.resourcesPath,"assets/jabra/chrome_web_extension-2.1-release")'));
  assert.ok(mainJs.includes('a().resolve(__dirname,"../../../assets",e)'));
  assert.ok(mainJs.includes('"../../../assets/pdfjs/web/viewer.html"'));
});
