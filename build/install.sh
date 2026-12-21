#!/usr/bin/env bash
# install.sh [--prefix DIR] [--datadir DIR] [--bindir DIR] <assembled-dir>
# install.sh --uninstall [--prefix DIR] [--datadir DIR] [--bindir DIR]
#
# Install an assembled <outdir>/avaya-cloud system-wide (run as root):
#   <prefix>                    app files (default /opt/avaya-cloud);
#                               chrome-sandbox becomes root:root 4755
#   <datadir>/applications      avaya-cloud.desktop with an absolute Exec
#   <datadir>/icons/hicolor     icons
#   <bindir>/avaya-cloud        symlink to <prefix>/run.sh
# Idempotent: reinstalling replaces the previous copy. <prefix> is the app
# directory itself: an existing non-empty <prefix> that is not a previous
# avaya-cloud install is never replaced or removed (e.g. --prefix /opt fails).
set -euo pipefail

APP_ID="avaya-cloud"
PREFIX="/opt/$APP_ID"
DATADIR="/usr/share"
BINDIR="/usr/local/bin"
UNINSTALL=0
SRC=""

die() {
  echo "install.sh: ERROR: $*" >&2
  exit 1
}
usage() {
  echo "usage: $0 [--prefix DIR] [--datadir DIR] [--bindir DIR] <assembled-dir>" >&2
  echo "       $0 --uninstall [--prefix DIR] [--datadir DIR] [--bindir DIR]" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) PREFIX="${2:?}"; shift 2 ;;
    --datadir) DATADIR="${2:?}"; shift 2 ;;
    --bindir) BINDIR="${2:?}"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h | --help) usage ;;
    -*) usage ;;
    *) SRC="$1"; shift ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run as root (sudo $0 ...): chrome-sandbox must be owned by root with mode 4755"

# Paths end up unquoted in the .desktop Exec line and in sed expressions, so
# allow only plain absolute paths (no spaces, quotes, '|', '&', '%', '..').
check_path() { # check_path <option> <value>
  local opt="$1" p="${2%/}"
  case "$p" in /*) ;; *) die "$opt must be an absolute path: $2" ;; esac
  [[ "$p" =~ ^/[A-Za-z0-9._/+-]+$ ]] || die "$opt contains unsupported characters (allowed: A-Z a-z 0-9 . _ / + -): $2"
  case "/$p/" in */../* | */./*) die "$opt must not contain . or .. components: $2" ;; esac
}
check_path --prefix "$PREFIX"
check_path --datadir "$DATADIR"
check_path --bindir "$BINDIR"
PREFIX="${PREFIX%/}"
DATADIR="${DATADIR%/}"
BINDIR="${BINDIR%/}"

# <prefix> is the application directory itself and gets replaced/removed with
# rm -rf, so it must be a previous install of this app (or absent/empty).
# Refuses e.g. --prefix /opt or --prefix /usr/local.
is_our_tree() { # is_our_tree <dir>: an assembled/installed avaya-cloud tree
  [ -f "$1/BUILD-INFO" ] && [ -f "$1/run.sh" ] && [ -f "$1/$APP_ID" ] && [ -f "$1/resources/app.asar" ]
}
prefix_replaceable() {
  [ ! -e "$PREFIX" ] && return 0
  [ -d "$PREFIX" ] && [ ! -L "$PREFIX" ] || return 1
  [ -z "$(ls -A "$PREFIX")" ] && return 0
  is_our_tree "$PREFIX"
}
prefix_replaceable || die "refusing to replace $PREFIX: it exists and is not an $APP_ID install (--prefix is the application directory itself, e.g. /opt/$APP_ID)"

refresh_caches() {
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q "$DATADIR/applications" || true
  fi
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -t -f "$DATADIR/icons/hicolor" || true
  fi
}

remove_icons() {
  local f
  for f in "$DATADIR"/icons/hicolor/*/apps/"$APP_ID".png; do
    [ -e "$f" ] && rm -f "$f"
  done
  return 0
}

if [ "$UNINSTALL" = 1 ]; then
  rm -f "$BINDIR/$APP_ID" "$DATADIR/applications/$APP_ID.desktop"
  remove_icons
  rm -rf "${PREFIX:?}"
  refresh_caches
  echo "uninstalled $APP_ID"
  exit 0
fi

[ -n "$SRC" ] || usage
[ -x "$SRC/$APP_ID" ] || die "$SRC/$APP_ID not found: pass the assembled <outdir>/$APP_ID"
[ -f "$SRC/resources/app.asar" ] || die "$SRC/resources/app.asar not found"
[ -f "$SRC/chrome-sandbox" ] || die "$SRC/chrome-sandbox not found"
is_our_tree "$SRC" || die "$SRC is not an assembled $APP_ID tree (BUILD-INFO/run.sh missing): run build/assemble.sh first"

# Copy next to the target, then swap, so a failed copy leaves the old install.
tmp="$PREFIX.new.$$"
trap 'rm -rf "$tmp"' EXIT
rm -rf "$tmp"
mkdir -p "$(dirname "$PREFIX")"
cp -a "$SRC" "$tmp"
chown -R root:root "$tmp"
chmod -R u+rwX,go+rX,go-w "$tmp"
chmod 0755 "$tmp/$APP_ID" "$tmp/run.sh"
chmod 4755 "$tmp/chrome-sandbox"
rm -rf "$PREFIX"
mv "$tmp" "$PREFIX"

mkdir -p "$DATADIR/applications" "$BINDIR"
sed -e "s|^Exec=.*|Exec=$PREFIX/run.sh %U|" -e "s|^Icon=.*|Icon=$APP_ID|" \
  "$PREFIX/$APP_ID.desktop" >"$DATADIR/applications/$APP_ID.desktop"
chmod 0644 "$DATADIR/applications/$APP_ID.desktop"

remove_icons
if [ -d "$PREFIX/icons/hicolor" ]; then
  mkdir -p "$DATADIR/icons/hicolor"
  cp -R "$PREFIX/icons/hicolor/." "$DATADIR/icons/hicolor/"
fi

ln -sfn "$PREFIX/run.sh" "$BINDIR/$APP_ID"
refresh_caches

case ",$(findmnt -n -o OPTIONS -T "$PREFIX" 2>/dev/null || true)," in
  *,nosuid,*) echo "install.sh: WARNING: $PREFIX is on a nosuid mount; the sandbox helper cannot work there" >&2 ;;
esac
echo "installed $APP_ID to $PREFIX ($(stat -c '%U:%G %a' "$PREFIX/chrome-sandbox") chrome-sandbox)"
