'use strict';
/*
 * In-memory patches for vendor files that cannot run on Linux as shipped.
 *
 * Avaya's dist/ stays byte-identical on disk. The bootstrap wraps
 * Module.prototype._compile and applies these patches only to the listed
 * file, only in memory, at the moment it is compiled.
 *
 * Rules for every patch:
 *  - `find` must occur EXACTLY ONCE in the file. Zero or several matches
 *    means the vendor code changed (new MSI): the patch is not applied and
 *    the failure is reported (bootstrap log; assemble.sh refuses to build).
 *  - `replace` changes behaviour only where Linux would otherwise break.
 *  - `why` cites the evidence (webpack module, call path, observed log).
 */

const path = require('path');

const PATCHES = Object.freeze([
  Object.freeze({
    id: 'outlook-inert-config-on-linux',
    file: 'dist/main/main.js',
    find:
      'if(!e)throw Error("Unsupported platform for Outlook integration");return new OutlookControllerInfo(e)',
    replace:
      'if(!e)e={scriptsExt:"",scriptExecutor:"",datetimeFormat:"MM/DD/YYYY hh:mm:ss A",scriptExecutorArgs:[],scriptsDir:null};return new OutlookControllerInfo(e)',
    why:
      'Webpack module 32905 builds OutlookController at module load and throws on any platform other than ' +
      'macOS/Windows. It is required from Application._doRegisterConfigs without a try, so the startup ' +
      'orchestrator (Application.execute) rejects and no window is ever created (observed in WSL, ' +
      '2026-12-20: "UNHANDLED PROMISE REJECTION ... Unsupported platform for Outlook integration", empty ' +
      'CDP target list). The replacement gives Linux the same inert config shape Windows uses (no script ' +
      'executor). Outlook actions are only reached through IPC from the web app and then fail or report ' +
      '"not installed", which is accurate on Linux.',
  }),
]);

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    count++;
    i = haystack.indexOf(needle, i + needle.length);
  }
  return count;
}

/** Normalise a path for comparison ("dist/main/main.js" vs "dist\\main\\main.js"). */
function norm(p) {
  return path.normalize(p).replace(/\\/g, '/');
}

/**
 * Apply every patch whose `file` equals relFile.
 * Returns { source, applied: [id], failed: [{ id, matches }] }.
 */
function applyPatches(source, relFile, patches = PATCHES) {
  const rel = norm(relFile);
  const applied = [];
  const failed = [];
  let out = source;
  for (const p of patches) {
    if (norm(p.file) !== rel) continue;
    const matches = countOccurrences(out, p.find);
    if (matches === 1) {
      out = out.replace(p.find, () => p.replace);
      applied.push(p.id);
    } else {
      failed.push({ id: p.id, matches });
    }
  }
  return { source: out, applied, failed };
}

/** Distinct files the patch list targets. */
function patchedFiles(patches = PATCHES) {
  return [...new Set(patches.map((p) => norm(p.file)))];
}

/**
 * Wrap Module.prototype._compile so files under appRoot listed in `patches`
 * are patched in memory when compiled. `log(level, msg)` receives results.
 * Returns an uninstall function. Idempotent per Module.
 */
function installCompileHook(Module, appRoot, patches = PATCHES, log = () => {}) {
  const proto = Module && Module.prototype;
  if (!proto || typeof proto._compile !== 'function') {
    log('error', 'Module.prototype._compile not found; patches not installed');
    return () => {};
  }
  if (proto._compile.__linuxshimPatches) return () => {};
  const targets = new Map(patchedFiles(patches).map((rel) => [norm(path.join(appRoot, rel)), rel]));
  const original = proto._compile;
  const hooked = function _compile(content, filename, ...rest) {
    const rel = typeof filename === 'string' ? targets.get(norm(filename)) : undefined;
    if (rel !== undefined && typeof content === 'string') {
      const r = applyPatches(content, rel, patches);
      for (const id of r.applied) log('info', `applied ${id} to ${rel}`);
      for (const f of r.failed) {
        log('error', `NOT applied ${f.id} to ${rel}: expected exactly 1 match, found ${f.matches} (vendor code changed?)`);
      }
      content = r.source;
    }
    return original.call(this, content, filename, ...rest);
  };
  Object.defineProperty(hooked, '__linuxshimPatches', { value: true });
  proto._compile = hooked;
  return () => {
    if (proto._compile === hooked) proto._compile = original;
  };
}

module.exports = { PATCHES, countOccurrences, applyPatches, patchedFiles, installCompileHook };
