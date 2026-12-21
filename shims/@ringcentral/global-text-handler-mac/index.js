'use strict';
/**
 * Linux shim for @ringcentral/global-text-handler-mac: an alias of the
 * global-text-handler shim. Both packages sit side by side in
 * node_modules/@ringcentral/ (and in shims/@ringcentral/), so a relative
 * sibling require resolves in the repacked asar and in tests alike.
 * If the sibling is missing we fall back to inert members (never throw).
 */
let impl = null;
try {
  // eslint-disable-next-line global-require
  impl = require('../global-text-handler');
} catch (_) {
  impl = null;
}

module.exports = {
  findHighlightedText: () => {
    try { return impl ? impl.findHighlightedText() : ''; } catch (_) { return ''; }
  },
  getLastError: () => {
    try { return impl ? impl.getLastError() : ''; } catch (_) { return ''; }
  },
};
