#!/usr/bin/env bash
# selftest.sh [extracted-msi-dir] [workdir]
#
# Offline end-to-end test of build/assemble.sh on the real vendor app.asar
# with a synthetic Electron zip (no network):
#   1. good run          -> assemble succeeds, check-layout passes
#   2. second run        -> idempotent, same dist/ fingerprint
#   3. bad sha256        -> assemble fails hard
#   4. missing shim      -> assemble fails unless ALLOW_MISSING_SHIMS=1
#
# Defaults: extracted dir = work/msi (msiexec /a tree), workdir = mktemp.
# Needs node/npx with @electron/asar reachable (set npm_config_offline=true
# and ASAR_PKG to a cached spec for fully offline runs) and python3 or zip.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
SRC="${1:-$REPO/work/msi}"
W="${2:-$(mktemp -d "${TMPDIR:-/tmp}/avaya-selftest.XXXXXX")}"
mkdir -p "$W"
fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() {
  printf 'FAIL  %s\n' "$1"
  fails=$((fails + 1))
}

[ -d "$SRC" ] || {
  echo "SKIP  no extracted MSI at $SRC"
  exit 0
}

# ---- synthetic Electron 33.3.1 linux-x64 zip ----
FE="$W/fake-electron"
rm -rf "$FE"
mkdir -p "$FE/locales" "$FE/resources"
# ELF magic + the feature names assemble.sh looks for (one deliberately absent).
printf '\177ELF\002\001\001\000fake WebRTCPipeWireCapturer ' >"$FE/electron"
printf '33.3.1' >"$FE/version"
for f in chrome-sandbox chrome_crashpad_handler icudtl.dat resources.pak snapshot_blob.bin \
  v8_context_snapshot.bin chrome_100_percent.pak chrome_200_percent.pak libffmpeg.so LICENSE; do
  printf 'x' >"$FE/$f"
done
printf 'x' >"$FE/locales/en-US.pak"
printf 'x' >"$FE/resources/default_app.asar"
ZIP="$W/electron-v33.3.1-linux-x64.zip"
py="$(command -v python3 || command -v python || true)"
make_zip() { # make_zip <srcdir> <zip>
  local src="$1" out="$2" zp fp
  rm -f "$out"
  if command -v zip >/dev/null 2>&1; then
    (cd "$src" && zip -q -r "$out" .)
    return
  fi
  [ -n "$py" ] || return 1
  zp="$out"
  fp="$src"
  if command -v cygpath >/dev/null 2>&1; then zp="$(cygpath -m "$out")"; fp="$(cygpath -m "$src")"; fi
  "$py" -I -c '
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, dirs, files in os.walk(src):
        for name in files:
            p = os.path.join(root, name)
            arc = os.path.relpath(p, src).replace(os.sep, "/")
            info = zipfile.ZipInfo(arc)
            mode = 0o755 if name in ("electron", "chrome-sandbox", "chrome_crashpad_handler") else 0o644
            info.external_attr = (0o100000 | mode) << 16
            with open(p, "rb") as fh:
                z.writestr(info, fh.read())
' "$fp" "$zp"
}
make_zip "$FE" "$ZIP" || {
  echo "SKIP  need zip or python3 to build the fake Electron zip"
  exit 0
}
SUM="$(sha256sum "$ZIP" | awk '{print $1}')"
printf '%s *electron-v33.3.1-linux-x64.zip\n0000 *other.zip\n' "$SUM" >"$W/SHASUMS256.txt"
printf '%s *electron-v33.3.1-linux-x64.zip\n' "$(printf '0%.0s' {1..64})" >"$W/BAD-SHASUMS256.txt"

export ELECTRON_ZIP="$ZIP"
export AVAYA_BUILD_CACHE="$W/cache"

# ---- 1. good run ----
OUT="$W/out"
if ELECTRON_SHASUMS="$W/SHASUMS256.txt" bash "$REPO/build/assemble.sh" "$SRC" "$OUT" >"$W/run1.log" 2>&1; then
  pass "assemble.sh succeeds (log: $W/run1.log)"
else
  fail "assemble.sh failed (log: $W/run1.log)"
  tail -30 "$W/run1.log"
fi
grep -q '^---- .* 0 failed' "$W/run1.log" && pass "check-layout passes inside assemble" || fail "check-layout did not pass"
grep -q "Chromium feature 'WaylandWindowDecorations' not found" "$W/run1.log" && pass "missing Chromium feature detected and dropped" || fail "feature validation"
[ -f "$OUT/avaya-cloud/BUILD-INFO" ] && d1="$(grep '^dist_sha256=' "$OUT/avaya-cloud/BUILD-INFO")" || d1=""

# ---- 2. idempotent second run ----
if ELECTRON_SHASUMS="$W/SHASUMS256.txt" bash "$REPO/build/assemble.sh" "$SRC" "$OUT" >"$W/run2.log" 2>&1; then
  pass "second assemble.sh run succeeds"
else
  fail "second run failed (log: $W/run2.log)"
fi
d2="$(grep '^dist_sha256=' "$OUT/avaya-cloud/BUILD-INFO" 2>/dev/null || true)"
[ -n "$d1" ] && [ "$d1" = "$d2" ] && pass "dist/ fingerprint stable across runs ($d1)" || fail "dist fingerprint changed: '$d1' vs '$d2'"
[ ! -e "$OUT/.avaya-cloud.stage" ] && pass "no stage dir left behind" || fail "stage dir left behind"

# ---- 3. sha256 mismatch must fail ----
if ELECTRON_SHASUMS="$W/BAD-SHASUMS256.txt" bash "$REPO/build/assemble.sh" "$SRC" "$W/out-bad" >"$W/run3.log" 2>&1; then
  fail "sha256 mismatch was accepted"
else
  grep -q 'sha256 mismatch' "$W/run3.log" && pass "sha256 mismatch fails hard" || fail "failed, but not on sha256 (log: $W/run3.log)"
fi
[ ! -e "$W/out-bad/avaya-cloud" ] && pass "no output after failed build" || fail "output produced after failed build"

# ---- 4. missing boot-critical shim must fail ----
SH="$W/shims-partial"
rm -rf "$SH"
cp -R "$REPO/shims" "$SH"
rm -rf "$SH/@ringcentral/native-sip-client"
if SHIMS_DIR="$SH" ALLOW_INCOMPLETE_SHIMS=1 ELECTRON_SHASUMS="$W/SHASUMS256.txt" bash "$REPO/build/assemble.sh" "$SRC" "$W/out-noshim" >"$W/run4.log" 2>&1; then
  fail "missing native-sip-client shim was accepted"
else
  grep -q 'boot-critical shims missing: @ringcentral/native-sip-client' "$W/run4.log" && pass "missing boot-critical shim fails" || fail "failed, but not on the missing shim (log: $W/run4.log)"
fi

# ---- 4b. a failing layout check must keep the previous good output ----
if [ -f "$OUT/avaya-cloud/BUILD-INFO" ]; then
  FE2="$W/fake-electron-broken"
  rm -rf "$FE2"
  cp -R "$FE" "$FE2"
  rm -f "$FE2/icudtl.dat" # assemble does not need it; check-layout requires it
  ZIP2="$W/broken/electron-v33.3.1-linux-x64.zip"
  mkdir -p "$W/broken"
  make_zip "$FE2" "$ZIP2"
  printf '%s *electron-v33.3.1-linux-x64.zip\n' "$(sha256sum "$ZIP2" | awk '{print $1}')" >"$W/broken/SHASUMS256.txt"
  info_before="$(cat "$OUT/avaya-cloud/BUILD-INFO")"
  if ELECTRON_ZIP="$ZIP2" ELECTRON_SHASUMS="$W/broken/SHASUMS256.txt" bash "$REPO/build/assemble.sh" "$SRC" "$OUT" >"$W/run4b.log" 2>&1; then
    fail "assemble accepted a tree that fails check-layout"
  else
    grep -q 'layout check failed' "$W/run4b.log" && pass "failing layout check fails the build" || fail "failed, but not on the layout check (log: $W/run4b.log)"
  fi
  [ "$(cat "$OUT/avaya-cloud/BUILD-INFO" 2>/dev/null)" = "$info_before" ] && [ -f "$OUT/avaya-cloud/icudtl.dat" ] &&
    pass "previous good output kept after a failed layout check" || fail "previous output replaced/removed by a failed build"
  [ ! -e "$OUT/.avaya-cloud.stage" ] && pass "no stage dir left after a failed layout check" || fail "stage dir left after failed layout check"
fi

# ---- 5. check-layout must reject a damaged tree ----
if [ -d "$OUT/avaya-cloud" ]; then
  BAD="$W/damaged/avaya-cloud"
  rm -rf "$W/damaged"
  mkdir -p "$W/damaged"
  cp -R "$OUT/avaya-cloud" "$BAD"
  printf 'deb' >"$BAD/resources/package-type"
  printf 'MZ' >"$BAD/resources/assets/stray.dll"
  sed -i '/^StartupWMClass=/d' "$BAD/avaya-cloud.desktop"
  if CHECK_ASAR=0 bash "$HERE/check-layout.sh" "$BAD" >"$W/run5.log" 2>&1; then
    fail "check-layout accepted a damaged tree"
  else
    n=0
    grep -q '^FAIL  updater: no resources/package-type' "$W/run5.log" && n=$((n + 1))
    grep -q '^FAIL  native binaries left' "$W/run5.log" && n=$((n + 1))
    grep -q '^FAIL  .desktop: StartupWMClass' "$W/run5.log" && n=$((n + 1))
    [ "$n" = 3 ] && pass "check-layout rejects package-type, stray .dll, missing StartupWMClass" || fail "check-layout flagged $n/3 defects (log: $W/run5.log)"
  fi
fi

echo "---- selftest: $fails failed (workdir $W)"
[ "$fails" -eq 0 ]
