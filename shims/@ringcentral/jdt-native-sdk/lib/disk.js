'use strict';
// Disk helpers: statfs for capacity, /proc/self/mountinfo + /sys/dev/block
// for SSD detection, a bounded recursive walk for directory sizes.

const fs = require('fs');
const path = require('path');
const { warnOnce, readTextAsync } = require('./util');
const P = require('./parsers');

async function statfs(p) {
  if (typeof fs.promises.statfs === 'function') return fs.promises.statfs(p);
  if (typeof fs.statfsSync === 'function') return fs.statfsSync(p);
  throw new Error('statfs unavailable');
}

function devMajorMinor(rdev) {
  // glibc encoding of dev_t
  const major = Number((BigInt(rdev) >> 8n) & 0xfffn) | Number((BigInt(rdev) >> 32n) & ~0xfffn);
  const minor = Number(BigInt(rdev) & 0xffn) | Number((BigInt(rdev) >> 12n) & ~0xffn);
  return `${major}:${minor}`;
}

async function rotationalOf(sysDir, depth = 0) {
  if (depth > 4) return null;
  let real;
  try {
    real = await fs.promises.realpath(sysDir);
  } catch (_) {
    return null;
  }
  // Partition -> parent disk
  try {
    await fs.promises.access(path.join(real, 'partition'));
    real = path.dirname(real);
  } catch (_) {
    /* not a partition */
  }
  const rot = await readTextAsync(path.join(real, 'queue', 'rotational'));
  // device-mapper / md: follow the first slave
  let slaves = [];
  try {
    slaves = await fs.promises.readdir(path.join(real, 'slaves'));
  } catch (_) {
    /* none */
  }
  if (slaves.length) {
    const r = await rotationalOf(path.join(real, 'slaves', slaves[0]), depth + 1);
    if (r !== null) return r;
  }
  if (rot !== null) return rot.trim() === '1';
  return null;
}

/** true = SSD, false = rotational or unknown */
async function isSsdPath(p) {
  if (process.platform !== 'linux') return false;
  try {
    const mounts = P.parseMountinfo(await readTextAsync('/proc/self/mountinfo'));
    let abs = p;
    try {
      abs = await fs.promises.realpath(p);
    } catch (_) {
      /* keep */
    }
    const m = P.findMountFor(mounts, abs);
    if (!m) return false;
    let mm = m.majorMinor;
    if (mm.startsWith('0:') && m.source.startsWith('/dev/')) {
      // btrfs/zfs/etc report an anonymous dev; resolve the backing block device
      try {
        const st = await fs.promises.stat(m.source);
        mm = devMajorMinor(st.rdev);
      } catch (_) {
        return false;
      }
    }
    if (mm.startsWith('0:')) return false;
    const rot = await rotationalOf(`/sys/dev/block/${mm}`);
    return rot === false;
  } catch (_) {
    return false;
  }
}

/** Vendor shape: { name, totalSize, freeSize, isSsd, error } (error 0 = success). */
async function getDiskInfo(deviceName) {
  const name = deviceName !== null && deviceName !== undefined ? deviceName : '';
  const target = typeof name === 'string' && name ? name : '/';
  try {
    const s = await statfs(target);
    const bsize = Number(s.bsize) || 0;
    const totalSize = Number(s.blocks) * bsize;
    const freeSize = Number(s.bavail) * bsize;
    const isSsd = await isSsdPath(target);
    return { name, totalSize, freeSize, isSsd, error: 0 };
  } catch (e) {
    warnOnce('statfs:' + target, `getDiskInfo(${target}) failed:`, e && e.message);
    return { name, totalSize: 0, freeSize: 0, isSsd: false, error: -1 };
  }
}

const MAX_ENTRIES = 300000;

async function dirSize(root) {
  let total = 0;
  let seen = 0;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const ent of entries) {
      if (++seen > MAX_ENTRIES) return total;
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        stack.push(full);
      } else {
        try {
          const st = await fs.promises.lstat(full);
          total += st.size;
        } catch (_) {
          /* vanished */
        }
      }
    }
  }
  return total;
}

/** -> [{ path, size, error }] */
async function getDirectoriesInfo(directoryPaths) {
  if (!Array.isArray(directoryPaths)) return [];
  const out = [];
  for (const p of directoryPaths) {
    if (typeof p !== 'string') continue;
    try {
      const st = await fs.promises.stat(p);
      const size = st.isDirectory() ? await dirSize(p) : st.size;
      out.push({ path: p, size, error: 0 });
    } catch (_) {
      out.push({ path: p, size: 0, error: -1 });
    }
  }
  return out;
}

module.exports = { getDiskInfo, getDirectoriesInfo, isSsdPath, devMajorMinor };
