'use strict';

// Linux shim for winreg (the reg.exe wrapper). Loaded by main.js and by the
// renderer preload, so it does nothing at require() time.
//
// Call sites in this build:
//   main.js  URLSchemeSyncController._removeRegisterKey:
//              new Registry({hive: HKCU, key}).keyExists(cb) -> destroy(cb) if true.
//              The keyExists promise has no catch, so keyExists must call back
//              (null, false), never with an error.
//   preload  Jabra native-messaging host lookup (win32 only):
//              Registry({hive, key}) WITHOUT new, .values(cb) -> items[0].value.
//   preload  URLSchemeService.isSchemeBoundOnWin (win32 only):
//              promisify(reg.keyExists).call(reg).
//
// Linux has no registry: every key is absent. Reads report "absent / empty",
// writes call back with an error (what reg.exe does for a missing key).
// Callbacks are always asynchronous, like the child-process based original.

const TAG = '[linuxshim:winreg]';
const HKLM = 'HKLM';
const HKCU = 'HKCU';
const HKCR = 'HKCR';
const HKU = 'HKU';
const HKCC = 'HKCC';
const HIVES = [HKLM, HKCU, HKCR, HKU, HKCC];
const REG_SZ = 'REG_SZ';
const REG_MULTI_SZ = 'REG_MULTI_SZ';
const REG_EXPAND_SZ = 'REG_EXPAND_SZ';
const REG_DWORD = 'REG_DWORD';
const REG_QWORD = 'REG_QWORD';
const REG_BINARY = 'REG_BINARY';
const REG_NONE = 'REG_NONE';
const REG_TYPES = [REG_SZ, REG_MULTI_SZ, REG_EXPAND_SZ, REG_DWORD, REG_QWORD, REG_BINARY, REG_NONE];
const DEFAULT_VALUE = '';

let warned = false;
function warnOnce() {
  if (warned) return;
  warned = true;
  try { console.warn(TAG, 'Windows registry is not available on Linux; keys are reported as absent'); } catch (_) { /* ignore */ }
}

function later(cb, ...args) {
  if (typeof cb !== 'function') return;
  const run = () => cb(...args);
  if (typeof process !== 'undefined' && typeof process.nextTick === 'function') process.nextTick(run);
  else setTimeout(run, 0);
}

function notAvailable(what, regPath) {
  const err = new Error(`${what} failed: Windows registry is not available on Linux (${regPath})`);
  err.code = 1; // reg.exe-style non-zero exit code
  return err;
}

function Registry(options) {
  if (!(this instanceof Registry)) return new Registry(options);
  const opts = options || {};
  const host = String(opts.host || '');
  const hive = String(opts.hive || HKLM);
  const key = String(opts.key || '');
  const arch = opts.arch || null;
  Object.defineProperty(this, 'host', { enumerable: true, get: () => host });
  Object.defineProperty(this, 'hive', { enumerable: true, get: () => hive });
  Object.defineProperty(this, 'key', { enumerable: true, get: () => key });
  Object.defineProperty(this, 'arch', { enumerable: true, get: () => arch });
  Object.defineProperty(this, 'path', {
    enumerable: true,
    get: () => (host ? `\\\\${host}\\` : '') + hive + key,
  });
  Object.defineProperty(this, 'parent', {
    enumerable: true,
    get: () => {
      const i = key.lastIndexOf('\\');
      return new Registry({ host, hive, key: i === -1 ? '' : key.substring(0, i), arch });
    },
  });
}

Registry.HKLM = HKLM;
Registry.HKCU = HKCU;
Registry.HKCR = HKCR;
Registry.HKU = HKU;
Registry.HKCC = HKCC;
Registry.HIVES = HIVES;
Registry.REG_SZ = REG_SZ;
Registry.REG_MULTI_SZ = REG_MULTI_SZ;
Registry.REG_EXPAND_SZ = REG_EXPAND_SZ;
Registry.REG_DWORD = REG_DWORD;
Registry.REG_QWORD = REG_QWORD;
Registry.REG_BINARY = REG_BINARY;
Registry.REG_NONE = REG_NONE;
Registry.REG_TYPES = REG_TYPES;
Registry.DEFAULT_VALUE = DEFAULT_VALUE;

Registry.prototype.values = function values(cb) {
  warnOnce();
  later(cb, null, []);
  return this;
};

Registry.prototype.keys = function keys(cb) {
  warnOnce();
  later(cb, null, []);
  return this;
};

Registry.prototype.get = function get(name, cb) {
  warnOnce();
  later(cb, notAvailable('get', this.path));
  return this;
};

Registry.prototype.set = function set(name, type, value, cb) {
  warnOnce();
  later(cb, notAvailable('set', this.path));
  return this;
};

Registry.prototype.remove = function remove(name, cb) {
  warnOnce();
  later(cb, notAvailable('remove', this.path));
  return this;
};

Registry.prototype.clear = function clear(cb) {
  warnOnce();
  later(cb, notAvailable('clear', this.path));
  return this;
};
Registry.prototype.erase = Registry.prototype.clear;

Registry.prototype.destroy = function destroy(cb) {
  warnOnce();
  later(cb, notAvailable('destroy', this.path));
  return this;
};

Registry.prototype.create = function create(cb) {
  warnOnce();
  later(cb, notAvailable('create', this.path));
  return this;
};

Registry.prototype.keyExists = function keyExists(cb) {
  warnOnce();
  later(cb, null, false);
  return this;
};

Registry.prototype.valueExists = function valueExists(name, cb) {
  warnOnce();
  later(cb, null, false);
  return this;
};

module.exports = Registry;
