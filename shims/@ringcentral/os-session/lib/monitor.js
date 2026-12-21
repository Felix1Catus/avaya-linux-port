'use strict';
// Session lock monitor for Linux. Starts only while someone listens.
// Sources (both optional, either is enough):
//   1. dbus-monitor on the session bus for ScreenSaver.ActiveChanged (push, instant)
//   2. loginctl LockedHint polling every POLL_MS (works on any logind desktop that sets it)

const { createDbusMonitorParser, parseLockedHint } = require('./parsers');

const TAG = '[linuxshim:os-session]';
const POLL_MS = 5000;
const MAX_DBUS_RESTARTS = 3;

const STATES = Object.freeze({
  LOCK: 'WTS_SESSION_LOCK',
  UNLOCK: 'WTS_SESSION_UNLOCK',
});

const warned = new Set();
function warnOnce(key, ...msg) {
  if (warned.has(key)) return;
  warned.add(key);
  try {
    console.warn(TAG, ...msg);
  } catch (_) {
    /* ignore */
  }
}

let childProcess = null;
function cp() {
  if (!childProcess) childProcess = require('child_process');
  return childProcess;
}

class SessionMonitor {
  constructor(opts = {}) {
    this.listeners = new Set();
    this.locked = null;
    this.child = null;
    this.timer = null;
    this.dbusRestarts = 0;
    this.dbusSeen = false;
    this.loginctlDisabled = false;
    this.loginctlFailures = 0;
    this.platform = opts.platform || process.platform;
    this.pollMs = opts.pollMs || POLL_MS;
    this._onExit = () => this.stop();
  }

  add(fn) {
    if (typeof fn !== 'function') return;
    this.listeners.add(fn);
    if (this.listeners.size === 1) this.start();
  }

  remove(fn) {
    this.listeners.delete(fn);
    if (this.listeners.size === 0) this.stop();
  }

  emit(state) {
    for (const fn of Array.from(this.listeners)) {
      try {
        fn(state);
      } catch (_) {
        /* a listener must not break the monitor */
      }
    }
  }

  /**
   * Feed an observed lock state; emits only on transitions.
   * A polled state (default) is a level: the first one is only a baseline.
   * A signal (ActiveChanged) is itself a transition, so a lock signal is
   * emitted even before any baseline exists (no LockedHint on this system).
   */
  setLocked(locked, isSignal = false) {
    if (locked !== true && locked !== false) return;
    if (this.locked === null && !(isSignal && locked)) {
      this.locked = locked;
      return;
    }
    if (locked === this.locked) return;
    this.locked = locked;
    this.emit(locked ? STATES.LOCK : STATES.UNLOCK);
  }

  start() {
    if (this.platform !== 'linux') {
      warnOnce('platform', 'session monitoring is only implemented on Linux; no events will fire');
      return;
    }
    try {
      process.once('exit', this._onExit);
    } catch (_) {
      /* ignore */
    }
    this.startDbus();
    this.startPoll();
  }

  stop() {
    try {
      process.removeListener('exit', this._onExit);
    } catch (_) {
      /* ignore */
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.child) {
      const c = this.child;
      this.child = null;
      try {
        c.kill();
      } catch (_) {
        /* ignore */
      }
    }
    this.locked = null;
  }

  startDbus() {
    if (this.child) return;
    let child;
    try {
      child = cp().spawn('dbus-monitor', ['--session', "type='signal',member='ActiveChanged'"], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch (e) {
      warnOnce('dbus-spawn', 'dbus-monitor unavailable:', e && e.message);
      return;
    }
    this.child = child;
    const feed = createDbusMonitorParser();
    let buf = '';
    child.on('error', (e) => {
      warnOnce('dbus-error', 'dbus-monitor unavailable (lock events via loginctl only):', e && e.message);
      if (this.child === child) this.child = null;
    });
    child.on('exit', () => {
      if (this.child !== child) return; // stopped on purpose
      this.child = null;
      if (this.listeners.size > 0 && this.dbusRestarts < MAX_DBUS_RESTARTS) {
        this.dbusRestarts += 1;
        const t = setTimeout(() => this.listeners.size > 0 && this.startDbus(), 30000);
        if (t.unref) t.unref();
      }
    });
    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          const state = feed(line);
          if (state !== null) {
            this.dbusSeen = true; // dbus is authoritative from now on (avoids flapping with LockedHint)
            this.setLocked(state, true);
          }
        }
        if (buf.length > 65536) buf = '';
      });
    }
    if (child.unref) child.unref();
    if (child.stdout && child.stdout.unref) child.stdout.unref();
  }

  startPoll() {
    if (this.timer || this.loginctlDisabled) return;
    const tick = () => this.pollOnce();
    tick();
    this.timer = setInterval(tick, this.pollMs);
    if (this.timer.unref) this.timer.unref();
  }

  pollOnce() {
    if (this.loginctlDisabled) return;
    // While dbus-monitor is running and has delivered a signal it is the only
    // source; do not spawn loginctl every POLL_MS for a result that is ignored.
    if (this.dbusSeen && this.child) return;
    const session = process.env.XDG_SESSION_ID || 'auto';
    try {
      cp().execFile(
        'loginctl',
        ['show-session', session, '-p', 'LockedHint', '--value'],
        { timeout: 2000, windowsHide: true },
        (err, stdout) => {
          if (err) {
            this.loginctlFailures += 1;
            // ENOENT: no loginctl. Repeated failures: no logind session for this
            // process (WSL, some SSH/X setups). Either way stop spawning it.
            if (err.code === 'ENOENT' || this.loginctlFailures >= 3) {
              this.loginctlDisabled = true;
              if (this.timer) {
                clearInterval(this.timer);
                this.timer = null;
              }
              warnOnce(
                'loginctl',
                err.code === 'ENOENT'
                  ? 'loginctl not found (lock events via dbus-monitor only)'
                  : 'no logind session LockedHint available (lock events via dbus-monitor only)'
              );
            }
            return;
          }
          this.loginctlFailures = 0;
          if (this.listeners.size === 0) return;
          if (this.dbusSeen && this.child) return;
          this.setLocked(parseLockedHint(String(stdout)));
        }
      );
    } catch (_) {
      /* ignore */
    }
  }
}

module.exports = { SessionMonitor, STATES };
