'use strict';
/**
 * MPRIS (org.mpris.MediaPlayer2) helpers with three interchangeable backends:
 *   1. playerctl                         (nicest output, often not installed)
 *   2. gdbus  (glib2 / libglib2.0-bin)   (present on GNOME, Cinnamon, MATE, Budgie, XFCE)
 *   3. dbus-send (dbus / dbus-tools)     (present on practically every desktop distro)
 * Every backend exposes: listPlayers() -> [busSuffix], status(p) -> 'Playing'|'Paused'|'Stopped'|'',
 * pause(p), play(p). A "player" is the bus-name suffix after org.mpris.MediaPlayer2.
 * (playerctl -l prints exactly that suffix, so the identifiers are shared.)
 */

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';

function lines(s) {
  return String(s || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function normStatus(s) {
  const m = /(Playing|Paused|Stopped)/.exec(String(s || ''));
  return m ? m[1] : '';
}

function makePlayerctl(run) {
  return {
    name: 'playerctl',
    cmd: 'playerctl',
    async listPlayers() {
      const r = await run('playerctl', ['-l']);
      // "No players found" is printed on stderr with exit 1.
      if (r.code !== 0) return [];
      return lines(r.stdout);
    },
    async status(p) {
      const r = await run('playerctl', ['-p', p, 'status']);
      return r.code === 0 ? normStatus(r.stdout) : '';
    },
    async pause(p) { await run('playerctl', ['-p', p, 'pause']); },
    async play(p) { await run('playerctl', ['-p', p, 'play']); },
  };
}

function makeGdbus(run) {
  return {
    name: 'gdbus',
    cmd: 'gdbus',
    async listPlayers() {
      const r = await run('gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus',
        '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.ListNames']);
      if (r.code !== 0) return [];
      // (['org.freedesktop.DBus', ':1.7', 'org.mpris.MediaPlayer2.vlc'],)
      const out = [];
      const re = /'org\.mpris\.MediaPlayer2\.([^']+)'/g;
      let m;
      while ((m = re.exec(r.stdout)) !== null) out.push(m[1]);
      return out;
    },
    async status(p) {
      const r = await run('gdbus', ['call', '--session', '--dest', MPRIS_PREFIX + p,
        '--object-path', MPRIS_PATH, '--method', 'org.freedesktop.DBus.Properties.Get',
        PLAYER_IFACE, 'PlaybackStatus']);
      // (<'Playing'>,)
      return r.code === 0 ? normStatus(r.stdout) : '';
    },
    async pause(p) {
      await run('gdbus', ['call', '--session', '--dest', MPRIS_PREFIX + p,
        '--object-path', MPRIS_PATH, '--method', `${PLAYER_IFACE}.Pause`]);
    },
    async play(p) {
      await run('gdbus', ['call', '--session', '--dest', MPRIS_PREFIX + p,
        '--object-path', MPRIS_PATH, '--method', `${PLAYER_IFACE}.Play`]);
    },
  };
}

function makeDbusSend(run) {
  return {
    name: 'dbus-send',
    cmd: 'dbus-send',
    async listPlayers() {
      const r = await run('dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus', 'org.freedesktop.DBus.ListNames']);
      if (r.code !== 0) return [];
      // string "org.mpris.MediaPlayer2.spotify"
      const out = [];
      const re = /string "org\.mpris\.MediaPlayer2\.([^"]+)"/g;
      let m;
      while ((m = re.exec(r.stdout)) !== null) out.push(m[1]);
      return out;
    },
    async status(p) {
      const r = await run('dbus-send', ['--session', '--print-reply', `--dest=${MPRIS_PREFIX}${p}`,
        MPRIS_PATH, 'org.freedesktop.DBus.Properties.Get',
        `string:${PLAYER_IFACE}`, 'string:PlaybackStatus']);
      //    variant       string "Playing"
      return r.code === 0 ? normStatus(r.stdout) : '';
    },
    async pause(p) {
      await run('dbus-send', ['--session', '--type=method_call', `--dest=${MPRIS_PREFIX}${p}`,
        MPRIS_PATH, `${PLAYER_IFACE}.Pause`]);
    },
    async play(p) {
      await run('dbus-send', ['--session', '--type=method_call', `--dest=${MPRIS_PREFIX}${p}`,
        MPRIS_PATH, `${PLAYER_IFACE}.Play`]);
    },
  };
}

function makeBackends(run) {
  return [makePlayerctl(run), makeGdbus(run), makeDbusSend(run)];
}

module.exports = { makeBackends, normStatus, MPRIS_PREFIX };
