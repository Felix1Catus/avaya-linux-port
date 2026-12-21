'use strict';
// Pure text parsers for Linux system sources. No I/O here so they can be
// unit-tested on any OS with fixture text.

/** "en_US.UTF-8@euro" -> "en-US"; returns null for C/POSIX/empty/invalid. */
function posixLocaleToBcp47(value) {
  if (!value || typeof value !== 'string') return null;
  const first = value.split(':')[0].trim(); // LANGUAGE-style lists
  if (!first || first === 'C' || first === 'POSIX' || /^C\./.test(first)) return null;
  const base = first.split('.')[0].split('@')[0].replace(/_/g, '-');
  try {
    const canon = Intl.getCanonicalLocales(base);
    return canon && canon[0] ? canon[0] : null;
  } catch (_) {
    return null;
  }
}

/** First "cpu " line of /proc/stat -> { idle, total } in jiffies, or null. */
function parseProcStatCpu(text) {
  if (!text) return null;
  const line = text.split('\n').find((l) => /^cpu\s/.test(l));
  if (!line) return null;
  const v = line.trim().split(/\s+/).slice(1).map((x) => Number(x) || 0);
  if (v.length < 4) return null;
  // user nice system idle iowait irq softirq steal (guest/guest_nice are already in user/nice)
  const fields = v.slice(0, 8);
  const total = fields.reduce((a, b) => a + b, 0);
  const idle = (v[3] || 0) + (v[4] || 0);
  return { idle, total };
}

/** /proc/meminfo or /proc/<pid>/status "Key:   123 kB" -> { Key: bytes } (plain numbers kept as-is). */
function parseKbTable(text) {
  const out = {};
  if (!text) return out;
  for (const line of text.split('\n')) {
    const m = /^([A-Za-z0-9_()]+):\s+(\d+)(\s*kB)?/.exec(line);
    if (m) out[m[1]] = m[3] ? Number(m[2]) * 1024 : Number(m[2]);
  }
  return out;
}

/** /proc/<pid>/stat -> { name, ppid } (comm may contain spaces and parentheses). */
function parsePidStat(text) {
  if (!text) return null;
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const name = text.slice(open + 1, close);
  const rest = text.slice(close + 2).split(' ');
  const ppid = Number(rest[1]);
  if (!Number.isFinite(ppid)) return null;
  return { name, ppid };
}

/**
 * /proc/asound/cards ->
 *   [{ index, id, driver, description }]
 * Line format: " 0 [PCH            ]: HDA-Intel - HDA Intel PCH"
 */
function parseAsoundCards(text) {
  const cards = [];
  if (!text) return cards;
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+\[([^\]]*)\]:\s*(.*?)\s+-\s+(.*)$/.exec(line);
    if (m) {
      cards.push({ index: Number(m[1]), id: m[2].trim(), driver: m[3].trim(), description: m[4].trim() });
    }
  }
  return cards;
}

/** "Advanced Linux Sound Architecture Driver Version k6.5.0-21-generic." -> "k6.5.0-21-generic" */
function parseAsoundVersion(text) {
  if (!text) return '';
  const m = /Version\s+(\S+?)\.?\s*$/m.exec(text.trim());
  return m ? m[1] : '';
}

/** Average of "NN%" values in a pactl volume line -> number 0..150, or null. */
function parsePercentAverage(text) {
  if (!text) return null;
  const nums = [];
  const re = /(\d+)%/g;
  let m;
  while ((m = re.exec(text))) nums.push(Number(m[1]));
  if (!nums.length) return null;
  return Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
}

/** pactl "Mute: yes" -> true/false/null */
function parsePactlMute(text) {
  if (!text) return null;
  const m = /Mute:\s*(yes|no)/i.exec(text);
  return m ? m[1].toLowerCase() === 'yes' : null;
}

/** wpctl "Volume: 0.40 [MUTED]" -> { volume: 40, mute: true } or null */
function parseWpctlVolume(text) {
  if (!text) return null;
  const m = /Volume:\s*([\d.]+)/.exec(text);
  if (!m) return null;
  return { volume: Math.round(Number(m[1]) * 100), mute: /\[MUTED\]/.test(text) };
}

/** Volume of one pactl JSON device object -> 0..150 */
function pactlJsonVolume(dev) {
  const vol = dev && dev.volume;
  if (!vol || typeof vol !== 'object') return null;
  const nums = [];
  for (const ch of Object.values(vol)) {
    if (ch && typeof ch.value_percent === 'string') {
      const n = parseInt(ch.value_percent, 10);
      if (Number.isFinite(n)) nums.push(n);
    } else if (ch && typeof ch.value === 'number') {
      nums.push(Math.round((ch.value / 65536) * 100));
    }
  }
  if (!nums.length) return null;
  return Math.round(nums.reduce((a, b) => a + b, 0) / nums.length);
}

/** Strip Chromium/Windows-style label prefixes and trailing "(xxxx:yyyy)" USB ids. */
function normalizeDeviceLabel(label) {
  if (!label || typeof label !== 'string') return '';
  return label
    .replace(/^(Default|Communications)\s*-\s*/i, '')
    .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '')
    .trim()
    .toLowerCase();
}

/**
 * Pick a device from a pactl JSON list by label; falls back to the default
 * device name. Monitors are excluded for sources.
 */
function pickPactlDevice(devices, label, defaultName) {
  if (!Array.isArray(devices) || !devices.length) return null;
  const list = devices.filter((d) => d && !/\.monitor$/.test(d.name || ''));
  const want = normalizeDeviceLabel(label);
  if (want && want !== 'default' && want !== 'communications') {
    const exact = list.find(
      (d) => (d.description || '').toLowerCase() === want || (d.name || '').toLowerCase() === want
    );
    if (exact) return exact;
    const partial = list.find(
      (d) =>
        (d.description && (d.description.toLowerCase().includes(want) || want.includes(d.description.toLowerCase())))
    );
    if (partial) return partial;
  }
  if (defaultName) {
    const def = list.find((d) => d.name === defaultName);
    if (def) return def;
  }
  return list[0] || null;
}

/** "Default Sink: foo" from `pactl info` */
function parsePactlInfoDefault(text, kind) {
  if (!text) return null;
  const re = kind === 'source' ? /Default Source:\s*(\S+)/ : /Default Sink:\s*(\S+)/;
  const m = re.exec(text);
  return m ? m[1] : null;
}

/**
 * /proc/self/mountinfo -> [{ mountPoint, majorMinor, fsType, source }]
 */
function parseMountinfo(text) {
  const out = [];
  if (!text) return out;
  const unescape = (s) => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split(' ');
    const sep = parts.indexOf('-');
    if (sep < 0 || parts.length < 5) continue;
    out.push({
      majorMinor: parts[2],
      mountPoint: unescape(parts[4]),
      fsType: parts[sep + 1] || '',
      source: unescape(parts[sep + 2] || ''),
    });
  }
  return out;
}

/** Longest mount point that contains `p` (absolute POSIX path). */
function findMountFor(mounts, p) {
  let best = null;
  for (const m of mounts) {
    const mp = m.mountPoint;
    const inside = mp === '/' || p === mp || p.startsWith(mp.endsWith('/') ? mp : mp + '/');
    if (inside && (!best || mp.length >= best.mountPoint.length)) best = m;
  }
  return best;
}

/** /proc/pressure/memory -> { someAvg10, fullAvg10 } or null */
function parsePsi(text) {
  if (!text) return null;
  const some = /some\s+avg10=([\d.]+)/.exec(text);
  const full = /full\s+avg10=([\d.]+)/.exec(text);
  if (!some) return null;
  return { someAvg10: Number(some[1]), fullAvg10: full ? Number(full[1]) : 0 };
}

/** KEY="value" os-release style file -> object */
function parseOsRelease(text) {
  const out = {};
  if (!text) return out;
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v.replace(/\\(["'$`\\])/g, '$1');
  }
  return out;
}

/** Simple INI reader -> { section: { key: value } } (used for kdeglobals) */
function parseIni(text) {
  const out = {};
  if (!text) return out;
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const s = /^\[(.*)\]$/.exec(line);
    if (s) {
      section = s[1];
      out[section] = out[section] || {};
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0) {
      out[section] = out[section] || {};
      out[section][line.slice(0, eq).trim().replace(/\[\$[a-z]+\]$/, '')] = line.slice(eq + 1).trim();
    }
  }
  return out;
}

module.exports = {
  posixLocaleToBcp47,
  parseProcStatCpu,
  parseKbTable,
  parsePidStat,
  parseAsoundCards,
  parseAsoundVersion,
  parsePercentAverage,
  parsePactlMute,
  parseWpctlVolume,
  pactlJsonVolume,
  normalizeDeviceLabel,
  pickPactlDevice,
  parsePactlInfoDefault,
  parseMountinfo,
  findMountFor,
  parsePsi,
  parseOsRelease,
  parseIni,
};
