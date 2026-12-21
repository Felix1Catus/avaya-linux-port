'use strict';
// Small helpers shared by the jdt-native-sdk Linux shim.
// Nothing here runs at require() time beyond defining functions.

const fs = require('fs');

const TAG = '[linuxshim:jdt-native-sdk]';
const warned = new Set();

function warnOnce(key, ...msg) {
  if (warned.has(key)) return;
  warned.add(key);
  try {
    console.warn(TAG, ...msg);
  } catch (_) {
    /* console may be unavailable */
  }
}

let childProcess = null;
function cp() {
  if (!childProcess) childProcess = require('child_process');
  return childProcess;
}

// Environment that keeps CLI output stable (untranslated) for parsing.
function cEnv() {
  return Object.assign({}, process.env, { LC_ALL: 'C', LANG: 'C', LANGUAGE: '' });
}

/**
 * Run a command asynchronously. Never rejects.
 * Resolves { ok, stdout, missing } where missing=true means the binary is absent.
 */
function run(cmd, args, timeout = 2000) {
  return new Promise((resolve) => {
    try {
      cp().execFile(
        cmd,
        args,
        { timeout, env: cEnv(), windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
          if (err) {
            resolve({ ok: false, stdout: String(stdout || ''), missing: err.code === 'ENOENT' });
          } else {
            resolve({ ok: true, stdout: String(stdout || ''), missing: false });
          }
        }
      );
    } catch (_) {
      resolve({ ok: false, stdout: '', missing: true });
    }
  });
}

/** Run a command synchronously with a short timeout. Returns stdout or null. Never throws. */
function runSync(cmd, args, timeout = 500) {
  try {
    return String(
      cp().execFileSync(cmd, args, {
        timeout,
        env: cEnv(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    );
  } catch (_) {
    return null;
  }
}

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (_) {
    return null;
  }
}

async function readTextAsync(p) {
  try {
    return await fs.promises.readFile(p, 'utf8');
  } catch (_) {
    return null;
  }
}

module.exports = { TAG, warnOnce, run, runSync, readText, readTextAsync };
