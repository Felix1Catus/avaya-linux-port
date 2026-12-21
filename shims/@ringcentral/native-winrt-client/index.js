'use strict';
// Linux shim for @ringcentral/native-winrt-client.
// The vendor package has no JavaScript entry: it only ships dist/WinRtWrapper.exe.
// main.js never require()s it. ScannersServiceWin spawns that executable by
// path (resources/app.asar.unpacked/node_modules/@ringcentral/native-winrt-client/dist/WinRtWrapper.exe),
// and the scanner service picks ScannersServiceWin only when
// os.platform() === "win32". On Linux the other scanner service is used, so
// this package is never loaded. It exports a frozen descriptor only.
module.exports = Object.freeze({
  available: false,
  platform: 'linux',
});
