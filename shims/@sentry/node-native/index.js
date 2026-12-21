'use strict';

// Linux shim for @sentry/node-native.
//
// main.js requires it at the TOP LEVEL of the error-reporter module (webpack
// 40393), so require() must succeed or the app cannot boot. Members used:
//   eventLoopBlockIntegration({...opts, staticTags, appRootPath})
//       -> integration pushed into Sentry.init({integrations}); main.js calls
//          .stop() on powerMonitor suspend/lock-screen and .start() on
//          resume/unlock-screen, and filters integrations by .name.
//   pauseEventLoopBlockDetection(), restartEventLoopBlockDetection()
// The real package also exports disableBlockDetectionForCallback.
//
// The real integration needs the native stack-trace addon and a watchdog
// worker; on Linux the integration is inert, so Sentry init proceeds with no
// event-loop-block (ANR) reports from the main process.

const INTEGRATION_NAME = 'ThreadBlocked';

let warned = false;
function warnOnce() {
  if (warned) return;
  warned = true;
  try { console.warn('[linuxshim:@sentry/node-native]', 'event-loop block detection is disabled on Linux'); } catch (_) { /* ignore */ }
}

function eventLoopBlockIntegration(_options) {
  warnOnce();
  return {
    name: INTEGRATION_NAME,
    setupOnce() {},
    setup(_client) {},
    afterAllSetup(_client) {},
    start() {},
    stop() {},
  };
}

function pauseEventLoopBlockDetection() {}

function restartEventLoopBlockDetection() {}

function disableBlockDetectionForCallback(callback) {
  return typeof callback === 'function' ? callback() : undefined;
}

module.exports = {
  eventLoopBlockIntegration,
  pauseEventLoopBlockDetection,
  restartEventLoopBlockDetection,
  disableBlockDetectionForCallback,
};
