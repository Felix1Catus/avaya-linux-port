'use strict';
/**
 * Linux shim for node-mac-permissions.
 * App contract (main.js MacLocalCalendarsController, only when process.platform === 'darwin'):
 *   const { getAuthStatus, askForCalendarAccess } = require('node-mac-permissions');
 *   getAuthStatus('calendar') -> 'authorized'|'denied'|'not determined'|'restricted'|'unknown'
 *   await askForCalendarAccess() -> 'authorized'|'denied'
 * Inert: there is no macOS calendar store on Linux, so access is reported 'denied'
 * (the app then simply does not read local calendars). Never throws / rejects.
 */
// eslint-disable-next-line no-unused-vars
function getAuthStatus(type) {
  return 'denied';
}

function askForCalendarAccess() {
  return Promise.resolve('denied');
}

module.exports = { getAuthStatus, askForCalendarAccess };
