// Tests for the calls-meetings shim group.
// Run: node --test test/shims/calls-meetings.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const SHIMS = path.resolve(here, '..', '..', 'shims', '@ringcentral');
const load = (name) => require(path.join(SHIMS, name));

const tick = () => new Promise((r) => setImmediate(r));

function makeLogger() {
  const lines = [];
  const l = {};
  for (const lvl of ['log', 'info', 'warn', 'error', 'debug']) l[lvl] = (...a) => lines.push([lvl, ...a]);
  l.tags = () => l;
  l.lines = lines;
  return l;
}

// Silence the one-time [linuxshim:*] warnings but record them.
const warnings = [];
const origWarn = console.warn;
console.warn = (...a) => warnings.push(a.join(' '));
process.on('exit', () => { console.warn = origWarn; });

const PACKAGES = {
  'native-sip-client': { name: '@ringcentral/native-sip-client', version: '2.0.11-linuxshim' },
  'voip-media-client': { name: '@ringcentral/voip-media-client', version: '26.4.2001-linuxshim' },
  voip_custom_apm_module: { name: '@ringcentral/voip_custom_apm_module', version: '0.0.0-linuxshim' },
  'rcvnc-jupiter-connector': { name: '@ringcentral/rcvnc-jupiter-connector', version: '0.30.3-linuxshim' },
  'aura-plugin': { name: '@ringcentral/aura-plugin', version: '1.2.19-linuxshim' },
  'native-winrt-client': { name: '@ringcentral/native-winrt-client', version: '0.0.2-linuxshim' },
  'native-twain-client': { name: '@ringcentral/native-twain-client', version: '0.1.0-linuxshim' },
};

test('package.json of every shim is a valid drop-in and require() does not throw', () => {
  for (const [dir, want] of Object.entries(PACKAGES)) {
    const pkg = JSON.parse(fs.readFileSync(path.join(SHIMS, dir, 'package.json'), 'utf8'));
    assert.equal(pkg.name, want.name, dir);
    assert.equal(pkg.version, want.version, dir);
    assert.equal(pkg.main, 'index.js', dir);
    assert.doesNotThrow(() => load(dir), dir);
  }
});

// ---------------------------------------------------------------- native-sip-client
test('native-sip-client: top-level destructure and constants', () => {
  const { factory, SIP_CLIENT_EVENT_TYPE, SIP_CLIENT_MESSAGE_TYPE, publicApi } = load('native-sip-client');
  assert.equal(typeof factory, 'function');
  assert.equal(SIP_CLIENT_EVENT_TYPE, 'sipClientMessage');
  // Real wire values for known codes (main.js throws Error(SIP_CLIENT_MESSAGE_TYPE.SPE003)).
  for (let i = 0; i <= 7; i++) assert.equal(SIP_CLIENT_MESSAGE_TYPE[`SPE00${i}`], `SPE-00${i}`);
  // Any other key returns its own name, never undefined.
  assert.equal(SIP_CLIENT_MESSAGE_TYPE.SOMETHING_NEW, 'SOMETHING_NEW');
  assert.equal(typeof publicApi.mute, 'function');
  return publicApi.mute();
});

test('native-sip-client: client surface and missing-executable failure', async () => {
  const { factory, SIP_CLIENT_EVENT_TYPE } = load('native-sip-client');
  const logger = makeLogger();
  const c = factory({ moduleRootPath: '/x', pathToLogsFolder: '/tmp/logs', appLogger: logger });
  for (const m of ['start', 'stop', 'pause', 'resume', 'kill', 'mute', 'status', 'pid', 'name', 'on']) {
    assert.equal(typeof c[m], 'function', m);
  }
  assert.equal(c.status(), 'not started');
  assert.equal(c.pid(), '');
  assert.equal(c.name(), 'RcAppSipMedia');
  const events = [];
  c.on(SIP_CLIENT_EVENT_TYPE, (e) => events.push(e));
  await c.start(); // resolves, like the vendor when spawn fails
  assert.equal(c.status(), 'not started');
  await tick();
  assert.equal(events.length, 1);
  assert.deepEqual(
    { type: events[0].type, message: events[0].message, level: events[0].level },
    { type: 'SPE-003', message: 'Cannot start process', level: 'error' },
  );
  await c.stop();
  await c.pause();
  await c.resume();
  await c.mute();
  c.kill();
  await tick();
  assert.equal(events.length, 2, 'resume() is one more start attempt, no restart loop');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(events.length, 2, 'no self-restart');
});

test('native-sip-client: replay of main.js SipClientManager.startSipClient', async () => {
  const { factory: om, SIP_CLIENT_EVENT_TYPE: o_, SIP_CLIENT_MESSAGE_TYPE: og } = load('native-sip-client');
  const sent = [];
  const sendMsg = (body) => sent.push(body); // ipcInvoke({event:"sip-client.message", body})
  let client = null;
  async function startSipClient() {
    try {
      if (!client) { client = om({ moduleRootPath: '/x', pathToLogsFolder: '/l', appLogger: makeLogger() }); client.on(o_, sendMsg); }
      await client.start();
      if (client.status() === 'not started') throw Error(og.SPE003);
    } catch (e) { sendMsg(e); throw e; }
  }
  // IPC handler wrapper: {payload:{body, error: e.message}}
  let reply;
  try { reply = { body: await startSipClient() }; } catch (e) { reply = { error: e.message }; }
  await tick();
  assert.deepEqual(reply, { error: 'SPE-003' });
  assert.equal(sent.length, 2);
  assert.ok(sent[0] instanceof Error && sent[0].message === 'SPE-003');
  assert.equal(sent[1].type, 'SPE-003');
  assert.equal(sent[1].message, 'Cannot start process');
});

// ---------------------------------------------------------------- aura-plugin
test('aura-plugin: factory surface and FAILED_TO_START path (replay of AuraPluginManager)', async () => {
  const { factory, AURA_PLUGIN_STATUS } = load('aura-plugin');
  const p = factory({ moduleRootPath: '/x', appLogger: makeLogger(), startOptions: { a: 1 } });
  for (const m of ['start', 'stop', 'pause', 'resume', 'kill', 'status', 'pid', 'name', 'auraPort', 'onStatusChange', 'offStatusChange', 'unavailableReason']) {
    assert.equal(typeof p[m], 'function', m);
  }
  assert.equal(p.status(), AURA_PLUGIN_STATUS.IDLE);
  assert.equal(p.name(), 'AuraPlugin');
  assert.equal(p.pid(), '');
  const changes = [];
  p.onStatusChange((n, o, payload) => changes.push([n, o, payload]));
  await assert.rejects(p.start(), /start failed, reason: FAILED_TO_START/);
  assert.deepEqual(changes, [
    ['STARTING', 'IDLE', undefined],
    ['IDLE', 'STARTING', { unavailableReason: 'FAILED_TO_START' }],
  ]);
  assert.equal(p.auraPort(), undefined);
  assert.equal(p.unavailableReason(), 'FAILED_TO_START');
  assert.equal(p.status(), 'IDLE');
  await p.stop();
  assert.equal(p.status(), 'IDLE');
  await p.pause();
  await p.resume(); // must not leak an unhandled rejection
  p.kill();
  await tick();
  const throwing = () => { throw new Error('listener bug'); };
  p.onStatusChange(throwing);
  await assert.rejects(p.start(), /FAILED_TO_START/);
  p.offStatusChange(throwing);
});

// ---------------------------------------------------------------- rcvnc-jupiter-connector
test('rcvnc-jupiter-connector: exports and EventTypes keys read by main.js', () => {
  const m = load('rcvnc-jupiter-connector');
  for (const k of ['EventTypes', 'JupiterConnectorFactory', 'setLogger', 'setSensitive']) assert.ok(m[k], k);
  assert.equal(m.EventTypes.MESSAGE, 'message');
  assert.equal(m.EventTypes.ERROR, 'error');
  assert.equal(m.EventTypes.MESSAGE_TO_JDT, 'messageToJDT');
  assert.equal(typeof m.JupiterConnectorFactory.createConnector, 'function');
});

test('rcvnc-jupiter-connector: replay of RCVNCManager calls', async () => {
  const { EventTypes, JupiterConnectorFactory, setLogger, setSensitive, getLogger } = load('rcvnc-jupiter-connector');
  const logger = makeLogger();
  setLogger(logger);
  assert.equal(getLogger(), logger);
  const connector = JupiterConnectorFactory.createConnector();
  setSensitive((s) => s, (s) => s);
  assert.equal(JupiterConnectorFactory.createConnector(), connector, 'singleton');

  const toRenderer = [];
  const onMsg = (e) => toRenderer.push(['rcvnc:connector-message', e]);
  const onErr = (e) => toRenderer.push(['rcvnc:connector-error', e]);
  const onJdt = (e) => toRenderer.push(['jdt', e]);
  // renewEventListeners()
  connector.off(EventTypes.MESSAGE, onMsg); connector.on(EventTypes.MESSAGE, onMsg);
  connector.off(EventTypes.MESSAGE_TO_JDT, onJdt); connector.on(EventTypes.MESSAGE_TO_JDT, onJdt);
  connector.off(EventTypes.ERROR, onErr); connector.on(EventTypes.ERROR, onErr);

  connector.init({ moduleRootPath: '/x', pathToLogsFolder: '/l', jdtInstallerType: undefined }, {});
  await tick();
  assert.equal(toRenderer.length, 1);
  assert.equal(toRenderer[0][0], 'rcvnc:connector-message');
  const msg = JSON.parse(toRenderer[0][1]);
  assert.equal(msg.eventName, 'initConnector');
  assert.equal(msg.payload.initState, 'FAILED');
  assert.equal(msg.payload.initResult, 'LaunchHostFailed');

  // sendIpc2Connector: await send() in try/catch -> "error"
  let res;
  try { await connector.send('{"type":"x"}'); res = 'success'; } catch { res = 'error'; }
  assert.equal(res, 'error');

  assert.doesNotThrow(() => connector.updateNCInfo({ a: 1 }));
  assert.doesNotThrow(() => connector.update({ b: 2 }));
  assert.doesNotThrow(() => connector.executeUpdateAction({ actionName: 'executeUpdateOnInit' }));
  assert.equal(connector.hasFocusedWindow([]), false);
  assert.doesNotThrow(() => connector.updateUDSClientList([]));
  await connector.release({ force: true, source: 'appExit' });
  connector.off(EventTypes.MESSAGE, onMsg);
  connector.off(EventTypes.ERROR, onErr);
  await tick();
  assert.equal(toRenderer.length, 1, 'no further events');
});

// ---------------------------------------------------------------- voip-media-client
test('voip-media-client: module shape matches webpack default-export use', () => {
  const lK = load('voip-media-client');
  // webpack n.n(): module.__esModule ? module.default : module
  const lZ = () => (lK && lK.__esModule ? lK.default : lK);
  assert.equal(lZ(), lK);
  assert.equal(lK.VOIP_MEDIA_CLIENT_EVENT.PROCESS_STATUS_CHANGED, 'process-status-changed');
  for (const m of ['init', 'on', 'off', 'start', 'stop', 'dispose', 'getLogFolder', 'extractDeepvqeModel', 'getSecretKey']) {
    assert.equal(typeof lZ()[m], 'function', m);
  }
  assert.equal(typeof lK.createVoipMediaClientManager, 'function');
  assert.ok(lK.createVoipMediaClientManager() instanceof lK.VoipMediaClientManager);
});

test('voip-media-client: replay of VoipNCManager INIT/START/STOP/DISPOSE', async () => {
  const lK = load('voip-media-client');
  const mgr = lK.createVoipMediaClientManager(); // fresh instance, same class as the default
  await assert.rejects(mgr.start(), /not initialized/);
  assert.throws(() => mgr.getLogFolder(), /not initialized/);
  const logger = makeLogger();
  mgr.init({ pathToDataFolder: '/data', pathToUserDataFolder: '/ud', pathToPackageFolder: '/pkg', sentryEnv: 'production', logger });
  assert.equal(mgr.getLogFolder(), path.join('/data', 'RCVoIPMediaClient', 'log'));
  const statuses = [];
  const fwd = (e) => statuses.push(e);
  mgr.off(lK.VOIP_MEDIA_CLIENT_EVENT.PROCESS_STATUS_CHANGED, fwd);
  mgr.on(lK.VOIP_MEDIA_CLIENT_EVENT.PROCESS_STATUS_CHANGED, fwd);
  await assert.rejects(mgr.start(), (e) => e.code === 'ENOENT');
  assert.deepEqual(statuses, [{ status: 'error', payload: { message: 'VoIP Media Client process error', name: 'Error', code: 'ENOENT' } }]);
  assert.throws(() => mgr.getSecretKey(), /not running/);
  assert.equal(mgr.extractDeepvqeModel('/ud'), undefined);
  assert.deepEqual(await mgr.stop(), { success: true });
  mgr.off(lK.VOIP_MEDIA_CLIENT_EVENT.PROCESS_STATUS_CHANGED, fwd);
  assert.deepEqual(await mgr.dispose(), { success: true });
  assert.throws(() => mgr.getLogFolder(), /not initialized/);
});

// ---------------------------------------------------------------- inert packages
test('voip_custom_apm_module, native-winrt-client, native-twain-client are inert', () => {
  for (const dir of ['voip_custom_apm_module', 'native-winrt-client', 'native-twain-client']) {
    const m = load(dir);
    assert.equal(m.available, false, dir);
    assert.ok(Object.isFrozen(m), dir);
  }
});

test('one-time [linuxshim:*] warnings were logged with the right prefixes', () => {
  for (const pkg of ['native-sip-client', 'aura-plugin', 'rcvnc-jupiter-connector', 'voip-media-client']) {
    const n = warnings.filter((w) => w.startsWith(`[linuxshim:${pkg}]`)).length;
    assert.equal(n, 1, `${pkg} warned ${n} times`);
  }
});
