'use strict';
// Linux implementation of @ringcentral/vdi-detect (original code).
// main.js (VdiDetectController) calls requestInfo(callback) where
//   callback(vdi: string, details: string)
// vdi === 'Error' rejects with Error(details); any other value is stored as
// { vdi, details } and crashReporter.setVDIDetect(!!vdi) is called. details is
// JSON.parse'd (when possible) for logging. On Linux we report "no VDI".

const VdiResult = Object.freeze({
  NONE: '',
  ERROR: 'Error',
  CITRIX: 'Citrix',
  VMWARE: 'VMware',
  RDP: 'RDP',
});

function requestInfo(callback) {
  if (typeof callback !== 'function') return;
  // The native addon answers asynchronously; keep that ordering.
  setImmediate(() => {
    try {
      callback(VdiResult.NONE, JSON.stringify({ platform: process.platform }));
    } catch (_) {
      /* caller errors must not surface here */
    }
  });
}

module.exports = { requestInfo, VdiResult };
