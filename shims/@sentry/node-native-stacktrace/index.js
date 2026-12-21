'use strict';

// Linux shim for @sentry/node-native-stacktrace.
//
// Not referenced by dist/ directly; the only consumer is @sentry/node-native
// (replaced by its own shim in the Linux build). Kept as a safe drop-in for
// anything else that resolves it. Members the real @sentry/node-native uses:
//   registerThread([opts])              (in each watched thread)
//   threadPoll(enabled, state)          (heartbeat from the watched thread)
//   captureStackTrace()                 -> { [threadId]: { frames, ... } }
//   getThreadsLastSeen()                -> { [threadId]: msSinceLastSeen }
// Here no thread is ever tracked, so captures and last-seen maps are empty,
// which the watchdog reads as "nothing blocked".

function registerThread(_options) {}

function threadPoll(_enabled, _state) {}

function captureStackTrace() {
  return {};
}

function getThreadsLastSeen() {
  return {};
}

module.exports = {
  registerThread,
  threadPoll,
  captureStackTrace,
  getThreadsLastSeen,
};
