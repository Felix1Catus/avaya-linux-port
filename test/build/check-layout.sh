#!/usr/bin/env bash
# check-layout.sh <outdir>/avaya-cloud
#
# Validate an assembled Avaya Cloud Linux tree. Prints one line per check and
# exits 1 if any check fails. Checks that need node + @electron/asar (the
# contents of app.asar) run when a Linux node/npx is available; set
# CHECK_ASAR=0 to skip them, CHECK_ASAR=1 to require them.
set -uo pipefail

ROOT="${1:-}"
[ -n "$ROOT" ] || {
  echo "usage: $0 <outdir>/avaya-cloud" >&2
  exit 2
}
APP_ID="avaya-cloud"
ASAR_PKG="${ASAR_PKG:-@electron/asar@3}"
fails=0
passes=0

ok() {
  passes=$((passes + 1))
  printf 'PASS  %s\n' "$1"
}
bad() {
  fails=$((fails + 1))
  printf 'FAIL  %s\n' "$1"
}
check() { # check <description> <command...>
  local d="$1"
  shift
  if "$@" >/dev/null 2>&1; then ok "$d"; else bad "$d"; fi
}
is_elf() { [ "$(od -An -tx1 -N4 "$1" 2>/dev/null | tr -d ' \n')" = "7f454c46" ]; }
absent() { [ ! -e "$1" ]; }
has_line() { grep -qxF "$2" "$1"; }
has_re() { grep -qE "$2" "$1"; }

[ -d "$ROOT" ] || {
  echo "FAIL  $ROOT is not a directory"
  exit 1
}
R="$ROOT/resources"
D="$ROOT/$APP_ID.desktop"

# Electron shell. Exec bits are meaningless on MSYS/Git Bash (offline self-test).
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) echo "SKIP  exec-bit check of $APP_ID (non-Linux host)" ;;
  *) check "binary $APP_ID is executable" test -x "$ROOT/$APP_ID" ;;
esac
check "binary $APP_ID has ELF magic" is_elf "$ROOT/$APP_ID"
check "no leftover 'electron' binary" absent "$ROOT/electron"
check "chrome-sandbox present" test -f "$ROOT/chrome-sandbox"
for f in icudtl.dat resources.pak snapshot_blob.bin v8_context_snapshot.bin chrome_100_percent.pak locales; do
  check "electron file $f present" test -e "$ROOT/$f"
done
check "Electron default_app.asar removed" absent "$R/default_app.asar"

# App payload
check "resources/app.asar present" test -s "$R/app.asar"
# main.js: process.resourcesPath + assets/jabra/..., __dirname/../../../assets/pdfjs/...
check "assets: jabra extension manifest" test -f "$R/assets/jabra/chrome_web_extension-2.1-release/manifest.json"
check "assets: pdfjs viewer" test -f "$R/assets/pdfjs/web/viewer.html"
check "assets: pdfjs autoPrint" test -f "$R/assets/pdfjs/autoPrint/index.html"
check "assets: mac.iconset png kept" bash -c "ls '$R/assets/icon/mac.iconset/'*.png"
check "assets: win/*.ico dropped" bash -c "! ls '$R/assets/win/'*.ico"
# electron-updater: deb/rpm updaters only when resources/package-type exists.
check "updater: no resources/package-type" absent "$R/package-type"
check "updater: no resources/app-update.yml" absent "$R/app-update.yml"

# No Windows or Node native binaries anywhere (Electron's own files are .so).
left="$(find "$ROOT" -type f \( -iname '*.node' -o -iname '*.dll' -o -iname '*.exe' \) -print)"
if [ -z "$left" ]; then ok "no .node/.dll/.exe files in the tree"; else bad "native binaries left: $(echo "$left" | tr '\n' ' ')"; fi

# Launcher
check "run.sh executable" test -x "$ROOT/run.sh"
check "run.sh: --no-sandbox only when sandbox unusable" has_re "$ROOT/run.sh" 'sandbox_usable'
check "run.sh: setuid root test (uid 0, mode 4755)" has_re "$ROOT/run.sh" 'stat -c %a .*4755'
check "run.sh: ozone hint" has_re "$ROOT/run.sh" 'ozone-platform-hint'
check "run.sh: bash syntax" bash -n "$ROOT/run.sh"

# Desktop entry
check ".desktop present" test -f "$D"
check ".desktop: [Desktop Entry] header" has_line "$D" "[Desktop Entry]"
check ".desktop: Type=Application" has_line "$D" "Type=Application"
check ".desktop: Exec with %U" has_re "$D" '^Exec=.* %U$'
check ".desktop: Icon=$APP_ID" has_line "$D" "Icon=$APP_ID"
check ".desktop: StartupWMClass=AvayaCloud" has_line "$D" "StartupWMClass=AvayaCloud"
for s in tel callto rcvdt rcapp fax; do
  check ".desktop: MimeType x-scheme-handler/$s" has_re "$D" "^MimeType=.*x-scheme-handler/$s;"
done
if command -v desktop-file-validate >/dev/null 2>&1; then
  if out="$(desktop-file-validate "$D" 2>&1)" && ! grep -q 'error:' <<<"$out"; then
    ok ".desktop passes desktop-file-validate"
  else
    bad ".desktop desktop-file-validate: $out"
  fi
fi

# Icons
check "hicolor 256x256 icon" test -f "$ROOT/icons/hicolor/256x256/apps/$APP_ID.png"
n_icons="$(find "$ROOT/icons/hicolor" -name "$APP_ID.png" 2>/dev/null | wc -l)"
if [ "$n_icons" -ge 4 ]; then ok "hicolor icon sizes: $n_icons"; else bad "hicolor icon sizes: $n_icons (want >= 4)"; fi
check "BUILD-INFO present" test -f "$ROOT/BUILD-INFO"

# app.asar contents
asar_ok=0
node_path="$(command -v node 2>/dev/null || true)"
case "${CHECK_ASAR:-auto}" in
  0) ;;
  *)
    if [ -n "$node_path" ] && [[ "$node_path" != /mnt/[a-z]/* ]] && command -v npx >/dev/null 2>&1; then
      np() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
      asar_ok=1
    elif [ "${CHECK_ASAR:-auto}" = 1 ]; then
      bad "CHECK_ASAR=1 but no Linux node/npx"
    else
      echo "SKIP  app.asar content checks (no Linux node/npx)"
    fi
    ;;
esac
if [ "$asar_ok" = 1 ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  # Extract once and inspect real files: separator-agnostic (asar list prints
  # "\" paths on Windows hosts) and lets us look inside packages.
  X="$tmp/x"
  if npx --yes "$ASAR_PKG" extract "$R/app.asar" "$X" >/dev/null 2>&1; then
    ok "app.asar extracts"
    for p in package.json linux/bootstrap.js linux/flags.json dist/main/main.js dist/renderer/preload.js \
      node_modules/@ringcentral/native-sip-client/package.json node_modules/@ringcentral/aura-plugin/package.json \
      node_modules/@ringcentral/jdt-native-sdk/package.json node_modules/@sentry/node-native-stacktrace/package.json; do
      check "app.asar contains /$p" test -f "$X/$p"
    done
    nat="$(find "$X" -type f \( -iname '*.node' -o -iname '*.dll' -o -iname '*.exe' \) -print | head -5)"
    if [ -z "$nat" ]; then ok "app.asar has no .node/.dll/.exe"; else bad "app.asar contains native binaries: $nat"; fi
    if [ -f "$X/package.json" ]; then
      PKG_JSON="$(np "$X/package.json")" node -e '
        const p = require(process.env.PKG_JSON);
        const out = [];
        const t = (c, d) => out.push((c ? "PASS  " : "FAIL  ") + d);
        t(p.main === "linux/bootstrap.js", "package.json main = linux/bootstrap.js");
        t(typeof p.avayaOriginalMain === "string" && /dist\/main\/main\.js$/.test(p.avayaOriginalMain), "package.json avayaOriginalMain = " + p.avayaOriginalMain);
        t(p.desktopName === "avaya-cloud.desktop", "package.json desktopName = avaya-cloud.desktop");
        t(p.name === "AvayaCloud" && !p.productName, "package.json name AvayaCloud, no productName (app.name / WM_CLASS unchanged)");
        console.log(out.join("\n"));
      ' >"$tmp/pkg.out"
      cat "$tmp/pkg.out"
      passes=$((passes + $(grep -c '^PASS' "$tmp/pkg.out")))
      fails=$((fails + $(grep -c '^FAIL' "$tmp/pkg.out")))
    else
      bad "could not extract package.json from app.asar"
    fi
    for pkg in @ringcentral/native-sip-client @ringcentral/aura-plugin @ringcentral/jdt-native-sdk @sentry/node-native-stacktrace; do
      check "shim $pkg is a -linuxshim build" grep -q -- '-linuxshim' "$X/node_modules/$pkg/package.json"
    done
    # Packages main.js / preload.js load while booting must exist.
    for pkg in @paymoapp/electron-shutdown-handler @sentry/node-native @ringcentral/rc-network \
      @ringcentral/webAdapter-desktop @ringcentral/voip-media-client get_win_version winreg electron-prompt \
      chrome-api-electron-mock; do
      check "boot package $pkg present" test -f "$X/node_modules/$pkg/package.json"
    done
    # dist/ must be the vendor's, byte-identical (fingerprint from BUILD-INFO).
    want="$(sed -n 's/^dist_sha256=//p' "$ROOT/BUILD-INFO" 2>/dev/null)"
    got="$(cd "$X" && find dist -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | awk '{print $1}')"
    if [ -n "$want" ] && [ "$want" = "$got" ]; then ok "dist/ matches BUILD-INFO fingerprint"; else bad "dist/ fingerprint $got != BUILD-INFO $want"; fi
  else
    bad "app.asar cannot be extracted"
  fi
fi

echo "---- $passes passed, $fails failed"
[ "$fails" -eq 0 ]
