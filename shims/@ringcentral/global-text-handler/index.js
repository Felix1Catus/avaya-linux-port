'use strict';
/**
 * Linux shim for @ringcentral/global-text-handler.
 *
 * App contract (dist/main/main.js, NativeWrapper / Controller._handleKey):
 *   text  = mod.findHighlightedText();   // SYNC, value goes straight into IPC
 *   error = mod.getLastError();          // SYNC, truthy => logged as "Error: <error>"
 *   ipc MAKE_DIRECT_CALL { text, error }
 *
 * Linux implementation: read the PRIMARY selection (the text the user has
 * highlighted in any application), synchronously:
 *   Wayland : wl-paste --primary --no-newline
 *   X11     : xclip -o -selection primary   ||   xsel -o -p
 *   fallback: Electron clipboard.readText('selection') when electron is loaded
 *             in this process (lazy require, never at module load).
 *
 * Degradation: when no reader is available the result is '' (the vendor
 * non-Windows mock also returns '') and getLastError() returns '' (falsy), and
 * a single console.warn with prefix [linuxshim:global-text-handler] is printed.
 * Nothing here throws.
 */

const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');

const TAG = '[linuxshim:global-text-handler]';
const TOOL_TIMEOUT_MS = 400;
const MAX_BUFFER = 1024 * 1024;

let lastError = '';
let warned = false;
// Test seams (reachable only through a Symbol, not part of the public surface).
let runSync = defaultRunSync;
let whichImpl = defaultWhich;
let electronLoader = defaultElectronLoader;
let envSource = () => process.env;

function warnOnce(msg) {
  if (warned) return;
  warned = true;
  try { console.warn(`${TAG} ${msg}`); } catch (_) { /* ignore */ }
}

function defaultWhich(cmd) {
  const env = envSource();
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, cmd);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch (_) { /* keep looking */ }
  }
  return null;
}

function defaultRunSync(cmd, args) {
  const r = childProcess.spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: TOOL_TIMEOUT_MS,
    maxBuffer: MAX_BUFFER,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error || null };
}

function defaultElectronLoader() {
  if (!process.versions || !process.versions.electron) return null;
  try {
    // eslint-disable-next-line global-require
    const electron = require('electron');
    if (electron && typeof electron === 'object' && electron.clipboard) return electron;
  } catch (_) { /* not available in this process (e.g. sandboxed preload) */ }
  return null;
}

/** Ordered list of [cmd, args] readers suitable for the current session. */
function candidateReaders() {
  const env = envSource();
  const sessionType = String(env.XDG_SESSION_TYPE || '').toLowerCase();
  const wayland = Boolean(env.WAYLAND_DISPLAY) || sessionType === 'wayland';
  const x11 = Boolean(env.DISPLAY);
  const wl = ['wl-paste', ['--primary', '--no-newline']];
  const xclip = ['xclip', ['-o', '-selection', 'primary']];
  const xsel = ['xsel', ['-o', '-p']];
  const list = [];
  if (wayland) list.push(wl);
  // XWayland sessions also set DISPLAY: xclip/xsel then see the X11 side of the
  // selection, which GNOME/KDE/wlroots keep in sync with the Wayland one.
  if (x11) list.push(xclip, xsel);
  if (!wayland && !x11) list.push(wl, xclip, xsel); // unknown session: try all
  return list;
}

/**
 * Exit status semantics: wl-paste exits 1 with "No selection", xclip exits 1
 * with "target STRING not available", xsel exits 0 with empty output when
 * nothing is selected. A non-zero exit with empty stdout therefore means "no
 * selection", not a failure.
 */
function readWithTool(cmd, args) {
  if (!whichImpl(cmd)) return { tried: false };
  let r;
  try {
    r = runSync(cmd, args);
  } catch (e) {
    return { tried: true, failed: true, message: `${cmd}: ${e && e.message ? e.message : e}` };
  }
  if (r.error) {
    if (r.error.code === 'ENOENT') return { tried: false };
    return { tried: true, failed: true, message: `${cmd}: ${r.error.message || r.error.code}` };
  }
  const out = typeof r.stdout === 'string' ? r.stdout : String(r.stdout || '');
  if (r.status === 0 || out.length > 0) return { tried: true, text: out };
  const stderr = String(r.stderr || '');
  // Exit 1 means "nothing selected" only when stderr says so (or is silent).
  // Connection failures (e.g. "Failed to connect to a Wayland server",
  // "Can't open display") also exit 1 and must fall through to the next reader.
  if (/no selection|not available|nothing is copied|no suitable type/i.test(stderr)
      || (r.status === 1 && stderr.trim() === '')) {
    return { tried: true, text: '' };
  }
  return { tried: true, failed: true, message: `${cmd} exited ${r.status}: ${stderr.trim()}` };
}

function readWithElectron() {
  const electron = electronLoader();
  if (!electron) return { tried: false };
  try {
    const text = electron.clipboard.readText('selection');
    return { tried: true, text: typeof text === 'string' ? text : '' };
  } catch (e) {
    return { tried: true, failed: true, message: `electron clipboard: ${e && e.message ? e.message : e}` };
  }
}

function findHighlightedText() {
  lastError = '';
  const failures = [];
  try {
    for (const [cmd, args] of candidateReaders()) {
      const r = readWithTool(cmd, args);
      if (!r.tried) continue;
      if (r.failed) { failures.push(r.message); continue; }
      return r.text;
    }
    const er = readWithElectron();
    if (er.tried && !er.failed) return er.text;
    if (er.failed) failures.push(er.message);
  } catch (e) {
    failures.push(String(e && e.message ? e.message : e));
  }
  if (failures.length) {
    lastError = failures.join('; ');
  } else {
    warnOnce('no PRIMARY selection reader found (install wl-clipboard on Wayland, xclip or xsel on X11); returning empty text');
  }
  return '';
}

function getLastError() {
  return lastError;
}

module.exports = {
  findHighlightedText,
  getLastError,
};

Object.defineProperty(module.exports, Symbol.for('linuxshim.test'), {
  enumerable: false,
  value: {
    setRunSync(fn) { runSync = fn || defaultRunSync; },
    setWhich(fn) { whichImpl = fn || defaultWhich; },
    setElectronLoader(fn) { electronLoader = fn || defaultElectronLoader; },
    setEnv(fn) { envSource = fn || (() => process.env); },
    reset() {
      runSync = defaultRunSync; whichImpl = defaultWhich;
      electronLoader = defaultElectronLoader; envSource = () => process.env;
      lastError = ''; warned = false;
    },
    candidateReaders,
  },
});
