#!/usr/bin/env bash
# launcher.test.sh: tests build/launcher.sh (installed as run.sh) on Linux.
# Sandbox cases run as a non-root user (nobody via sudo when invoked as root);
# setuid-root and run-as-root cases need passwordless sudo, else they are skipped.
# User-namespace availability is controlled with a stub 'unshare' on PATH.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LAUNCHER="$HERE/../../build/launcher.sh"
fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() {
  printf 'FAIL  %s\n' "$1"
  fails=$((fails + 1))
}
has_sudo=0
sudo -n true 2>/dev/null && has_sudo=1

T="$(mktemp -d)"
chmod 0755 "$T"
cleanup() {
  if [ "$has_sudo" = 1 ]; then sudo -n rm -rf "$T"; else rm -rf "$T"; fi
}
trap cleanup EXIT

mkdir -p "$T/app" "$T/userns-no" "$T/userns-yes"
cp "$LAUNCHER" "$T/app/run.sh"
chmod 0755 "$T/app" "$T/app/run.sh" "$T/userns-no" "$T/userns-yes"
# Fake Electron binary: prints one argument per line.
cat >"$T/app/avaya-cloud" <<'EOF'
#!/bin/sh
for a in "$@"; do printf '%s\n' "$a"; done
EOF
chmod 0755 "$T/app/avaya-cloud"
printf 'x' >"$T/app/chrome-sandbox"
chmod 0755 "$T/app/chrome-sandbox"
# Stub unshare: user namespaces unavailable / available.
printf '#!/bin/sh\nexit 1\n' >"$T/userns-no/unshare"
printf '#!/bin/sh\nexit 0\n' >"$T/userns-yes/unshare"
chmod 0755 "$T/userns-no/unshare" "$T/userns-yes/unshare"
NO_NS="PATH=$T/userns-no:/usr/bin:/bin"
YES_NS="PATH=$T/userns-yes:/usr/bin:/bin"
restricted=0
[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ] && restricted=1
[ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null || echo 1)" = 0 ] && restricted=1

as_user=()
if [ "$(id -u)" = 0 ]; then
  [ "$has_sudo" = 1 ] || {
    echo "SKIP  running as root without sudo: cannot test as a regular user"
    exit 0
  }
  as_user=(sudo -n -u nobody)
fi
# run_as_user [VAR=value ...] -- [args ...]: stdout of the launcher
run_as_user() {
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do
    envs+=("$1")
    shift
  done
  [ "${1:-}" = "--" ] && shift
  ${as_user[@]+"${as_user[@]}"} env ${envs[@]+"${envs[@]}"} "$T/app/run.sh" "$@"
}
has() { printf '%s\n' "$1" | grep -qx -- "$2"; }

# 1. sandbox not setuid root, no user namespaces -> --no-sandbox, ozone hint auto, URL last
out="$(run_as_user "$NO_NS" -- 'rcapp://x' 2>/dev/null)"
[ "$(printf '%s\n' "$out" | head -1)" = "--no-sandbox" ] && pass "no setuid helper, no userns: --no-sandbox" || fail "no setuid helper, no userns: $out"
has "$out" '--ozone-platform-hint=auto' && pass "ozone hint auto" || fail "ozone hint auto"
[ "$(printf '%s\n' "$out" | tail -1)" = "rcapp://x" ] && pass "deep link stays last" || fail "deep link stays last"
msg="$(run_as_user "$NO_NS" -- 2>&1 >/dev/null)"
grep -q 'no usable sandbox' <<<"$msg" && pass "warning printed on stderr" || fail "warning printed on stderr: $msg"
out="$(run_as_user "PATH=/nonexistent:/bin" -- 2>/dev/null)"
if [ -x /usr/bin/unshare ] || [ -x /bin/unshare ]; then
  echo "SKIP  'no unshare binary' case (unshare is in /bin or /usr/bin)"
else
  has "$out" '--no-sandbox' && pass "no unshare binary: --no-sandbox" || fail "no unshare binary: --no-sandbox"
fi

# 1b. sandbox not setuid root but user namespaces work -> Chromium's
#     namespace sandbox is used: no --no-sandbox
if [ "$restricted" = 1 ]; then
  out="$(run_as_user "$YES_NS" -- 2>/dev/null)"
  has "$out" '--no-sandbox' && pass "userns restricted by sysctl: --no-sandbox even if unshare works" || fail "userns restricted by sysctl"
else
  out="$(run_as_user "$YES_NS" -- 'tel:+1555' 2>/dev/null)"
  has "$out" '--no-sandbox' && fail "userns available: sandbox kept ($out)" || pass "userns available: sandbox kept (no --no-sandbox)"
  [ "$(printf '%s\n' "$out" | tail -1)" = "tel:+1555" ] && pass "userns: deep link stays last" || fail "userns: deep link stays last"
fi
# The real probe on this host must agree with a real unshare run.
if command -v unshare >/dev/null 2>&1 && [ "$restricted" = 0 ]; then
  real="$(run_as_user -- 2>/dev/null)"
  if ${as_user[@]+"${as_user[@]}"} unshare --user --map-root-user --pid --net --fork true >/dev/null 2>&1; then
    has "$real" '--no-sandbox' && fail "real probe: userns works but --no-sandbox added" || pass "real probe: userns works, sandbox kept"
  else
    has "$real" '--no-sandbox' && pass "real probe: userns blocked, --no-sandbox" || fail "real probe: userns blocked but no --no-sandbox"
  fi
fi

# 2. caller-selected ozone platform is respected
out="$(run_as_user "$NO_NS" -- --ozone-platform=x11 2>/dev/null)"
printf '%s\n' "$out" | grep -q -- '--ozone-platform-hint' && fail "ozone override respected" || pass "ozone override respected"
out="$(run_as_user "$NO_NS" AVAYA_OZONE_PLATFORM_HINT=wayland -- 2>/dev/null)"
has "$out" '--ozone-platform-hint=wayland' && pass "AVAYA_OZONE_PLATFORM_HINT honored" || fail "AVAYA_OZONE_PLATFORM_HINT honored"
out="$(run_as_user "$NO_NS" ELECTRON_OZONE_PLATFORM_HINT=x11 -- 2>/dev/null)"
has "$out" '--ozone-platform-hint=x11' && pass "ELECTRON_OZONE_PLATFORM_HINT carried over" || fail "ELECTRON_OZONE_PLATFORM_HINT carried over: $out"

# 3. invoked through a symlink (as /usr/local/bin/avaya-cloud)
ln -s "$T/app/run.sh" "$T/link"
out="$(${as_user[@]+"${as_user[@]}"} env "$NO_NS" "$T/link" 2>/dev/null)"
has "$out" '--ozone-platform-hint=auto' && pass "works through a symlink" || fail "works through a symlink"

if [ "$has_sudo" = 1 ]; then
  # 4. setuid root sandbox -> no --no-sandbox for a regular user
  sudo -n chown root:root "$T/app/chrome-sandbox"
  sudo -n chmod 4755 "$T/app/chrome-sandbox"
  nosuid=0
  case ",$(findmnt -n -o OPTIONS -T "$T/app" 2>/dev/null || true)," in *,nosuid,*) nosuid=1 ;; esac
  out="$(run_as_user "$NO_NS" -- 2>/dev/null)"
  if [ "$nosuid" = 1 ]; then
    has "$out" '--no-sandbox' && pass "nosuid mount still adds --no-sandbox" || fail "nosuid mount still adds --no-sandbox"
  else
    has "$out" '--no-sandbox' && fail "setuid root sandbox: no --no-sandbox ($out)" || pass "setuid root sandbox: no --no-sandbox"
  fi
  out="$(run_as_user "$YES_NS" AVAYA_FORCE_NO_SANDBOX=1 -- 2>/dev/null)"
  has "$out" '--no-sandbox' && pass "AVAYA_FORCE_NO_SANDBOX=1 forces --no-sandbox" || fail "AVAYA_FORCE_NO_SANDBOX=1"

  # 5. running as root -> --no-sandbox even with a good sandbox helper
  msg="$(sudo -n env "$YES_NS" "$T/app/run.sh" 2>&1 >/dev/null)"
  out="$(sudo -n env "$YES_NS" "$T/app/run.sh" 2>/dev/null)"
  has "$out" '--no-sandbox' && grep -q 'running as root' <<<"$msg" && pass "root adds --no-sandbox" || fail "root adds --no-sandbox ($out / $msg)"

  # 6. root-owned but not setuid, no userns -> --no-sandbox
  sudo -n chmod 0755 "$T/app/chrome-sandbox"
  out="$(run_as_user "$NO_NS" -- 2>/dev/null)"
  has "$out" '--no-sandbox' && pass "root-owned 0755 adds --no-sandbox" || fail "root-owned 0755 adds --no-sandbox"
  sudo -n rm -f "$T/app/chrome-sandbox"
else
  echo "SKIP  setuid-root and run-as-root cases (no passwordless sudo)"
  rm -f "$T/app/chrome-sandbox"
fi

# 7. missing sandbox helper, no userns -> --no-sandbox
out="$(run_as_user "$NO_NS" -- 2>/dev/null)"
has "$out" '--no-sandbox' && pass "missing chrome-sandbox adds --no-sandbox" || fail "missing chrome-sandbox adds --no-sandbox"

echo "---- launcher: $fails failed"
[ "$fails" -eq 0 ]
