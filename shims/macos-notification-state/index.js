'use strict';
/**
 * Linux shim for macos-notification-state.
 * App contract (main.js isSystemDND, only when isMac):
 *   const { getDoNotDisturb } = require('macos-notification-state'); return getDoNotDisturb();
 * Inert: Do-Not-Disturb is reported off.
 */
function getDoNotDisturb() {
  return false;
}

module.exports = { getDoNotDisturb };
