#!/usr/bin/env bash
# install.test.sh <assembled outdir/avaya-cloud>
# Installs into a temporary root with build/install.sh (needs passwordless
# sudo), checks the result, then uninstalls. Run on Linux (e.g. WSL).
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL="$HERE/../../build/install.sh"
SRC="${1:-}"
[ -d "$SRC" ] || {
  echo "usage: $0 <outdir>/avaya-cloud" >&2
  exit 2
}
sudo -n true 2>/dev/null || {
  echo "SKIP  install test (no passwordless sudo)"
  exit 0
}
fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() {
  printf 'FAIL  %s\n' "$1"
  fails=$((fails + 1))
}

T="$(mktemp -d)"
trap 'sudo -n rm -rf "$T"' EXIT
# Copy to a Linux filesystem first (a /mnt/c source has no real modes).
cp -R "$SRC" "$T/src"
P="$T/opt/avaya-cloud"
args=(--prefix "$P" --datadir "$T/share" --bindir "$T/bin")

if [ "$(id -u)" = 0 ]; then
  # e.g. WSL distros without a regular user: test the refusal as nobody.
  sudo -n -u nobody bash "$INSTALL" "${args[@]}" "$T/src" >"$T/nonroot.log" 2>&1
else
  bash "$INSTALL" "${args[@]}" "$T/src" >"$T/nonroot.log" 2>&1
fi
rc=$?
[ "$rc" != 0 ] && grep -q 'run as root' "$T/nonroot.log" && pass "non-root install refused" || fail "non-root install refused (rc=$rc: $(cat "$T/nonroot.log"))"

if sudo -n bash "$INSTALL" "${args[@]}" "$T/src" >"$T/install.log" 2>&1; then pass "install succeeds"; else
  fail "install failed: $(cat "$T/install.log")"
fi
[ "$(stat -c '%u %a' "$P/chrome-sandbox" 2>/dev/null)" = "0 4755" ] && pass "chrome-sandbox root 4755" || fail "chrome-sandbox mode: $(stat -c '%U %a' "$P/chrome-sandbox" 2>&1)"
grep -qx "Exec=$P/run.sh %U" "$T/share/applications/avaya-cloud.desktop" && pass ".desktop Exec absolute with %U" || fail ".desktop Exec"
[ "$(readlink "$T/bin/avaya-cloud")" = "$P/run.sh" ] && pass "bindir symlink" || fail "bindir symlink"
[ -f "$T/share/icons/hicolor/256x256/apps/avaya-cloud.png" ] && pass "icons installed" || fail "icons installed"
ls -d "$P".new.* >/dev/null 2>&1 && fail "temp dir left" || pass "no temp dir left"

# Reinstall is idempotent.
sudo -n bash "$INSTALL" "${args[@]}" "$T/src" >/dev/null 2>&1 && pass "reinstall succeeds" || fail "reinstall"
[ "$(stat -c '%u %a' "$P/chrome-sandbox")" = "0 4755" ] && pass "sandbox mode kept on reinstall" || fail "sandbox mode after reinstall"

sudo -n bash "$INSTALL" --uninstall "${args[@]}" >/dev/null 2>&1 && pass "uninstall succeeds" || fail "uninstall"
[ ! -e "$P" ] && [ ! -e "$T/bin/avaya-cloud" ] && [ ! -e "$T/share/applications/avaya-cloud.desktop" ] &&
  [ ! -e "$T/share/icons/hicolor/256x256/apps/avaya-cloud.png" ] && pass "uninstall removes everything" || fail "uninstall leftovers"

# --prefix is the app dir itself and is replaced with rm -rf: a non-empty
# directory that is not an avaya-cloud install (think --prefix /opt) must be
# left alone by install and uninstall.
F="$T/shared-opt"
mkdir -p "$F/other-app"
echo keep >"$F/other-app/data.txt"
fargs=(--prefix "$F" --datadir "$T/share" --bindir "$T/bin")
sudo -n bash "$INSTALL" "${fargs[@]}" "$T/src" >"$T/foreign.log" 2>&1
rc=$?
[ "$rc" != 0 ] && grep -q 'refusing to replace' "$T/foreign.log" && [ -f "$F/other-app/data.txt" ] &&
  pass "install refuses a foreign non-empty --prefix and keeps its files" || fail "foreign --prefix (rc=$rc): $(cat "$T/foreign.log")"
sudo -n bash "$INSTALL" --uninstall "${fargs[@]}" >"$T/foreign-un.log" 2>&1
rc=$?
[ "$rc" != 0 ] && [ -f "$F/other-app/data.txt" ] && pass "uninstall refuses a foreign --prefix" || fail "uninstall foreign --prefix (rc=$rc)"
E="$T/empty-prefix"
mkdir -p "$E"
sudo -n bash "$INSTALL" --prefix "$E" --datadir "$T/share" --bindir "$T/bin" "$T/src" >/dev/null 2>&1 &&
  [ -f "$E/BUILD-INFO" ] && pass "install into an existing empty --prefix" || fail "install into an existing empty --prefix"
sudo -n bash "$INSTALL" --uninstall --prefix "$E" --datadir "$T/share" --bindir "$T/bin" >/dev/null 2>&1

# Paths go into the .desktop Exec line and sed: unsafe characters refused.
sudo -n bash "$INSTALL" --prefix "$T/opt/avaya cloud" --datadir "$T/share" --bindir "$T/bin" "$T/src" >"$T/space.log" 2>&1
rc=$?
[ "$rc" != 0 ] && grep -q 'unsupported characters' "$T/space.log" && [ ! -e "$T/opt/avaya cloud" ] &&
  pass "prefix with a space refused" || fail "prefix with a space (rc=$rc): $(cat "$T/space.log")"
sudo -n bash "$INSTALL" --prefix / --datadir "$T/share" --bindir "$T/bin" "$T/src" >/dev/null 2>&1 &&
  fail "--prefix / accepted" || pass "--prefix / refused"
sudo -n bash "$INSTALL" --prefix "$T/opt/../opt/x" --datadir "$T/share" --bindir "$T/bin" "$T/src" >/dev/null 2>&1 &&
  fail "--prefix with .. accepted" || pass "--prefix with .. refused"

# Source must be an assembled tree.
mkdir -p "$T/notatree"
cp -R "$T/src/." "$T/notatree/"
rm -f "$T/notatree/BUILD-INFO"
sudo -n bash "$INSTALL" --prefix "$T/opt/nt" --datadir "$T/share" --bindir "$T/bin" "$T/notatree" >"$T/nt.log" 2>&1 &&
  fail "source without BUILD-INFO accepted" || { grep -q 'not an assembled' "$T/nt.log" && pass "source without BUILD-INFO refused" || fail "wrong error: $(cat "$T/nt.log")"; }

echo "---- install: $fails failed"
[ "$fails" -eq 0 ]
