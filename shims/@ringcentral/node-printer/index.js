'use strict';

// Linux shim for @ringcentral/node-printer (webpack external 72773).
//
// The only use site is main.js PrintersServiceMac: printDirect({data, type,
// printer, success, error}) wrapped in a Promise that rejects through
// `error`. PrintersManager picks a service from {darwin, win32}, so on Linux
// this module is never loaded; printer listing itself goes through
// webContents.getPrintersAsync(). The shim keeps the classic node-printer
// surface and reports every print job as failed.

const TAG = '[linuxshim:@ringcentral/node-printer]';
let warned = false;
function warnOnce() {
  if (warned) return;
  warned = true;
  try { console.warn(TAG, 'native printing is not available on Linux'); } catch (_) { /* ignore */ }
}

function fail(options, what) {
  warnOnce();
  const err = new Error(`${what} is not supported on Linux`);
  const onError = options && typeof options.error === 'function' ? options.error : null;
  if (onError) setImmediate(() => onError(err));
  return undefined;
}

function printDirect(options) {
  return fail(options, 'printDirect');
}

function printFile(options) {
  return fail(options, 'printFile');
}

function getPrinters() { return []; }
function getPrinter(_name) { return null; }
function getPrinterDriverOptions(_name) { return {}; }
function getSelectedPaperSize(_name) { return ''; }
function getDefaultPrinterName() { return undefined; }
function getSupportedPrintFormats() { return []; }
function getSupportedJobCommands() { return []; }
function getJob(_printer, _jobId) { return null; }
function setJob(_printer, _jobId, _command) { return false; }

module.exports = {
  printDirect,
  printFile,
  getPrinters,
  getPrinter,
  getPrinterDriverOptions,
  getSelectedPaperSize,
  getDefaultPrinterName,
  getSupportedPrintFormats,
  getSupportedJobCommands,
  getJob,
  setJob,
};
