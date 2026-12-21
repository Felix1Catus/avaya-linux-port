// Tests for the "desktop" shim group.
// Run: node --test test/shims/desktop.test.mjs
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const SHIMS = path.resolve(here, '..', '..', 'shims');
const T = Symbol.for('linuxshim.test');

const PKGS = {
  '@ringcentral/global-text-handler': '0.3.6',
  '@ringcentral/global-text-handler-mac': '0.0.8',
  '@ringcentral/mute-other-sounds': '26.3.20',
  'windows-focus-assist': '1.4.0',
  'windows-quiet-hours': '3.0.0-beta.1',
  'macos-notification-state': '2.0.2',
  'node-mac-permissions': '2.3.0',
  '@paymoapp/electron-shutdown-handler': '1.1.2',
};
const load = (name) => require(path.join(SHIMS, name));

function captureWarn() {
  const orig = console.warn;
  const calls = [];
  console.warn = (...a) => { calls.push(a.join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

// Emulates webpack's n.n() default-export interop used by main.js.
const interop = (m) => (m && m.__esModule ? () => m.default : () => m);

describe('package folders', () => {
  for (const [name, ver] of Object.entries(PKGS)) {
    test(`${name}: drop-in package.json and require() never throws`, () => {
      const pj = JSON.parse(fs.readFileSync(path.join(SHIMS, name, 'package.json'), 'utf8'));
      assert.equal(pj.name, name);
      assert.equal(pj.version, `${ver}-linuxshim`);
      assert.equal(pj.main, 'index.js');
      assert.ok(fs.existsSync(path.join(SHIMS, name, 'index.js')));
      assert.doesNotThrow(() => load(name));
    });
  }

  test('requiring the shims spawns nothing and needs no electron', () => {
    const script = `
      const cp = require('child_process');
      for (const k of ['spawn','spawnSync','execFile','execFileSync','exec','execSync','fork'])
        cp[k] = () => { throw new Error('spawned at load: ' + k); };
      const Module = require('module'); const orig = Module._load;
      Module._load = function (r, ...a) { if (r === 'electron') throw new Error('electron at load'); return orig.call(this, r, ...a); };
      for (const n of ${JSON.stringify(Object.keys(PKGS))}) require(require('path').join(${JSON.stringify(SHIMS)}, n));
      console.log('OK');`;
    const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /OK/);
  });
});

describe('@ringcentral/global-text-handler', () => {
  const gth = load('@ringcentral/global-text-handler');
  const h = gth[T];
  let w;
  beforeEach(() => { h.reset(); w = captureWarn(); });
  afterEach(() => { w.restore(); h.reset(); });

  test('exports exactly findHighlightedText/getLastError', () => {
    assert.deepEqual(Object.keys(gth).sort(), ['findHighlightedText', 'getLastError']);
  });

  test('graceful path on a host without wl-paste/xclip/xsel/electron: sync "" and falsy error, warns once', () => {
    h.setElectronLoader(() => null);
    h.setWhich(() => null);
    const text = gth.findHighlightedText();
    assert.equal(typeof text, 'string', 'must be synchronous (app does not await)');
    assert.equal(text, '');
    assert.ok(!gth.getLastError());
    gth.findHighlightedText();
    assert.equal(w.calls.filter((c) => c.includes('[linuxshim:global-text-handler]')).length, 1);
  });

  test('real tools absent on this host: still graceful with the default PATH lookup', () => {
    h.setElectronLoader(() => null);
    h.setEnv(() => ({ PATH: process.env.PATH, WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }));
    const which = (c) => spawnSync(process.platform === 'win32' ? 'where' : 'which', [c]).status === 0;
    if (which('wl-paste') || which('xclip') || which('xsel')) return; // only meaningful without tools
    assert.equal(gth.findHighlightedText(), '');
    assert.ok(!gth.getLastError());
  });

  test('Wayland: uses wl-paste --primary --no-newline', () => {
    const calls = [];
    h.setEnv(() => ({ WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' }));
    h.setWhich((c) => `/usr/bin/${c}`);
    h.setRunSync((cmd, args) => { calls.push([cmd, ...args]); return { status: 0, stdout: '+1 650 555 0100', stderr: '' }; });
    assert.equal(gth.findHighlightedText(), '+1 650 555 0100');
    assert.equal(gth.getLastError(), '');
    assert.deepEqual(calls, [['wl-paste', '--primary', '--no-newline']]);
  });

  test('X11: xclip missing -> xsel -o -p', () => {
    const calls = [];
    h.setEnv(() => ({ DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' }));
    h.setWhich((c) => (c === 'xsel' ? '/usr/bin/xsel' : null));
    h.setRunSync((cmd, args) => { calls.push([cmd, ...args]); return { status: 0, stdout: '5551234', stderr: '' }; });
    assert.equal(gth.findHighlightedText(), '5551234');
    assert.deepEqual(calls, [['xsel', '-o', '-p']]);
  });

  test('X11: xclip -o -selection primary preferred', () => {
    const calls = [];
    h.setEnv(() => ({ DISPLAY: ':0' }));
    h.setWhich((c) => `/usr/bin/${c}`);
    h.setRunSync((cmd, args) => { calls.push([cmd, ...args]); return { status: 0, stdout: 'abc', stderr: '' }; });
    assert.equal(gth.findHighlightedText(), 'abc');
    assert.deepEqual(calls, [['xclip', '-o', '-selection', 'primary']]);
  });

  test('empty selection (wl-paste exit 1 "No selection") -> "" and no error', () => {
    h.setEnv(() => ({ WAYLAND_DISPLAY: 'wayland-0' }));
    h.setWhich((c) => (c === 'wl-paste' ? '/usr/bin/wl-paste' : null));
    h.setRunSync(() => ({ status: 1, stdout: '', stderr: 'No selection\n' }));
    h.setElectronLoader(() => null);
    assert.equal(gth.findHighlightedText(), '');
    assert.ok(!gth.getLastError());
  });

  test('wl-paste connection failure (exit 1 with error text) falls through to xclip', () => {
    const calls = [];
    h.setEnv(() => ({ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }));
    h.setWhich((c) => `/usr/bin/${c}`);
    h.setElectronLoader(() => null);
    h.setRunSync((cmd) => {
      calls.push(cmd);
      if (cmd === 'wl-paste') return { status: 1, stdout: '', stderr: 'Failed to connect to a Wayland server\n' };
      return { status: 0, stdout: 'from-xclip', stderr: '' };
    });
    assert.equal(gth.findHighlightedText(), 'from-xclip');
    assert.deepEqual(calls, ['wl-paste', 'xclip']);
    assert.equal(gth.getLastError(), '');
  });

  test('tool failure sets getLastError(); next success clears it', () => {
    h.setEnv(() => ({ DISPLAY: ':0' }));
    h.setWhich((c) => (c === 'xclip' ? '/usr/bin/xclip' : null));
    h.setElectronLoader(() => null);
    h.setRunSync(() => ({ status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync xclip ETIMEDOUT'), { code: 'ETIMEDOUT' }) }));
    assert.equal(gth.findHighlightedText(), '');
    assert.match(gth.getLastError(), /xclip/);
    h.setRunSync(() => ({ status: 0, stdout: 'ok', stderr: '' }));
    assert.equal(gth.findHighlightedText(), 'ok');
    assert.equal(gth.getLastError(), '');
  });

  test('falls back to electron clipboard.readText("selection")', () => {
    const asked = [];
    h.setEnv(() => ({ DISPLAY: ':0' }));
    h.setWhich(() => null);
    h.setElectronLoader(() => ({ clipboard: { readText: (t) => { asked.push(t); return 'from-electron'; } } }));
    assert.equal(gth.findHighlightedText(), 'from-electron');
    assert.deepEqual(asked, ['selection']);
    assert.equal(gth.getLastError(), '');
  });

  test('app wrapper flow: text/error feed MAKE_DIRECT_CALL', () => {
    h.setWhich(() => null); h.setElectronLoader(() => null);
    const e = gth.findHighlightedText(); const r = gth.getLastError();
    const body = { text: e, error: r };
    assert.doesNotThrow(() => structuredClone(body));
  });

  test('-mac alias delegates to the same implementation', () => {
    const mac = load('@ringcentral/global-text-handler-mac');
    assert.deepEqual(Object.keys(mac).sort(), ['findHighlightedText', 'getLastError']);
    h.setEnv(() => ({ DISPLAY: ':0' }));
    h.setWhich((c) => `/usr/bin/${c}`);
    h.setRunSync(() => ({ status: 0, stdout: 'via-mac', stderr: '' }));
    assert.equal(mac.findHighlightedText(), 'via-mac');
    assert.equal(mac.getLastError(), '');
  });
});

describe('@ringcentral/mute-other-sounds', () => {
  const VM = load('@ringcentral/mute-other-sounds');
  const h = VM[T];
  let w;
  beforeEach(() => { h.reset(); w = captureWarn(); });
  afterEach(() => { w.restore(); h.reset(); });

  test('exports VolumeManager class with the vendor static members', () => {
    assert.equal(typeof VM, 'function');
    for (const m of ['muteOtherSounds', 'restoreSoundLevels', 'setOtherSoundLevels']) assert.equal(typeof VM[m], 'function');
  });

  test('graceful without any MPRIS client: sync, no throw, warns once', async () => {
    h.setWhich(() => null);
    assert.equal(VM.muteOtherSounds(path.basename(process.argv0)), undefined);
    assert.equal(VM.restoreSoundLevels(), undefined);
    VM.muteOtherSounds('x');
    await h.idle();
    assert.deepEqual(h.paused(), []);
    assert.equal(w.calls.filter((c) => c.includes('[linuxshim:mute-other-sounds]')).length, 1);
  });

  test('graceful with real PATH lookup on this host (tools absent)', async () => {
    VM.muteOtherSounds('avaya-cloud');
    VM.restoreSoundLevels();
    await h.idle();
    assert.ok(true);
  });

  function fakePlayerctl(state, log) {
    return async (cmd, args) => {
      log.push([cmd, ...args].join(' '));
      if (cmd !== 'playerctl') return { code: -1, stdout: '', stderr: '' };
      if (args[0] === '-l') return { code: 0, stdout: Object.keys(state).join('\n') + '\n', stderr: '' };
      const [, p, verb] = args;
      if (!(p in state)) return { code: 1, stdout: '', stderr: 'No players found' };
      if (verb === 'status') return { code: 0, stdout: `${state[p]}\n`, stderr: '' };
      if (verb === 'pause') state[p] = 'Paused';
      if (verb === 'play') state[p] = 'Playing';
      return { code: 0, stdout: '', stderr: '' };
    };
  }

  test('playerctl: pauses only other Playing players and resumes only those', async () => {
    const own = `chromium.instance${process.pid}`;
    const state = { spotify: 'Playing', vlc: 'Paused', [own]: 'Playing', 'firefox.instance_1_42': 'Playing' };
    const log = [];
    h.setWhich((c) => (c === 'playerctl' ? '/usr/bin/playerctl' : null));
    h.setRun(fakePlayerctl(state, log));
    VM.muteOtherSounds('avaya-cloud');
    await h.idle();
    assert.deepEqual(h.paused().sort(), ['firefox.instance_1_42', 'spotify']);
    assert.equal(state.spotify, 'Paused');
    assert.equal(state[own], 'Playing', 'own Chromium MPRIS instance untouched');
    assert.equal(state.vlc, 'Paused');
    VM.restoreSoundLevels();
    await h.idle();
    assert.equal(state.spotify, 'Playing');
    assert.equal(state['firefox.instance_1_42'], 'Playing');
    assert.equal(state.vlc, 'Paused', 'vlc was paused by the user, must stay paused');
    assert.deepEqual(h.paused(), []);
  });

  test('player stopped by the user during the call is not resumed', async () => {
    const state = { spotify: 'Playing' };
    h.setWhich((c) => (c === 'playerctl' ? '/x/playerctl' : null));
    h.setRun(fakePlayerctl(state, []));
    VM.muteOtherSounds('app');
    await h.idle();
    state.spotify = 'Stopped';
    VM.restoreSoundLevels();
    await h.idle();
    assert.equal(state.spotify, 'Stopped');
  });

  test('mute -> restore issued back-to-back keep their order (serial queue)', async () => {
    const state = { mpv: 'Playing' };
    h.setWhich((c) => (c === 'playerctl' ? '/x/playerctl' : null));
    h.setRun(fakePlayerctl(state, []));
    VM.muteOtherSounds('app');
    VM.restoreSoundLevels();
    await h.idle();
    assert.equal(state.mpv, 'Playing');
  });

  test('setOtherSoundLevels(name, 0) mutes, (name, 1) restores', async () => {
    const state = { mpv: 'Playing' };
    h.setWhich((c) => (c === 'playerctl' ? '/x/playerctl' : null));
    h.setRun(fakePlayerctl(state, []));
    VM.setOtherSoundLevels('app', 0);
    await h.idle();
    assert.equal(state.mpv, 'Paused');
    VM.setOtherSoundLevels('app', 1);
    await h.idle();
    assert.equal(state.mpv, 'Playing');
  });

  test('gdbus fallback when playerctl is missing', async () => {
    const log = [];
    const state = { 'org.mpris.MediaPlayer2.rhythmbox': 'Playing' };
    h.setWhich((c) => (c === 'gdbus' ? '/usr/bin/gdbus' : null));
    h.setRun(async (cmd, args) => {
      log.push(args.join(' '));
      assert.equal(cmd, 'gdbus');
      const method = args[args.indexOf('--method') + 1];
      const dest = args[args.indexOf('--dest') + 1];
      if (method === 'org.freedesktop.DBus.ListNames') return { code: 0, stdout: "(['org.freedesktop.DBus', ':1.5', 'org.mpris.MediaPlayer2.rhythmbox'],)\n", stderr: '' };
      if (method === 'org.freedesktop.DBus.Properties.Get') return { code: 0, stdout: `(<'${state[dest]}'>,)\n`, stderr: '' };
      if (method.endsWith('.Pause')) state[dest] = 'Paused';
      if (method.endsWith('.Play')) state[dest] = 'Playing';
      return { code: 0, stdout: '()\n', stderr: '' };
    });
    VM.muteOtherSounds('app');
    await h.idle();
    assert.equal(state['org.mpris.MediaPlayer2.rhythmbox'], 'Paused');
    VM.restoreSoundLevels();
    await h.idle();
    assert.equal(state['org.mpris.MediaPlayer2.rhythmbox'], 'Playing');
    assert.ok(log.some((l) => l.includes('org.mpris.MediaPlayer2.Player.Pause')));
  });

  test('dbus-send fallback when playerctl and gdbus are missing', async () => {
    const state = { 'org.mpris.MediaPlayer2.audacious': 'Playing' };
    h.setWhich((c) => (c === 'dbus-send' ? '/usr/bin/dbus-send' : null));
    h.setRun(async (cmd, args) => {
      assert.equal(cmd, 'dbus-send');
      const dest = (args.find((a) => a.startsWith('--dest=')) || '').slice(7);
      const last = args[args.length - 1];
      if (args.includes('org.freedesktop.DBus.ListNames')) {
        return { code: 0, stdout: 'method return\n   array [\n      string "org.freedesktop.DBus"\n      string "org.mpris.MediaPlayer2.audacious"\n   ]\n', stderr: '' };
      }
      if (last === 'string:PlaybackStatus') return { code: 0, stdout: `method return\n   variant       string "${state[dest]}"\n`, stderr: '' };
      if (last.endsWith('.Pause')) state[dest] = 'Paused';
      if (last.endsWith('.Play')) state[dest] = 'Playing';
      return { code: 0, stdout: '', stderr: '' };
    });
    VM.muteOtherSounds('app');
    await h.idle();
    assert.equal(state['org.mpris.MediaPlayer2.audacious'], 'Paused');
    VM.restoreSoundLevels();
    await h.idle();
    assert.equal(state['org.mpris.MediaPlayer2.audacious'], 'Playing');
  });

  test('a backend that errors never throws into the app', async () => {
    h.setWhich((c) => (c === 'playerctl' ? '/x/playerctl' : null));
    h.setRun(async () => { throw new Error('boom'); });
    assert.doesNotThrow(() => VM.muteOtherSounds('app'));
    await h.idle();
    assert.doesNotThrow(() => VM.restoreSoundLevels());
    await h.idle();
  });

  test('own-player detection', () => {
    assert.equal(h.isOwnPlayer(`chromium.instance${process.pid}`, 'x'), true);
    assert.equal(h.isOwnPlayer('chromium.instance1', 'x'), process.pid === 1 || process.ppid === 1);
    assert.equal(h.isOwnPlayer('avaya-cloud.instance9', 'avaya-cloud'), true);
    assert.equal(h.isOwnPlayer('spotify', 'electron'), false);
  });
});

describe('windows-focus-assist / windows-quiet-hours', () => {
  test('getFocusAssist() -> NOT_SUPPORTED, app predicate evaluates to off', () => {
    const { getFocusAssist, isPriority } = load('windows-focus-assist');
    const r = getFocusAssist();
    assert.equal(r.name, 'NOT_SUPPORTED');
    assert.equal(r.value, -2);
    assert.equal(!['NOT_SUPPORTED', 'FAILED', 'OFF'].includes(getFocusAssist().name), false);
    assert.equal(isPriority('com.avaya.cloud').name, 'NOT_SUPPORTED');
  });

  test('getIsQuietHours() -> false', () => {
    const { getIsQuietHours } = load('windows-quiet-hours');
    assert.equal(getIsQuietHours(), false);
  });
});

describe('macos-notification-state / node-mac-permissions', () => {
  test('getDoNotDisturb() -> false', () => {
    const { getDoNotDisturb } = load('macos-notification-state');
    assert.equal(getDoNotDisturb(), false);
  });

  test('getAuthStatus("calendar") returns a valid status; askForCalendarAccess resolves', async () => {
    const { getAuthStatus, askForCalendarAccess } = load('node-mac-permissions');
    assert.ok(['authorized', 'denied', 'not determined', 'restricted', 'unknown'].includes(getAuthStatus('calendar')));
    assert.equal(await askForCalendarAccess(), 'denied');
  });
});

describe('@paymoapp/electron-shutdown-handler', () => {
  const mod = load('@paymoapp/electron-shutdown-handler');
  const h = mod[T];
  const sW = interop(mod);
  let w;
  beforeEach(() => { h.reset(); w = captureWarn(); });
  afterEach(() => { w.restore(); h.reset(); });

  function fakeChild() {
    const c = new EventEmitter();
    c.pid = 4242;
    c.stdout = new PassThrough();
    c.stdout.setEncoding('utf8');
    c.unrefCalled = false; c.stdoutUnref = false; c.killed = null;
    c.unref = () => { c.unrefCalled = true; };
    c.stdout.unref = () => { c.stdoutUnref = true; };
    c.kill = (sig) => { c.killed = sig; };
    return c;
  }

  test('ES-module interop shape matches vendor (__esModule + default singleton)', () => {
    assert.equal(mod.__esModule, true);
    const inst = sW();
    assert.ok(inst instanceof EventEmitter);
    for (const m of ['setWindowHandle', 'blockShutdown', 'releaseShutdown', 'on']) assert.equal(typeof inst[m], 'function');
    assert.equal(sW(), sW());
  });

  test('app flow is safe when no tools exist (this host)', () => {
    h.setWhich(() => null);
    let spawned = false;
    h.setSpawn(() => { spawned = true; throw new Error('should not spawn'); });
    assert.doesNotThrow(() => sW().setWindowHandle(Buffer.alloc(8)));
    assert.equal(sW().blockShutdown('Please wait for some data to be saved'), false);
    assert.doesNotThrow(() => sW().on('shutdown', () => {}));
    assert.equal(sW().releaseShutdown(), false);
    assert.equal(spawned, false);
    assert.ok(w.calls.every((c) => c.startsWith('[linuxshim:electron-shutdown-handler]')));
  });

  test('gdbus monitor: emits shutdown only on PrepareForShutdown(true), unrefs, stops on last listener', () => {
    const child = fakeChild();
    let spawnArgs;
    h.setWhich((c) => (c === 'gdbus' ? '/usr/bin/gdbus' : null));
    h.setSpawn((cmd, args, opts) => { spawnArgs = [cmd, args, opts]; return child; });
    let n = 0;
    const listener = () => { n += 1; };
    sW().on('shutdown', listener);
    assert.equal(spawnArgs[0], 'gdbus');
    assert.deepEqual(spawnArgs[1].slice(0, 4), ['monitor', '--system', '--dest', 'org.freedesktop.login1']);
    assert.ok(child.unrefCalled && child.stdoutUnref, 'monitor must not keep the process alive');
    child.stdout.write('Monitoring signals from all objects owned by org.freedesktop.login1\n');
    child.stdout.write('/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForShutdown (false,)\n');
    assert.equal(n, 0);
    child.stdout.write('/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareFor');
    child.stdout.write('Shutdown (true,)\n');
    assert.equal(n, 1);
    sW().removeListener('shutdown', listener);
    assert.equal(child.killed, 'SIGTERM');
  });

  test('dbus-monitor fallback parser', () => {
    const child = fakeChild();
    let cmdUsed;
    h.setWhich((c) => (c === 'dbus-monitor' ? '/usr/bin/dbus-monitor' : null));
    h.setSpawn((cmd) => { cmdUsed = cmd; return child; });
    let n = 0;
    sW().on('shutdown', () => { n += 1; });
    assert.equal(cmdUsed, 'dbus-monitor');
    child.stdout.write('signal time=1.2 sender=:1.3 -> destination=(null destination) serial=9 path=/org/freedesktop/login1; interface=org.freedesktop.login1.Manager; member=PrepareForShutdown\n   boolean false\n');
    assert.equal(n, 0);
    child.stdout.write('signal time=1.3 sender=:1.3 -> destination=(null destination) serial=10 path=/org/freedesktop/login1; interface=org.freedesktop.login1.Manager; member=PrepareForShutdown\n   boolean true\n');
    assert.equal(n, 1);
  });

  test('blockShutdown holds a systemd-inhibit delay lock; releaseShutdown frees it', () => {
    const child = fakeChild();
    let spawnArgs; let killed;
    h.setWhich((c) => (c === 'systemd-inhibit' ? '/usr/bin/systemd-inhibit' : null));
    h.setSpawn((cmd, args, opts) => { spawnArgs = [cmd, args, opts]; return child; });
    h.setKillGroup((pid, sig) => { killed = [pid, sig]; });
    assert.equal(sW().blockShutdown('Please wait for some data to be saved'), true);
    assert.equal(sW().blockShutdown('again'), true, 'idempotent');
    assert.equal(spawnArgs[0], 'systemd-inhibit');
    assert.ok(spawnArgs[1].includes('--what=shutdown'));
    assert.ok(spawnArgs[1].includes('--mode=delay'));
    assert.ok(spawnArgs[1].includes('--why=Please wait for some data to be saved'));
    assert.ok(spawnArgs[1].includes(String(process.pid)), 'helper watches our pid');
    assert.equal(spawnArgs[2].detached, true);
    assert.ok(child.unrefCalled);
    assert.equal(sW().releaseShutdown(), true);
    assert.deepEqual(killed, [4242, 'SIGTERM']);
    assert.equal(sW().releaseShutdown(), false);
  });

  test('full app sequence (setWindowHandle, blockShutdown, on shutdown -> releaseShutdown)', () => {
    const mon = fakeChild(); const inh = fakeChild(); inh.pid = 777;
    h.setWhich((c) => `/usr/bin/${c}`);
    h.setSpawn((cmd) => (cmd === 'systemd-inhibit' ? inh : mon));
    const released = [];
    h.setKillGroup((pid) => released.push(pid));
    const inst = sW();
    inst.setWindowHandle(Buffer.alloc(8));
    inst.blockShutdown('Please wait for some data to be saved');
    let quit = false;
    inst.on('shutdown', () => { inst.releaseShutdown(); quit = true; });
    mon.stdout.write('/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForShutdown (true,)\n');
    assert.equal(quit, true);
    assert.deepEqual(released, [777]);
  });

  test('a real long-lived monitor child does not keep Node alive and the event is delivered', () => {
    const shim = path.join(SHIMS, '@paymoapp/electron-shutdown-handler');
    const script = `
      const m = require(${JSON.stringify(shim)}); const h = m[Symbol.for('linuxshim.test')];
      const cp = require('child_process');
      h.setWhich((c) => c === 'gdbus' ? '/fake/gdbus' : null);
      h.setSpawn((cmd, args, opts) => cp.spawn(process.execPath, ['-e',
        "console.log('/org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForShutdown (true,)'); setInterval(()=>{}, 1e9)"], opts));
      const t = setTimeout(() => { console.log('TIMEOUT'); }, 8000);
      m.default.on('shutdown', () => { console.log('GOT_SHUTDOWN'); clearTimeout(t); });`;
    const started = Date.now();
    const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30000 });
    assert.equal(r.error, undefined, 'process hung: monitor child kept it alive');
    assert.match(r.stdout, /GOT_SHUTDOWN/);
    assert.doesNotMatch(r.stdout, /TIMEOUT/);
    assert.ok(Date.now() - started < 8000);
  });
});
