#!/usr/bin/env bash
# fetch-msi.test.sh: tests build/fetch-msi.sh with stub msiextract/msiinfo
# (the real msitools are not needed). Run on Linux.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FETCH="$HERE/../../build/fetch-msi.sh"
fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() {
  printf 'FAIL  %s\n' "$1"
  fails=$((fails + 1))
}
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"

# msiextract -C <dir> <msi>: lays out an MSI-like tree, counts calls.
cat >"$T/bin/msiextract" <<'EOF'
#!/usr/bin/env bash
set -e
[ "$1" = "-C" ] || exit 9
d="$2/Program Files/Avaya Cloud"
echo x >>"$STUB_CALLS"
mkdir -p "$d/resources/app.asar.unpacked/node_modules" "$d/resources/assets/icon/mac.iconset"
printf 'MZ' >"$d/Avaya Cloud.exe"
[ "${STUB_NO_ASAR:-0}" = 1 ] || printf 'asar' >"$d/resources/app.asar"
echo "Program Files/Avaya Cloud/Avaya Cloud.exe"
EOF
cat >"$T/bin/msiinfo" <<'EOF'
#!/usr/bin/env bash
[ "$1" = "export" ] && [ "$3" = "Property" ] || exit 9
printf 'Property\tValue\r\ns72\tl0\r\nProductName\tAvaya Cloud\r\nProductVersion\t26.4.2012.1983\r\n'
EOF
chmod 0755 "$T/bin/msiextract" "$T/bin/msiinfo"
export PATH="$T/bin:$PATH"
export STUB_CALLS="$T/calls"
printf 'fake msi' >"$T/app.msi"

out="$(bash "$FETCH" "$T/app.msi" "$T/out" 2>"$T/err")"
[ "$out" = "26.4.2012.1983" ] && pass "prints ProductVersion on stdout" || fail "ProductVersion: '$out' $(cat "$T/err")"
# shellcheck disable=SC1091
. "$T/out/extract.env"
[ "$RESOURCES_DIR" = "$T/out/msi/Program Files/Avaya Cloud/resources" ] && pass "extract.env RESOURCES_DIR" || fail "RESOURCES_DIR=$RESOURCES_DIR"
[ "$PRODUCT_VERSION" = "26.4.2012.1983" ] && pass "extract.env PRODUCT_VERSION" || fail "PRODUCT_VERSION=$PRODUCT_VERSION"
[ "$MSI_SHA256" = "$(sha256sum "$T/app.msi" | awk '{print $1}')" ] && pass "extract.env MSI_SHA256" || fail "MSI_SHA256"

out="$(bash "$FETCH" "$T/app.msi" "$T/out" 2>"$T/err")"
[ "$(wc -l <"$STUB_CALLS")" = 1 ] && grep -q 'already extracted' "$T/err" && pass "second run skips extraction" || fail "second run re-extracted"
[ "$out" = "26.4.2012.1983" ] && pass "second run still prints ProductVersion" || fail "second run output '$out'"

printf 'other msi' >"$T/app.msi"
bash "$FETCH" "$T/app.msi" "$T/out" >/dev/null 2>&1
[ "$(wc -l <"$STUB_CALLS")" = 2 ] && pass "changed MSI is re-extracted" || fail "changed MSI not re-extracted"

STUB_NO_ASAR=1 bash "$FETCH" "$T/app.msi" "$T/out2" >/dev/null 2>"$T/err" && fail "missing app.asar accepted" ||
  { grep -q 'app.asar not found' "$T/err" && pass "missing app.asar fails" || fail "wrong error: $(cat "$T/err")"; }
bash "$FETCH" "$T/nope.msi" "$T/out3" >/dev/null 2>&1 && fail "missing MSI accepted" || pass "missing MSI fails"
PATH="/usr/bin:/bin" bash "$FETCH" "$T/app.msi" "$T/out4" >/dev/null 2>"$T/err" && fail "missing msitools accepted" ||
  { grep -q 'msitools' "$T/err" && pass "missing msitools gives install hint" || fail "msitools hint: $(cat "$T/err")"; }

echo "---- fetch-msi: $fails failed"
[ "$fails" -eq 0 ]
