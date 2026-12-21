'use strict';
/*
 * Linux bootstrap for the repacked Avaya Cloud app.asar.
 *
 * package.json "main" points here; the vendor entry point is kept in
 * package.json "avayaOriginalMain" and is required at the end of run().
 * Everything here is original code. It only prepares the Electron main
 * process for Linux and then hands over to the unmodified vendor bundle.
 *
 * Evidence for every step is in linux/README.md ("Why each step exists").
 *
 * Under plain Node (tests, build checks) this file only exports helpers and
 * configuration. run() executes only when this file is the Electron main
 * module.
 */

const path = require('path');
const fs = require('fs');

const LOG_PREFIX = '[linuxshim:bootstrap]';

const CONFIG = Object.freeze({
  // Desktop entry file name. Electron derives CHROME_DESKTOP (used by
  // xdg-settings in setAsDefaultProtocolClient) and the Wayland app_id from it.
  desktopName: 'avaya-cloud.desktop',
  // WM_CLASS class on X11 is app.name, which comes from package.json "name".
  // Kept for the .desktop StartupWMClass. Do not call app.setName(): the brand
  // module derives appName (and so its config/log dir "~/.config/Avaya Cloud")
  // from it, and Electron's own userData ("~/.config/AvayaCloud") follows it.
  wmClass: 'AvayaCloud',
  // Brand config (main.js webpack module 28434) "protocols[].schemes".
  // setAsDefault:true schemes are claimed by main.js itself at load time.
  defaultSchemes: Object.freeze(['rcvdt', 'rcapp']),
  // setAsDefault:false schemes: offered as candidates through the .desktop
  // MimeType list only (Windows adds them to the "default apps" list only).
  candidateSchemes: Object.freeze(['callto', 'fax', 'tel']),
  // Chromium 130 feature names. assemble.sh checks each name against the
  // Electron binary and writes linux/flags.json with the names it found.
  enableFeatures: Object.freeze(['WebRTCPipeWireCapturer', 'WaylandWindowDecorations']),
  ozonePlatformHint: 'auto',
  // Window icon (X11 _NET_WM_ICON). Relative to process.resourcesPath.
  windowIcon: path.join('assets', 'icon', 'mac.iconset', 'icon_256x256.png'),
});

// Switches whose values are comma-separated lists. Chromium keeps only the
// last value of a repeated switch, and main.js appends its own
// "enable-features" later, so values must be merged, not replaced.
const LIST_SWITCHES = new Set([
  'enable-features',
  'disable-features',
  'enable-blink-features',
  'disable-blink-features',
]);

function warn(...args) {
  try {
    console.warn(LOG_PREFIX, ...args);
  } catch (_) {
    /* console unavailable: nothing to do */
  }
}

function splitList(value) {
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Union of comma-separated lists, first occurrence order kept. */
function mergeList(...values) {
  const out = [];
  const seen = new Set();
  for (const v of values) {
    const items = Array.isArray(v) ? v : splitList(v);
    for (const item of items) {
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
  }
  return out;
}

/**
 * Wrap commandLine.appendSwitch so list switches are merged with any value
 * already present (command line or earlier appendSwitch). Returns true when
 * the wrapper is installed.
 */
function installSwitchMerger(commandLine) {
  if (!commandLine || typeof commandLine.appendSwitch !== 'function') return false;
  if (commandLine.appendSwitch.__linuxshimMerger) return true;
  const original = commandLine.appendSwitch;
  const merged = function appendSwitch(name, value, ...rest) {
    if (LIST_SWITCHES.has(name) && typeof value === 'string') {
      try {
        if (commandLine.hasSwitch(name)) {
          value = mergeList(commandLine.getSwitchValue(name), value).join(',');
        }
      } catch (_) {
        /* keep the caller's value */
      }
    }
    return original.call(this === undefined ? commandLine : this, name, value, ...rest);
  };
  Object.defineProperty(merged, '__linuxshimMerger', { value: true });
  try {
    commandLine.appendSwitch = merged;
  } catch (_) {
    return false;
  }
  return commandLine.appendSwitch === merged;
}

// main.js self-relaunch (app.relaunch) passes process.argv.slice(1) plus this
// flag (webpack module 30561), so a relaunched process still carries the
// deep link it was first started with.
const RELAUNCH_FLAG = '--relaunch';

/**
 * Deep links in argv for the given schemes ("tel:+1555", "rcapp://x").
 * None for a self-relaunched process: the link was handled by the process
 * that relaunched, and replaying it would redo a call or meeting join.
 */
function extractDeepLinks(argv, schemes) {
  if (!Array.isArray(argv)) return [];
  if (argv.includes(RELAUNCH_FLAG)) return [];
  const list = schemes.map((s) => s.toLowerCase());
  return argv.slice(1).filter((arg) => {
    if (typeof arg !== 'string' || arg.startsWith('-')) return false;
    const m = /^([a-z][a-z0-9+.-]*):/i.exec(arg);
    return !!m && list.includes(m[1].toLowerCase());
  });
}

/** Feature list: linux/flags.json written by assemble.sh, else CONFIG. */
function loadEnableFeatures(dir, fsImpl = fs) {
  try {
    const raw = fsImpl.readFileSync(path.join(dir, 'flags.json'), 'utf8');
    const data = JSON.parse(raw);
    if (Array.isArray(data.enableFeatures)) {
      return data.enableFeatures.filter((s) => typeof s === 'string' && /^[A-Za-z0-9_]+$/.test(s));
    }
  } catch (_) {
    /* no validated list: use defaults */
  }
  return CONFIG.enableFeatures.slice();
}

/** Schemes the user asked to claim via AVAYA_CLAIM_SCHEMES="tel,callto". */
function claimedSchemes(env) {
  const known = new Set([...CONFIG.defaultSchemes, ...CONFIG.candidateSchemes]);
  return mergeList(
    splitList(env.AVAYA_CLAIM_SCHEMES || '')
      .map((s) => s.toLowerCase())
      .filter((s) => known.has(s)),
  );
}

function registerProtocolClients(app, schemes) {
  const done = [];
  for (const scheme of schemes) {
    try {
      if (!app.isDefaultProtocolClient(scheme)) app.setAsDefaultProtocolClient(scheme);
      done.push(scheme);
    } catch (e) {
      warn(`setAsDefaultProtocolClient(${scheme}) failed:`, e && e.message);
    }
  }
  return done;
}

/**
 * Prepare the main process and load the vendor entry point.
 * deps: { electron, proc, appRoot, requireFn, fsImpl }
 * Returns a summary object (used by tests).
 */
function run(deps = {}) {
  const proc = deps.proc || process;
  const appRoot = deps.appRoot || path.join(__dirname, '..');
  const fsImpl = deps.fsImpl || fs;
  const requireFn = deps.requireFn || require;
  const summary = { linux: proc.platform === 'linux', steps: [] };

  if (summary.linux) {
    const electron = deps.electron || requireFn('electron');
    const app = electron.app;
    const env = proc.env;

    // 1. Updater: main.js isAutoUpdateDisabled() honors _NO_UPDATE_ (and is
    //    hard-wired true in this build). electron-updater's AppImageUpdater is
    //    only active when APPIMAGE is set, so hide it unless opted in.
    env._NO_UPDATE_ = 'true';
    if (env.APPIMAGE && env.AVAYA_ALLOW_APPIMAGE_UPDATE !== '1') {
      env.AVAYA_APPIMAGE = env.APPIMAGE;
      delete env.APPIMAGE;
    }
    summary.steps.push('no-update');

    // 2. Command-line switches (before the vendor code adds its own).
    const cl = app && app.commandLine;
    if (cl) {
      summary.mergerInstalled = installSwitchMerger(cl);
      if (!summary.mergerInstalled) warn('could not wrap app.commandLine.appendSwitch; features may be overwritten');
      try {
        if (!cl.hasSwitch('ozone-platform') && !cl.hasSwitch('ozone-platform-hint')) {
          // run.sh passes this on the real command line too: Electron may pick
          // the Ozone platform before any JS runs.
          cl.appendSwitch('ozone-platform-hint', CONFIG.ozonePlatformHint);
        }
        const features = loadEnableFeatures(__dirname, fsImpl);
        if (features.length) cl.appendSwitch('enable-features', features.join(','));
        summary.enableFeatures = features;
        summary.steps.push('switches');
      } catch (e) {
        warn('setting command-line switches failed:', e && e.message);
      }
    }

    // 3. Desktop integration name (CHROME_DESKTOP). Electron also reads
    //    package.json "desktopName", which assemble.sh sets; this is a fallback.
    try {
      if (app && typeof app.setDesktopName === 'function') {
        app.setDesktopName(CONFIG.desktopName);
        summary.steps.push('desktop-name');
      }
    } catch (e) {
      warn('setDesktopName failed:', e && e.message);
    }

    // 4. Protocol clients. main.js claims rcvdt/rcapp itself at load time; only
    //    schemes the user opted into are claimed here.
    if (app && app.isPackaged) {
      const claim = claimedSchemes(env);
      if (claim.length) summary.claimed = registerProtocolClients(app, claim);
    }

    // 5. Cold-start deep link: main.js reads argv URLs only when
    //    platform === 'win32'; its macOS "open-url" handler is generic and
    //    caches the URL until the main window exists.
    const links = extractDeepLinks(proc.argv, [...CONFIG.defaultSchemes, ...CONFIG.candidateSchemes]);
    summary.deepLinks = links;
    if (links.length && app && typeof app.once === 'function') {
      app.once('ready', () => {
        setImmediate(() => {
          try {
            if (typeof app.hasSingleInstanceLock === 'function' && !app.hasSingleInstanceLock()) return;
            for (const url of links) app.emit('open-url', { preventDefault() {} }, url);
          } catch (e) {
            warn('forwarding deep link failed:', e && e.message);
          }
        });
      });
    }

    // 6. Window icon for X11 window managers that ignore the .desktop icon.
    try {
      const icon = path.join(proc.resourcesPath || '', CONFIG.windowIcon);
      if (proc.resourcesPath && fsImpl.existsSync(icon) && app && typeof app.on === 'function') {
        app.on('browser-window-created', (_event, win) => {
          try {
            if (win && typeof win.setIcon === 'function') win.setIcon(icon);
          } catch (_) {
            /* cosmetic only */
          }
        });
        summary.steps.push('window-icon');
      }
    } catch (_) {
      /* cosmetic only */
    }
  }

  // 7. In-memory patches for vendor code that throws on Linux (linux/patches.js).
  //    dist/ stays byte-identical on disk; patches apply only at compile time
  //    and only when they match exactly once.
  if (summary.linux) {
    try {
      // Our own modules load with this file's require; requireFn is only the
      // injection point for the vendor entry (step 8).
      const patches = deps.patches || require('./patches.js');
      const ModuleImpl = deps.moduleImpl || require('module');
      summary.patchLog = [];
      patches.installCompileHook(ModuleImpl, appRoot, patches.PATCHES, (level, msg) => {
        summary.patchLog.push(`${level}: ${msg}`);
        if (level === 'error') warn('patch', msg);
        else {
          try {
            console.log(`${LOG_PREFIX} patch ${msg}`);
          } catch (_) {
            /* console unavailable */
          }
        }
      });
      summary.steps.push('patches');
    } catch (e) {
      warn('installing vendor patches failed:', e && e.message);
    }
  }

  // 8. Hand over to the vendor entry point. Errors here must surface.
  const pkg = JSON.parse(fsImpl.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
  const originalMain = pkg.avayaOriginalMain || './dist/main/main.js';
  summary.originalMain = path.join(appRoot, originalMain);
  requireFn(summary.originalMain);
  return summary;
}

module.exports = {
  CONFIG,
  LIST_SWITCHES,
  RELAUNCH_FLAG,
  splitList,
  mergeList,
  installSwitchMerger,
  extractDeepLinks,
  loadEnableFeatures,
  claimedSchemes,
  registerProtocolClients,
  run,
};

if (require.main === module && process.versions.electron && process.type === 'browser') {
  run();
}
