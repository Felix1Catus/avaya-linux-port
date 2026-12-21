'use strict';

// Linux shim for @ringcentral/winreglib.
//
// main.js uses this package for three things (all inside try/catch):
//   * DefaultAppByProtocolController: set()/remove() of the
//     SOFTWARE\Classes\<scheme> / Capabilities\URLAssociations keys
//     (the IPC handler is only registered when process.platform === 'win32').
//   * NotificationSettingsController.getRegistryValue(): get(key, name) ?? null.
//   * OutlookNewHelper.getEmlUserChoiceProgId(): String(get(key, name) || '').
//
// Linux has no registry, so this is a small fake registry: values live in
// memory and are persisted to $XDG_CONFIG_HOME/avaya-cloud-linux/registry.json
// so set/get/remove round-trip across runs. Writes always report success
// (true), like a working registry. Nothing runs at require() time.

const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TAG = '[linuxshim:@ringcentral/winreglib]';
const HIVE_ALIASES = {
  HKEY_CURRENT_USER: 'HKCU',
  HKEY_LOCAL_MACHINE: 'HKLM',
  HKEY_CLASSES_ROOT: 'HKCR',
  HKEY_USERS: 'HKU',
  HKEY_CURRENT_CONFIG: 'HKCC',
  HKCU: 'HKCU',
  HKLM: 'HKLM',
  HKCR: 'HKCR',
  HKU: 'HKU',
  HKCC: 'HKCC',
};

const warned = new Set();
function warnOnce(id, ...args) {
  if (warned.has(id)) return;
  warned.add(id);
  try { console.warn(TAG, ...args); } catch (_) { /* ignore */ }
}

function storeFile() {
  if (process.env.AVAYA_LINUX_REGISTRY_FILE) return process.env.AVAYA_LINUX_REGISTRY_FILE;
  const base = process.env.XDG_CONFIG_HOME && path.isAbsolute(process.env.XDG_CONFIG_HOME)
    ? process.env.XDG_CONFIG_HOME
    : path.join(os.homedir() || os.tmpdir(), '.config');
  return path.join(base, 'avaya-cloud-linux', 'registry.json');
}

// { file, keys: Map<lowerKey, { path, values: Map<lowerName, { name, data }> }> }
let state = null;

function load() {
  const file = storeFile();
  if (state && state.file === file) return state;
  const keys = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const src = raw && typeof raw.keys === 'object' && raw.keys ? raw.keys : {};
    for (const keyPath of Object.keys(src)) {
      const values = new Map();
      const vals = src[keyPath] && typeof src[keyPath] === 'object' ? src[keyPath] : {};
      for (const name of Object.keys(vals)) {
        values.set(name.toLowerCase(), { name, data: vals[name] });
      }
      keys.set(keyPath.toLowerCase(), { path: keyPath, values });
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      warnOnce('read', `could not read ${file}, starting with an empty registry:`, err.message);
    }
  }
  state = { file, keys };
  return state;
}

function persist() {
  const s = load();
  const out = { version: 1, keys: {} };
  for (const entry of s.keys.values()) {
    const vals = {};
    for (const v of entry.values.values()) vals[v.name] = v.data;
    out.keys[entry.path] = vals;
  }
  try {
    fs.mkdirSync(path.dirname(s.file), { recursive: true });
    const tmp = `${s.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
    fs.renameSync(tmp, s.file);
  } catch (err) {
    warnOnce('write', `could not write ${s.file}, keeping values in memory only:`, err.message);
  }
}

// Canonical form: "<HIVE>\Seg\Seg". Keys without a hive are taken as HKCU
// (that is how main.js passes "SOFTWARE\Classes\..."). HKCR maps onto
// HKCU\SOFTWARE\Classes, the per-user half of the merged Windows view.
function normalizeKey(key) {
  const parts = String(key).replace(/\//g, '\\').split('\\').filter(Boolean);
  let hive = 'HKCU';
  if (parts.length && HIVE_ALIASES[parts[0].toUpperCase()]) {
    hive = HIVE_ALIASES[parts.shift().toUpperCase()];
  }
  if (hive === 'HKCR') {
    hive = 'HKCU';
    parts.unshift('SOFTWARE', 'Classes');
  }
  return [hive, ...parts].join('\\');
}

function requireKey(key) {
  if (!key || typeof key !== 'string') {
    throw new TypeError('Expected key to be a non-empty string');
  }
}

const api = new EventEmitter();

api.get = function get(key, value) {
  requireKey(key);
  if (!value || typeof value !== 'string') {
    throw new TypeError('Expected value name to be a non-empty string');
  }
  const entry = load().keys.get(normalizeKey(key).toLowerCase());
  if (!entry) return undefined;
  const v = entry.values.get(value.toLowerCase());
  return v ? v.data : undefined;
};

api.list = function list(key) {
  requireKey(key);
  const norm = normalizeKey(key);
  const lower = norm.toLowerCase();
  const prefix = `${lower}\\`;
  const s = load();
  const subkeys = new Set();
  for (const [k, entry] of s.keys) {
    if (k.startsWith(prefix)) subkeys.add(entry.path.slice(prefix.length).split('\\')[0]);
  }
  const entry = s.keys.get(lower);
  const values = entry
    ? [...entry.values.values()].map(v => ({ name: v.name, type: typeof v.data === 'number' ? 'REG_DWORD' : 'REG_SZ', data: v.data }))
    : [];
  const idx = norm.indexOf('\\');
  return {
    root: idx === -1 ? norm : norm.slice(0, idx),
    path: idx === -1 ? '' : norm.slice(idx + 1),
    subkeys: [...subkeys],
    values,
  };
};

api.watch = function watch(key) {
  requireKey(key);
  // No change notifications exist on Linux; return a handle that never fires.
  const handle = new EventEmitter();
  handle.stop = function stop() {};
  return handle;
};

api.set = function set(key, name, data) {
  requireKey(key);
  const norm = normalizeKey(key);
  const s = load();
  const lower = norm.toLowerCase();
  let entry = s.keys.get(lower);
  if (!entry) {
    entry = { path: norm, values: new Map() };
    s.keys.set(lower, entry);
  }
  const valueName = name == null ? '' : String(name);
  entry.values.set(valueName.toLowerCase(), { name: valueName, data: data === undefined ? '' : data });
  persist();
  return true;
};

// remove(key, name): a non-empty name deletes that value; an empty name
// deletes the key and its subkeys. Removing something absent still succeeds.
api.remove = function remove(key, name) {
  requireKey(key);
  const lower = normalizeKey(key).toLowerCase();
  const s = load();
  const valueName = name == null ? '' : String(name);
  if (valueName) {
    const entry = s.keys.get(lower);
    if (entry) {
      entry.values.delete(valueName.toLowerCase());
      if (entry.values.size === 0) s.keys.delete(lower);
    }
  } else {
    const prefix = `${lower}\\`;
    for (const k of [...s.keys.keys()]) {
      if (k === lower || k.startsWith(prefix)) s.keys.delete(k);
    }
  }
  persist();
  return true;
};

// Linux-only helper for the bootstrap: URL schemes the app registered as
// "SOFTWARE\Classes\<scheme>" with a "URL Protocol" value (Windows protocol
// handler convention), so they can be mirrored with xdg-mime.
api.getRegisteredUrlSchemes = function getRegisteredUrlSchemes() {
  const out = [];
  for (const [k, entry] of load().keys) {
    const m = /^hkcu\\software\\classes\\([^\\]+)$/.exec(k);
    if (m && entry.values.has('url protocol')) out.push(m[1]);
  }
  return out.sort();
};

// Linux-only helper: the backing file path.
api.getStorePath = function getStorePath() {
  return storeFile();
};

module.exports = api;
