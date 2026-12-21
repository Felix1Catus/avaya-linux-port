'use strict';
// Linux implementation of @ringcentral/jdt-native-sdk (original code).
// Loaded by BOTH the Electron main process and the renderer preload, so
// require() does no work beyond defining exports; every tool is used lazily
// and every call degrades to the vendor's own "native module missing" value.

const os = require('os');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');
const { warnOnce, runSync, readText, readTextAsync } = require('./lib/util');
const P = require('./lib/parsers');
const audio = require('./lib/audio');
const disk = require('./lib/disk');

const isLinux = process.platform === 'linux';

// ---------------------------------------------------------------- enums
const MemoryPressureLevel = Object.freeze({ None: 'none', Moderate: 'moderate', High: 'high' });

const NotificationState = Object.freeze({
  Authorized: 'authorized',
  Denied: 'denied',
  NotDetermined: 'notDetermined',
  ErrorSystem: 'error_system',
  ErrorTimeout: 'error_timeout',
  ErrorUnknown: 'error_unknown',
});

function numericEnum(pairs) {
  const e = {};
  for (const [k, v] of pairs) {
    e[k] = v;
    e[v] = k; // TypeScript-style reverse mapping
  }
  return Object.freeze(e);
}

const StartupTaskState = numericEnum([
  ['Error', -1],
  ['Disabled', 0],
  ['DisabledByUser', 1],
  ['Enabled', 2],
  ['DisabledByPolicy', 3],
  ['EnabledByPolicy', 4],
]);

const ActivationType = numericEnum([
  ['Error', -1],
  ['Launch', 0],
  ['StartupTask', 1020],
]);

// ---------------------------------------------------------------- locale / time format
function envLocale(category) {
  for (const key of ['LC_ALL', category, 'LANG']) {
    const v = P.posixLocaleToBcp47(process.env[key]);
    if (v) return v;
  }
  return null;
}

function intlLocale() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || null;
  } catch (_) {
    return null;
  }
}

/** Regional-format locale, e.g. "en-US". Vendor fallback is 'en-US'. */
function getUserDefaultLocaleName() {
  try {
    return envLocale('LC_TIME') || intlLocale() || 'en-US';
  } catch (_) {
    return 'en-US';
  }
}

function desktopNames() {
  return String(process.env.XDG_CURRENT_DESKTOP || process.env.DESKTOP_SESSION || '')
    .toLowerCase()
    .split(/[:;]/)
    .filter(Boolean);
}

function gsettingsGet(schema, key) {
  const out = runSync('gsettings', ['get', schema, key], 700);
  return out === null ? null : out.trim().replace(/^'|'$/g, '');
}

/** Desktop clock setting: true = 24h, false = 12h, null = not set/unknown. */
function desktop24h() {
  if (!isLinux) return null;
  const de = desktopNames();
  const has = (...n) => de.some((d) => n.some((x) => d.includes(x)));
  if (has('cinnamon')) {
    const v = gsettingsGet('org.cinnamon.desktop.interface', 'clock-use-24h');
    if (v === 'true' || v === 'false') return v === 'true';
  }
  if (has('kde', 'plasma')) {
    const home = os.homedir();
    const cfgHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    const ini = P.parseIni(readText(path.join(cfgHome, 'kdeglobals')));
    const tf = ini.Locale && ini.Locale.TimeFormat;
    if (tf) return /H/.test(tf) && !/AP|ap/.test(tf);
    const loc = P.parseIni(readText(path.join(cfgHome, 'plasma-localerc')));
    const lcTime = loc.Formats && (loc.Formats.LC_TIME || loc.Formats.LANG);
    if (lcTime) {
      const bcp = P.posixLocaleToBcp47(lcTime);
      if (bcp) return localeIs24h(bcp);
    }
  }
  if (has('gnome', 'unity', 'budgie', 'pantheon')) {
    // Only desktops whose clock actually reads this key (its schema default is '24h',
    // so asking it on XFCE/MATE/LXQt would override their locale-based clock).
    const v = gsettingsGet('org.gnome.desktop.interface', 'clock-format');
    if (v === '24h' || v === '12h') return v === '24h';
  }
  return null;
}

function localeIs24h(locale) {
  try {
    const hc = new Intl.DateTimeFormat(locale || undefined, { hour: 'numeric' }).resolvedOptions().hourCycle;
    if (hc) return hc === 'h23' || hc === 'h24';
    const s = new Intl.DateTimeFormat(locale || undefined, { hour: 'numeric', minute: '2-digit' }).format(
      new Date(2000, 0, 1, 15, 0)
    );
    return /15/.test(s);
  } catch (_) {
    return false;
  }
}

let fmtCache = { at: 0, value: false };
/** true when the system clock uses 24-hour format. */
function is24hoursTimeFormat() {
  const now = Date.now();
  if (now - fmtCache.at < 30000) return fmtCache.value;
  let value = false;
  try {
    const d = desktop24h();
    value = d !== null ? d : localeIs24h(envLocale('LC_TIME') || intlLocale());
  } catch (_) {
    value = false;
  }
  fmtCache = { at: now, value: !!value };
  return fmtCache.value;
}

// ---------------------------------------------------------------- device / os
const DMI_JUNK = /^(to be filled by o\.?e\.?m\.?|system product name|system manufacturer|default string|not applicable|none|unknown|o\.e\.m\.?)$/i;

function cleanDmi(v) {
  const s = (v || '').replace(/\0/g, '').trim();
  return s && !DMI_JUNK.test(s) ? s : '';
}

/** -> { identifier, manufacturer, processor, memory } */
async function getDeviceInfos() {
  const fallback = { identifier: '', manufacturer: '', processor: '', memory: '' };
  try {
    let identifier = '';
    let manufacturer = '';
    if (isLinux) {
      identifier =
        cleanDmi(await readTextAsync('/sys/class/dmi/id/product_name')) ||
        cleanDmi(await readTextAsync('/proc/device-tree/model')) ||
        cleanDmi(await readTextAsync('/sys/firmware/devicetree/base/model'));
      manufacturer =
        cleanDmi(await readTextAsync('/sys/class/dmi/id/sys_vendor')) ||
        cleanDmi(await readTextAsync('/sys/class/dmi/id/board_vendor'));
    }
    const cpus = os.cpus() || [];
    const processor = (cpus[0] && cpus[0].model ? cpus[0].model : '').trim();
    const memory = `${Math.max(1, Math.round(os.totalmem() / 1024 ** 3))} GB`;
    return { identifier, manufacturer, processor, memory };
  } catch (_) {
    return fallback;
  }
}

/** Kernel release string (Linux analogue of the Windows OS build). */
function getOsBuild() {
  try {
    return os.release() || '';
  } catch (_) {
    return '';
  }
}

function getAudioDriverInfo() {
  try {
    return audio.getAudioDriverInfoSync();
  } catch (_) {
    return {};
  }
}

/**
 * NOTE: the vendor function is synchronous; this returns a Promise so the main
 * process is never blocked on pactl/wpctl. Its only caller (SystemAPIManager
 * GET_AUDIO_DEVICE_VOLUME via ipcHandle) awaits the result.
 */
function getAudioDeviceVolume(inputName, outputName) {
  return audio.getAudioDeviceVolume(inputName, outputName).catch(() => ({}));
}

function isIntelAppSupported() {
  return false;
}

// ---------------------------------------------------------------- disks
function getDiskInfo(deviceName) {
  return disk.getDiskInfo(deviceName);
}

function getDirectoriesInfo(directoryPaths) {
  return disk.getDirectoriesInfo(directoryPaths).catch(() => []);
}

// ---------------------------------------------------------------- cpu / memory
/** -> { idle, total } cumulative ticks (only differences are meaningful). */
async function getSystemCpuTicks() {
  if (isLinux) {
    const t = P.parseProcStatCpu(await readTextAsync('/proc/stat'));
    if (t) return t;
  }
  try {
    let idle = 0;
    let total = 0;
    for (const c of os.cpus() || []) {
      const t = c.times || {};
      idle += t.idle || 0;
      total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    }
    return { idle, total };
  } catch (_) {
    return { idle: 0, total: 0 };
  }
}

let commitPeak = 0;
/** -> { CommitTotal, CommitLimit, CommitPeak } in bytes. */
async function getSystemCommitInfo() {
  const zero = { CommitTotal: 0, CommitLimit: 0, CommitPeak: 0 };
  if (!isLinux) return zero;
  const mi = P.parseKbTable(await readTextAsync('/proc/meminfo'));
  if (mi.Committed_AS === undefined) {
    warnOnce('meminfo', '/proc/meminfo unavailable; getSystemCommitInfo returns zeros');
    return zero;
  }
  const CommitTotal = mi.Committed_AS || 0;
  commitPeak = Math.max(commitPeak, CommitTotal);
  return { CommitTotal, CommitLimit: mi.CommitLimit || 0, CommitPeak: commitPeak };
}

const ZERO_MEM = Object.freeze({
  PagefileUsage: 0,
  PeakPagefileUsage: 0,
  WorkingSetSize: 0,
  PeakWorkingSetSize: 0,
  PrivateUsage: 0,
});

/** -> { PagefileUsage, PeakPagefileUsage, WorkingSetSize, PeakWorkingSetSize, PrivateUsage } bytes */
async function getProcessMemoryInfo(id) {
  if (!isLinux) return Object.assign({}, ZERO_MEM);
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid <= 0) return Object.assign({}, ZERO_MEM);
  const st = P.parseKbTable(await readTextAsync(`/proc/${pid}/status`));
  if (st.VmRSS === undefined) return Object.assign({}, ZERO_MEM);
  const priv = (st.RssAnon || 0) + (st.VmSwap || 0);
  return {
    PagefileUsage: priv,
    PeakPagefileUsage: Math.max(priv, st.VmHWM || 0),
    WorkingSetSize: st.VmRSS || 0,
    PeakWorkingSetSize: st.VmHWM || st.VmRSS || 0,
    PrivateUsage: priv,
  };
}

function getProcessPrivateWS(id) {
  try {
    if (!isLinux) return 'NULL';
    const st = P.parseKbTable(readText(`/proc/${Number(id)}/status`));
    return st.RssAnon !== undefined ? String(st.RssAnon) : 'NULL';
  } catch (_) {
    return 'NULL';
  }
}

/** -> [{ name, pid, ppid }] for every visible process. */
async function getAllProcessInfos() {
  if (!isLinux) {
    warnOnce('proc', 'no /proc on this platform; getAllProcessInfos returns []');
    return [];
  }
  let entries;
  try {
    entries = await fs.promises.readdir('/proc');
  } catch (_) {
    warnOnce('proc', '/proc unreadable; getAllProcessInfos returns []');
    return [];
  }
  const pids = entries.filter((e) => /^\d+$/.test(e)).map(Number);
  const results = await Promise.all(
    pids.map(async (pid) => {
      const stat = P.parsePidStat(await readTextAsync(`/proc/${pid}/stat`));
      if (!stat) return null;
      let name = stat.name;
      try {
        name = path.basename(await fs.promises.readlink(`/proc/${pid}/exe`)).replace(/ \(deleted\)$/, '');
      } catch (_) {
        /* other users' processes: keep comm */
      }
      return { name, pid, ppid: stat.ppid };
    })
  );
  return results.filter(Boolean);
}

/** PIDs of this app's process tree (main process and descendants). */
async function getRCProcessIds() {
  try {
    const all = await getAllProcessInfos();
    const kids = new Map();
    for (const p of all) {
      if (!kids.has(p.ppid)) kids.set(p.ppid, []);
      kids.get(p.ppid).push(p.pid);
    }
    const out = [process.pid];
    for (let i = 0; i < out.length; i++) for (const k of kids.get(out[i]) || []) out.push(k);
    return all.length ? out : [];
  } catch (_) {
    return [];
  }
}

// ---------------------------------------------------------------- signature (Windows Authenticode only)
async function verifySignatureByPublishName(filePath, publishNames) {
  return {
    signed: false,
    message: 'Authenticode signature verification is not supported on Linux',
  };
}

// ---------------------------------------------------------------- notifications / startup / activation
async function getNotificationState() {
  // Linux desktops have no per-app notification permission model.
  return NotificationState.Authorized;
}

async function getStartupTaskState(taskId) {
  return StartupTaskState.Error;
}
async function enableStartupTask(taskId) {
  return StartupTaskState.Error;
}
async function disableStartupTask(taskId) {
  return StartupTaskState.Error;
}
function getActivationType() {
  return ActivationType.Error;
}

// ---------------------------------------------------------------- Outlook (Windows COM only)
function isOutlookInstalled(logger) {
  return false;
}
function isNewOutlook(logger) {
  return false;
}
function getNewOutlookVersion(logger) {
  return '';
}
function getClassicOutlookVersion(logger) {
  return '';
}
async function createOutlookMeeting(logger, subject, start, end, location, body, requiredAttendees) {
  return -1;
}
async function openOutlookCalendar(logger, email, eventId, date) {
  return -1;
}
async function createMailMessage(logger, subject, body, attachment) {
  return -1;
}

// ---------------------------------------------------------------- memory pressure (PSI)
function readPressureLevel() {
  const psi = P.parsePsi(readText('/proc/pressure/memory'));
  if (psi) {
    if (psi.fullAvg10 >= 10 || psi.someAvg10 >= 40) return MemoryPressureLevel.High;
    if (psi.someAvg10 >= 10) return MemoryPressureLevel.Moderate;
    return MemoryPressureLevel.None;
  }
  const mi = P.parseKbTable(readText('/proc/meminfo'));
  if (mi.MemTotal && mi.MemAvailable !== undefined) {
    const ratio = mi.MemAvailable / mi.MemTotal;
    if (ratio < 0.05) return MemoryPressureLevel.High;
    if (ratio < 0.15) return MemoryPressureLevel.Moderate;
  }
  return MemoryPressureLevel.None;
}

class MemoryPressureMonitor {
  /**
   * The web app only uses the monitor when this is >= 1. It stays -1 (the vendor
   * "native class missing" value) unless LINUXSHIM_MEMORY_PRESSURE=1 is set and
   * the kernel exposes memory information.
   */
  static getAPIVersion() {
    try {
      if (!isLinux || process.env.LINUXSHIM_MEMORY_PRESSURE !== '1') return -1;
      return readText('/proc/pressure/memory') !== null || readText('/proc/meminfo') !== null ? 1 : -1;
    } catch (_) {
      return -1;
    }
  }

  constructor() {
    this._eventEmitter = new EventEmitter();
    this._timer = null;
    this._last = MemoryPressureLevel.None;
  }

  broadcastChange(level) {
    this._eventEmitter.emit('changed', level);
  }

  getMemoryPressureLevel() {
    try {
      return isLinux ? readPressureLevel() : MemoryPressureLevel.None;
    } catch (_) {
      return MemoryPressureLevel.None;
    }
  }

  _sync() {
    const n = this._eventEmitter.listenerCount('changed');
    if (n > 0 && !this._timer && isLinux) {
      this._last = this.getMemoryPressureLevel();
      this._timer = setInterval(() => {
        const level = this.getMemoryPressureLevel();
        if (level !== this._last) {
          this._last = level;
          try {
            this.broadcastChange(level);
          } catch (_) {
            /* listener error */
          }
        }
      }, 5000);
      if (this._timer.unref) this._timer.unref();
    } else if (n === 0 && this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  addChangeListener(callback) {
    if (typeof callback !== 'function') return;
    this._eventEmitter.addListener('changed', callback);
    this._sync();
  }

  removeChangeListener(callback) {
    this._eventEmitter.removeListener('changed', callback);
    this._sync();
  }

  removeAllListeners() {
    this._eventEmitter.removeAllListeners();
    this._sync();
  }
}

module.exports = {
  // enums
  MemoryPressureLevel,
  NotificationState,
  StartupTaskState,
  ActivationType,
  // classes
  MemoryPressureMonitor,
  // locale / time
  getUserDefaultLocaleName,
  is24hoursTimeFormat,
  // device / os
  getDeviceInfos,
  getOsBuild,
  getAudioDriverInfo,
  getAudioDeviceVolume,
  isIntelAppSupported,
  // disks
  getDiskInfo,
  getDirectoriesInfo,
  // cpu / memory / processes
  getSystemCpuTicks,
  getSystemCommitInfo,
  getProcessMemoryInfo,
  getProcessPrivateWS,
  getRCProcessIds,
  getAllProcessInfos,
  // signature
  verifySignatureByPublishName,
  // notifications / startup
  getNotificationState,
  getStartupTaskState,
  enableStartupTask,
  disableStartupTask,
  getActivationType,
  // outlook
  isOutlookInstalled,
  isNewOutlook,
  getNewOutlookVersion,
  getClassicOutlookVersion,
  createOutlookMeeting,
  openOutlookCalendar,
  createMailMessage,
};
