'use strict';
// Linux shim for @ringcentral/rcvnc-jupiter-connector.
//
// main.js (RCVNCManager.initConnector) does, lazily on IPC "rcvnc:init":
//   const { EventTypes, JupiterConnectorFactory, setLogger, setSensitive } = require(...)
//   setLogger(logger); this._connector = JupiterConnectorFactory.createConnector(); setSensitive(fn, fn);
// then calls on the connector:
//   off/on(EventTypes.MESSAGE | EventTypes.MESSAGE_TO_JDT | EventTypes.ERROR, fn)
//   init(arg, config)                 (not awaited)
//   send(message)                     (awaited, rejection -> "error" back to the web app)
//   update(payload)                   ("rcvnc:start-to-update-nc")
//   executeUpdateAction(args)         ("rcvnc:execute-update-action")
//   updateNCInfo(data)                ("rcvnc:update-nc-info")
//   release(args)                     (logout / app exit / "rcvnc:release")
//   hasFocusedWindow(meetingList)     (macOS only path, called with ?.)
//   updateUDSClientList(meetingList)  (from MESSAGE_TO_JDT handler)
//
// The vendor package throws "Unsupported platform" from createConnector() on
// Linux. That would leave this._connector undefined and turn later calls into
// TypeErrors. Instead this shim returns an inert connector that never launches
// anything and, on init(), posts the same "initConnector" MESSAGE the vendor
// sends when the meeting host cannot be launched (initState FAILED,
// initResult "LaunchHostFailed"), so the web app gets an explicit failure
// instead of waiting forever. "NCNotExist" is deliberately NOT used: it starts
// the native-client download/update flow.

const { EventEmitter } = require('events');

const TAG = '[linuxshim:rcvnc-jupiter-connector]';
const VERSION = '0.30.3-linuxshim';
let warned = false;
function warnOnce(msg) {
  if (warned) return;
  warned = true;
  try { console.warn(`${TAG} ${msg}`); } catch (_) { /* ignore */ }
}

const EventTypes = Object.freeze({
  MESSAGE: 'message',
  ERROR: 'error',
  MESSAGE_TO_JDT: 'messageToJDT',
});

let logger = console;
let sensitive = (s) => s;
let sensitiveMeetingId = (s) => s;

function setLogger(appLogger) {
  if (appLogger) logger = appLogger;
}
function getLogger() { return logger; }
function setSensitive(nextSensitive, nextSensitiveMeetingId) {
  if (typeof nextSensitive === 'function') sensitive = nextSensitive;
  if (typeof nextSensitiveMeetingId === 'function') sensitiveMeetingId = nextSensitiveMeetingId;
}
function getSensitive() { return sensitive; }
function getSensitiveMeetingId() { return sensitiveMeetingId; }

function log(level, ...args) {
  try {
    if (logger && typeof logger[level] === 'function') logger[level](`${TAG}`, ...args);
  } catch (_) { /* ignore */ }
}

function idleState() {
  return {
    initState: 'IDLE',
    initResult: 'UnKnown',
    updateResult: 'Unknown',
    executeUpdateActionState: 'IDLE',
    executeUpdateActionResult: 'Idle',
    ncAppInfo: null,
  };
}

class LinuxJupiterConnector extends EventEmitter {
  constructor() {
    super();
    this._state = idleState();
  }

  getState() { return { ...this._state }; }

  async init(/* arg, config */) {
    warnOnce('native meeting client (RingCentral Video NC) is not available on Linux; reporting init FAILED');
    this._state = { ...idleState(), initState: 'FAILED', initResult: 'LaunchHostFailed' };
    const message = JSON.stringify({ eventName: 'initConnector', payload: this.getState() });
    // Deliver after the caller returns, like the vendor's async init callback.
    setImmediate(() => {
      try { this.emit(EventTypes.MESSAGE, message); } catch (e) { log('error', 'MESSAGE listener threw', e && e.message); }
    });
  }

  async send(/* message */) {
    const err = new Error('Not connected');
    err.code = 'NC_HOST_IPC_NOT_READY';
    throw err;
  }

  update(/* payload */) { log('info', 'update ignored (no native client on Linux)'); }

  executeUpdateAction(/* args */) { log('info', 'executeUpdateAction ignored (no native client on Linux)'); }

  updateNCInfo(/* data */) { /* nothing to update */ }

  async release(/* args */) { this._state = idleState(); }

  hasFocusedWindow(/* meetingList */) { return false; }

  updateUDSClientList(/* meetingList */) { /* no UDS clients on Linux */ }

  // Never surface the EventEmitter "error" special case as a throw: the ERROR
  // event type is literally "error", and this connector never emits it.
}

class JupiterConnectorFactory {
  static createConnector() {
    if (!JupiterConnectorFactory.connector) {
      log('info', `Jupiter connector version: ${VERSION}`);
      JupiterConnectorFactory.connector = new LinuxJupiterConnector();
    }
    return JupiterConnectorFactory.connector;
  }
}
JupiterConnectorFactory.connector = null;

module.exports = {
  EventTypes,
  JupiterConnectorFactory,
  getLogger,
  getSensitive,
  getSensitiveMeetingId,
  setLogger,
  setSensitive,
};
