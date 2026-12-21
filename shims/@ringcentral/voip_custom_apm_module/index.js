'use strict';
// Linux shim for @ringcentral/voip_custom_apm_module.
// The vendor folder has no package.json and no JavaScript: it holds the
// Windows noise-suppression library (voip_custom_apm_c_api.dll + Krisp/ONNX
// DLLs) that the custom Avaya Cloud Electron binary loads natively
// (third_party/voip_custom_apm in Chromium). Neither main.js nor the preload
// scripts reference it. Stock Linux Electron has no such hook, so this package
// only exists to keep the folder layout; it exports a frozen descriptor.
module.exports = Object.freeze({
  available: false,
  platform: 'linux',
});
