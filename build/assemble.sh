#!/usr/bin/env bash
# assemble.sh <extracted-dir> <outdir>
#
# Build <outdir>/avaya-cloud/: Linux Electron 33.3.1 + the vendor app.asar
# repacked with dist/ byte-identical, native packages replaced by shims/,
# linux/bootstrap.js as the entry point, assets, icons, .desktop and run.sh.
#
# <extracted-dir> is the <outdir> of fetch-msi.sh (has extract.env) or any
# directory that contains "Avaya Cloud.exe" and resources/app.asar.
#
# Environment:
#   AVAYA_BUILD_CACHE      download cache (default ~/.cache/avaya-linux-port)
#   ELECTRON_ZIP           use this electron-v33.3.1-linux-x64.zip (offline)
#   ELECTRON_SHASUMS       use this SHASUMS256.txt (offline)
#   ASAR_PKG               npx package spec for asar (default @electron/asar@3)
#   ALLOW_MISSING_SHIMS=1  build even if a boot-critical shim is missing
#   ALLOW_INCOMPLETE_SHIMS=1  skip shim folders without package.json
#   SKIP_SMOKE=1           skip the require() smoke test
set -euo pipefail

# shellcheck source=build/common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

usage() {
  echo "usage: $0 <extracted-dir> <outdir>" >&2
  exit 2
}
[ $# -eq 2 ] || usage
SRC="$1"
OUT="$2"
[ -d "$SRC" ] || die "extracted dir not found: $SRC"
SRC="$(cd "$SRC" && pwd)"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"

require_linux_node
need sha256sum "Install coreutils."
need find "Install findutils."

# ---------------------------------------------------------------- inputs ---
RESOURCES_DIR=""
PRODUCT_VERSION=""
MSI_SHA256=""
if [ -f "$SRC/extract.env" ]; then
  # shellcheck disable=SC1091
  . "$SRC/extract.env"
else
  exe="$(find "$SRC" -type f -name 'Avaya Cloud.exe' -print -quit)"
  [ -n "$exe" ] || die "no extract.env and no 'Avaya Cloud.exe' under $SRC"
  RESOURCES_DIR="$(dirname "$exe")/resources"
fi
[ -f "$RESOURCES_DIR/app.asar" ] || die "app.asar not found in $RESOURCES_DIR"
[ -d "$RESOURCES_DIR/assets" ] || die "assets not found in $RESOURCES_DIR"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/avaya-assemble.XXXXXX")"
STAGE="$OUT/.avaya-cloud.stage"
cleanup() {
  rm -rf "$WORK"
  rm -rf "$STAGE"
}
trap cleanup EXIT
rm -rf "$STAGE"
mkdir -p "$STAGE"

# ------------------------------------------------ (1) Electron + sha256 ---
ZIP_NAME="electron-v${ELECTRON_VERSION}-linux-${ELECTRON_ARCH}.zip"
BASE_URL="https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}"
ECACHE="$CACHE_DIR/electron/v${ELECTRON_VERSION}"
mkdir -p "$ECACHE"

shasums="${ELECTRON_SHASUMS:-$ECACHE/SHASUMS256.txt}"
if [ ! -s "$shasums" ]; then
  [ -z "${ELECTRON_SHASUMS:-}" ] || die "ELECTRON_SHASUMS file not found: $ELECTRON_SHASUMS"
  log "downloading SHASUMS256.txt for Electron v$ELECTRON_VERSION"
  download "$BASE_URL/SHASUMS256.txt" "$shasums" || die "download failed: $BASE_URL/SHASUMS256.txt"
fi
expected="$(awk -v f="$ZIP_NAME" '{n=$2; sub(/^\*/, "", n)} n == f {print $1; exit}' "$shasums")"
[ -n "$expected" ] || die "$ZIP_NAME not listed in $shasums"

zip="${ELECTRON_ZIP:-$ECACHE/$ZIP_NAME}"
if [ -n "${ELECTRON_ZIP:-}" ]; then
  [ -f "$zip" ] || die "ELECTRON_ZIP not found: $zip"
elif [ -f "$zip" ] && [ "$(sha256_of "$zip")" != "$expected" ]; then
  warn "cached $ZIP_NAME has a wrong sha256, downloading again"
  rm -f "$zip"
fi
if [ ! -f "$zip" ]; then
  log "downloading $ZIP_NAME"
  download "$BASE_URL/$ZIP_NAME" "$zip" || die "download failed: $BASE_URL/$ZIP_NAME"
fi
actual="$(sha256_of "$zip")"
if [ "$actual" != "$expected" ]; then
  [ -n "${ELECTRON_ZIP:-}" ] || rm -f "$zip"
  die "sha256 mismatch for $ZIP_NAME: expected $expected, got $actual"
fi
log "Electron zip verified ($actual)"

unzip_to "$zip" "$STAGE"
[ -f "$STAGE/electron" ] || die "electron binary missing from $ZIP_NAME"
if [ -f "$STAGE/version" ]; then
  ev="$(tr -d '[:space:]' <"$STAGE/version")"
  [ "$ev" = "$ELECTRON_VERSION" ] || die "Electron zip version is $ev, expected $ELECTRON_VERSION"
fi
mv -f "$STAGE/electron" "$STAGE/$APP_ID"
chmod 0755 "$STAGE/$APP_ID"
[ ! -f "$STAGE/chrome_crashpad_handler" ] || chmod 0755 "$STAGE/chrome_crashpad_handler"
[ ! -f "$STAGE/chrome-sandbox" ] || chmod 0755 "$STAGE/chrome-sandbox"
rm -f "$STAGE/resources/default_app.asar"
mkdir -p "$STAGE/resources"

# ------------------------------------------------ (2) extract app.asar ---
APP="$WORK/app"
log "extracting app.asar with $ASAR_PKG"
asar extract "$RESOURCES_DIR/app.asar" "$APP"
[ -f "$APP/dist/main/main.js" ] || die "dist/main/main.js missing after extract"
[ -f "$APP/package.json" ] || die "package.json missing after extract"
# Fingerprint dist/ to prove it is repacked byte-identical.
dist_sum() { (cd "$1" && find dist -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | awk '{print $1}'); }
DIST_BEFORE="$(dist_sum "$APP")"

# ----------------------------------------------- (3) install the shims ---
list_shims() {
  local d s
  for d in "$SHIMS_DIR"/*/; do
    [ -d "$d" ] || continue
    d="${d%/}"
    case "$(basename "$d")" in
      @*)
        for s in "$d"/*/; do
          [ -d "$s" ] || continue
          printf '%s/%s\n' "$(basename "$d")" "$(basename "${s%/}")"
        done
        ;;
      *) basename "$d" ;;
    esac
  done
}

[ -d "$SHIMS_DIR" ] || die "shims dir not found: $SHIMS_DIR"
installed_shims=()
while IFS= read -r pkg; do
  src="$SHIMS_DIR/$pkg"
  if [ ! -f "$src/package.json" ]; then
    if [ "${ALLOW_INCOMPLETE_SHIMS:-0}" = 1 ]; then
      warn "shim $pkg has no package.json, skipped (vendor package kept)"
      continue
    fi
    die "shim $pkg has no package.json (set ALLOW_INCOMPLETE_SHIMS=1 to skip it)"
  fi
  name="$(PKG_JSON="$(np "$src/package.json")" node -p 'require(process.env.PKG_JSON).name')"
  # npm aliases ("get_win_version": "npm:@ringcentral/get-win-version") keep
  # the real package name inside the folder, so accept the vendor's name too.
  vendor_name=""
  if [ -f "$APP/node_modules/$pkg/package.json" ]; then
    vendor_name="$(PKG_JSON="$(np "$APP/node_modules/$pkg/package.json")" node -p 'require(process.env.PKG_JSON).name')"
  fi
  [ "$name" = "$pkg" ] || [ "$name" = "$vendor_name" ] ||
    die "shim folder $pkg has package.json name '$name' (expected '$pkg'${vendor_name:+ or '$vendor_name'})"
  rm -rf "${APP:?}/node_modules/$pkg"
  mkdir -p "$(dirname "$APP/node_modules/$pkg")"
  cp -R "$src" "$APP/node_modules/$pkg"
  installed_shims+=("$pkg")
done < <(list_shims)
log "installed ${#installed_shims[@]} shims"

missing=()
for pkg in "${BOOT_CRITICAL_SHIMS[@]}"; do
  [ -f "$APP/node_modules/$pkg/package.json" ] && grep -q 'linuxshim' "$APP/node_modules/$pkg/package.json" || missing+=("$pkg")
done
if [ ${#missing[@]} -gt 0 ]; then
  if [ "${ALLOW_MISSING_SHIMS:-0}" = 1 ]; then
    warn "boot-critical shims missing (app will crash at start): ${missing[*]}"
  else
    die "boot-critical shims missing: ${missing[*]} (set ALLOW_MISSING_SHIMS=1 to build anyway)"
  fi
fi

# Remove every remaining Windows binary (non-shimmed packages whose JS only
# loads them on win32, e.g. get_win_version, bufferutil, windows-*).
removed=0
while IFS= read -r -d '' f; do
  rel="${f#"$APP"/}"
  log "removing Windows binary: $rel"
  rm -f "$f"
  removed=$((removed + 1))
done < <(find "$APP" -type f \( -iname '*.node' -o -iname '*.dll' -o -iname '*.exe' \) -print0)
log "removed $removed Windows binaries"

# --------------------------------------- (4) linux/ + validated features ---
rm -rf "$APP/linux"
cp -R "$LINUX_DIR" "$APP/linux"
rm -f "$APP/linux/flags.json"
features="$(BOOT="$(np "$APP/linux/bootstrap.js")" node -p 'require(process.env.BOOT).CONFIG.enableFeatures.join(" ")')"
valid=()
for feat in $features; do
  if grep -a -q -F "$feat" "$STAGE/$APP_ID"; then
    valid+=("$feat")
  else
    warn "Chromium feature '$feat' not found in the Electron $ELECTRON_VERSION binary; dropped"
  fi
done
VALID_FEATURES="${valid[*]:-}" node -e '
  const list = (process.env.VALID_FEATURES || "").split(" ").filter(Boolean);
  process.stdout.write(JSON.stringify({ enableFeatures: list }, null, 2) + "\n");
' >"$APP/linux/flags.json"
log "enable-features: ${valid[*]:-(none)}"

# ------------------------------------------- (5) rewrite package.json ---
PKG_JSON="$(np "$APP/package.json")" DESKTOP_NAME="$APP_ID.desktop" node -e '
  const fs = require("fs");
  const f = process.env.PKG_JSON;
  const p = JSON.parse(fs.readFileSync(f, "utf8"));
  if (p.main !== "linux/bootstrap.js") {
    p.avayaOriginalMain = p.main;
    p.main = "linux/bootstrap.js";
  } else if (!p.avayaOriginalMain) {
    throw new Error("main is already linux/bootstrap.js but avayaOriginalMain is missing");
  }
  // Electron calls app.setDesktopName(desktopName) before main runs.
  p.desktopName = process.env.DESKTOP_NAME;
  fs.writeFileSync(f, JSON.stringify(p, null, 2) + "\n");
'

# ---------------------------------------------- require() smoke test ---
if [ "${SKIP_SMOKE:-0}" != 1 ]; then
  log "smoke test: require() boot-time packages under Node with a stub electron"
  APP_ROOT="$(np "$APP")" BOOT_REQUIRES="${BOOT_REQUIRES[*]}" node -e '
    const Module = require("module");
    const path = require("path");
    // Simulate the Linux main process even when self-testing on another host.
    Object.defineProperty(process, "platform", { value: "linux" });
    const stub = new Proxy(function () {}, {
      get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : stub),
      apply: () => stub,
      construct: () => stub,
    });
    const load = Module._load;
    Module._load = function (req, ...rest) {
      return req === "electron" ? stub : load.call(this, req, ...rest);
    };
    const root = process.env.APP_ROOT;
    const failed = [];
    for (const pkg of process.env.BOOT_REQUIRES.split(" ").filter(Boolean)) {
      try {
        require(path.join(root, "node_modules", pkg));
      } catch (e) {
        failed.push(pkg + ": " + (e && e.message ? e.message.split("\n")[0] : e));
      }
    }
    const boot = require(path.join(root, "linux", "bootstrap.js"));
    if (typeof boot.run !== "function") failed.push("linux/bootstrap.js: run() not exported");
    const pkg = require(path.join(root, "package.json"));
    try { require.resolve(path.join(root, pkg.avayaOriginalMain)); } catch (e) { failed.push("avayaOriginalMain not resolvable"); }
    if (failed.length) {
      console.error("require() failures:\n  " + failed.join("\n  "));
      process.exit(1);
    }
  ' || die "smoke test failed (set SKIP_SMOKE=1 to bypass)"
fi

# ------------------------------------- vendor patches must match once ---
# linux/patches.js patches dist/ in memory at load time. A patch that does not
# match exactly once means the vendor code changed: refuse to build rather
# than ship an app that dies at startup.
log "checking linux/patches.js against this dist/"
APP_ROOT="$(np "$APP")" node -e '
  const fs = require("fs");
  const path = require("path");
  const root = process.env.APP_ROOT;
  const P = require(path.join(root, "linux", "patches.js"));
  let bad = 0;
  for (const rel of P.patchedFiles()) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    const r = P.applyPatches(src, rel);
    for (const id of r.applied) console.error("  patch ok:   " + id + " (" + rel + ")");
    for (const f of r.failed) { bad++; console.error("  patch FAIL: " + f.id + " (" + rel + "): " + f.matches + " matches, expected 1"); }
  }
  process.exit(bad ? 1 : 0);
' || die "vendor patches do not match this MSI; update linux/patches.js"

DIST_AFTER="$(dist_sum "$APP")"
[ "$DIST_BEFORE" = "$DIST_AFTER" ] || die "dist/ changed during assembly"

# ------------------------------------------------------- (6) repack ---
log "packing app.asar"
asar pack "$APP" "$STAGE/resources/app.asar" --unpack "*.node"
bad="$(asar list "$STAGE/resources/app.asar" | grep -Ei '\.(node|dll|exe)$' || true)"
[ -z "$bad" ] || die "native binaries left inside app.asar:
$bad"
if [ -d "$STAGE/resources/app.asar.unpacked" ]; then
  if [ -z "$(find "$STAGE/resources/app.asar.unpacked" -type f -print -quit)" ]; then
    rm -rf "$STAGE/resources/app.asar.unpacked"
  fi
fi

# ------------------------------------------- (7) assets and icons ---
cp -R "$RESOURCES_DIR/assets" "$STAGE/resources/assets"
rm -f "$STAGE/resources/assets/win/"*.ico
rmdir "$STAGE/resources/assets/win" 2>/dev/null || true

ICONSET="$RESOURCES_DIR/assets/icon/mac.iconset"
icon_count=0
if [ -d "$ICONSET" ]; then
  # @2x files first so plain files win when both give the same size.
  pngs=()
  for png in "$ICONSET"/*@2x.png; do [ -f "$png" ] && pngs+=("$png"); done
  for png in "$ICONSET"/*.png; do
    case "$png" in *@2x.png) continue ;; esac
    [ -f "$png" ] && pngs+=("$png")
  done
  for png in ${pngs[@]+"${pngs[@]}"}; do
    size="$(png_size "$png")"
    case "$size" in
      16 | 24 | 32 | 48 | 64 | 96 | 128 | 256 | 512 | 1024) ;;
      *) continue ;;
    esac
    dest="$STAGE/icons/hicolor/${size}x${size}/apps"
    mkdir -p "$dest"
    cp -f "$png" "$dest/$APP_ID.png"
    icon_count=$((icon_count + 1))
  done
fi
[ "$icon_count" -gt 0 ] || warn "no hicolor icons produced"
if [ -f "$STAGE/icons/hicolor/256x256/apps/$APP_ID.png" ]; then
  cp -f "$STAGE/icons/hicolor/256x256/apps/$APP_ID.png" "$STAGE/$APP_ID.png"
fi

# ------------------------------------- (8) .desktop, run.sh, BUILD-INFO ---
WM_CLASS=""
MIME_TYPES=""
read -r WM_CLASS MIME_TYPES < <(
  PKG_JSON="$(np "$APP/package.json")" BOOT="$(np "$APP/linux/bootstrap.js")" node -e '
    const p = require(process.env.PKG_JSON);
    const { CONFIG } = require(process.env.BOOT);
    // Electron uses productName || name for app.name and WM_CLASS.
    const wm = p.productName || p.name;
    if (wm !== CONFIG.wmClass) console.error("note: WM class " + wm + " differs from CONFIG.wmClass " + CONFIG.wmClass);
    const schemes = [...CONFIG.defaultSchemes, ...CONFIG.candidateSchemes];
    process.stdout.write(wm + " " + schemes.map((s) => "x-scheme-handler/" + s + ";").join("") + "\n");
  '
) || true
[ -n "${WM_CLASS:-}" ] && [ -n "${MIME_TYPES:-}" ] || die "could not derive WM class / MIME types"

cat >"$STAGE/$APP_ID.desktop" <<EOF
[Desktop Entry]
Type=Application
Version=1.5
Name=Avaya Cloud
GenericName=Business Communications
Comment=Avaya Cloud Office messaging, video and phone
Exec=$APP_ID %U
Icon=$APP_ID
Terminal=false
Categories=Network;InstantMessaging;Telephony;VideoConference;
Keywords=Avaya;Cloud Office;RingCentral;phone;call;meeting;chat;
MimeType=$MIME_TYPES
StartupWMClass=$WM_CLASS
StartupNotify=true
SingleMainWindow=true
EOF

install -m 0755 "$BUILD_DIR/launcher.sh" "$STAGE/run.sh"

{
  echo "product_version=${PRODUCT_VERSION:-$(PKG_JSON="$(np "$APP/package.json")" node -p 'require(process.env.PKG_JSON).version')}"
  echo "msi_sha256=${MSI_SHA256:-unknown}"
  echo "electron_version=$ELECTRON_VERSION"
  echo "electron_zip_sha256=$actual"
  echo "dist_sha256=$DIST_AFTER"
  echo "enable_features=${valid[*]:-}"
  echo "shims=${installed_shims[*]:-}"
  echo "built=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} >"$STAGE/BUILD-INFO"

# ----------------------------------------------- final binary sweep ---
left="$(find "$STAGE" -type f \( -iname '*.node' -o -iname '*.dll' -o -iname '*.exe' \) -print)"
[ -z "$left" ] || die "Windows/native binaries left in output:
$left"

# Validate the staged tree before it replaces a previous build, so a failed
# check leaves the old output untouched (the stage is removed by the trap).
if [ -f "$REPO_ROOT/test/build/check-layout.sh" ]; then
  bash "$REPO_ROOT/test/build/check-layout.sh" "$STAGE" || die "layout check failed; previous output (if any) kept"
fi

rm -rf "${OUT:?}/$APP_ID"
mv "$STAGE" "$OUT/$APP_ID"

log "done: $OUT/$APP_ID"
log "chrome-sandbox needs root:root 4755 to run sandboxed: sudo $BUILD_DIR/install.sh $OUT/$APP_ID"
