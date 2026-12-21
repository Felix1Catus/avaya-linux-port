'use strict';
// Linux implementation of get_win_version (package name @ringcentral/get-win-version), original code.
// main.js: `let cv=require("get_win_version"); cS=n.n(cv);` (default interop -> this object)
// and, only when isWin: `JSON.parse(cS().get_version())`, reading .error and .isServer.
// get_version() therefore returns a JSON string with the same keys
// { major, minor, build, fullVersion, isServer } built from /etc/os-release.

const { readText, buildVersion } = require('./lib/version');

function get_version() {
  try {
    const text = readText('/etc/os-release') || readText('/usr/lib/os-release');
    return JSON.stringify(buildVersion(text));
  } catch (e) {
    return JSON.stringify({ error: String((e && e.message) || e) });
  }
}

module.exports = { get_version };
