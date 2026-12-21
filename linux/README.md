# linux/ — Linux entry point for the repacked app.asar

`build/assemble.sh` copies this folder into the app.asar root as `linux/` and
rewrites `package.json`:

| key | value |
|---|---|
| `main` | `linux/bootstrap.js` |
| `avayaOriginalMain` | the old `main` (`./dist/main/main.js`) |
| `desktopName` | `avaya-cloud.desktop` (Electron calls `app.setDesktopName()` from it before any app JS runs) |

`name` (`AvayaCloud`) and `version` (`26.4.2012`) are not changed: `app.getName()`,
`app.getVersion()`, the X11 `WM_CLASS` and the userData path all depend on them.
`dist/` is repacked byte-identical; `BUILD-INFO` records its sha256 and
`test/build/check-layout.sh` re-checks it.

It also writes `linux/flags.json` with the Chromium feature names it found in
the Electron binary (see "Features" below).

## Build pipeline

```
build/fetch-msi.sh "Avaya Cloud-x64.msi" out/msi        # msitools; prints ProductVersion
build/assemble.sh  out/msi out                          # -> out/avaya-cloud/
sudo build/install.sh out/avaya-cloud                   # /opt/avaya-cloud, chrome-sandbox root 4755
```

Host needs: bash, coreutils, findutils, curl or wget, unzip or python3,
msitools (fetch only), and a **Linux** Node.js >= 18 with npx (under WSL the
Windows `npx` from `/mnt/c` is on PATH by default; the scripts refuse it).
Debian/Ubuntu: `apt-get install -y msitools nodejs npm unzip`. Fedora:
`dnf install -y msitools nodejs npm unzip`.

`assemble.sh` steps:

1. Download `electron-v33.3.1-linux-x64.zip` and `SHASUMS256.txt` into
   `~/.cache/avaya-linux-port/electron/v33.3.1/`, check the sha256 (a mismatch
   is fatal; a bad cached copy is fetched once more). `ELECTRON_ZIP` /
   `ELECTRON_SHASUMS` allow offline builds; the sha256 is still checked.
2. `npx @electron/asar@3 extract` (3.x runs on Node 18; 4.x needs Node 22.12).
3. For each package folder under `shims/` (scoped: `shims/@scope/name`), delete
   `node_modules/<pkg>` and copy the shim in. A shim folder without
   `package.json` stops the build (`ALLOW_INCOMPLETE_SHIMS=1` skips it). The
   boot-critical shims (below) must exist (`ALLOW_MISSING_SHIMS=1` overrides).
   Any `.node`/`.dll`/`.exe` still left anywhere in the tree is deleted.
4. Copy `linux/`, write `linux/flags.json`.
5. Rewrite `package.json`; then a **smoke test** `require()`s every package
   main.js/preload.js load at boot under Node with `process.platform='linux'`
   and a stub `electron`; any throw fails the build (`SKIP_SMOKE=1` bypasses).
6. `asar pack --unpack "*.node"`; verify nothing native is inside.
7. Lay out `out/avaya-cloud/`: Electron files with `electron` renamed to
   `avaya-cloud`, `resources/default_app.asar` removed, `resources/app.asar`,
   `resources/assets` from the MSI without `win/*.ico`,
   `icons/hicolor/<N>x<N>/apps/avaya-cloud.png` from `assets/icon/mac.iconset`
   (size read from the PNG header; 16 32 64 128 256 512 1024).
8. `avaya-cloud.desktop`, `run.sh` (= `build/launcher.sh`), `BUILD-INFO`; final
   sweep for native binaries; `test/build/check-layout.sh` runs on the staged
   tree, and only a passing tree replaces `out/avaya-cloud` (a failed build
   keeps the previous output).

`install.sh`: `--prefix` is the application directory itself (default
`/opt/avaya-cloud`) and is replaced with `rm -rf` on reinstall/uninstall, so
an existing non-empty `--prefix` that is not a previous avaya-cloud install
(`BUILD-INFO`, `run.sh`, `avaya-cloud`, `resources/app.asar`) is refused
(`--prefix /opt` or `/usr/local` fail instead of wiping them). Paths must be
absolute and use only `A-Z a-z 0-9 . _ / + -` (they go unquoted into the
`.desktop` `Exec` line).

## What bootstrap.js does (Linux only; on other platforms it only loads main.js)

| step | why (evidence in `work/asar/dist/main/main.js`) |
|---|---|
| `process.env._NO_UPDATE_='true'` | `isAutoUpdateDisabled=()=>"true"===process.env._NO_UPDATE_\|\|!0` (VersionManager). Already always true in this build; set so it stays off if a later build drops the `\|\|!0`. |
| hide `APPIMAGE` (moved to `AVAYA_APPIMAGE`) unless `AVAYA_ALLOW_APPIMAGE_UPDATE=1` | electron-updater on Linux builds an `AppImageUpdater` whose `isUpdaterActive()` is `null!=process.env.APPIMAGE…`; a deb/rpm updater is picked only if `resources/package-type` exists, which we never ship. The feed is the Windows one (`autoUpdateProviderURL` …`/download`). So the updater is inert. |
| wrap `app.commandLine.appendSwitch` so `enable-features`, `disable-features`, `enable-blink-features`, `disable-blink-features` are **merged** | Chromium keeps the last value of a repeated switch. On Linux main.js later calls `appendSwitch("enable-features","DocumentPolicyIncludeJSCallStacksInCrashReports")` (`_getEnableFeatures`), which would wipe ours. |
| `ozone-platform-hint=auto` (unless `--ozone-platform[-hint]` given) | Requested for X11+Wayland. Electron 33 chooses the Ozone platform before app JS runs, so **`run.sh` passes it on the real command line**; the bootstrap call is a fallback only. `AVAYA_OZONE_PLATFORM_HINT=x11\|wayland` overrides. |
| `enable-features` from `linux/flags.json` | Candidates `WebRTCPipeWireCapturer` (screen share on Wayland via the xdg portal) and `WaylandWindowDecorations` (client-side decorations). assemble.sh keeps a name only if the string occurs in the Electron 33.3.1 binary; unknown names are dropped with a warning. `WebRTCHIDSupport` was suggested but is not a Chromium feature name, so it is not used. |
| `app.setDesktopName('avaya-cloud.desktop')` | Fallback for `package.json desktopName`. Sets `CHROME_DESKTOP`, which `setAsDefaultProtocolClient` (xdg-settings) and the Wayland app_id use. |
| **no** `app.setName()` | Brand module 33931: `R=app.name`, `P="AvayaCloud"`; if they differ, `appName` is rewritten, which changes main.js's own config/log dir `~/.config/Avaya Cloud` and titles; Electron's userData (`~/.config/AvayaCloud`) would move too. |
| protocol clients: none by default; `AVAYA_CLAIM_SCHEMES=tel,callto,fax` claims those when packaged | main.js already runs `isDefaultProtocolClient(s)\|\|setAsDefaultProtocolClient(s)` at load time for the brand's `setAsDefault:true` schemes (`rcvdt`, `rcapp`; brand JSON module 28434). `callto`, `fax`, `tel` are `setAsDefault:false` (Windows only lists the app as a candidate: `setToWindowsDefaultAppListByProtocol`). On Linux the `.desktop` `MimeType` does the same. Claiming tel/callto silently would change the user's default dialer. |
| cold-start deep link → `app.emit('open-url', …)` after `ready` | main.js reads a URL from `process.argv` only `if("win32"===process.platform)`. Its macOS `open-url` handler is registered for every platform in `will-finish-launching`, calls `sendURLScheme`, and caches the URL until the main window exists (`_unhandledScheme`, replayed on `HANDLE_URL_LOADED`, which follows `WindowLoadedURL` right after `loadURL`). Skipped when this process lost the single-instance lock, and when argv has `--relaunch`: main.js self-relaunch passes `process.argv.slice(1)` plus `--relaunch`, so the old link would be replayed (a second call or meeting join). A running instance gets URLs through `second-instance` (`commandLine.slice(1).pop()`), which works on Linux; `run.sh` keeps the URL as the last argument. |
| window icon on `browser-window-created` | No BrowserWindow in main.js sets `icon`; X11 window managers that read `_NET_WM_ICON` would show a generic icon. Uses `resources/assets/icon/mac.iconset/icon_256x256.png`. |
| `require(<appRoot>/<avayaOriginalMain>)` | Errors propagate (a broken boot must be visible). Nothing in main.js uses `require.main`/`process.mainModule`; electron-log finds `package.json` via webpack's module cache. |

## Path and platform checks done on main.js

- `app.getAppPath()` (`resources/app.asar`): Sentry path normalisation, DiskInfoManager, electron-updater dev config only. Unaffected.
- `__dirname` (`app.asar/dist/main`): `../renderer/preload.js`, `../renderer/bridge.js`, `../renderer/debug-settings-preload.js`, `jupiterNetworkErrorPage/…`, `eib-bridge.js` (utilityProcess) — all inside dist/, unchanged. `../../../assets/…` (pdfjs viewer/autoPrint, tray icon paths) and `../../../node/anr/index.js` resolve to `resources/…` outside the asar.
- `process.resourcesPath`: `assets/jabra/chrome_web_extension-2.1-release` (loaded as an extension at window creation), `package-type`, `app-update.yml`, `elevate.exe` (NSIS only). **So `resources/assets` must ship next to app.asar** — assemble.sh copies it.
- `resources/node/anr/index.js` is not in the MSI either; same behaviour as Windows.
- `isMSI.json` (next to the exe): both readers (`SchedulersInstallDialogManager.getIsMSI`, `BundleInfo.getIsMSI`) are gated on `"win32"===os.platform()`, so nothing is written for Linux.
- Squirrel: `handleSquirrelEvents` only when `isSquirrelWindows`; `SquirrelWindowsUpdateController` only then. `get_win_version` (raw top-level `require`) returns `{}` off win32.
- `app.setAppUserModelId` on `ready`: no-op on Linux.
- Tray (module 43966) and module 69268 are registered only when `isWin`: no tray icon on Linux, and the `win/*.ico` paths are never opened (safe to drop).
- `app.getVersion()`: package.json `version`, unchanged.
- main.js's own config and logs (`permissionsConfig.json`, `logs/desktop/`): `$XDG_CONFIG_HOME/Avaya Cloud` or `~/.config/Avaya Cloud`, via its own Linux branch. Electron's `userData` (Chromium profile: cookies, local storage) stays at the default `~/.config/AvayaCloud` (`app.name`); main.js only calls `setPath` for `documents`/`downloads`.

## Boot-critical packages (build fails without a shim)

| package | why it crashes boot on Linux without a shim |
|---|---|
| `@ringcentral/native-sip-client` | top-level destructuring require (webpack 34302) |
| `@ringcentral/aura-plugin` | top-level destructuring require (webpack 61193) |
| `@ringcentral/jdt-native-sdk` | webpack 72155 evaluated by modules loaded at boot; also required by `dist/renderer/preload.js` |
| `@sentry/node-native-stacktrace` | main.js module 40393 (Sentry, imported by the entry module) does a top-level `require("@sentry/node-native")`, whose `event-loop-block-integration.js` requires `@sentry/node-native-stacktrace`, which calls `getNativeModule()` at load → `require('../build/Release/stack-trace.node')` (a Windows PE file) → throws. Not in the phase-0 table. |

## Launcher (`run.sh`)

- Chromium prefers its user-namespace sandbox and uses the SUID helper only
  when user namespaces are unavailable. So `--no-sandbox` is added (with a
  warning) only when **both** are unusable: `chrome-sandbox` is not root-owned
  mode 4755 (or sits on a `nosuid` mount) **and** an unprivileged
  `unshare --user --map-root-user --pid --net --fork true` fails (or
  `kernel.apparmor_restrict_unprivileged_userns=1`, Ubuntu >= 23.10, or
  `kernel.unprivileged_userns_clone=0`, or no `unshare`). Running the
  assembled tree without `install.sh` therefore keeps the sandbox on Fedora,
  Arch, Debian 12, WSL etc. `build/install.sh` (root) sets `root:root 4755`
  for systems without user namespaces. `AVAYA_FORCE_NO_SANDBOX=1` forces it.
- Also adds it when the user is root (EUID 0): Chromium aborts as root with the
  sandbox on, whatever chrome-sandbox looks like. Some WSL distros log in as
  root by default.
- Adds `--ozone-platform-hint=auto` unless the caller passed an Ozone switch;
  `AVAYA_OZONE_PLATFORM_HINT`, else `ELECTRON_OZONE_PLATFORM_HINT` (which the
  switch would otherwise override), replaces `auto`. The flags are on the real
  command line, so main.js's `app.relaunch({args: process.argv.slice(1)…})`
  keeps them.
- Resolves its own location through symlinks (`/usr/local/bin/avaya-cloud`).

## Desktop entry

`Exec=avaya-cloud %U` (install.sh rewrites it to `<prefix>/run.sh %U`),
`MimeType=x-scheme-handler/{rcvdt,rcapp,callto,fax,tel}`,
`StartupWMClass=AvayaCloud` (Electron sets `WM_CLASS` class to `app.name`).
On Wayland the app_id comes from the desktop name (`avaya-cloud`), which matches
the desktop file id.
