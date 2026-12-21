# Avaya Cloud for Linux (unofficial)

Runs the Avaya Cloud desktop app on native Linux Electron, without Wine.

Avaya doesn't publish a full Linux version. This project builds one on your own computer: it downloads the Windows installer from Avaya, replaces the Windows-only parts with Linux versions, and installs the result.

**This repository and its downloads contain no Avaya software.** The project is not affiliated with, endorsed by or supported by Avaya or RingCentral. You need your own Avaya Cloud account, and Avaya's terms apply to their app.

## Install

For Ubuntu 24.04 or newer, Debian 12 or newer, and Linux Mint 22 or newer, on a 64-bit Intel or AMD computer.

1. Download [avaya-cloud-installer.deb](https://github.com/Felix1Catus/avaya-linux-port/releases/latest/download/avaya-cloud-installer.deb).
2. Open a terminal in the folder you saved it to and run:

   ```bash
   sudo apt install ./avaya-cloud-installer.deb
   avaya-cloud-setup
   ```

3. Open **Avaya Cloud** from your apps menu.

`avaya-cloud-setup` downloads about 425 MB (Avaya Cloud from Avaya, Electron from GitHub and a small packing tool from npm) and needs 3 GB of free disk space while it builds.

To update, run `avaya-cloud-setup` again. To remove everything:

```bash
sudo apt remove avaya-cloud avaya-cloud-installer
```

## Status

This is early. Keep another way to make calls until you've checked it on your own computer. Avaya's web app at <https://app.cloudoffice.avaya.com> also runs in Chrome on Linux.

| Feature | Status |
|---|---|
| Builds, installs and uninstalls | Tested on Ubuntu 24.04 |
| Starts and shows the sign-in page | Tested on Ubuntu 24.04 (WSL) |
| Signing in, messages, SMS, fax | Not tested yet |
| Calls | Not tested yet |
| Meetings and screen sharing | Not tested yet |
| Tray icon | Not available |
| Aura desk phones, scanners, fax printer | Not supported |

Tested with Avaya Cloud 26.4.2012.1983. If Avaya changes the app in a way the port can't handle, setup stops with an error and installs nothing.

## How it works

- `build/setup.sh` is the `avaya-cloud-setup` command.
- `build/fetch-msi.sh` unpacks Avaya's installer, and `build/assemble.sh` combines the app with Linux Electron. The Electron download is checked against its published SHA-256.
- `shims/` holds Linux replacements for the app's Windows-only modules.
- `linux/bootstrap.js` starts the app, and `linux/patches.js` corrects startup code that fails on Linux. The correction is applied in memory; Avaya's own code isn't changed on disk.
- `build/package-deb.sh` makes the final package. **Don't share that package:** it contains Avaya's software.

More detail is in [linux/README.md](linux/README.md).

## Tests

```bash
node --test test/shims/*.test.mjs test/build/*.test.mjs
```

Tests that need Avaya's files are skipped when those files aren't present.
