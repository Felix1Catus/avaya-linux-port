#!/usr/bin/env bash
# avaya-cloud-setup: download Avaya Cloud from Avaya, build the Linux version
# on this computer and install it.
#
# usage: avaya-cloud-setup [--msi FILE] [--build-only] [--keep]
#   --msi FILE     use an MSI you already have instead of downloading it
#   --build-only   build the .deb but do not install it (implies keeping it)
#   --keep         keep the downloaded MSI and build files
#
# Run it as your normal user. It asks for your password (sudo) only for the
# final install. Files are kept in ~/.cache/avaya-linux-port.
set -euo pipefail

HERE="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
# shellcheck source=build/common.sh
. "$HERE/common.sh"

MSI_URL="https://app.cloudoffice.avaya.com/download/Avaya%20Cloud-x64.msi"
# MSI this port was tested with (26.4.2012.1983). Other versions are allowed:
# assemble.sh stops if the app changed in a way the port cannot handle.
TESTED_MSI_SHA256="3b351eaea59f5ef7831249bb2b14929608ff1afb092c1c85541c5034abe61a0f"
NEED_MB=3000

say() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

MSI=""
BUILD_ONLY=0
KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --msi) [ $# -ge 2 ] || fail "--msi needs a file"; MSI="$2"; shift 2 ;;
    --build-only) BUILD_ONLY=1; shift ;;
    --keep) KEEP=1; shift ;;
    -h | --help) sed -n '2,11p' "$HERE/setup.sh" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "unknown option: $1 (see --help)" ;;
  esac
done

[ "$(uname -s)" = Linux ] || fail "this runs on Linux only"
[ "$(uname -m)" = x86_64 ] || fail "only 64-bit Intel/AMD computers are supported (this is $(uname -m))"
need dpkg-deb "This installer supports Ubuntu, Debian and Linux Mint."
need apt-get "This installer supports Ubuntu, Debian and Linux Mint."
need curl "Install it with: sudo apt install curl"
need msiextract "Install it with: sudo apt install msitools"
require_linux_node

SUDO=()
if [ "$BUILD_ONLY" = 0 ] && [ "$(id -u)" != 0 ]; then
  command -v sudo >/dev/null 2>&1 || fail "sudo is needed for the install step (or use --build-only)"
  SUDO=(sudo)
fi

WORK="$CACHE_DIR/setup"
mkdir -p "$WORK/tmp"
exec 9>"$WORK/.lock"
flock -n 9 || fail "another avaya-cloud-setup is already running"
# Large temporary files: use the cache disk, /tmp may be a small tmpfs.
export TMPDIR="$WORK/tmp"
# -k, not -m: the Rust coreutils in Ubuntu 25.10+ has no "df -m".
free_mb="$(df -Pk "$WORK" | awk 'NR==2 {print int($4 / 1024)}')"
[[ "$free_mb" =~ ^[0-9]+$ ]] || fail "could not read the free disk space of $WORK"
[ "$free_mb" -ge "$NEED_MB" ] || fail "not enough disk space in $WORK: ${free_mb} MB free, ${NEED_MB} MB needed"

if [ -n "$MSI" ]; then
  [ -f "$MSI" ] || fail "file not found: $MSI"
else
  MSI="$WORK/AvayaCloud-x64.msi"
  remote="$(curl -fsSIL --max-time 30 "$MSI_URL" | tr -d '\r' | awk 'tolower($1)=="content-length:" {n=$2} END {print n}')" ||
    fail "cannot reach Avaya's download server"
  if [ -f "$MSI" ] && [ "$(stat -c %s "$MSI")" = "$remote" ]; then
    say "Using the Avaya Cloud download from last time"
  else
    say "Downloading Avaya Cloud from app.cloudoffice.avaya.com ($((${remote:-0} / 1000000)) MB)"
    download "$MSI_URL" "$MSI" || fail "download failed: $MSI_URL"
  fi
fi

if [ "$(sha256_of "$MSI")" = "$TESTED_MSI_SHA256" ]; then
  say "Unpacking (tested version)"
else
  say "Unpacking (this Avaya version is not the one the port was tested with; trying it)"
fi
version="$(bash "$HERE/fetch-msi.sh" "$MSI" "$WORK/msi" 2>"$WORK/fetch-msi.log")" ||
  { tail -5 "$WORK/fetch-msi.log" >&2; fail "could not unpack the MSI (log: $WORK/fetch-msi.log)"; }
echo "Avaya Cloud $version"

say "Building the Linux version (downloads Electron, about 106 MB, the first time)"
bash "$HERE/assemble.sh" "$WORK/msi" "$WORK/out" >"$WORK/assemble.log" 2>&1 || {
  tail -15 "$WORK/assemble.log" >&2
  fail "the build failed; nothing was installed (log: $WORK/assemble.log)"
}

say "Packaging"
rm -rf "$WORK/deb"
deb="$(DEB_COMPRESS=fast bash "$HERE/package-deb.sh" "$WORK/out/$APP_ID" "$WORK/deb")" || fail "packaging failed"

cleanup_build() { rm -rf "$WORK/msi" "$WORK/out" "$WORK/tmp"; }

if [ "$BUILD_ONLY" = 1 ]; then
  [ "$KEEP" = 1 ] || cleanup_build
  say "Built: $deb"
  echo "Install it with: sudo apt install \"$deb\""
  exit 0
fi

say "Installing (you may be asked for your password)"
# apt reads local packages as user _apt, which cannot enter home folders.
pub="$(TMPDIR=/tmp mktemp -d)"
trap 'rm -rf "$pub"' EXIT
chmod 0755 "$pub"
cp "$deb" "$pub/"
${SUDO[@]+"${SUDO[@]}"} apt-get install -y --reinstall "$pub/$(basename "$deb")" || fail "install failed; the package is at $deb"

if [ "$KEEP" = 0 ]; then
  cleanup_build
  rm -rf "$WORK/deb" "$WORK/AvayaCloud-x64.msi"
fi
say "Done. Open \"Avaya Cloud\" from your apps menu."
echo "To remove it: sudo apt remove $APP_ID"
