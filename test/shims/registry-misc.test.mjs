// Tests for the registry-misc shim group:
//   @ringcentral/{winreglib,rse-desktop,printer-driver,node-printer,osx-scanner},
//   winreg, bufferutil, @sentry/{node-native,node-native-stacktrace}
// Run: node --test test/shims/registry-misc.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const shimsDir = path.resolve(here, '..', '..', 'shims');
const shimPath = (name) => path.join(shimsDir, ...name.split('/'));

function freshRequire(name) {
  const dir = shimPath(name);
  for (const k of Object.keys(require.cache)) {
    if (k.startsWith(dir + path.sep)) delete require.cache[k];
  }
  return require(dir);
}

// Silence the shims' one-time console.warn lines during the run.
const realWarn = console.warn;
const warnings = [];
before(() => { console.warn = (...a) => { warnings.push(a.join(' ')); }; });
after(() => { console.warn = realWarn; });

const PACKAGES = {
  '@ringcentral/winreglib': '2.0.15',
  '@ringcentral/rse-desktop': '26.4.21',
  '@ringcentral/printer-driver': '0.1.33',
  '@ringcentral/node-printer': '2.0.3',
  '@ringcentral/osx-scanner': '0.1.5',
  winreg: '1.2.4',
  bufferutil: '4.0.9',
  '@sentry/node-native': '10.62.0',
  '@sentry/node-native-stacktrace': '0.5.1',
};

describe('package folders are drop-in packages', () => {
  for (const [name, version] of Object.entries(PACKAGES)) {
    test(`${name} package.json + require`, () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(shimPath(name), 'package.json'), 'utf8'));
      assert.equal(pkg.name, name);
      assert.equal(pkg.version, `${version}-linuxshim`);
      assert.equal(pkg.main, 'index.js');
      assert.doesNotThrow(() => freshRequire(name));
    });
  }
});

describe('@ringcentral/winreglib (fake registry)', () => {
  let tmp;
  let reg;
  const savedXdg = process.env.XDG_CONFIG_HOME;
  const savedFile = process.env.AVAYA_LINUX_REGISTRY_FILE;

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'winreglib-shim-'));
    delete process.env.AVAYA_LINUX_REGISTRY_FILE;
    process.env.XDG_CONFIG_HOME = tmp;
    reg = freshRequire('@ringcentral/winreglib');
  });
  after(() => {
    if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = savedXdg;
    if (savedFile !== undefined) process.env.AVAYA_LINUX_REGISTRY_FILE = savedFile;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('is an EventEmitter with get/set/remove/list/watch', () => {
    assert.equal(typeof reg.on, 'function');
    for (const m of ['get', 'set', 'remove', 'list', 'watch']) assert.equal(typeof reg[m], 'function');
    assert.equal(reg.getStorePath(), path.join(tmp, 'avaya-cloud-linux', 'registry.json'));
  });

  test('get on a missing value: getRegistryValue ?? null and String(x || "") patterns', () => {
    const v = reg.get('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications', 'ToastEnabled');
    assert.equal(v ?? null, null);
    assert.equal(String(reg.get('HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\FileExts\\.eml\\UserChoice', 'ProgId') || '').trim(), '');
  });

  test('argument validation matches the vendor (TypeError, caught by callers)', () => {
    assert.throws(() => reg.get('', 'x'), TypeError);
    assert.throws(() => reg.get('HKCU\\X', ''), TypeError);
    assert.throws(() => reg.set(undefined, 'x', 'y'), TypeError);
    assert.throws(() => reg.remove(42, 'x'), TypeError);
  });

  test('main.js _setAsDefaultProtocolClient sequence returns true and persists', () => {
    const na = 'SOFTWARE\\Classes\\';
    const ni = 'SOFTWARE\\';
    const ns = '\\Capabilities';
    const r = 'Avaya CloudJ';
    for (const i of ['tel', 'callto', 'fax']) {
      let s = true;
      s = reg.set(na + i, '', 'URL:' + i) && s;
      s = reg.set(na + i, 'URL Protocol', '') && s;
      s = reg.set(na + r + '.' + i, '', 'URL:' + i + ' Protocol') && s;
      s = reg.set(na + r + '.' + i + '\\Shell\\Open\\Command', '', '"/opt/avaya-cloud/avaya-cloud" "%1"') && s;
      s = reg.set(ni + r + ns, 'ApplicationDescription', r) && s;
      s = reg.set(ni + r + ns, 'ApplicationName', r) && s;
      s = reg.set(ni + r + '\\Capabilities\\URLAssociations', i, `${r}.${i}`) && s;
      s = reg.set('SOFTWARE\\RegisteredApplications', r, 'Software\\' + r + ns) && s;
      assert.equal(s, true);
    }
    assert.deepEqual(reg.getRegisteredUrlSchemes(), ['callto', 'fax', 'tel']);
    assert.equal(reg.get('HKCU\\SOFTWARE\\Classes\\tel', 'URL Protocol'), '');
    // case-insensitive and HKEY_* / HKCR aliases resolve to the same key
    const cmd = reg.list('HKEY_CURRENT_USER\\software\\classes\\Avaya CloudJ.tel\\shell\\open\\command').values;
    assert.deepEqual(cmd.map(v => [v.name, v.data]), [['', '"/opt/avaya-cloud/avaya-cloud" "%1"']]);
    assert.equal(reg.get('HKCR\\Avaya CloudJ.tel', 'url protocol'), undefined);
    assert.equal(reg.get('HKEY_CLASSES_ROOT\\tel', 'URL Protocol'), '');
    assert.equal(reg.get('HKCU\\SOFTWARE\\Avaya CloudJ\\Capabilities\\URLAssociations', 'TEL'), 'Avaya CloudJ.tel');

    // persisted: a fresh module instance reads the same data from disk
    const file = path.join(tmp, 'avaya-cloud-linux', 'registry.json');
    assert.ok(fs.existsSync(file));
    const again = freshRequire('@ringcentral/winreglib');
    assert.equal(again.get('SOFTWARE\\RegisteredApplications', 'Avaya CloudJ'), 'Software\\Avaya CloudJ\\Capabilities');
    reg = again;
  });

  test('main.js _removeAsDefaultProtocolClient sequence returns true and removes', () => {
    const na = 'SOFTWARE\\Classes\\';
    const ni = 'SOFTWARE\\';
    const ns = '\\Capabilities';
    const r = 'Avaya CloudJ';
    const i = 'tel';
    let s = true;
    s = reg.remove(na + r + '.' + i, '') && s;
    s = reg.remove(na + r + '.' + i + '\\Shell\\Open\\Command', '') && s;
    s = reg.remove(ni + r + '\\Capabilities\\URLAssociations', i) && s;
    s = reg.remove(ni + r + ns, 'ApplicationDescription') && s;
    s = reg.remove(ni + r + ns, 'ApplicationName') && s;
    s = reg.remove('SOFTWARE\\RegisteredApplications', r) && s;
    assert.equal(s, true);
    assert.equal(reg.get(ni + r + '\\Capabilities\\URLAssociations', 'tel'), undefined);
    assert.equal(reg.get(ni + r + '\\Capabilities\\URLAssociations', 'fax'), 'Avaya CloudJ.fax');
    assert.equal(reg.list(na + r + '.' + i).values.length, 0);
    // removing something absent still succeeds
    assert.equal(reg.remove('HKCU\\Nope\\Nothing', 'x'), true);
  });

  test('list and watch', () => {
    const l = reg.list('HKCU\\SOFTWARE\\Classes');
    assert.equal(l.root, 'HKCU');
    assert.equal(l.path, 'SOFTWARE\\Classes');
    assert.ok(l.subkeys.includes('fax'));
    const w = reg.watch('HKCU\\SOFTWARE');
    assert.equal(typeof w.on, 'function');
    assert.equal(typeof w.stop, 'function');
    w.stop();
  });

  test('unwritable store degrades to memory-only and still returns true', () => {
    const blocker = path.join(tmp, 'blocker');
    fs.writeFileSync(blocker, 'x');
    process.env.AVAYA_LINUX_REGISTRY_FILE = path.join(blocker, 'sub', 'registry.json');
    try {
      assert.equal(reg.set('HKCU\\Mem', 'a', 1), true);
      assert.equal(reg.get('HKCU\\Mem', 'a'), 1);
      assert.ok(warnings.some(w => w.includes('[linuxshim:@ringcentral/winreglib]')));
    } finally {
      delete process.env.AVAYA_LINUX_REGISTRY_FILE;
    }
  });
});

describe('winreg', () => {
  const Registry = freshRequire('winreg');

  test('constants', () => {
    assert.equal(Registry.HKCU, 'HKCU');
    assert.equal(Registry.HKLM, 'HKLM');
    assert.equal(Registry.HKCR, 'HKCR');
    assert.deepEqual(Registry.HIVES, ['HKLM', 'HKCU', 'HKCR', 'HKU', 'HKCC']);
    assert.equal(Registry.REG_SZ, 'REG_SZ');
    assert.equal(Registry.DEFAULT_VALUE, '');
  });

  test('callable without new (preload Jabra lookup) and values() -> []', async () => {
    const r = Registry({ hive: Registry.HKCU, key: '\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.jabra.nm' });
    assert.ok(r instanceof Registry);
    assert.equal(r.path, 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.jabra.nm');
    assert.equal(r.parent.key, '\\Software\\Google\\Chrome\\NativeMessagingHosts');
    const value = await new Promise((res, rej) => r.values((e, t) => (e ? rej(e) : res(t.length ? t[0].value : ''))));
    assert.equal(value, '');
  });

  test('main.js _removeRegisterKey: keyExists -> false, destroy not reached', async () => {
    const r = new Registry({ hive: Registry.HKCU, key: '\\Software\\Classes\\rcapp' });
    let sync = true;
    const exists = await new Promise((res, rej) => { r.keyExists((e, i) => (e ? rej(e) : res(i))); sync = false; });
    assert.equal(sync, false, 'callback must be async');
    assert.equal(exists, false);
  });

  test('preload isSchemeBoundOnWin: promisify(keyExists).call(reg)', async () => {
    const r = new Registry({ hive: Registry.HKCR, key: '\\Avaya.rcmobile' });
    assert.equal(await promisify(r.keyExists).call(r), false);
    assert.equal(await promisify(r.valueExists).call(r, 'x'), false);
  });

  test('keys() -> [], reads/writes of values call back with an error', async () => {
    const r = new Registry({ hive: Registry.HKCU, key: '\\Software\\X' });
    assert.deepEqual(await promisify(r.keys).call(r), []);
    await assert.rejects(promisify(r.get).call(r, 'v'));
    await assert.rejects(promisify(r.set).call(r, 'v', Registry.REG_SZ, 'd'));
    await assert.rejects(promisify(r.remove).call(r, 'v'));
    await assert.rejects(promisify(r.clear).call(r));
    await assert.rejects(promisify(r.erase).call(r));
    await assert.rejects(promisify(r.destroy).call(r));
    await assert.rejects(promisify(r.create).call(r));
    assert.equal(r.keys(), r, 'methods return this');
  });
});

describe('@ringcentral/rse-desktop', () => {
  const rse = freshRequire('@ringcentral/rse-desktop');

  test('RSEService getter: new RSESDK + initSDK + sdk methods', () => {
    const sdk = new rse.RSESDK();
    assert.doesNotThrow(() => sdk.initSDK());
    assert.doesNotThrow(() => sdk.setUserInfo({ accountId: '1', extensionId: '2', userName: 'u' }));
    assert.doesNotThrow(() => sdk.clearUserInfo());
    assert.doesNotThrow(() => sdk.enableSensitiveLogging(true));
    assert.doesNotThrow(() => sdk.unInitSDK());
  });

  test('RoomsConnection surface', async () => {
    const calls = [];
    const rc = new rse.RoomsConnection({ onUpdateState: () => {}, onRoomsListUpdate: () => {}, onConnectionStateChange: () => {} });
    assert.equal(rc.findRooms(8, 0), false);
    rc.stopFindRooms();
    rc.setAdvertisingInfoProvider(() => ({}), () => true);
    rc.clearAdvertisingInfoProvider();
    rc.disconnectRoom();
    assert.equal(rc.apiVersionCompareJupiter('id'), rse.settings.EServerApiVersion.FAIL);
    assert.equal(rc.getProximityStatus(), rse.settings.ProximityStatus.UNSUPPORTED);
    assert.equal(typeof rc.getAuthorization(), 'number');
    await new Promise(res => rc.connectRoom('room', (ok) => { calls.push(ok); res(); }));
    assert.deepEqual(calls, [false]);
  });

  test('pairingCode / proximityShare / controlRoom / LogFile', async () => {
    const pc = new rse.pairingCode({ onQueryPairCodeSetting: () => {} });
    assert.equal(pc.validPairCode('1234'), false);
    assert.equal(await new Promise(res => pc.queryPairCodeSetting(res)), false);

    const ps = new rse.proximityShare({ onRequestJoinSharing() {}, onMeetingError() {}, onHostStatusUpdate() {} });
    ps.startSharing(() => assert.fail('sharing never starts on Linux'));
    ps.stopSharing();

    const cr = new rse.controlRoom({ onUpcomingEventChange() {}, onHostStatusChange() {}, onError() {}, onJoinAttendeeResult() {} });
    cr.joinMeetingWithOptions({ meetingId: 'm' }, () => {});
    cr.queryMeetingStatus(() => {});
    cr.queryUpcomingEvent(() => {});
    cr.destroy();

    const lf = new rse.LogFile();
    assert.equal(await new Promise(res => lf.writeFlush(res)), false);
    await new Promise(res => setImmediate(res));
  });
});

describe('@ringcentral/printer-driver', () => {
  const { PrinterDriverInstaller } = freshRequire('@ringcentral/printer-driver');

  test('hasInstalled -> false, install/uninstall reject (caught -> FAILED)', async () => {
    assert.ok(PrinterDriverInstaller);
    assert.equal(await PrinterDriverInstaller.hasInstalled('rc'), false);
    await assert.rejects(PrinterDriverInstaller.install('rc', '/opt/x', '/tmp/logs'));
    await assert.rejects(PrinterDriverInstaller.uninstall('rc', '/tmp/logs'));
  });
});

describe('@ringcentral/node-printer', () => {
  const np = freshRequire('@ringcentral/node-printer');

  test('printDirect reports through the error callback (PrintersServiceMac pattern)', async () => {
    const p = new Promise((resolve, reject) => {
      np.printDirect({ data: Buffer.from('x'), type: 'AUTO', printer: 'P', success: resolve, error: (e) => reject(`[PRINT_ERROR] ${e && e.toString()}`) });
    });
    await assert.rejects(p, /\[PRINT_ERROR\]/);
    assert.doesNotThrow(() => np.printDirect({}));
  });

  test('read helpers are empty', () => {
    assert.deepEqual(np.getPrinters(), []);
    assert.equal(np.getPrinter('x'), null);
    assert.equal(np.getDefaultPrinterName(), undefined);
    assert.deepEqual(np.getSupportedPrintFormats(), []);
    assert.deepEqual(np.getSupportedJobCommands(), []);
    assert.equal(np.getJob('p', 1), null);
    assert.equal(np.setJob('p', 1, 'CANCEL'), false);
  });
});

describe('@ringcentral/osx-scanner', () => {
  const sc = freshRequire('@ringcentral/osx-scanner');
  test('inert scanner surface', async () => {
    assert.equal(sc.isSupported, false);
    assert.deepEqual(await sc.getList(), []);
    assert.deepEqual(await sc.getScannersList(), []);
    assert.deepEqual(await sc.getSupportedSources('id'), {});
    await assert.rejects(sc.getSourceOptions('id', 'flatbed'));
    await assert.rejects(sc.scan('id', {}));
    assert.equal(await sc.cancel(), false);
  });
});

describe('@sentry/node-native', () => {
  const nn = freshRequire('@sentry/node-native');

  test('main.js eventLoopBlockIntegration wrapper pattern', () => {
    const r = nn.eventLoopBlockIntegration({ threshold: 5000, staticTags: { 'event.process': 'browser' }, appRootPath: '/opt/app' });
    assert.equal(r.name, 'ThreadBlocked');
    assert.notEqual(r.name, 'PreloadInjection');
    // powerMonitor suspend/resume handlers
    r.stop();
    r.start();
    for (const hook of ['setupOnce', 'setup', 'afterAllSetup']) assert.equal(typeof r[hook], 'function');
  });

  test('pause/restart/disableBlockDetectionForCallback', () => {
    assert.doesNotThrow(() => nn.pauseEventLoopBlockDetection());
    assert.doesNotThrow(() => nn.restartEventLoopBlockDetection());
    assert.equal(nn.disableBlockDetectionForCallback(() => 7), 7);
  });
});

describe('@sentry/node-native-stacktrace', () => {
  const st = freshRequire('@sentry/node-native-stacktrace');
  test('inert thread tracking', () => {
    assert.doesNotThrow(() => st.registerThread());
    assert.doesNotThrow(() => st.registerThread({ stateLookup: ['_currentContext'] }));
    assert.doesNotThrow(() => st.threadPoll(true, {}));
    assert.deepEqual(st.captureStackTrace(), {});
    assert.deepEqual(Object.entries(st.getThreadsLastSeen()), []);
  });
});

describe('bufferutil', () => {
  const bu = freshRequire('bufferutil');

  test('mask writes source ^ mask into output at offset', () => {
    const src = Buffer.from([0x00, 0xff, 0x0f, 0xf0, 0xaa, 0x55]);
    const m = Buffer.from([0x12, 0x34, 0x56, 0x78]);
    const out = Buffer.alloc(8, 0xee);
    bu.mask(src, m, out, 2, src.length);
    assert.deepEqual([...out], [0xee, 0xee, 0x12, 0xcb, 0x59, 0x88, 0xb8, 0x61]);
  });

  test('unmask is the inverse of mask (in place)', () => {
    const payload = Buffer.from('Hello, WebSocket frame with a length not divisible by four!');
    const m = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    const masked = Buffer.alloc(payload.length);
    bu.mask(payload, m, masked, 0, payload.length);
    assert.notDeepEqual(masked, payload);
    bu.unmask(masked, m);
    assert.deepEqual(masked, payload);
  });

  test('zero-length is a no-op', () => {
    const b = Buffer.alloc(0);
    bu.unmask(b, Buffer.from([1, 2, 3, 4]));
    bu.mask(b, Buffer.from([1, 2, 3, 4]), Buffer.alloc(0), 0, 0);
    assert.equal(b.length, 0);
  });
});
