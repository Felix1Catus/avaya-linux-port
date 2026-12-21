#!/usr/bin/env bash
# fetch-msi.sh <msi> <outdir>
#
# Extract the Avaya Cloud Windows MSI with msitools and locate the parts the
# Linux build needs: "Avaya Cloud.exe", resources/app.asar,
# resources/app.asar.unpacked and resources/assets. Prints the MSI
# ProductVersion on stdout (all logging goes to stderr).
#
# Output:
#   <outdir>/msi/            raw msiextract tree
#   <outdir>/extract.env     APP_DIR, RESOURCES_DIR, PRODUCT_VERSION, MSI_SHA256
#
# Idempotent: when <outdir>/extract.env records the same MSI sha256 and the
# files still exist, extraction is skipped.
set -euo pipefail

# shellcheck source=build/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

usage() {
  echo "usage: $0 <Avaya Cloud-x64.msi> <outdir>" >&2
  exit 2
}

[ $# -eq 2 ] || usage
MSI="$1"
OUT="$2"
[ -f "$MSI" ] || die "MSI not found: $MSI"

need msiextract "Install msitools (Debian/Ubuntu: apt-get install -y msitools; Fedora: dnf install -y msitools)."
need msiinfo "Install msitools (Debian/Ubuntu: apt-get install -y msitools; Fedora: dnf install -y msitools)."
need sha256sum "Install coreutils."

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
MSI="$(cd "$(dirname "$MSI")" && pwd)/$(basename "$MSI")"
ENV_FILE="$OUT/extract.env"

msi_sha="$(sha256_of "$MSI")"

product_version() {
  # msiinfo export prints the Property table as tab-separated rows.
  msiinfo export "$MSI" Property | tr -d '\r' | awk -F '\t' '$1 == "ProductVersion" {print $2; exit}'
}

# Already extracted from this exact MSI?
if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  if [ "${MSI_SHA256:-}" = "$msi_sha" ] && [ -f "${RESOURCES_DIR:-/nonexistent}/app.asar" ]; then
    log "already extracted ($MSI_SHA256), skipping"
    printf '%s\n' "$PRODUCT_VERSION"
    exit 0
  fi
fi

rm -rf "$OUT/msi" "$ENV_FILE"
mkdir -p "$OUT/msi"
log "extracting $(basename "$MSI") with msiextract"
msiextract -C "$OUT/msi" "$MSI" >/dev/null

# Locate the application directory by its executable.
exe="$(find "$OUT/msi" -type f -name 'Avaya Cloud.exe' -print -quit)"
[ -n "$exe" ] || die "'Avaya Cloud.exe' not found in the MSI payload"
APP_DIR="$(dirname "$exe")"
RESOURCES_DIR="$APP_DIR/resources"

[ -f "$RESOURCES_DIR/app.asar" ] || die "resources/app.asar not found next to $exe"
[ -d "$RESOURCES_DIR/app.asar.unpacked" ] || die "resources/app.asar.unpacked not found"
[ -d "$RESOURCES_DIR/assets" ] || die "resources/assets not found"
[ -d "$RESOURCES_DIR/assets/icon/mac.iconset" ] || warn "resources/assets/icon/mac.iconset missing: no hicolor icons"

PRODUCT_VERSION="$(product_version)"
[ -n "$PRODUCT_VERSION" ] || die "ProductVersion not found in the MSI Property table"

{
  printf 'APP_DIR=%q\n' "$APP_DIR"
  printf 'RESOURCES_DIR=%q\n' "$RESOURCES_DIR"
  printf 'PRODUCT_VERSION=%q\n' "$PRODUCT_VERSION"
  printf 'MSI_SHA256=%q\n' "$msi_sha"
} >"$ENV_FILE"

log "app dir:        $APP_DIR"
log "app.asar:       $(stat -c %s "$RESOURCES_DIR/app.asar") bytes"
log "ProductVersion: $PRODUCT_VERSION"
printf '%s\n' "$PRODUCT_VERSION"
