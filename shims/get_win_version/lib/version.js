'use strict';
// os-release parsing for the get_win_version shim (pure, testable).

const fs = require('fs');
const os = require('os');

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (_) {
    return null;
  }
}

function parseOsRelease(text) {
  const out = {};
  if (!text) return out;
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v.replace(/\\(["'$`\\])/g, '$1');
  }
  return out;
}

function versionParts(s) {
  const nums = String(s || '')
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map(Number);
  return { major: nums[0] || 0, minor: nums[1] || 0, build: nums[2] || 0 };
}

/** Build the get_version() object from os-release text. */
function buildVersion(osReleaseText) {
  const rel = parseOsRelease(osReleaseText);
  const kernel = (() => {
    try {
      return os.release();
    } catch (_) {
      return '';
    }
  })();
  const hasRelease = !!(rel.ID || rel.NAME || rel.VERSION_ID);
  const parts = versionParts(rel.VERSION_ID || (hasRelease ? '' : kernel));
  const fullVersion =
    rel.PRETTY_NAME ||
    [rel.NAME, rel.VERSION || rel.VERSION_ID].filter(Boolean).join(' ') ||
    `Linux ${kernel}`.trim();
  return {
    major: parts.major,
    minor: parts.minor,
    build: parts.build,
    fullVersion,
    isServer: false,
    platform: 'linux',
    id: rel.ID || 'linux',
    versionId: rel.VERSION_ID || '',
    kernel,
  };
}

module.exports = { readText, parseOsRelease, buildVersion };
