'use strict';
/**
 * Linux shim for @ringcentral/mute-other-sounds.
 *
 * App contract (dist/main/main.js, mute-other-sounds IPCRouter):
 *   const VolumeManager = require('@ringcentral/mute-other-sounds');   // lazy getter, try/catch
 *   VolumeManager?.muteOtherSounds(basename(process.argv0));             // SYNC, in try/catch
 *   VolumeManager?.restoreSoundLevels();                                 // SYNC, in try/catch
 * (both currently only reached when isWin; "phone.muteOtherSounds.support" returns isWin).
 * The vendor class also has static setOtherSoundLevels(excludeName, level).
 *
 * Linux implementation (there is no per-process mixer API that works on every
 * DE / sound server, so we use MPRIS, which every desktop media player speaks):
 *   muteOtherSounds  -> pause every MPRIS player that is "Playing" (except our own
 *                       Chromium instance / players matching excludeName) and remember them
 *   restoreSoundLevels -> resume only the players we paused that are still "Paused"
 *   setOtherSoundLevels(name, level) -> level <= 0 behaves like muteOtherSounds,
 *                       level > 0 like restoreSoundLevels (MPRIS has no "duck").
 * Backends: playerctl, then gdbus, then dbus-send (see mpris.js).
 *
 * The methods are synchronous like the vendor ones but the work runs in the
 * background through a serial queue (mute/restore order is preserved), so the
 * Electron main thread is never blocked. They never throw; when no backend is
 * installed a single console.warn ([linuxshim:mute-other-sounds]) is printed and
 * the calls do nothing.
 */

const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');
const { makeBackends } = require('./mpris');

const TAG = '[linuxshim:mute-other-sounds]';
const CMD_TIMEOUT_MS = 1500;

let runImpl = defaultRun;
let whichImpl = defaultWhich;
let backends = null;
let chain = Promise.resolve();
const warned = new Set();
const pausedByUs = new Set();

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

/** Never rejects: resolves {code, stdout, stderr}. code -1 = could not run. */
function defaultRun(cmd, args) {
  return new Promise((resolve) => {
    try {
      childProcess.execFile(cmd, args, { timeout: CMD_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
        (err, stdout, stderr) => {
          let code = 0;
          if (err) code = typeof err.code === 'number' ? err.code : -1;
          resolve({ code, stdout: stdout || '', stderr: stderr || '' });
        });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e && e.message ? e.message : e) });
    }
  });
}

function getBackend() {
  if (!backends) backends = makeBackends((cmd, args) => runImpl(cmd, args));
  for (const b of backends) {
    if (whichImpl(b.cmd)) return b;
  }
  warnOnce('nobackend', 'no MPRIS client found (install playerctl, or glib2 gdbus / dbus-send); other sounds will not be paused during calls');
  return null;
}

function isOwnPlayer(player, excludeName) {
  const p = String(player).toLowerCase();
  const pids = [process.pid, process.ppid].filter(Boolean);
  // Chromium/Electron registers "chromium.instance<browser-pid>" for media sessions.
  if (pids.some((pid) => new RegExp(`instance_?${pid}(?:\\D|$)`).test(p))) return true;
  const ex = String(excludeName || '').toLowerCase().replace(/\.(exe|bin|appimage)$/, '');
  if (ex && ex !== 'electron' && p.includes(ex)) return true;
  return false;
}

function enqueue(fn) {
  chain = chain.then(fn).catch((e) => {
    warnOnce(`err:${e && e.message}`, `MPRIS operation failed: ${e && e.message ? e.message : e}`);
  });
  return chain;
}

async function doMute(excludeName) {
  const b = getBackend();
  if (!b) return;
  const players = await b.listPlayers();
  for (const p of players) {
    if (isOwnPlayer(p, excludeName) || pausedByUs.has(p)) continue;
    // eslint-disable-next-line no-await-in-loop
    if ((await b.status(p)) === 'Playing') {
      // eslint-disable-next-line no-await-in-loop
      await b.pause(p);
      pausedByUs.add(p);
    }
  }
}

async function doRestore() {
  if (pausedByUs.size === 0) return;
  const toResume = Array.from(pausedByUs);
  pausedByUs.clear();
  const b = getBackend();
  if (!b) return;
  for (const p of toResume) {
    // Only resume if the user did not stop/resume/close it meanwhile.
    // eslint-disable-next-line no-await-in-loop
    if ((await b.status(p)) === 'Paused') {
      // eslint-disable-next-line no-await-in-loop
      await b.play(p);
    }
  }
}

class VolumeManager {
  static setOtherSoundLevels(excludeName, level) {
    const n = Number(level);
    if (Number.isFinite(n) && n <= 0) VolumeManager.muteOtherSounds(excludeName);
    else VolumeManager.restoreSoundLevels();
  }

  static muteOtherSounds(excludeName) {
    enqueue(() => doMute(excludeName));
  }

  static restoreSoundLevels() {
    enqueue(() => doRestore());
  }
}

Object.defineProperty(VolumeManager, Symbol.for('linuxshim.test'), {
  enumerable: false,
  value: {
    setRun(fn) { runImpl = fn || defaultRun; },
    setWhich(fn) { whichImpl = fn || defaultWhich; },
    idle() { return chain; },
    paused() { return Array.from(pausedByUs); },
    isOwnPlayer,
    reset() {
      runImpl = defaultRun; whichImpl = defaultWhich; backends = null;
      chain = Promise.resolve(); warned.clear(); pausedByUs.clear();
    },
  },
});

module.exports = VolumeManager;
