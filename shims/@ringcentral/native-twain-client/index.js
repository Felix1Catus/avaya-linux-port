'use strict';
// Linux shim for @ringcentral/native-twain-client.
// The vendor package has no JavaScript entry: it only ships bin/RcAppTwain.exe.
// main.js never require()s it. ScannersServiceWin spawns that executable by
// path (resources/app.asar.unpacked/node_modules/@ringcentral/native-twain-client/bin/RcAppTwain.exe),
// and the scanner service picks ScannersServiceWin only when
// os.platform() === "win32". On Linux the other scanner service is used, so
// this package is never loaded. It exports a frozen descriptor only.
module.exports = Object.freeze({
  available: false,
  platform: 'linux',
});
