'use strict';
// Audio helpers: ALSA driver info from /proc/asound, device volume via
// pactl (PulseAudio and PipeWire-pulse) with a wpctl (WirePlumber) fallback.

const { warnOnce, run, readText } = require('./util');
const P = require('./parsers');

/**
 * Same shape the Windows native addon builds from the registry
 * (DriverDesc/DriverVersion/DriverDate): { audioDriverInfo: [{ Description, Version, Date }] }.
 * Returns {} (the vendor fallback) when ALSA info is unavailable.
 */
function getAudioDriverInfoSync() {
  const cards = P.parseAsoundCards(readText('/proc/asound/cards'));
  if (!cards.length) {
    warnOnce('asound', 'no /proc/asound/cards; getAudioDriverInfo returns {}');
    return {};
  }
  const version = P.parseAsoundVersion(readText('/proc/asound/version'));
  return {
    audioDriverInfo: cards.map((c) => ({
      Description: c.driver ? `${c.description} (${c.driver})` : c.description,
      Version: version,
      Date: '',
    })),
  };
}

let pactlJsonSupported = null; // null = unknown, false = old pactl without --format=json

async function pactlJsonList(kind) {
  if (pactlJsonSupported === false) return null;
  const r = await run('pactl', ['--format=json', 'list', kind === 'source' ? 'sources' : 'sinks']);
  if (r.missing) return undefined; // pactl not installed
  if (!r.ok) {
    pactlJsonSupported = false;
    return null;
  }
  try {
    const parsed = JSON.parse(r.stdout);
    pactlJsonSupported = true;
    return Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    pactlJsonSupported = false;
    return null;
  }
}

async function pactlDefaultName(kind) {
  const r = await run('pactl', [kind === 'source' ? 'get-default-source' : 'get-default-sink']);
  if (r.ok && r.stdout.trim()) return r.stdout.trim();
  const info = await run('pactl', ['info']);
  return info.ok ? P.parsePactlInfoDefault(info.stdout, kind) : null;
}

async function viaPactlJson(kind, label) {
  const list = await pactlJsonList(kind);
  if (list === undefined) return undefined;
  if (!list) return null;
  const def = await pactlDefaultName(kind);
  const dev = P.pickPactlDevice(list, label, def);
  if (!dev) return null;
  const volume = P.pactlJsonVolume(dev);
  if (volume === null) return null;
  return { volume, mute: !!dev.mute };
}

async function viaPactlText(kind) {
  const target = kind === 'source' ? '@DEFAULT_SOURCE@' : '@DEFAULT_SINK@';
  const v = await run('pactl', [kind === 'source' ? 'get-source-volume' : 'get-sink-volume', target]);
  if (v.missing) return undefined;
  if (!v.ok) return null;
  const volume = P.parsePercentAverage(v.stdout);
  if (volume === null) return null;
  const m = await run('pactl', [kind === 'source' ? 'get-source-mute' : 'get-sink-mute', target]);
  return { volume, mute: !!P.parsePactlMute(m.stdout) };
}

async function viaWpctl(kind) {
  const r = await run('wpctl', ['get-volume', kind === 'source' ? '@DEFAULT_AUDIO_SOURCE@' : '@DEFAULT_AUDIO_SINK@']);
  if (r.missing) return undefined;
  return r.ok ? P.parseWpctlVolume(r.stdout) : null;
}

/** -> { volume: 0..100+, mute: boolean } or null */
async function getSideVolume(kind, label) {
  let missingAll = true;
  for (const fn of [() => viaPactlJson(kind, label), () => viaPactlText(kind), () => viaWpctl(kind)]) {
    let res;
    try {
      res = await fn();
    } catch (_) {
      res = null;
    }
    if (res !== undefined) missingAll = false;
    if (res) return res;
  }
  if (missingAll) warnOnce('audio-cli', 'neither pactl nor wpctl found; getAudioDeviceVolume returns {}');
  return null;
}

/**
 * Resolves { input?: {volume, mute}, output?: {volume, mute} }; {} when unsupported.
 * volume is a percentage (0..100, may exceed 100 when the user boosted it).
 */
async function getAudioDeviceVolume(inputName, outputName) {
  if (process.platform !== 'linux') return {};
  const [input, output] = await Promise.all([getSideVolume('source', inputName), getSideVolume('sink', outputName)]);
  const out = {};
  if (input) out.input = input;
  if (output) out.output = output;
  return out;
}

module.exports = { getAudioDriverInfoSync, getAudioDeviceVolume };
