'use strict';
/**
 * Linux shim for windows-quiet-hours.
 * App contract (main.js isSystemDND, only when isWin):
 *   const { getIsQuietHours } = require('windows-quiet-hours'); getIsQuietHours() || ...
 * Always false: quiet hours are a Windows concept (a Linux DND adapter is planned separately).
 */
function getIsQuietHours() {
  return false;
}

module.exports = { getIsQuietHours };
