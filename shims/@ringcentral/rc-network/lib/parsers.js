'use strict';
// Pure parsers for Linux network sources (testable on any OS).

/**
 * /proc/net/route -> default routes sorted by metric:
 * [{ iface, metric }]
 */
function parseDefaultRoutes(text) {
  const out = [];
  if (!text) return out;
  const lines = text.split('\n').slice(1);
  for (const line of lines) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8) continue;
    const [iface, dest, , flags, , , metric, mask] = f;
    const up = (parseInt(flags, 16) & 0x1) === 0x1;
    if (dest === '00000000' && mask === '00000000' && up) {
      out.push({ iface, metric: Number(metric) || 0 });
    }
  }
  return out.sort((a, b) => a.metric - b.metric);
}

/** Split one nmcli --terse line on unescaped ':' and unescape "\:" and "\\". */
function splitNmcliTerse(line) {
  const fields = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
    } else if (c === ':') {
      fields.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  fields.push(cur);
  return fields;
}

/**
 * `nmcli -t -f ACTIVE,SSID,BSSID,DEVICE dev wifi list --rescan no`
 * -> { ssid, bssid } for the active AP (optionally on `device`), or null
 */
function parseNmcliWifi(text, device) {
  if (!text) return null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [active, ssid, bssid, dev] = splitNmcliTerse(line);
    if (/^(yes|\*)$/i.test(active) && (!device || !dev || dev === device)) {
      return { ssid: ssid || '', bssid: (bssid || '').toLowerCase() };
    }
  }
  return null;
}

/**
 * `nmcli -t -f NAME,TYPE,DEVICE connection show --active`
 * -> [{ name, type, device }]
 */
function parseNmcliActive(text) {
  const out = [];
  if (!text) return out;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [name, type, device] = splitNmcliTerse(line);
    out.push({ name: name || '', type: type || '', device: device || '' });
  }
  return out;
}

/**
 * Interfaces that belong to a VPN, from `nmcli -t -f NAME,TYPE,DEVICE connection show --active`.
 *
 * Only connection types whose DEVICE is the tunnel interface itself count
 * (wireguard, tun, ip-tunnel). A plugin VPN (TYPE "vpn": OpenVPN, OpenConnect,
 * vpnc, ...) lists its *parent* device there (the Wi-Fi or Ethernet adapter it
 * runs over), so taking that device would hide the physical adapter.
 */
function vpnDevicesFromNmcli(text, currentVPNName) {
  const want = String(currentVPNName || '').trim().toLowerCase();
  const out = [];
  for (const c of parseNmcliActive(text)) {
    if (!c.device) continue;
    const type = c.type.toLowerCase();
    if (type === 'vpn') continue;
    const tunnelType = type === 'wireguard' || type === 'tun' || type === 'ip-tunnel';
    if (tunnelType || (want && c.name.trim().toLowerCase() === want)) out.push(c.device);
  }
  return out;
}

/**
 * `iw dev <if> link`:
 *   Connected to aa:bb:cc:dd:ee:ff (on wlan0)
 *           SSID: MyNet
 */
function parseIwLink(text) {
  if (!text || /Not connected/i.test(text)) return null;
  const b = /Connected to\s+([0-9a-f:]{17})/i.exec(text);
  const s = /^\s*SSID:\s*(.*)$/m.exec(text);
  if (!b && !s) return null;
  return { ssid: s ? s[1].trim() : '', bssid: b ? b[1].toLowerCase() : '' };
}

const VIRTUAL_IFACE_RE =
  /^(lo|tun|tap|wg|vpn|ppp|docker|br-|virbr|veth|vmnet|vboxnet|zt|tailscale|nordlynx|nordtun|proton|cscotun|gpd|utun|ipsec|vti|gre|sit|ip6tnl|dummy|bond-slave|cni|flannel|kube|lxc|lxd|podman|incus)/i;

/** true when an interface name looks like VPN/virtual/loopback. */
function isVirtualIface(name, vpnNames) {
  if (!name) return true;
  if (VIRTUAL_IFACE_RE.test(name)) return true;
  return (vpnNames || []).some((v) => v && name.toLowerCase() === String(v).toLowerCase());
}

// ARPHRD_* values of kernel IP tunnels: IPIP, TUNNEL6, SIT, IPGRE, IP6GRE.
const TUNNEL_ARPHRD = new Set([768, 769, 776, 778, 823]);

/**
 * true when /sys/class/net/<if> facts show a tunnel whatever its name:
 * tun/tap (tun_flags exists), WireGuard (DEVTYPE=wireguard), kernel IP tunnels.
 * ARPHRD_NONE alone is not used: raw-IP WWAN modems report it too.
 */
function isTunnelSysfs({ tunFlags, type, devtype }) {
  if (tunFlags) return true;
  if (devtype === 'wireguard') return true;
  return TUNNEL_ARPHRD.has(Number(type));
}

/**
 * Map /sys/class/net/<if> facts to the vendor's netType values:
 * "wifi" | "wired" | "ppp" | "wwanpp" | "firewire" | "unknown"
 * Ethernet-framed links (bridge, bond, VLAN, USB gadget, ...) count as wired,
 * like the vendor macOS adapter that reports an addressed "unknown" link as wired.
 */
function classifyIface({ wireless, type, devtype }) {
  if (wireless || devtype === 'wlan') return 'wifi';
  if (devtype === 'bluetooth') return 'ppp';
  if (devtype === 'wwan') return 'wwanpp';
  const t = Number(type);
  if (t === 512) return 'ppp';
  if (t === 24) return 'firewire';
  if (t === 1) return 'wired';
  return 'unknown';
}

/**
 * Pick { iface, addr } for the physical adapter that carries traffic.
 * ifaces: os.networkInterfaces(); routes: parseDefaultRoutes(); excluded: names to skip.
 */
function pickAdapter(ifaces, routes, excluded) {
  const skip = excluded || [];
  const usable = (name) => {
    if (isVirtualIface(name, skip)) return null;
    const list = ifaces[name] || [];
    const v4 = list.find((a) => a && !a.internal && (a.family === 'IPv4' || a.family === 4));
    const v6 = list.find(
      (a) => a && !a.internal && (a.family === 'IPv6' || a.family === 6) && !/^fe80:/i.test(a.address)
    );
    return v4 || v6 || null;
  };
  for (const r of routes || []) {
    const addr = usable(r.iface);
    if (addr) return { iface: r.iface, addr };
  }
  for (const name of Object.keys(ifaces || {})) {
    const addr = usable(name);
    if (addr) return { iface: name, addr };
  }
  return null;
}

/** DEVTYPE=wlan from a /sys/class/net/<if>/uevent file */
function parseUeventDevtype(text) {
  if (!text) return '';
  const m = /^DEVTYPE=(.*)$/m.exec(text);
  return m ? m[1].trim() : '';
}

module.exports = {
  parseDefaultRoutes,
  splitNmcliTerse,
  parseNmcliWifi,
  parseNmcliActive,
  vpnDevicesFromNmcli,
  parseIwLink,
  isVirtualIface,
  isTunnelSysfs,
  classifyIface,
  pickAdapter,
  parseUeventDevtype,
};
