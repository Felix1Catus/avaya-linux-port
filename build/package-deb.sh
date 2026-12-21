#!/usr/bin/env bash
# package-deb.sh <assembled-dir> <outdir>
#
# Build <outdir>/avaya-cloud_<version>-<rev>_amd64.deb from an assembled tree
# (build/assemble.sh output). Same layout as build/install.sh:
#   /opt/avaya-cloud                 app files, chrome-sandbox root:root 4755
#   /usr/bin/avaya-cloud             symlink to /opt/avaya-cloud/run.sh
#   /usr/share/applications, /usr/share/icons/hicolor
#
# No maintainer scripts: dpkg restores owner and mode (including setuid) from
# the archive, and the desktop/icon caches are refreshed by dpkg triggers.
#
# The package contains the vendor's app. It is for the licensed user's own
# machines; do not publish it.
#
# Environment: DEB_REVISION (default 1)
#              DEB_COMPRESS=fast  quick gzip for a package installed right away
set -euo pipefail

APP_ID="avaya-cloud"
die() { echo "package-deb.sh: ERROR: $*" >&2; exit 1; }

[ $# -eq 2 ] || { echo "usage: $0 <assembled-dir> <outdir>" >&2; exit 2; }
SRC="$(cd "$1" && pwd -P)" || die "no such directory: $1"
mkdir -p "$2"
OUT="$(cd "$2" && pwd -P)"
command -v dpkg-deb >/dev/null || die "dpkg-deb not found"
for f in BUILD-INFO run.sh "$APP_ID" chrome-sandbox "$APP_ID.desktop" resources/app.asar icons/hicolor; do
  [ -e "$SRC/$f" ] || die "$SRC is not an assembled $APP_ID tree (missing $f)"
done

UPSTREAM="$(sed -n 's/^product_version=//p' "$SRC/BUILD-INFO")"
[[ "$UPSTREAM" =~ ^[0-9]+(\.[0-9]+)+$ ]] || die "bad product_version in BUILD-INFO: '$UPSTREAM'"
REV="${DEB_REVISION:-1}"
[[ "$REV" =~ ^[0-9A-Za-z.+~]+$ ]] || die "bad DEB_REVISION: $REV"
VERSION="$UPSTREAM-$REV"
DEB="$OUT/${APP_ID}_${VERSION}_amd64.deb"

# Stage on the native Linux filesystem: /mnt/c would drop the modes.
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
chmod 0755 "$STAGE"
R="$STAGE/root"
mkdir -p "$R/DEBIAN" "$R/opt" "$R/usr/bin" "$R/usr/share/applications" "$R/usr/share/icons"

cp -a "$SRC" "$R/opt/$APP_ID"
mv "$R/opt/$APP_ID/icons/hicolor" "$R/usr/share/icons/hicolor"
rm -rf "$R/opt/$APP_ID/icons"
sed -e "s|^Exec=.*|Exec=/opt/$APP_ID/run.sh %U|" -e "s|^Icon=.*|Icon=$APP_ID|" \
  "$SRC/$APP_ID.desktop" >"$R/usr/share/applications/$APP_ID.desktop"
ln -s "/opt/$APP_ID/run.sh" "$R/usr/bin/$APP_ID"

chmod -R u+rwX,go+rX,go-w "$R"
chmod 0755 "$R/opt/$APP_ID/$APP_ID" "$R/opt/$APP_ID/run.sh" "$R/opt/$APP_ID/chrome_crashpad_handler"
chmod 4755 "$R/opt/$APP_ID/chrome-sandbox"
[ "$(stat -c %a "$R/opt/$APP_ID/chrome-sandbox")" = 4755 ] || die "staging filesystem dropped the setuid bit: $STAGE"

SIZE_KB="$(du -sk --exclude=DEBIAN "$R" | cut -f1)"

# From the ELF NEEDED entries of the Electron binary. "t64" names are Ubuntu
# 24.04+/Debian 13; the second alternative covers older releases.
cat >"$R/DEBIAN/control" <<EOF
Package: $APP_ID
Version: $VERSION
Architecture: amd64
Maintainer: Avaya Cloud Linux port (unofficial personal build) <noreply@localhost>
Installed-Size: $SIZE_KB
Section: net
Priority: optional
Depends: libasound2t64 | libasound2, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libatk1.0-0t64 | libatk1.0-0, libatspi2.0-0t64 | libatspi2.0-0, libc6 (>= 2.31), libcairo2, libcups2t64 | libcups2, libdbus-1-3, libdrm2, libexpat1, libgbm1, libgcc-s1, libglib2.0-0t64 | libglib2.0-0, libgtk-3-0t64 | libgtk-3-0, libnspr4, libnss3, libpango-1.0-0, libudev1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2, xdg-utils
Recommends: libnotify4, xdg-desktop-portal, xclip, wl-clipboard, playerctl
Description: Avaya Cloud desktop app for Linux (unofficial port)
 Runs the Avaya Cloud desktop client on native Linux Electron. The Windows-only
 native packages are replaced with Linux versions.
 .
 Unofficial and not supported by Avaya or RingCentral. Built from the user's own
 licensed copy for personal use; do not redistribute.
EOF

(cd "$R" && find opt usr -type f -print0 | sort -z | xargs -0 md5sum) >"$R/DEBIAN/md5sums"
chmod 0644 "$R/DEBIAN/control" "$R/DEBIAN/md5sums"

tmp="$STAGE/pkg.deb"
comp=(-Zxz)
[ "${DEB_COMPRESS:-}" != fast ] || comp=(-Zgzip -z1)
dpkg-deb --root-owner-group "${comp[@]}" --build "$R" "$tmp" >/dev/null

# Check the archive itself, not the staging tree. Listings go to variables so
# an early-exiting grep cannot SIGPIPE dpkg-deb under pipefail.
list="$(dpkg-deb --contents "$tmp")"
grep -qE '^-rwsr-xr-x root/root .* \./opt/avaya-cloud/chrome-sandbox$' <<<"$list" || die "chrome-sandbox is not root:root 4755 in the package"
grep -qE ' \./usr/bin/avaya-cloud -> /opt/avaya-cloud/run\.sh$' <<<"$list" || die "launcher symlink missing"
if grep -vE ' root/root ' <<<"$list" | grep -q .; then die "files not owned by root in the package"; fi
if grep -iE '\.(dll|exe|node)$' <<<"$list" | grep -q .; then die "Windows or native addon binaries in the package"; fi

mv -f "$tmp" "$DEB"
chmod 0644 "$DEB"
(cd "$OUT" && sha256sum "$(basename "$DEB")" >"$(basename "$DEB").sha256")
echo "$DEB"
