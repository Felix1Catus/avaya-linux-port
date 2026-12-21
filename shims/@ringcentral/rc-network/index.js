'use strict';
// Linux implementation of @ringcentral/rc-network (original code).
// main.js uses only:
//   require('@ringcentral/rc-network').NetworkHelper.getPlatformNetworkInfo({
//     logger, callbackWhenLocationPermissionChange, useNativeOnWin, targetDomain, currentVPNName })
// and reads hostIp / ssid / bssid / macAddress / netType (+ netmask) from the result.
// The vendor package returns {} on Linux; this returns real data and falls back to {}.

const os = require('os');
const fs = require('fs');
const path = require('path');
const P = require('./lib/parsers');

const TAG = '[linuxshim:rc-network]';
const warned = new Set();
function warnOnce(key, ...msg) {
  if (warned.has(key)) return;
  warned.add(key);
  try {
    console.warn(TAG, ...msg);
  } catch (_) {
    /* ignore */
  }
}

let childProcess = null;
function run(cmd, args, timeout = 2500) {
  return new Promise((resolve) => {
    try {
      if (!childProcess) childProcess = require('child_process');
      childProcess.execFile(
        cmd,
        args,
        { timeout, windowsHide: true, env: Object.assign({}, process.env, { LC_ALL: 'C', LANG: 'C' }) },
        (err, stdout) =>
          resolve({ ok: !err, stdout: String(stdout || ''), missing: !!(err && err.code === 'ENOENT') })
      );
    } catch (_) {
      resolve({ ok: false, stdout: '', missing: true });
    }
  });
}

async function readText(p) {
  try {
    return await fs.promises.readFile(p, 'utf8');
  } catch (_) {
    return null;
  }
}

async function exists(p) {
  try {
    await fs.promises.access(p);
    return true;
  } catch (_) {
    return false;
  }
}

function safeLog(logger, level, ...args) {
  try {
    if (logger && typeof logger[level] === 'function') logger[level](...args);
  } catch (_) {
    /* ignore */
  }
}

/** sysfs facts of one interface: { wireless, type, devtype, tunFlags } */
async function ifaceFacts(iface) {
  const base = path.join('/sys/class/net', iface);
  const [wireless, phy, type, uevent, tunFlags] = await Promise.all([
    exists(path.join(base, 'wireless')),
    exists(path.join(base, 'phy80211')),
    readText(path.join(base, 'type')),
    readText(path.join(base, 'uevent')),
    exists(path.join(base, 'tun_flags')),
  ]);
  return {
    wireless: wireless || phy,
    type: type ? type.trim() : '',
    devtype: P.parseUeventDevtype(uevent),
    tunFlags,
  };
}

/**
 * Tunnel interfaces NetworkManager knows about (wireguard/tun/ip-tunnel connections),
 * plus the device of a non-plugin connection named currentVPNName.
 */
async function nmVpnDevices(currentVPNName) {
  const r = await run('nmcli', ['-t', '-f', 'NAME,TYPE,DEVICE', 'connection', 'show', '--active']);
  if (!r.ok) return [];
  return P.vpnDevicesFromNmcli(r.stdout, currentVPNName);
}

/** Interface names that sysfs shows to be tunnels (tun/tap, WireGuard, IP tunnels), whatever their name. */
async function sysfsTunnels(names) {
  const flags = await Promise.all(
    names.map(async (n) => {
      try {
        return P.isTunnelSysfs(await ifaceFacts(n));
      } catch (_) {
        return false;
      }
    })
  );
  return names.filter((_, i) => flags[i]);
}

async function wifiInfo(iface) {
  const nm = await run('nmcli', ['-t', '-f', 'ACTIVE,SSID,BSSID,DEVICE', 'device', 'wifi', 'list', '--rescan', 'no']);
  if (nm.ok) {
    const w = P.parseNmcliWifi(nm.stdout, iface);
    if (w && (w.ssid || w.bssid)) return w;
  }
  const iw = await run('iw', ['dev', iface, 'link']);
  if (iw.ok) {
    const w = P.parseIwLink(iw.stdout);
    if (w) return w;
  }
  if (nm.missing && iw.missing) warnOnce('wifi-cli', 'neither nmcli nor iw found; ssid/bssid unavailable');
  return null;
}

async function linuxNetworkInfo(options) {
  const logger = options && options.logger;
  const ifaces = os.networkInterfaces() || {};
  const routes = P.parseDefaultRoutes(await readText('/proc/net/route'));
  const candidates = Array.from(new Set(routes.map((r) => r.iface).concat(Object.keys(ifaces)))).filter(
    (n) => !P.isVirtualIface(n)
  );
  const [vpnDevices, tunnels] = await Promise.all([
    nmVpnDevices(options && options.currentVPNName),
    sysfsTunnels(candidates),
  ]);
  const excluded = vpnDevices
    .concat(tunnels)
    .concat(options && options.currentVPNName ? [String(options.currentVPNName).trim()] : []);
  const picked = P.pickAdapter(ifaces, routes, excluded);
  if (!picked) {
    safeLog(logger, 'info', `${TAG} no active physical network interface`);
    return {};
  }
  const netType = P.classifyIface(await ifaceFacts(picked.iface));
  const info = { hostIp: picked.addr.address, macAddress: picked.addr.mac, netType };
  if (netType === 'wifi') {
    const w = await wifiInfo(picked.iface);
    if (w) {
      info.ssid = w.ssid;
      info.bssid = w.bssid;
    }
  }
  return info;
}

// Same post-processing as the vendor NetworkHelper.
function wiredNetmaskAddon(logger, networkInfo) {
  try {
    const { hostIp, bssid, ssid, locationPermission } = networkInfo || {};
    if (!hostIp || bssid || ssid || locationPermission !== undefined) return networkInfo;
    let netmask = '';
    Object.values(os.networkInterfaces() || {}).some((items) => {
      const hit = (items || []).find((i) => i.address === hostIp);
      if (hit && hit.netmask) netmask = hit.netmask;
      return !!hit;
    });
    return netmask ? Object.assign({}, networkInfo, { netmask }) : networkInfo;
  } catch (e) {
    safeLog(logger, 'error', 'wired netmask addon error', e);
    return networkInfo;
  }
}

class NetworkHelper {
  /**
   * @param {{logger?:object, callbackWhenLocationPermissionChange?:Function, useNativeOnWin?:boolean,
   *          targetDomain?:string, currentVPNName?:string}} options
   * @returns {Promise<{hostIp?:string, macAddress?:string, netType?:string, ssid?:string, bssid?:string, netmask?:string}>}
   */
  static async getPlatformNetworkInfo(options) {
    const opts = options || {};
    if (process.platform !== 'linux') {
      warnOnce('platform', 'not running on Linux; getPlatformNetworkInfo returns {}');
      return {};
    }
    let info;
    try {
      info = await linuxNetworkInfo(opts);
    } catch (e) {
      safeLog(opts.logger, 'error', `${TAG} getPlatformNetworkInfo failed`, e);
      return {};
    }
    if (info && (!info.bssid || !info.ssid)) {
      delete info.bssid;
      delete info.ssid;
    }
    return wiredNetmaskAddon(opts.logger, info);
  }

  static wiredNetmaskAddon(logger, networkInfo) {
    return wiredNetmaskAddon(logger, networkInfo);
  }
}

module.exports = { NetworkHelper };
