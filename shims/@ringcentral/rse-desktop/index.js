'use strict';

// Linux shim for @ringcentral/rse-desktop (RingCentral Rooms SDK: proximity
// room discovery over BLE/ultrasound, room sharing, control room).
//
// main.js RSEService (lazy getter `rse`, inside try/catch) does
//   new RSESDK(); sdk.initSDK();
// and later constructs, from the module object:
//   new pairingCode({onQueryPairCodeSetting})          -> queryPairCodeSetting(cb), validPairCode(code)
//   new RoomsConnection({onUpdateState, onRoomsListUpdate, onConnectionStateChange})
//        -> findRooms, stopFindRooms, connectRoom(id, cb), disconnectRoom,
//           apiVersionCompareJupiter(id), getProximityStatus, getAuthorization,
//           setAdvertisingInfoProvider(a, b), clearAdvertisingInfoProvider
//   new proximityShare({...})                          -> startSharing(cb), stopSharing
//   new controlRoom({...})                             -> joinMeetingWithOptions(o, cb),
//                                                          queryUpcomingEvent(cb), queryMeetingStatus(cb), destroy
//   new LogFile()                                      -> writeFlush(cb)
// plus sdk.setUserInfo / clearUserInfo / enableSensitiveLogging / unInitSDK.
//
// RSEService.dispose() runs at app exit and calls several of these whenever
// initSDK succeeded, so every one must exist. Here they all exist and do
// nothing: no rooms are ever found, connecting a room reports failure, the
// proximity channel reports UNSUPPORTED.

const TAG = '[linuxshim:@ringcentral/rse-desktop]';

const ProximityStatus = { POWERED_OFF: 0, POWERED_ON: 1, RESETTING: 2, UNAUTHORIZED: 3, UNKNOWN: 4, UNSUPPORTED: 5 };
const BLEAuthorization = { AuthorizationNotDetermined: 0, AuthorizationRestricted: 1, AuthorizationDenied: 2, AuthorizationAllowedAlways: 3 };
const RoomsListSortType = { RSSI: 0, TIME: 1 };
const EServerApiVersion = { SAME: 0, ASCENDING: 1, DESCENDING: 2, FAIL: 4 };

let warned = false;
function warnOnce() {
  if (warned) return;
  warned = true;
  try { console.warn(TAG, 'Rooms SDK is not available on Linux; room discovery and sharing are disabled'); } catch (_) { /* ignore */ }
}

function later(cb, ...args) {
  if (typeof cb !== 'function') return;
  setImmediate(() => {
    try { cb(...args); } catch (err) {
      try { console.warn(TAG, 'callback threw:', err && err.message); } catch (_) { /* ignore */ }
    }
  });
}

class RSESDK {
  initSDK() { warnOnce(); return true; }
  unInitSDK() {}
  setUserInfo(_userInfo) {}
  clearUserInfo() {}
  enableSensitiveLogging(_enabled) {}
}

class RoomsConnection {
  constructor(callback) { this._callback = callback || {}; }
  findRooms(_featureFlag, _sortType) { warnOnce(); return false; }
  stopFindRooms() {}
  setAdvertisingInfoProvider(_accountProvider, _searchHandler) {}
  clearAdvertisingInfoProvider() {}
  // Report "connection failed" so the caller stops waiting instead of timing out.
  connectRoom(_roomId, callback) { warnOnce(); later(callback, false); }
  disconnectRoom() {}
  apiVersionCompareJupiter(_roomId) { return EServerApiVersion.FAIL; }
  getProximityStatus() { return ProximityStatus.UNSUPPORTED; }
  getAuthorization() { return BLEAuthorization.AuthorizationRestricted; }
}

class pairingCode {
  constructor(callback) { this._callback = callback || {}; }
  destroy() {}
  queryPairCodeSetting(callback) { later(callback, false); }
  validPairCode(_code) { return false; }
  isPairCodeSettingEnable() { return false; }
  showPairCode(_show, _callback) {}
}

class proximityShare {
  constructor(callback) { this._callback = callback || {}; }
  // Sharing never starts on Linux, so the "started" callback is not called.
  startSharing(_callback) { warnOnce(); }
  stopSharing() {}
  getMeetUrl() { return ''; }
}

class controlRoom {
  constructor(callback) { this._callback = callback || {}; }
  destroy() {}
  joinMeetingWithOptions(_joinOptions, _callback) {}
  queryUpcomingEvent(_callback) {}
  queryMeetingStatus(_callback) {}
}

class LogFile {
  writeFlush(callback) { later(callback, false); }
  log() {}
  info() {}
  warn() {}
  error() {}
  debug() {}
  scope() { return this; }
}

const settings = { ProximityStatus, BLEAuthorization, RoomsListSortType, EServerApiVersion };

module.exports = {
  settings,
  RSESDK,
  pairingCode,
  proximityShare,
  RoomsConnection,
  LogFile,
  controlRoom,
};
