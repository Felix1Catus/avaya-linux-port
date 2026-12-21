#!/usr/bin/env bash
# Shared helpers for the Avaya Cloud Linux build scripts. Source, don't run.
# shellcheck shell=bash

# Pinned inputs.
ELECTRON_VERSION="${ELECTRON_VERSION:-33.3.1}"
ELECTRON_ARCH="${ELECTRON_ARCH:-x64}"
# @electron/asar 4.x needs Node >= 22.12; 3.x runs on the Node 18 that
# Ubuntu 24.04 ships. Override with ASAR_PKG if needed.
ASAR_PKG="${ASAR_PKG:-@electron/asar@3}"
APP_ID="avaya-cloud"

BUILD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$BUILD_DIR/.." && pwd)"
SHIMS_DIR="${SHIMS_DIR:-$REPO_ROOT/shims}"
LINUX_DIR="${LINUX_DIR:-$REPO_ROOT/linux}"
CACHE_DIR="${AVAYA_BUILD_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/avaya-linux-port}"

log() { printf '[%s] %s\n' "$(basename "$0")" "$*" >&2; }
warn() { printf '[%s] WARNING: %s\n' "$(basename "$0")" "$*" >&2; }
die() {
  printf '[%s] ERROR: %s\n' "$(basename "$0")" "$*" >&2
  exit 1
}

# need <cmd> <hint>
need() {
  command -v "$1" >/dev/null 2>&1 || die "'$1' not found. $2"
}

# A Linux node/npx is required. Under WSL, PATH often contains the Windows
# node.exe/npx from /mnt/c, which cannot handle Linux paths.
require_linux_node() {
  local n
  for n in node npx; do
    local p
    p="$(command -v "$n" 2>/dev/null || true)"
    [ -n "$p" ] || die "'$n' not found. Install Node.js >= 18 (Debian/Ubuntu: apt-get install -y nodejs npm; Fedora: dnf install -y nodejs npm)."
    case "$p" in
      /mnt/[a-z]/*) die "'$n' resolves to a Windows binary ($p). Install a Linux Node.js (apt-get install -y nodejs npm) or put it first in PATH." ;;
    esac
  done
  local major
  major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" -ge 18 ] || die "Node.js >= 18 required, found $(node --version)"
}

asar() {
  npx --yes "$ASAR_PKG" "$@"
}

# np <path>: path as node sees it. Identity on Linux; on MSYS/Git Bash (used
# only for offline self-tests) converts /c/... to C:/... for env variables.
np() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

sha256_of() {
  sha256sum "$1" | awk '{print $1}'
}

# download <url> <dest>
download() {
  local url="$1" dest="$2" tmp
  tmp="$dest.part"
  rm -f "$tmp"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 --retry-delay 2 -o "$tmp" "$url" || { rm -f "$tmp"; return 1; }
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$tmp" "$url" || { rm -f "$tmp"; return 1; }
  else
    die "need curl or wget to download $url"
  fi
  mv -f "$tmp" "$dest"
}

# unzip_to <zip> <dir>: unzip if present, else Python's zipfile with the
# Unix mode bits restored (Python's extractall drops them).
unzip_to() {
  local zip="$1" dir="$2"
  mkdir -p "$dir"
  if command -v unzip >/dev/null 2>&1; then
    unzip -q -o "$zip" -d "$dir"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -I - "$zip" "$dir" <<'PY'
import os, sys, zipfile
zpath, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(zpath) as z:
    for info in z.infolist():
        target = z.extract(info, out)
        mode = (info.external_attr >> 16) & 0o7777
        if mode and not info.is_dir():
            os.chmod(target, mode)
PY
  else
    die "need unzip or python3 to extract $zip"
  fi
}

# png_size <file>: prints the PNG width (assumes square icons) or nothing.
png_size() {
  local f="$1" sig w
  sig="$(od -An -tx1 -N8 "$f" 2>/dev/null | tr -d ' \n')"
  [ "$sig" = "89504e470d0a1a0a" ] || return 0
  w="$(od -An -tu1 -j16 -N4 "$f" | awk '{print ($1*16777216)+($2*65536)+($3*256)+$4}')"
  printf '%s\n' "$w"
}

# Packages that are evaluated while main.js or preload.js load and whose
# vendor JS throws on Linux. assemble.sh refuses to build without a shim.
# Evidence: docs/phase0-contract.md and linux/README.md.
BOOT_CRITICAL_SHIMS=(
  "@ringcentral/native-sip-client"
  "@ringcentral/aura-plugin"
  "@ringcentral/jdt-native-sdk"
  "@sentry/node-native-stacktrace"
)

# Packages main.js or preload.js require while loading (top-level require or a
# webpack module evaluated at boot). assemble.sh require()s each one under
# Node with a stub 'electron' and fails if any throws. Evaluating main.js
# under Node with platform=linux loads: @sentry/node-native,
# chrome-api-electron-mock, jdt-native-sdk, rc-network,
# electron-shutdown-handler, native-sip-client, aura-plugin,
# voip-media-client, get_win_version; preload.js: webAdapter-desktop,
# jdt-native-sdk, winreg. electron-prompt is kept as a cheap extra check.
BOOT_REQUIRES=(
  "@ringcentral/native-sip-client"
  "@ringcentral/aura-plugin"
  "@ringcentral/jdt-native-sdk"
  "@sentry/node-native"
  "chrome-api-electron-mock"
  "@paymoapp/electron-shutdown-handler"
  "@ringcentral/rc-network"
  "@ringcentral/webAdapter-desktop"
  "@ringcentral/voip-media-client"
  "get_win_version"
  "winreg"
  "electron-prompt"
)
