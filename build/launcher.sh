#!/usr/bin/env bash
# Avaya Cloud launcher for Linux. build/assemble.sh copies this file to
# <outdir>/avaya-cloud/run.sh; the .desktop entry and /usr/local/bin/avaya-cloud
# (build/install.sh) point at it.
#
# Environment:
#   AVAYA_FORCE_NO_SANDBOX=1      always pass --no-sandbox
#   AVAYA_OZONE_PLATFORM_HINT=x   x11 | wayland | auto (default: the value of
#                                 ELECTRON_OZONE_PLATFORM_HINT, else auto)
set -euo pipefail

self="$(readlink -f "${BASH_SOURCE[0]}")"
here="$(dirname "$self")"
bin="$here/avaya-cloud"
sandbox="$here/chrome-sandbox"

# Chromium's SUID sandbox helper works only when it is owned by root, has
# mode 4755 and does not sit on a nosuid mount.
sandbox_usable() {
  [ -f "$sandbox" ] || return 1
  [ "$(stat -c %u "$sandbox")" = 0 ] || return 1
  [ "$(stat -c %a "$sandbox")" = 4755 ] || return 1
  if command -v findmnt >/dev/null 2>&1; then
    case ",$(findmnt -n -o OPTIONS -T "$sandbox" 2>/dev/null || true)," in
      *,nosuid,*) return 1 ;;
    esac
  fi
  return 0
}

# Chromium prefers its user-namespace sandbox and only falls back to the SUID
# helper when an unprivileged process cannot create user namespaces (Debian
# with unprivileged_userns_clone=0, Ubuntu >= 23.10 AppArmor restriction,
# max_user_namespaces=0). Probe the same thing: user + pid + net namespaces
# with an id map. Any doubt (no unshare, restriction sysctl on) = unusable.
userns_usable() {
  [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" != 1 ] || return 1
  [ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null || echo 1)" != 0 ] || return 1
  command -v unshare >/dev/null 2>&1 || return 1
  unshare --user --map-root-user --pid --net --fork true >/dev/null 2>&1
}

args=()
if [ "${AVAYA_FORCE_NO_SANDBOX:-0}" = 1 ]; then
  args+=(--no-sandbox)
elif [ "$(id -u)" = 0 ]; then
  # Chromium aborts when started as root with the sandbox on (e.g. WSL
  # distros that log in as root), whatever chrome-sandbox looks like.
  echo "avaya-cloud: running as root; starting with --no-sandbox (run as a regular user to keep the sandbox)" >&2
  args+=(--no-sandbox)
elif ! sandbox_usable && ! userns_usable; then
  echo "avaya-cloud: no usable sandbox (chrome-sandbox is not setuid root and user namespaces are unavailable); starting with --no-sandbox (install with build/install.sh as root to enable the sandbox)" >&2
  args+=(--no-sandbox)
fi

# Electron 33 picks the Ozone platform before the app's JS runs, so the hint
# has to be on the real command line (a switch also overrides Electron's
# ELECTRON_OZONE_PLATFORM_HINT, so that value is carried over). Respect a
# platform the caller chose.
have_ozone=0
for a in "$@"; do
  case "$a" in
    --ozone-platform=* | --ozone-platform-hint=*) have_ozone=1 ;;
  esac
done
if [ "$have_ozone" = 0 ]; then
  args+=("--ozone-platform-hint=${AVAYA_OZONE_PLATFORM_HINT:-${ELECTRON_OZONE_PLATFORM_HINT:-auto}}")
fi

# Our flags go first so a deep link passed by the desktop (%U) stays the last
# argument: main.js reads the URL with commandLine.slice(1).pop().
exec "$bin" ${args[@]+"${args[@]}"} "$@"
