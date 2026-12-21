// Tests for the "sysinfo" shim group:
//   @ringcentral/jdt-native-sdk, @ringcentral/rc-network, @ringcentral/os-session,
//   @ringcentral/vdi-detect, get_win_version, check-current-user-is-admin
// Run: node --test test/shims/sysinfo.test.mjs
// Works on Windows (graceful/unsupported paths) and Linux (real paths).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const SHIMS = path.resolve(here, '..', '..', 'shims');
const isLinux = process.platform === 'linux';

const shimDir = (rel) => path.join(SHIMS, rel);
const load = (rel) => require(shimDir(rel));

// Silence the shims' one-time console.warn lines during tests.
const origWarn = console.warn;
console.warn = (...a) => {
  if (typeof a[0] === 'string' && a[0].startsWith('[linuxshim:')) return;
  origWarn(...a);
};

// ------------------------------------------------------------------ package.json contract
describe('package folders', () => {
  const expected = {
    '@ringcentral/jdt-native-sdk': ['@ringcentral/jdt-native-sdk', '1.1.20'],
    '@ringcentral/rc-network': ['@ringcentral/rc-network', '1.4.0'],
    '@ringcentral/os-session': ['@ringcentral/os-session', '1.0.22'],
    '@ringcentral/vdi-detect': ['@ringcentral/vdi-detect', '1.0.6'],
    get_win_version: ['@ringcentral/get-win-version', '1.0.7'],
    'check-current-user-is-admin': ['check-current-user-is-admin', '1.10.0'],
  };
  for (const [dir, [name, ver]] of Object.entries(expected)) {
    test(`${dir} package.json`, () => {
      const pkg = JSON.parse(fs.readFileSync(path.join(shimDir(dir), 'package.json'), 'utf8'));
      assert.equal(pkg.name, name);
      assert.equal(pkg.version, `${ver}-linuxshim`);
      assert.equal(pkg.main, 'index.js');
      assert.ok(fs.existsSync(path.join(shimDir(dir), 'index.js')));
      assert.doesNotThrow(() => require(shimDir(dir)));
    });
  }
});

// ------------------------------------------------------------------ load hygiene (main + preload)
test('require() of every shim spawns nothing and logs nothing', async () => {
  const { execFileSync } = await import('node:child_process');
  const dirs = [
    '@ringcentral/jdt-native-sdk', '@ringcentral/rc-network', '@ringcentral/os-session',
    '@ringcentral/vdi-detect', 'get_win_version', 'check-current-user-is-admin',
  ].map(shimDir);
  const script = `
    const cp = require('child_process');
    for (const k of ['spawn','execFile','exec','execFileSync','execSync','spawnSync','fork'])
      cp[k] = () => { throw new Error('spawned at load: ' + k); };
    for (const d of ${JSON.stringify(dirs)}) require(d);
    process.stdout.write('ok');`;
  const out = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(out, 'ok');
});

// ------------------------------------------------------------------ jdt-native-sdk
describe('jdt-native-sdk', () => {
  const jdt = load('@ringcentral/jdt-native-sdk');
  const P = load('@ringcentral/jdt-native-sdk/lib/parsers.js');

  test('exports the full vendor surface', () => {
    const fns = [
      'getUserDefaultLocaleName', 'is24hoursTimeFormat', 'getDeviceInfos', 'getOsBuild',
      'getAudioDriverInfo', 'getAudioDeviceVolume', 'isIntelAppSupported', 'getDiskInfo',
      'getDirectoriesInfo', 'getSystemCpuTicks', 'getSystemCommitInfo', 'getProcessMemoryInfo',
      'getProcessPrivateWS', 'getRCProcessIds', 'getAllProcessInfos', 'verifySignatureByPublishName',
      'getNotificationState', 'getStartupTaskState', 'enableStartupTask', 'disableStartupTask',
      'getActivationType', 'isOutlookInstalled', 'isNewOutlook', 'getNewOutlookVersion',
      'getClassicOutlookVersion', 'createOutlookMeeting', 'openOutlookCalendar', 'createMailMessage',
    ];
    for (const f of fns) assert.equal(typeof jdt[f], 'function', f);
    assert.equal(typeof jdt.MemoryPressureMonitor, 'function');
    assert.deepEqual(jdt.MemoryPressureLevel, { None: 'none', Moderate: 'moderate', High: 'high' });
    assert.equal(jdt.NotificationState.ErrorUnknown, 'error_unknown');
    assert.equal(jdt.StartupTaskState.Error, -1);
    assert.equal(jdt.StartupTaskState[2], 'Enabled');
    assert.equal(jdt.ActivationType.StartupTask, 1020);
  });

  test('getUserDefaultLocaleName -> BCP47 string; caller normalisation works', () => {
    const saved = { LC_ALL: process.env.LC_ALL, LC_TIME: process.env.LC_TIME, LANG: process.env.LANG };
    try {
      process.env.LC_ALL = 'de_DE.UTF-8';
      assert.equal(jdt.getUserDefaultLocaleName(), 'de-DE');
      process.env.LC_ALL = 'C';
      process.env.LC_TIME = 'C.UTF-8';
      process.env.LANG = 'POSIX';
      const v = jdt.getUserDefaultLocaleName();
      assert.equal(typeof v, 'string');
      assert.ok(v.length > 0);
      // main.js: e&&e.replace("_","-").replace(/[\r\n]/g,"")
      assert.equal(typeof (v && v.replace('_', '-').replace(/[\r\n]/g, '')), 'string');
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test('is24hoursTimeFormat -> boolean (cached)', () => {
    const a = jdt.is24hoursTimeFormat();
    assert.equal(typeof a, 'boolean');
    assert.equal(jdt.is24hoursTimeFormat(), a);
  });

  test('getDiskInfo(root) -> vendor shape; getDiskInfoFiltered logic accepts it', async () => {
    const root = path.parse(process.cwd()).root; // "/" on Linux, as main.js computes
    const s = await jdt.getDiskInfo(root);
    assert.deepEqual(Object.keys(s).sort(), ['error', 'freeSize', 'isSsd', 'name', 'totalSize']);
    assert.equal(s.name, root);
    assert.equal(s.error, 0);
    assert.ok(s.totalSize > 0 && s.freeSize >= 0 && s.freeSize <= s.totalSize);
    assert.equal(typeof s.isSsd, 'boolean');
    // replica of DiskInfoManager.getDiskInfoFiltered entry
    const entry = { totalSize: s.totalSize, freeSize: s.freeSize, isSsd: 0 === s.error ? s.isSsd : undefined };
    assert.equal(typeof entry.isSsd, 'boolean');
  });

  test('getDiskInfo(missing) -> error -1, zero sizes, never rejects', async () => {
    const s = await jdt.getDiskInfo(path.join(os.tmpdir(), 'no-such-dir-linuxshim-' + Date.now()));
    assert.equal(s.error, -1);
    assert.equal(s.totalSize, 0);
    assert.equal(s.isSsd, false);
  });

  test('getDirectoriesInfo -> [{path,size,error}]', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linuxshim-'));
    fs.writeFileSync(path.join(dir, 'a.bin'), Buffer.alloc(1000));
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'b.bin'), Buffer.alloc(234));
    try {
      const missing = path.join(dir, 'missing');
      const r = await jdt.getDirectoriesInfo([dir, missing]);
      assert.deepEqual(r, [
        { path: dir, size: 1234, error: 0 },
        { path: missing, size: 0, error: -1 },
      ]);
      assert.deepEqual(await jdt.getDirectoriesInfo([]), []); // Linux caller passes []
      assert.deepEqual(await jdt.getDirectoriesInfo('nope'), []);
      // caller: r.map(e=>({...e,path:...}))
      assert.ok(Array.isArray(r.map((e) => ({ ...e }))));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('getSystemCpuTicks -> {idle,total}; percentCPUUsage replica works', async () => {
    const a = await jdt.getSystemCpuTicks();
    assert.equal(typeof a.idle, 'number');
    assert.equal(typeof a.total, 'number');
    assert.ok(a.total >= a.idle);
    await new Promise((r) => setTimeout(r, 50));
    const b = await jdt.getSystemCpuTicks();
    const i = b.idle - a.idle;
    const t = b.total - a.total;
    const pct = t === 0 ? 0 : (100 * (t - i)) / t;
    assert.ok(pct >= 0 && pct <= 100, String(pct));
  });

  test('getAudioDriverInfo -> object ({} or {audioDriverInfo:[...]})', () => {
    const r = jdt.getAudioDriverInfo();
    assert.equal(typeof r, 'object');
    if (r.audioDriverInfo) {
      for (const d of r.audioDriverInfo) {
        assert.equal(typeof d.Description, 'string');
        assert.equal(typeof d.Version, 'string');
        assert.equal(typeof d.Date, 'string');
      }
    } else {
      assert.deepEqual(r, isLinux ? r : {});
    }
  });

  test('getOsBuild -> non-empty string', () => {
    assert.equal(typeof jdt.getOsBuild(), 'string');
    assert.ok(jdt.getOsBuild().length > 0);
  });

  test('getAudioDeviceVolume(e.input,e.output) -> resolves object', async () => {
    const r = await jdt.getAudioDeviceVolume('Default - Built-in Audio', undefined);
    assert.equal(typeof r, 'object');
    for (const side of ['input', 'output']) {
      if (r[side]) {
        assert.equal(typeof r[side].volume, 'number');
        assert.equal(typeof r[side].mute, 'boolean');
      }
    }
    if (!isLinux) assert.deepEqual(r, {});
  });

  test('getDeviceInfos -> {identifier,manufacturer,processor,memory}; GET_DEVICE_HARDWARE_INFO replica', async () => {
    const n = await jdt.getDeviceInfos();
    assert.deepEqual(Object.keys(n).sort(), ['identifier', 'manufacturer', 'memory', 'processor']);
    for (const v of Object.values(n)) assert.equal(typeof v, 'string');
    const manufacturer = n?.identifier?.startsWith('Mac') ? 'Apple' : n?.manufacturer || 'Unknown';
    assert.equal(typeof manufacturer, 'string');
    assert.match(n.memory, /^\d+ GB$/);
  });

  test('getSystemCommitInfo -> numbers', async () => {
    const r = await jdt.getSystemCommitInfo();
    assert.deepEqual(Object.keys(r).sort(), ['CommitLimit', 'CommitPeak', 'CommitTotal']);
    for (const v of Object.values(r)) assert.equal(typeof v, 'number');
    if (isLinux) assert.ok(r.CommitTotal > 0 && r.CommitPeak >= r.CommitTotal);
  });

  test('verifySignatureByPublishName -> {signed:false,message}', async () => {
    const n = await jdt.verifySignatureByPublishName('/tmp/x.AppImage', 'RingCentral');
    assert.equal(n.signed, false);
    assert.equal(typeof n.message, 'string');
  });

  test('getAllProcessInfos + getProcessMemoryInfo: memory-monitor replica', async () => {
    const r = await jdt.getAllProcessInfos();
    assert.ok(Array.isArray(r));
    // [lw] old render process check replica
    const exe = 'Avaya Cloud.exe';
    const found = [];
    r.forEach((n) => n.name === exe && n.pid !== process.pid && n.ppid !== process.pid && found.push(n));
    assert.deepEqual(found, []);
    if (isLinux) {
      const me = r.find((p) => p.pid === process.pid);
      assert.ok(me, 'own process listed');
      assert.equal(me.ppid, process.ppid);
      assert.equal(typeof me.name, 'string');
    }
    const m = await jdt.getProcessMemoryInfo(process.pid);
    assert.deepEqual(Object.keys(m).sort(), [
      'PagefileUsage', 'PeakPagefileUsage', 'PeakWorkingSetSize', 'PrivateUsage', 'WorkingSetSize',
    ]);
    const priv = m?.PrivateUsage;
    assert.equal(typeof priv, 'number');
    if (isLinux) assert.ok(priv > 0 && m.WorkingSetSize > 0);
    const bad = await jdt.getProcessMemoryInfo(-5);
    assert.equal(bad.PrivateUsage, 0);
  });

  test('misc members return vendor-compatible fallbacks', async () => {
    assert.ok(Array.isArray(await jdt.getRCProcessIds()));
    assert.equal(typeof jdt.getProcessPrivateWS(process.pid), 'string');
    assert.equal(jdt.isIntelAppSupported(), false);
    assert.equal(await jdt.getNotificationState(), 'authorized');
    assert.equal(await jdt.getStartupTaskState('x'), -1);
    assert.equal(await jdt.enableStartupTask('x'), -1);
    assert.equal(await jdt.disableStartupTask('x'), -1);
    assert.equal(jdt.getActivationType(), -1);
    const log = { info() {} };
    assert.equal(jdt.isOutlookInstalled(log), false);
    assert.equal(jdt.isNewOutlook(log), false);
    assert.equal(jdt.getNewOutlookVersion(log), '');
    assert.equal(jdt.getClassicOutlookVersion(log), '');
    assert.equal(await jdt.createOutlookMeeting(log, 's', 'a', 'b', 'l', 'b', 'r'), -1);
    assert.equal(await jdt.openOutlookCalendar(log, 'e', 'i', 'd'), -1);
    assert.equal(await jdt.createMailMessage(log, 's', 'b', 'a'), -1);
  });

  test('MemoryPressureMonitor: preload getMemoryPressureMonitorWithVersion replica -> null by default', () => {
    const saved = process.env.LINUXSHIM_MEMORY_PRESSURE;
    delete process.env.LINUXSHIM_MEMORY_PRESSURE;
    try {
      let inst = null;
      const getWithVersion = (e) => {
        const t = jdt.MemoryPressureMonitor.getAPIVersion();
        return t < 1 || e < 1 || t < e ? null : (inst ||= new jdt.MemoryPressureMonitor());
      };
      assert.equal(jdt.MemoryPressureMonitor.getAPIVersion(), -1);
      assert.equal(getWithVersion(1), null);
      process.env.LINUXSHIM_MEMORY_PRESSURE = '1';
      const v = jdt.MemoryPressureMonitor.getAPIVersion();
      assert.equal(v, isLinux ? 1 : -1);
      const m = new jdt.MemoryPressureMonitor();
      assert.ok(['none', 'moderate', 'high'].includes(m.getMemoryPressureLevel()));
      const cb = () => {};
      m.addChangeListener(cb);
      m.removeChangeListener(cb);
      m.addChangeListener(cb);
      m.removeAllListeners();
      assert.equal(m._timer, null);
    } finally {
      if (saved === undefined) delete process.env.LINUXSHIM_MEMORY_PRESSURE;
      else process.env.LINUXSHIM_MEMORY_PRESSURE = saved;
    }
  });

  // ---------------- parsers with Linux fixture text
  test('parsers: locale', () => {
    assert.equal(P.posixLocaleToBcp47('en_US.UTF-8'), 'en-US');
    assert.equal(P.posixLocaleToBcp47('sr_RS.UTF-8@latin'), 'sr-RS');
    assert.equal(P.posixLocaleToBcp47('C.UTF-8'), null);
    assert.equal(P.posixLocaleToBcp47('POSIX'), null);
    assert.equal(P.posixLocaleToBcp47(''), null);
  });

  test('parsers: /proc/stat, meminfo, pid stat', () => {
    const stat = 'cpu  100 5 50 1000 20 3 2 1 0 0\ncpu0 1 1 1 1 1 1 1 1 0 0\n';
    assert.deepEqual(P.parseProcStatCpu(stat), { idle: 1020, total: 1181 });
    assert.equal(P.parseProcStatCpu(''), null);
    const mi = P.parseKbTable('MemTotal:       16000000 kB\nCommitted_AS:    5000 kB\nHugePages_Total:       0\n');
    assert.equal(mi.MemTotal, 16000000 * 1024);
    assert.equal(mi.Committed_AS, 5000 * 1024);
    assert.equal(mi.HugePages_Total, 0);
    assert.deepEqual(P.parsePidStat('1234 (Web Content (x)) S 99 1234 1234 0 -1'), {
      name: 'Web Content (x)',
      ppid: 99,
    });
  });

  test('parsers: ALSA cards/version', () => {
    const cards =
      ' 0 [PCH            ]: HDA-Intel - HDA Intel PCH\n                      HDA Intel PCH at 0xf7f10000 irq 33\n' +
      ' 1 [U0x46d0x825    ]: USB-Audio - USB Device 0x46d:0x825\n                      USB Device at usb-0000:00:14.0-1\n';
    assert.deepEqual(P.parseAsoundCards(cards), [
      { index: 0, id: 'PCH', driver: 'HDA-Intel', description: 'HDA Intel PCH' },
      { index: 1, id: 'U0x46d0x825', driver: 'USB-Audio', description: 'USB Device 0x46d:0x825' },
    ]);
    assert.equal(
      P.parseAsoundVersion('Advanced Linux Sound Architecture Driver Version k6.5.0-21-generic.\n'),
      'k6.5.0-21-generic'
    );
  });

  test('parsers: pactl JSON / text, wpctl', () => {
    const sinks = [
      { name: 'alsa_output.pci.analog-stereo', description: 'Built-in Audio Analog Stereo', mute: false,
        volume: { 'front-left': { value: 26214, value_percent: '40%' }, 'front-right': { value: 26214, value_percent: '40%' } } },
      { name: 'bluez_output.AA_BB.1', description: 'WH-1000XM4', mute: true,
        volume: { mono: { value: 65536, value_percent: '100%' } } },
    ];
    assert.equal(P.pickPactlDevice(sinks, 'Default - WH-1000XM4', 'alsa_output.pci.analog-stereo').name, 'bluez_output.AA_BB.1');
    assert.equal(P.pickPactlDevice(sinks, 'default', 'alsa_output.pci.analog-stereo').name, 'alsa_output.pci.analog-stereo');
    assert.equal(P.pickPactlDevice(sinks, 'Built-in Audio Analog Stereo (8086:a170)', null).name, 'alsa_output.pci.analog-stereo');
    assert.equal(P.pactlJsonVolume(sinks[0]), 40);
    const sources = [{ name: 'alsa_output.pci.analog-stereo.monitor', description: 'Monitor of X' }, { name: 'mic', description: 'Mic' }];
    assert.equal(P.pickPactlDevice(sources, '', null).name, 'mic');
    assert.equal(P.parsePercentAverage('Volume: front-left: 26214 /  40% / -23.88 dB,   front-right: 32768 /  50% / -18 dB'), 45);
    assert.equal(P.parsePactlMute('Mute: yes'), true);
    assert.equal(P.parsePactlInfoDefault('Server Name: PulseAudio (on PipeWire 1.0.5)\nDefault Sink: foo\nDefault Source: bar\n', 'source'), 'bar');
    assert.deepEqual(P.parseWpctlVolume('Volume: 0.40 [MUTED]'), { volume: 40, mute: true });
    assert.deepEqual(P.parseWpctlVolume('Volume: 1.00'), { volume: 100, mute: false });
  });

  test('parsers: mountinfo / PSI / os-release / ini', () => {
    const mi =
      '22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw\n' +
      '40 22 0:35 / /home rw,relatime shared:2 - btrfs /dev/sda1 rw,subvol=/home\n' +
      '41 22 8:17 / /mnt/My\\040Disk rw - ext4 /dev/sdb1 rw\n';
    const mounts = P.parseMountinfo(mi);
    assert.equal(mounts.length, 3);
    assert.equal(P.findMountFor(mounts, '/home/u/x').majorMinor, '0:35');
    assert.equal(P.findMountFor(mounts, '/homework').mountPoint, '/');
    assert.equal(P.findMountFor(mounts, '/mnt/My Disk/a').source, '/dev/sdb1');
    assert.deepEqual(P.parsePsi('some avg10=12.50 avg60=1 avg300=0 total=1\nfull avg10=0.10 avg60=0 avg300=0 total=1\n'), {
      someAvg10: 12.5,
      fullAvg10: 0.1,
    });
    assert.equal(P.parseOsRelease('NAME="Fedora Linux"\nVERSION_ID=40\n').NAME, 'Fedora Linux');
    assert.equal(P.parseIni('[Locale]\nTimeFormat[$e]=HH:mm:ss\n').Locale.TimeFormat, 'HH:mm:ss');
  });

  test('parsers: real WSL2 Ubuntu 24.04 captures', () => {
    const stat = 'cpu  3977 1046 3174 921227 1498 0 1813 0 0 0\n';
    assert.deepEqual(P.parseProcStatCpu(stat), { idle: 921227 + 1498, total: 3977 + 1046 + 3174 + 921227 + 1498 + 0 + 1813 + 0 });
    assert.deepEqual(P.parsePidStat('3122 (cut) R 3117 3117 3117 34816 3117 4194304 104 0 0 0 0 0'), { name: 'cut', ppid: 3117 });
    const st = P.parseKbTable('VmHWM:\t    2104 kB\nVmRSS:\t    2104 kB\nRssAnon:\t     156 kB\nVmSwap:\t       0 kB\n');
    assert.deepEqual(st, { VmHWM: 2104 * 1024, VmRSS: 2104 * 1024, RssAnon: 156 * 1024, VmSwap: 0 });
    const mounts = P.parseMountinfo('85 69 8:48 / / rw,relatime - ext4 /dev/sdd rw,discard,errors=remount-ro,data=ordered\n');
    assert.deepEqual(P.findMountFor(mounts, '/'), { majorMinor: '8:48', mountPoint: '/', fsType: 'ext4', source: '/dev/sdd' });
    assert.deepEqual(P.parsePsi('some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n'), {
      someAvg10: 0,
      fullAvg10: 0,
    });
  });

  test('disk: dev_t decoding', () => {
    const disk = load('@ringcentral/jdt-native-sdk/lib/disk.js');
    assert.equal(disk.devMajorMinor((259 << 8) | 2), '259:2');
    assert.equal(disk.devMajorMinor((8 << 8) | 17), '8:17');
  });
});

// ------------------------------------------------------------------ rc-network
describe('rc-network', () => {
  const { NetworkHelper } = load('@ringcentral/rc-network');
  const P = load('@ringcentral/rc-network/lib/parsers.js');

  test('NetworkHelper.getPlatformNetworkInfo(main.js options) -> object main.js can log', async () => {
    const logs = [];
    const logger = { info: (...a) => logs.push(a), warn: () => {}, error: () => {} };
    const a = await NetworkHelper.getPlatformNetworkInfo({
      logger,
      callbackWhenLocationPermissionChange: () => {},
      useNativeOnWin: false,
      targetDomain: 'https://app.ringcentral.com',
      currentVPNName: undefined,
    });
    assert.equal(typeof a, 'object');
    assert.ok(a !== null);
    // main.js logging line
    const line = ['ip.length=', a.hostIp?.length, a.ssid?.length, a.bssid?.length, a.macAddress?.length, a.netType];
    assert.equal(line.length, 6);
    if (!isLinux) assert.deepEqual(a, {});
    if (a.hostIp) {
      assert.ok(['wifi', 'wired', 'ppp', 'wwanpp', 'firewire', 'unknown'].includes(a.netType));
      assert.equal(typeof a.macAddress, 'string');
      assert.equal(!!a.ssid, !!a.bssid, 'ssid/bssid come as a pair');
    }
  });

  test('getPlatformNetworkInfo with no options never throws', async () => {
    const r = await NetworkHelper.getPlatformNetworkInfo(undefined);
    assert.equal(typeof r, 'object');
  });

  test('wiredNetmaskAddon adds netmask for a wired IP', () => {
    const all = Object.values(os.networkInterfaces()).flat();
    const v4 = all.find((x) => x && !x.internal && x.family === 'IPv4' && x.netmask);
    assert.deepEqual(NetworkHelper.wiredNetmaskAddon(null, {}), {});
    assert.deepEqual(NetworkHelper.wiredNetmaskAddon(null, { hostIp: '1.2.3.4', ssid: 'x', bssid: 'y' }), {
      hostIp: '1.2.3.4', ssid: 'x', bssid: 'y',
    });
    if (v4) {
      const r = NetworkHelper.wiredNetmaskAddon(null, { hostIp: v4.address, netType: 'wired' });
      assert.equal(r.netmask, v4.netmask);
    }
  });

  test('parsers: /proc/net/route default routes', () => {
    const route =
      'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n' +
      'tun0\t00000000\t0100080A\t0003\t0\t0\t50\t00000000\t0\t0\t0\n' +
      'wlp2s0\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0\n' +
      'enp3s0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0\n' +
      'enp3s0\t0001A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0\n';
    assert.deepEqual(P.parseDefaultRoutes(route), [
      { iface: 'tun0', metric: 50 },
      { iface: 'enp3s0', metric: 100 },
      { iface: 'wlp2s0', metric: 600 },
    ]);
  });

  test('parsers: real WSL2 route table + interfaces', () => {
    const route =
      'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT                                                       \n' +
      'eth0\t00000000\t01701EAC\t0003\t0\t0\t0\t00000000\t0\t0\t0                                                                               \n' +
      'docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0                                                                            \n' +
      'eth0\t00701EAC\t00000000\t0001\t0\t0\t0\t00F0FFFF\t0\t0\t0                                                                               \n';
    assert.deepEqual(P.parseDefaultRoutes(route), [{ iface: 'eth0', metric: 0 }]);
    assert.equal(P.classifyIface({ wireless: false, type: '1', devtype: '' }), 'wired'); // eth0
    assert.equal(P.isVirtualIface('docker0'), true); // excluded by name before classification
    assert.equal(P.isTunnelSysfs({ tunFlags: false, type: '1', devtype: 'bridge' }), false); // docker0
    assert.equal(P.isTunnelSysfs({ tunFlags: false, type: '772', devtype: '' }), false); // lo
    assert.equal(P.isVirtualIface('lo'), true);
  });

  test('NetworkManager plugin VPN does not hide the physical adapter (regression)', () => {
    // Real nmcli layout: a TYPE "vpn" connection lists its PARENT device.
    const active =
      'Office VPN:vpn:wlp3s0\n' +
      'tun0:tun:tun0\n' +
      'Home Wi-Fi:802-11-wireless:wlp3s0\n' +
      'wg-home:wireguard:home\n' +
      'docker0:bridge:docker0\n';
    assert.deepEqual(P.vpnDevicesFromNmcli(active, undefined), ['tun0', 'home']);
    // currentVPNName naming the plugin VPN must not exclude its parent either.
    assert.deepEqual(P.vpnDevicesFromNmcli(active, 'Office VPN'), ['tun0', 'home']);
    assert.deepEqual(P.vpnDevicesFromNmcli('My Tunnel:ip-tunnel:gre1\n', 'nope'), ['gre1']);
    const ifaces = {
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true, mac: '00:00:00:00:00:00' }],
      tun0: [{ address: '10.8.0.6', family: 'IPv4', internal: false, mac: '00:00:00:00:00:00' }],
      home: [{ address: '10.9.0.2', family: 'IPv4', internal: false, mac: '00:00:00:00:00:00' }],
      wlp3s0: [{ address: '192.168.1.20', family: 'IPv4', internal: false, mac: 'aa:bb:cc:dd:ee:ff', netmask: '255.255.255.0' }],
    };
    const routes = [
      { iface: 'home', metric: 10 },
      { iface: 'tun0', metric: 50 },
      { iface: 'wlp3s0', metric: 600 },
    ];
    const excluded = P.vpnDevicesFromNmcli(active, 'Office VPN').concat(['Office VPN']);
    assert.deepEqual(P.pickAdapter(ifaces, routes, excluded), { iface: 'wlp3s0', addr: ifaces.wlp3s0[0] });
  });

  test('tunnels are detected from sysfs whatever their name', () => {
    assert.equal(P.isTunnelSysfs({ tunFlags: true, type: '65534', devtype: '' }), true); // OpenConnect vpn0 / tun
    assert.equal(P.isTunnelSysfs({ tunFlags: true, type: '1', devtype: '' }), true); // tap
    assert.equal(P.isTunnelSysfs({ tunFlags: false, type: '65534', devtype: 'wireguard' }), true);
    assert.equal(P.isTunnelSysfs({ tunFlags: false, type: '778', devtype: '' }), true); // GRE
    assert.equal(P.isTunnelSysfs({ tunFlags: false, type: '65534', devtype: 'wwan' }), false); // raw-IP LTE modem
    const ifaces = {
      mullvad: [{ address: '10.64.0.2', family: 'IPv4', internal: false, mac: '00:00:00:00:00:00' }],
      enp3s0: [{ address: '192.168.1.30', family: 'IPv4', internal: false, mac: '11:22:33:44:55:66' }],
    };
    const routes = [{ iface: 'mullvad', metric: 0 }, { iface: 'enp3s0', metric: 100 }];
    assert.equal(P.pickAdapter(ifaces, routes, []).iface, 'mullvad'); // name alone does not reveal it
    assert.equal(P.pickAdapter(ifaces, routes, ['mullvad']).iface, 'enp3s0'); // sysfs-detected tunnel skipped
    assert.equal(P.pickAdapter({}, [], []), null);
    assert.equal(P.isVirtualIface('vpn0'), true);
  });

  test('parsers: nmcli terse / iw link', () => {
    assert.deepEqual(P.splitNmcliTerse('yes:My\\:Net:AA\\:BB\\:CC\\:DD\\:EE\\:FF:wlp2s0'), [
      'yes', 'My:Net', 'AA:BB:CC:DD:EE:FF', 'wlp2s0',
    ]);
    const list = 'no:Other:11\\:22\\:33\\:44\\:55\\:66:wlp2s0\nyes:Home:AA\\:BB\\:CC\\:DD\\:EE\\:FF:wlp2s0\n';
    assert.deepEqual(P.parseNmcliWifi(list, 'wlp2s0'), { ssid: 'Home', bssid: 'aa:bb:cc:dd:ee:ff' });
    assert.equal(P.parseNmcliWifi(list, 'wlan9'), null);
    assert.deepEqual(P.parseNmcliActive('Office VPN:vpn:tun0\nWired 1:802-3-ethernet:enp3s0\n'), [
      { name: 'Office VPN', type: 'vpn', device: 'tun0' },
      { name: 'Wired 1', type: '802-3-ethernet', device: 'enp3s0' },
    ]);
    assert.deepEqual(P.parseIwLink('Connected to aa:bb:cc:dd:ee:ff (on wlan0)\n\tSSID: Cafe Wifi\n\tfreq: 5180\n'), {
      ssid: 'Cafe Wifi', bssid: 'aa:bb:cc:dd:ee:ff',
    });
    assert.equal(P.parseIwLink('Not connected.'), null);
  });

  test('parsers: interface classification', () => {
    for (const v of ['lo', 'tun0', 'wg0', 'docker0', 'virbr0', 'veth12ab', 'tailscale0', 'br-1234']) {
      assert.equal(P.isVirtualIface(v), true, v);
    }
    for (const v of ['enp3s0', 'eth0', 'wlp2s0', 'wlan0']) assert.equal(P.isVirtualIface(v), false, v);
    assert.equal(P.isVirtualIface('enp0s20u1', ['enp0s20u1']), true);
    assert.equal(P.classifyIface({ wireless: true, type: '1', devtype: '' }), 'wifi');
    assert.equal(P.classifyIface({ wireless: false, type: '1', devtype: '' }), 'wired');
    assert.equal(P.classifyIface({ wireless: false, type: '1', devtype: 'bluetooth' }), 'ppp');
    assert.equal(P.classifyIface({ wireless: false, type: '512', devtype: '' }), 'ppp');
    // Ethernet-framed bridge/bond/vlan carrying the default route is wired (vendor macOS rule).
    assert.equal(P.classifyIface({ wireless: false, type: '1', devtype: 'bridge' }), 'wired');
    assert.equal(P.classifyIface({ wireless: false, type: '1', devtype: 'vlan' }), 'wired');
    assert.equal(P.classifyIface({ wireless: false, type: '65534', devtype: 'wwan' }), 'wwanpp');
    assert.equal(P.classifyIface({ wireless: false, type: '32', devtype: '' }), 'unknown'); // infiniband
    assert.equal(P.parseUeventDevtype('INTERFACE=wlan0\nDEVTYPE=wlan\n'), 'wlan');
  });
});

// ------------------------------------------------------------------ os-session
describe('os-session', () => {
  const { OsSession, STATES } = load('@ringcentral/os-session');
  const { SessionMonitor } = load('@ringcentral/os-session/lib/monitor.js');
  const Pz = load('@ringcentral/os-session/lib/parsers.js');

  test('OsSession.on/off as used by webAdapter-desktop OSSessionManager never throw', () => {
    assert.equal(typeof OsSession.on, 'function');
    assert.equal(typeof OsSession.off, 'function');
    const handler = () => {};
    assert.doesNotThrow(() => OsSession.off('session-change', handler)); // off before on
    assert.doesNotThrow(() => OsSession.on('session-change', handler));
    assert.doesNotThrow(() => OsSession.on('bogus', handler));
    assert.doesNotThrow(() => OsSession.on('session-change', 'not-a-function'));
    assert.doesNotThrow(() => OsSession.off('session-change', handler));
  });

  test('SessionMonitor emits WTS_SESSION_LOCK/UNLOCK on transitions only', () => {
    const m = new SessionMonitor({ platform: 'test' }); // no child processes
    const got = [];
    const bad = () => {
      throw new Error('listener failure');
    };
    m.add((s) => got.push(s));
    m.add(bad);
    m.setLocked(false); // first observation: recorded, not emitted
    m.setLocked(false);
    m.setLocked(true);
    m.setLocked(true);
    m.setLocked(null);
    m.setLocked(false);
    assert.deepEqual(got, [STATES.LOCK, STATES.UNLOCK]);
    assert.equal(STATES.LOCK, 'WTS_SESSION_LOCK');
    assert.equal(STATES.UNLOCK, 'WTS_SESSION_UNLOCK');
    m.remove(bad);
    m.remove(m.listeners.values().next().value);
    assert.equal(m.locked, null);
    assert.equal(m.timer, null);
    assert.equal(m.child, null);
  });

  test('first ActiveChanged(true) is emitted even with no LockedHint baseline (regression)', () => {
    const m = new SessionMonitor({ platform: 'test' });
    const got = [];
    m.add((s) => got.push(s));
    m.setLocked(true, true); // lock signal, nothing polled before
    m.setLocked(true, true); // KDE sends it on two object paths
    m.setLocked(false, true);
    assert.deepEqual(got, [STATES.LOCK, STATES.UNLOCK]);
    const m2 = new SessionMonitor({ platform: 'test' });
    const got2 = [];
    m2.add((s) => got2.push(s));
    m2.setLocked(false, true); // unlock signal with no known lock: baseline only
    m2.setLocked(true, true);
    assert.deepEqual(got2, [STATES.LOCK]);
  });

  test('loginctl is not spawned while dbus-monitor is authoritative', async () => {
    const cp = await import('node:child_process');
    const m = new SessionMonitor({ platform: 'test' });
    m.listeners.add(() => {});
    m.dbusSeen = true;
    m.child = { kill() {} };
    const orig = cp.default.execFile;
    let spawned = 0;
    cp.default.execFile = (...a) => {
      spawned += 1;
      return orig(...a);
    };
    try {
      m.pollOnce();
      assert.equal(spawned, 0);
    } finally {
      cp.default.execFile = orig;
      m.child = null;
      m.stop();
    }
  });

  test('parsers: real dbus-monitor output captured in WSL2 (gdbus emit)', () => {
    const feed = Pz.createDbusMonitorParser();
    const capture = [
      'signal time=1797798342.678828 sender=org.freedesktop.DBus -> destination=:1.4 serial=2 path=/org/freedesktop/DBus; interface=org.freedesktop.DBus; member=NameAcquired',
      '   string ":1.4"',
      'signal time=1797798343.388916 sender=:1.5 -> destination=(null destination) serial=2 path=/org/gnome/ScreenSaver; interface=org.gnome.ScreenSaver; member=ActiveChanged',
      '   boolean true',
      'signal time=1797798343.395521 sender=:1.6 -> destination=(null destination) serial=2 path=/ScreenSaver; interface=org.freedesktop.ScreenSaver; member=ActiveChanged',
      '   boolean false',
      'signal time=1797798343.400747 sender=:1.7 -> destination=(null destination) serial=2 path=/org/freedesktop/ScreenSaver; interface=org.freedesktop.ScreenSaver; member=ActiveChanged',
      '   boolean false',
      'signal time=1797798343.405329 sender=:1.8 -> destination=(null destination) serial=2 path=/org/mate/ScreenSaver; interface=org.mate.ScreenSaver; member=ActiveChanged',
      '   boolean true',
    ];
    assert.deepEqual(capture.map(feed).filter((x) => x !== null), [true, false, false, true]);
  });

  test('main.js sessionChangeHandler body shape', () => {
    const m = new SessionMonitor({ platform: 'test' });
    const bodies = [];
    m.add((e) => bodies.push({ state: e }));
    m.setLocked(false);
    m.setLocked(true);
    assert.deepEqual(bodies, [{ state: 'WTS_SESSION_LOCK' }]);
    m.stop();
  });

  test('parsers: dbus-monitor ActiveChanged across desktops', () => {
    const feed = Pz.createDbusMonitorParser();
    const lines = [
      'signal time=1700000000.1 sender=:1.30 -> destination=(null destination) serial=99 path=/org/gnome/ScreenSaver; interface=org.gnome.ScreenSaver; member=ActiveChanged',
      '   boolean true',
      'signal time=1700000001.1 sender=:1.12 -> destination=(null destination) serial=7 path=/ScreenSaver; interface=org.freedesktop.ScreenSaver; member=ActiveChanged',
      '   boolean false',
      'signal time=1 sender=:1.5 -> destination=(null destination) serial=1 path=/x; interface=org.example.Other; member=ActiveChanged',
      '   boolean true',
      'signal time=2 sender=:1.6 -> destination=(null destination) serial=2 path=/org/cinnamon/ScreenSaver; interface=org.cinnamon.ScreenSaver; member=ActiveChanged',
      '   boolean true',
    ];
    assert.deepEqual(lines.map(feed).filter((x) => x !== null), [true, false, true]);
  });

  test('loginctl poller stops after repeated failures (no logind session, e.g. WSL)', async () => {
    const m = new SessionMonitor({ platform: 'test', pollMs: 60000 });
    m.listeners.add(() => {});
    // Point PATH at an empty dir so loginctl is missing (ENOENT path) on any OS.
    const savedPath = process.env.PATH;
    process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'nopath-'));
    try {
      m.startPoll();
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(m.loginctlDisabled, true);
      assert.equal(m.timer, null);
    } finally {
      process.env.PATH = savedPath;
      m.stop();
    }
  });

  test('parsers: loginctl LockedHint', () => {
    assert.equal(Pz.parseLockedHint('yes\n'), true);
    assert.equal(Pz.parseLockedHint('LockedHint=no'), false);
    assert.equal(Pz.parseLockedHint(''), null);
    assert.equal(Pz.parseLockedHint(undefined), null);
  });
});

// ------------------------------------------------------------------ vdi-detect
describe('vdi-detect', () => {
  const vdi = load('@ringcentral/vdi-detect');

  test('requestInfo(callback) through a VdiDetectController.requestInfo replica', async () => {
    const info = await new Promise((resolve, reject) => {
      const callback = (n, i) => {
        // main.js logs JSON.parse(i) when possible
        try {
          JSON.parse(i);
        } catch (_) {
          /* tolerated */
        }
        'Error' === n ? reject(Error(i)) : resolve({ vdi: n, details: i });
      };
      try {
        vdi.requestInfo(callback);
      } catch (e) {
        reject(e);
      }
    });
    assert.equal(info.vdi, '');
    assert.equal(!!info.vdi, false); // crashReporter.setVDIDetect(!!vdi)
    assert.equal(typeof JSON.parse(info.details), 'object');
  });

  test('VdiResult enum and bad callback', () => {
    assert.deepEqual(vdi.VdiResult, { NONE: '', ERROR: 'Error', CITRIX: 'Citrix', VMWARE: 'VMware', RDP: 'RDP' });
    assert.doesNotThrow(() => vdi.requestInfo(undefined));
  });
});

// ------------------------------------------------------------------ get_win_version
describe('get_win_version', () => {
  const mod = load('get_win_version');
  const { buildVersion, parseOsRelease } = load('get_win_version/lib/version.js');

  test('n.n() interop + JSON.parse(get_version()) as main.js does', () => {
    const interop = mod && mod.__esModule ? mod.default : mod;
    assert.equal(typeof interop.get_version, 'function');
    const e = JSON.parse(interop.get_version());
    assert.equal(e.error, undefined);
    assert.equal(e.isServer, false);
    for (const k of ['major', 'minor', 'build']) assert.equal(typeof e[k], 'number');
    assert.equal(typeof e.fullVersion, 'string');
  });

  test('buildVersion from os-release fixtures', () => {
    const ubuntu =
      'PRETTY_NAME="Ubuntu 22.04.4 LTS"\nNAME="Ubuntu"\nVERSION_ID="22.04"\nVERSION="22.04.4 LTS (Jammy Jellyfish)"\nID=ubuntu\n';
    const u = buildVersion(ubuntu);
    assert.equal(u.major, 22);
    assert.equal(u.minor, 4);
    assert.equal(u.fullVersion, 'Ubuntu 22.04.4 LTS');
    assert.equal(u.id, 'ubuntu');
    const arch = buildVersion('NAME="Arch Linux"\nID=arch\nBUILD_ID=rolling\n');
    assert.equal(arch.major, 0);
    assert.equal(arch.fullVersion, 'Arch Linux');
    const none = buildVersion(null);
    assert.ok(none.fullVersion.startsWith('Linux'));
    assert.equal(parseOsRelease('A="x \\"y\\""\n').A, 'x "y"');
  });
});

// ------------------------------------------------------------------ check-current-user-is-admin
describe('check-current-user-is-admin', () => {
  const mod = load('check-current-user-is-admin');
  test('currentUserIsAdmin() -> boolean (root on Linux)', () => {
    const r = mod.currentUserIsAdmin();
    assert.equal(typeof r, 'boolean');
    if (typeof process.getuid === 'function') assert.equal(r, process.getuid() === 0);
    else assert.equal(r, false);
  });
});
