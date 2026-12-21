'use strict';
// Linux shim for @ringcentral/voip-media-client.
//
// main.js (VoipNCManager) requires this package at TOP LEVEL (plain require,
// not via a lazy webpack id) and uses it through webpack's default-export
// helper, so the default export and the module object must be the same
// singleton manager. Used members:
//   VOIP_MEDIA_CLIENT_EVENT.PROCESS_STATUS_CHANGED      (named export)
//   init({ pathToDataFolder, pathToUserDataFolder, pathToPackageFolder, sentryEnv, logger })
//   on/off(PROCESS_STATUS_CHANGED, fn)                   -> IPC "voipnc:process-status-changed"
//   start()   -> { secretKey }   ("voipnc:start")
//   stop()    -> { success }     ("voipnc:stop")
//   dispose() (app exit)
//   getLogFolder()               (GET_LOGS_PATH)
//   extractDeepvqeModel(dir)     ("voipnc:extract-deepvqe")
//   getSecretKey()               ("voipnc:get-secret-key")
//
// There is no RCVoIPMediaClient binary on Linux. start() behaves like the
// vendor code when spawn fails with ENOENT: it emits
// { status: "error", payload: { message, name, code: "ENOENT" } } and rejects.

const { EventEmitter } = require('events');
const path = require('path');

const TAG = '[linuxshim:voip-media-client]';
let warned = false;
function warnOnce(msg) {
  if (warned) return;
  warned = true;
  try { console.warn(`${TAG} ${msg}`); } catch (_) { /* ignore */ }
}

const VOIP_MEDIA_CLIENT_EVENT = Object.freeze({
  PROCESS_STATUS_CHANGED: 'process-status-changed',
});

const APP_DATA_DIR = 'RCVoIPMediaClient';
const PROCESS_ERROR_MESSAGE = 'VoIP Media Client process error';

function requireString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${field} is required`);
  }
  return value;
}

class VoipMediaClientManager extends EventEmitter {
  constructor() {
    super();
    this.options = null;
    this.state = null;
    this._logger = null;
  }

  _log(level, ...args) {
    try {
      const l = this._logger;
      if (l && typeof l[level] === 'function') l[level](...args);
    } catch (_) { /* ignore */ }
  }

  init(options) {
    const o = options || {};
    this.options = {
      pathToDataFolder: requireString(o.pathToDataFolder, 'pathToDataFolder'),
      pathToPackageFolder: requireString(o.pathToPackageFolder, 'pathToPackageFolder'),
      ...(o.pathToUserDataFolder ? { pathToUserDataFolder: String(o.pathToUserDataFolder) } : {}),
      sentryEnv: o.sentryEnv,
      logger: o.logger,
    };
    this._logger = o.logger || null;
    this._log('info', 'VoIP Media Client initialized (Linux shim: native client unavailable)');
  }

  _getOptions() {
    if (!this.options) {
      throw new Error('VoIP Media Client is not initialized. Please call init first.');
    }
    return this.options;
  }

  getLogFolder() {
    return path.join(this._getOptions().pathToDataFolder, APP_DATA_DIR, 'log');
  }

  start() {
    return new Promise((resolve, reject) => {
      let err;
      try {
        this._getOptions();
        warnOnce('native VoIP media client is not available on Linux; start() reports ENOENT');
        err = new Error('spawn RCVoIPMediaClient ENOENT');
        err.code = 'ENOENT';
        err.errno = -2;
        err.syscall = 'spawn RCVoIPMediaClient';
      } catch (e) {
        err = e;
      }
      this.state = null;
      const payload = { message: PROCESS_ERROR_MESSAGE, name: err.name || 'Error' };
      if (typeof err.code === 'string') payload.code = err.code;
      try {
        this.emit(VOIP_MEDIA_CLIENT_EVENT.PROCESS_STATUS_CHANGED, { status: 'error', payload });
      } catch (e) {
        this._log('error', `${TAG} listener threw`, e && e.message);
      }
      this._log('error', 'Failed to start VoIP Media Client process', payload);
      reject(err);
    });
  }

  async stop() {
    this._log('info', 'VoIP Media Client stop requested');
    return { success: true };
  }

  async dispose() {
    this.state = null;
    this.options = null;
    this._logger = null;
    return { success: true };
  }

  getSecretKey() {
    throw new Error('VoIP Media Client is not running. Please call start first.');
  }

  extractDeepvqeModel(/* pathToUserDataFolder */) {
    // The model is only consumed by the native client, which does not exist here.
  }

  hasRunningProcess() { return false; }
}

function createVoipMediaClientManager() {
  return new VoipMediaClientManager();
}

const defaultManager = createVoipMediaClientManager();
defaultManager.default = defaultManager;
defaultManager.VOIP_MEDIA_CLIENT_EVENT = VOIP_MEDIA_CLIENT_EVENT;
defaultManager.VoipMediaClientManager = VoipMediaClientManager;
defaultManager.createVoipMediaClientManager = createVoipMediaClientManager;
Object.defineProperty(defaultManager, '__esModule', { value: true });

module.exports = defaultManager;
