'use strict';
/**
 * Linux shim for @paymoapp/electron-shutdown-handler.
 *
 * App contract (dist/main/main.js, PowerMonitor):
 *   let sU = require("@paymoapp/electron-shutdown-handler");   // TOP-LEVEL require: must never throw
 *   var sW = n.n(sU);           // webpack interop: __esModule ? sU.default : sU
 *   // only when isWin && dt_enable_power_monitor_shutdown:
 *   sW().setWindowHandle(win.getNativeWindowHandle());
 *   sW().blockShutdown("Please wait for some data to be saved");
 *   sW().on("shutdown", () => { ...; sW().releaseShutdown(); ...; app.quit(); });
 * The vendor module sets exports.__esModule = true and exports.default = singleton
 * EventEmitter; the shim keeps exactly that shape.
 *
 * Linux implementation (systemd-logind):
 *   on('shutdown')     -> lazily spawn `gdbus monitor --system --dest org.freedesktop.login1`
 *                         (fallback: dbus-monitor with a PrepareForShutdown match rule) and
 *                         emit 'shutdown' when PrepareForShutdown(true) arrives. The child is
 *                         unref'd (process and stdout pipe) so it never keeps Node alive, and is
 *                         killed when the last 'shutdown' listener is removed or on exit.
 *   blockShutdown(why) -> hold a logind "delay" inhibitor through
 *                         `systemd-inhibit --what=shutdown --mode=delay ... sh -c <wait-for-our-pid>`
 *                         so the app gets up to InhibitDelayMaxSec (default 5 s) to save data.
 *                         The helper runs in its own process group and exits by itself if we die.
 *   releaseShutdown()  -> kill that process group (lock released).
 *   setWindowHandle(h) -> accepted and ignored (no HWND on Linux).
 * Missing tools: blockShutdown/releaseShutdown return false (vendor value on unsupported
 * platforms), no event is emitted, one console.warn with [linuxshim:electron-shutdown-handler].
 * Nothing runs at module load beyond creating the (idle) singleton.
 */

const { EventEmitter } = require('events');
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

const TAG = '[linuxshim:electron-shutdown-handler]';

let spawnImpl = (cmd, args, opts) => childProcess.spawn(cmd, args, opts);
let whichImpl = defaultWhich;
let killGroupImpl = (pid, sig) => process.kill(-pid, sig);
const warned = new Set();

function warnOnce(key, msg) {
  if (warned.has(key)) return;
  warned.add(key);
  try { console.warn(`${TAG} ${msg}`); } catch (_) { /* ignore */ }
}

function defaultWhich(cmd) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, cmd);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch (_) { /* continue */ }
  }
  return null;
}

/** Line parser for gdbus monitor output. */
function makeGdbusParser(onShutdown) {
  return (line) => {
    // /org/freedesktop/login1: org.freedesktop.login1.Manager.PrepareForShutdown (true,)
    if (/PrepareForShutdown\s*\(\s*true\b/.test(line)) onShutdown();
  };
}

/** Line parser for dbus-monitor output (signal header line, then "boolean true"). */
function makeDbusMonitorParser(onShutdown) {
  let pending = false;
  return (line) => {
    if (/member=PrepareForShutdown\b/.test(line)) { pending = true; return; }
    if (pending) {
      const m = /^\s*boolean\s+(true|false)\b/.exec(line);
      if (m) {
        pending = false;
        if (m[1] === 'true') onShutdown();
      } else if (/^\s*(signal|method|error)\b/.test(line)) {
        pending = false;
      }
    }
  };
}

class ElectronShutdownHandlerLinux extends EventEmitter {
  constructor() {
    super();
    this._windowHandle = null;
    this._monitor = null;
    this._inhibitor = null;
    this._exitHookInstalled = false;
    this.on('newListener', (event) => {
      if (event === 'shutdown' && this.listenerCount('shutdown') === 0) this._startMonitor();
    });
    this.on('removeListener', (event) => {
      if (event === 'shutdown' && this.listenerCount('shutdown') === 0) this._stopMonitor();
    });
  }

  setWindowHandle(handle) {
    this._windowHandle = handle === undefined ? null : handle;
  }

  blockShutdown(reason) {
    if (this._inhibitor) return true;
    if (!whichImpl('systemd-inhibit')) {
      warnOnce('noinhibit', 'systemd-inhibit not found; shutdown cannot be delayed');
      return false;
    }
    const why = String(reason || 'Saving data').slice(0, 200);
    const who = path.basename(process.execPath || 'electron');
    const args = [
      '--what=shutdown', '--mode=delay', `--who=${who}`, `--why=${why}`,
      'sh', '-c', 'while kill -0 "$1" 2>/dev/null; do sleep 5; done', 'sh', String(process.pid),
    ];
    let child;
    try {
      child = spawnImpl('systemd-inhibit', args, { stdio: 'ignore', detached: true, windowsHide: true });
    } catch (e) {
      warnOnce('inhibitspawn', `cannot start systemd-inhibit: ${e && e.message ? e.message : e}`);
      return false;
    }
    if (!child) return false;
    this._inhibitor = child;
    child.on('error', (e) => {
      warnOnce('inhibiterr', `systemd-inhibit failed: ${e && e.message ? e.message : e}`);
      if (this._inhibitor === child) this._inhibitor = null;
    });
    child.on('exit', () => { if (this._inhibitor === child) this._inhibitor = null; });
    if (typeof child.unref === 'function') child.unref();
    this._installExitHook();
    return true;
  }

  releaseShutdown() {
    const child = this._inhibitor;
    if (!child) return false;
    this._inhibitor = null;
    this._killTree(child);
    return true;
  }

  _killTree(child) {
    try {
      if (child.pid) killGroupImpl(child.pid, 'SIGTERM');
    } catch (_) {
      try { child.kill('SIGTERM'); } catch (__) { /* already gone */ }
    }
  }

  _startMonitor() {
    if (this._monitor) return;
    let cmd;
    let args;
    let parser;
    const onShutdown = () => {
      try { this.emit('shutdown'); } catch (e) {
        warnOnce('listener', `shutdown listener threw: ${e && e.message ? e.message : e}`);
      }
    };
    if (whichImpl('gdbus')) {
      cmd = 'gdbus';
      args = ['monitor', '--system', '--dest', 'org.freedesktop.login1', '--object-path', '/org/freedesktop/login1'];
      parser = makeGdbusParser(onShutdown);
    } else if (whichImpl('dbus-monitor')) {
      cmd = 'dbus-monitor';
      args = ['--system', "type='signal',sender='org.freedesktop.login1',interface='org.freedesktop.login1.Manager',member='PrepareForShutdown'"];
      parser = makeDbusMonitorParser(onShutdown);
    } else {
      warnOnce('nomonitor', 'neither gdbus nor dbus-monitor found; logind shutdown will not be observed');
      return;
    }
    let child;
    try {
      child = spawnImpl(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    } catch (e) {
      warnOnce('monspawn', `cannot start ${cmd}: ${e && e.message ? e.message : e}`);
      return;
    }
    if (!child) return;
    this._monitor = child;
    let buf = '';
    if (child.stdout) {
      if (typeof child.stdout.setEncoding === 'function') child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          parser(line);
        }
        if (buf.length > 65536) buf = '';
      });
      child.stdout.on('error', () => { /* ignore */ });
      if (typeof child.stdout.unref === 'function') child.stdout.unref();
    }
    child.on('error', (e) => {
      warnOnce('monerr', `${cmd} failed: ${e && e.message ? e.message : e}`);
      if (this._monitor === child) this._monitor = null;
    });
    child.on('exit', () => { if (this._monitor === child) this._monitor = null; });
    if (typeof child.unref === 'function') child.unref();
    this._installExitHook();
  }

  _stopMonitor() {
    const child = this._monitor;
    if (!child) return;
    this._monitor = null;
    try { child.kill('SIGTERM'); } catch (_) { /* already gone */ }
  }

  _installExitHook() {
    if (this._exitHookInstalled) return;
    this._exitHookInstalled = true;
    process.once('exit', () => {
      this._stopMonitor();
      if (this._inhibitor) this.releaseShutdown();
    });
  }
}

const ElectronShutdownHandler = new ElectronShutdownHandlerLinux();

Object.defineProperty(exports, '__esModule', { value: true });
exports.default = ElectronShutdownHandler;

Object.defineProperty(exports, Symbol.for('linuxshim.test'), {
  enumerable: false,
  value: {
    setSpawn(fn) { spawnImpl = fn || ((cmd, args, opts) => childProcess.spawn(cmd, args, opts)); },
    setWhich(fn) { whichImpl = fn || defaultWhich; },
    setKillGroup(fn) { killGroupImpl = fn || ((pid, sig) => process.kill(-pid, sig)); },
    makeGdbusParser,
    makeDbusMonitorParser,
    reset() {
      ElectronShutdownHandler.removeAllListeners('shutdown');
      ElectronShutdownHandler._stopMonitor();
      if (ElectronShutdownHandler._inhibitor) ElectronShutdownHandler.releaseShutdown();
      spawnImpl = (cmd, args, opts) => childProcess.spawn(cmd, args, opts);
      whichImpl = defaultWhich;
      killGroupImpl = (pid, sig) => process.kill(-pid, sig);
      warned.clear();
    },
  },
});
