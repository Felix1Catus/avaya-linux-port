'use strict';
// Linux shim for @ringcentral/aura-plugin.
//
// main.js (AuraPluginManager) does, at module load:
//   const { factory } = require(...)
// and on IPC "aura-plugin.start":
//   plugin = factory({ moduleRootPath, appLogger, startOptions });
//   plugin.onStatusChange(cb);           // cb(newStatus, oldStatus, payload) -> IPC "aura-plugin.status_change"
//   await plugin.start();
//   return { auraPort: plugin.auraPort() };
// "aura-plugin.stop"       -> await plugin.stop()
// "aura-plugin.get_status" -> plugin.status() ?? "IDLE"
// It also logs plugin.status(), plugin.pid(), plugin.name().
//
// The AuraPlugin helper is a Windows .NET executable. On Linux this shim acts
// like the vendor package when the executable cannot be spawned: status goes
// STARTING -> IDLE with { unavailableReason: "FAILED_TO_START" } and start()
// rejects with "start failed, reason: FAILED_TO_START". The vendor's three
// 1-second retries are skipped because they cannot succeed.

const TAG = '[linuxshim:aura-plugin]';
let warned = false;
function warnOnce(msg) {
  if (warned) return;
  warned = true;
  try { console.warn(`${TAG} ${msg}`); } catch (_) { /* ignore */ }
}

const AURA_PLUGIN_STATUS = Object.freeze({
  IDLE: 'IDLE',
  STARTING: 'STARTING',
  STARTED: 'STARTED',
  STOPPING: 'STOPPING',
  RECOVERING: 'RECOVERING',
});

const AURA_PLUGIN_UNAVAILABLE_REASON = Object.freeze({
  FAILED_TO_START: 'FAILED_TO_START',
  TERMINATED_UNEXPECTEDLY: 'TERMINATED_UNEXPECTEDLY',
  OTHERS: 'OTHERS',
});

function callLogger(logger, level, ...args) {
  try {
    if (logger && typeof logger[level] === 'function') logger[level](...args);
  } catch (_) { /* ignore */ }
}

class LinuxAuraPlugin {
  constructor(options) {
    const opts = options || {};
    this._logger = opts.appLogger;
    this._status = AURA_PLUGIN_STATUS.IDLE;
    this._unavailableReason = undefined;
    this._listeners = new Set();
  }

  name() { return 'AuraPlugin'; }

  pid() { return ''; }

  status() { return this._status; }

  auraPort() { return undefined; }

  unavailableReason() { return this._unavailableReason; }

  onStatusChange(listener) {
    if (typeof listener === 'function') this._listeners.add(listener);
  }

  offStatusChange(listener) {
    this._listeners.delete(listener);
  }

  _enterStatus(next, payload) {
    const prev = this._status;
    if (prev === next) return;
    this._status = next;
    for (const listener of Array.from(this._listeners)) {
      try {
        listener(next, prev, payload);
      } catch (e) {
        callLogger(this._logger, 'error', `${TAG} status listener error`, e && e.message);
      }
    }
  }

  async start() {
    if (this._status === AURA_PLUGIN_STATUS.STARTING
      || this._status === AURA_PLUGIN_STATUS.STARTED
      || this._status === AURA_PLUGIN_STATUS.RECOVERING) {
      return;
    }
    warnOnce('AuraPlugin is a Windows-only helper; reporting FAILED_TO_START');
    this._enterStatus(AURA_PLUGIN_STATUS.STARTING);
    this._unavailableReason = AURA_PLUGIN_UNAVAILABLE_REASON.FAILED_TO_START;
    this._enterStatus(AURA_PLUGIN_STATUS.IDLE, { unavailableReason: this._unavailableReason });
    throw new Error(`start failed, reason: ${this._unavailableReason}`);
  }

  async stop() {
    this._enterStatus(AURA_PLUGIN_STATUS.STOPPING);
    this._enterStatus(AURA_PLUGIN_STATUS.IDLE);
  }

  async pause() { return this.stop(); }

  async resume() {
    // Vendor resume() fires start() without awaiting it; never surface an
    // unhandled rejection from here.
    this.start().catch(() => {});
  }

  kill() { this.stop().catch(() => {}); }
}

const factory = (options) => new LinuxAuraPlugin(options);

module.exports = {
  AURA_PLUGIN_STATUS,
  AURA_PLUGIN_UNAVAILABLE_REASON,
  factory,
};
