'use strict';

// Linux shim for @ringcentral/osx-scanner (macOS scanner bridge).
//
// No file in dist/ of this build requires it: on macOS it is used by the
// forked scripts/scanners/<command>.js helpers, which are not shipped in the
// Windows package. Those helpers are forked with the command names below, so
// the shim offers the same names and reports "no scanners / unsupported".

const TAG = '[linuxshim:@ringcentral/osx-scanner]';
let warned = false;
function unsupported(what) {
  if (!warned) {
    warned = true;
    try { console.warn(TAG, 'scanning through osx-scanner is not available on Linux'); } catch (_) { /* ignore */ }
  }
  return Promise.reject(new Error(`${what} is not supported on Linux`));
}

module.exports = {
  isSupported: false,
  getList: async () => [],
  getScannersList: async () => [],
  getSupportedSources: async (_id) => ({}),
  getSourceOptions: (_id, _source) => unsupported('getSourceOptions'),
  scan: (_id, _settings) => unsupported('scan'),
  cancel: async () => false,
};
