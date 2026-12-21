'use strict';

// Linux shim for @ringcentral/printer-driver (installs the Windows
// "print to fax" printer driver).
//
// main.js PrinterDriverServiceWin only requires this when x.O.isWin, and uses
//   PrinterDriverInstaller?.install(brand, exePath, logsPath)   (awaited, try/catch -> FAILED)
//   PrinterDriverInstaller?.uninstall(brand, logsPath)          (awaited, try/catch -> FAILED)
//   PrinterDriverInstaller && await PrinterDriverInstaller.hasInstalled(brand)
// The vendor package exports an instance (or null off Windows). Here it is an
// inert instance: nothing is installed, install/uninstall reject the way the
// vendor does when its installer cannot start.

const TAG = '[linuxshim:@ringcentral/printer-driver]';
let warned = false;
function warnOnce() {
  if (warned) return;
  warned = true;
  try { console.warn(TAG, 'the fax printer driver is Windows-only; not installed on Linux'); } catch (_) { /* ignore */ }
}

class PrinterDriverInstaller {
  async install(_brand, _appPath, _logsPath) {
    warnOnce();
    throw new Error('Failed to start driver installer: not supported on Linux');
  }

  async hasInstalled(_brand) {
    return false;
  }

  async uninstall(_brand, _logsPath) {
    warnOnce();
    throw new Error('Failed to start driver uninstaller: not supported on Linux');
  }
}

module.exports = {
  PrinterDriverInstaller: new PrinterDriverInstaller(),
};
