#!/usr/bin/env bash
# package-installer.sh <outdir>
#
# Build <outdir>/avaya-cloud-installer.deb: this repo's scripts, shims and
# bootstrap plus the avaya-cloud-setup command. It contains NO vendor files,
# so it can be published. avaya-cloud-setup downloads the vendor's MSI from
# the vendor on the user's computer.
set -euo pipefail

INSTALLER_VERSION="1.0.1"
PKG="avaya-cloud-installer"
die() { echo "package-installer.sh: ERROR: $*" >&2; exit 1; }

[ $# -eq 1 ] || { echo "usage: $0 <outdir>" >&2; exit 2; }
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
mkdir -p "$1"
OUT="$(cd "$1" && pwd -P)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
R="$STAGE/root"
D="$R/usr/share/$PKG"
mkdir -p "$R/DEBIAN" "$R/usr/bin" "$R/usr/share/doc/$PKG" "$D/build" "$D/test/build"

for f in common.sh setup.sh fetch-msi.sh assemble.sh launcher.sh package-deb.sh install.sh; do
  cp "$ROOT/build/$f" "$D/build/$f"
done
cp "$ROOT/test/build/check-layout.sh" "$D/test/build/"
cp -R "$ROOT/linux" "$ROOT/shims" "$D/"
rm -f "$D/linux/flags.json"
ln -s "../share/$PKG/build/setup.sh" "$R/usr/bin/avaya-cloud-setup"
cat >"$R/usr/share/doc/$PKG/copyright" <<'EOF'
This package contains only the scripts and replacement modules of the
unofficial avaya-linux-port project. It contains no Avaya or RingCentral files.
avaya-cloud-setup downloads Avaya Cloud from Avaya; that software is
subject to Avaya's own terms.
EOF

find "$R" -type d -exec chmod 0755 {} +
find "$R" -type f -exec chmod 0644 {} +
chmod 0755 "$D"/build/*.sh "$D"/test/build/*.sh

# Nothing but our own small text files may be in here.
odd="$(find "$D" -type f ! -name '*.sh' ! -name '*.js' ! -name '*.json' ! -name '*.md' -print)"
[ -z "$odd" ] || die "unexpected file types: $odd"
big="$(find "$D" -type f -size +200k -print)"
[ -z "$big" ] || die "unexpectedly large files: $big"
if grep -rlP '\r$' "$D" | grep -q .; then die "CRLF line endings in the package"; fi

cat >"$R/DEBIAN/control" <<EOF
Package: $PKG
Version: $INSTALLER_VERSION
Architecture: amd64
Maintainer: avaya-linux-port (unofficial) <noreply@localhost>
Installed-Size: $(du -sk --exclude=DEBIAN "$R" | cut -f1)
Section: net
Priority: optional
Depends: nodejs (>= 18), npm, msitools, unzip, curl, ca-certificates, xdg-utils, util-linux
Description: Installer for the unofficial Linux port of Avaya Cloud
 Adds the avaya-cloud-setup command, which downloads Avaya Cloud from Avaya,
 builds a Linux version on this computer and installs it.
 .
 This package contains no Avaya software. Not affiliated with or supported by
 Avaya or RingCentral.
EOF
dpkg-deb --root-owner-group -Zxz --build "$R" "$OUT/$PKG.deb" >/dev/null
(cd "$OUT" && sha256sum "$PKG.deb" >"$PKG.deb.sha256")
echo "$OUT/$PKG.deb"
