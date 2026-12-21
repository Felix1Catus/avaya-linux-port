'use strict';
// Linux implementation of @ringcentral/os-session (original code).
// Consumer: @ringcentral/webAdapter-desktop OSSessionManager, which calls
//   OsSession.on('session-change', fn) / OsSession.off('session-change', fn)
// and main.js forwards fn(state) to the web app as { state }.
// States emitted on Linux: 'WTS_SESSION_LOCK' and 'WTS_SESSION_UNLOCK'
// (same strings as the Windows addon). The vendor package exported {} here,
// which made OSSessionManager.on() throw; these methods never throw.

const { SessionMonitor, STATES } = require('./lib/monitor');

const EVENT = 'session-change';
let monitor = null;
function getMonitor() {
  if (!monitor) monitor = new SessionMonitor();
  return monitor;
}

let warnedBadName = false;
function checkArgs(eventName, listener) {
  if (eventName !== EVENT || typeof listener !== 'function') {
    if (!warnedBadName) {
      warnedBadName = true;
      try {
        console.warn("[linuxshim:os-session] ignoring subscription; possible event names are ['session-change']");
      } catch (_) {
        /* ignore */
      }
    }
    return false;
  }
  return true;
}

const OsSession = {
  on(eventName, listener) {
    try {
      if (checkArgs(eventName, listener)) getMonitor().add(listener);
    } catch (_) {
      /* never throw */
    }
  },
  off(eventName, listener) {
    try {
      if (monitor && checkArgs(eventName, listener)) monitor.remove(listener);
    } catch (_) {
      /* never throw */
    }
  },
};

module.exports = { OsSession, STATES };
