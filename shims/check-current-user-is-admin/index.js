'use strict';
// Linux implementation of check-current-user-is-admin (original code).
// main.js: currentUserIsAdmin() inside try/catch, used by hasLocalAccess().
// "Admin" on Linux = running as root.

function currentUserIsAdmin() {
  try {
    return typeof process.getuid === 'function' && process.getuid() === 0;
  } catch (_) {
    return false;
  }
}

module.exports = { currentUserIsAdmin };
