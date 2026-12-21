'use strict';
// Linux shim for @ringcentral/native-sip-client.
//
// main.js (SipClientManager) does, at module load:
//   const { factory, SIP_CLIENT_EVENT_TYPE, SIP_CLIENT_MESSAGE_TYPE } = require(...)
// and on IPC "sip-client.start":
//   client = factory({ moduleRootPath, pathToLogsFolder, appLogger });
//   client.on(SIP_CLIENT_EVENT_TYPE, sendMsg);
//   await client.start();
//   if (client.status() === 'not started') throw Error(SIP_CLIENT_MESSAGE_TYPE.SPE003);
//
// There is no native SIP media engine on Linux. This shim behaves exactly like
// the Windows package does when its executable cannot be spawned: start()
// resolves, status() stays "not started", and a "Cannot start process"
// (SPE-003, level "error") message is emitted asynchronously. The process is
// never "spawned", so nothing restarts it.

const { EventEmitter } = require('events');

const TAG = '[linuxshim:native-sip-client]';
let warned = false;
function warnOnce(msg) {
  if (warned) return;
  warned = true;
  try { console.warn(`${TAG} ${msg}`); } catch (_) { /* ignore */ }
}

const SIP_CLIENT_EVENT_TYPE = 'sipClientMessage';

const SIP_CLIENT_EVENT_LEVEL = Object.freeze({
  ERROR: 'error',
  WARNING: 'warning',
  INFO: 'info',
});

// Known message-type codes keep their real wire values ("SPE-003" etc.) because
// main.js forwards Error(SIP_CLIENT_MESSAGE_TYPE.SPE003).message to the web app.
// Any other key resolves to its own name so an unexpected lookup never yields
// undefined.
const KNOWN_MESSAGE_TYPES = Object.freeze({
  SPE000: 'SPE-000',
  SPE001: 'SPE-001',
  SPE002: 'SPE-002',
  SPE003: 'SPE-003',
  SPE004: 'SPE-004',
  SPE005: 'SPE-005',
  SPE006: 'SPE-006',
  SPE007: 'SPE-007',
});

const SIP_CLIENT_MESSAGE_TYPE = new Proxy(KNOWN_MESSAGE_TYPES, {
  get(target, prop) {
    if (typeof prop !== 'string') return target[prop];
    if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
    return prop;
  },
});

const SIP_CLIENT_MESSAGE = Object.freeze({
  STARTED: 'Process is started successfully',
  FINISHED: 'Process is finished successfully',
  UNEXPECTED_ERR: 'Unexpected error',
  CANNOT_START: 'Cannot start process',
  CANNOT_FINISH: 'Cannot kill process',
  TERMINATED: 'Process is terminated',
  ABORTED: 'Process is aborted',
  FINISHED_ITSELF: 'Process is finished itself',
});

const PROCESS_NAME = 'RcAppSipMedia';
const NOT_STARTED = 'not started';

function callLogger(logger, level, ...args) {
  try {
    if (logger && typeof logger[level] === 'function') logger[level](...args);
  } catch (_) { /* logging must never break the caller */ }
}

class LinuxSipClient extends EventEmitter {
  constructor(options) {
    super();
    const opts = options || {};
    this._logger = opts.appLogger;
  }

  name() { return PROCESS_NAME; }

  pid() { return ''; }

  status() { return NOT_STARTED; }

  async start() {
    callLogger(this._logger, 'info', `${PROCESS_NAME} tries to start`);
    warnOnce('native SIP media engine is not available on Linux; the web app should use its WebRTC softphone');
    const payload = {
      type: KNOWN_MESSAGE_TYPES.SPE003,
      message: SIP_CLIENT_MESSAGE.CANNOT_START,
      level: SIP_CLIENT_EVENT_LEVEL.ERROR,
      description: `spawn ${PROCESS_NAME} ENOENT`,
    };
    callLogger(this._logger, 'error', `${PROCESS_NAME} error: ${payload.description}`);
    // Emitted after start() has settled, like a child-process "error" event.
    setImmediate(() => {
      try { this.emit(SIP_CLIENT_EVENT_TYPE, payload); } catch (e) {
        callLogger(this._logger, 'error', `${TAG} listener threw`, e && e.message);
      }
    });
  }

  async stop() {
    callLogger(this._logger, 'warn', `${PROCESS_NAME} is not started but tries to stop`);
  }

  async pause() { return this.stop(); }

  async resume() { return this.start(); }

  async mute() { /* no media engine: nothing to mute */ }

  kill() { /* no child process */ }
}

const factory = (options) => new LinuxSipClient(options);

const publicApi = Object.freeze({
  async mute() { /* no-op, same as the vendor package */ },
});

module.exports = {
  SIP_CLIENT_EVENT_LEVEL,
  SIP_CLIENT_EVENT_TYPE,
  SIP_CLIENT_MESSAGE,
  SIP_CLIENT_MESSAGE_TYPE,
  factory,
  publicApi,
};
