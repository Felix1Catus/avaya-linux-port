'use strict';
// Pure parsers for lock-state sources (testable on any OS).

/**
 * Returns a line-fed parser for `dbus-monitor --session "type='signal',member='ActiveChanged'"`.
 * Each call with one output line returns true (locked), false (unlocked) or null (no state yet).
 *
 * Covers org.freedesktop.ScreenSaver (KDE, LXQt, XFCE >= 4.18), org.gnome.ScreenSaver
 * (GNOME, Budgie, Unity), org.cinnamon.ScreenSaver, org.mate.ScreenSaver, org.xfce.ScreenSaver.
 */
function createDbusMonitorParser() {
  let pending = false;
  return function feed(line) {
    if (typeof line !== 'string') return null;
    if (/^signal\b/.test(line)) {
      pending = /interface=[\w.]*ScreenSaver;/.test(line) && /member=ActiveChanged\b/.test(line);
      return null;
    }
    if (pending) {
      const m = /^\s*boolean\s+(true|false)\s*$/.exec(line);
      if (m) {
        pending = false;
        return m[1] === 'true';
      }
    }
    return null;
  };
}

/** `loginctl show-session <id> -p LockedHint --value` -> true/false/null */
function parseLockedHint(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim().replace(/^LockedHint=/, '');
  if (t === 'yes') return true;
  if (t === 'no') return false;
  return null;
}

module.exports = { createDbusMonitorParser, parseLockedHint };
