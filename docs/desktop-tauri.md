# Tauri desktop shell (experimental)

This is a maintainer reference for the **experimental** Tauri port. The Electron shell described in [desktop builds and releases](desktop-release.md) remains the supported, published desktop app; the Tauri shell is not part of the release pipeline and does not replace any download on learnharness.ai. Use it for evaluation and platform-porting work only.

## Prerequisites

The Tauri shell uses Tauri 2 (Rust). Node **26** is used everywhere, matching Electron CI.

| Platform | Toolchain | WebView | Notes |
| --- | --- | --- | --- |
| Windows (x64) | MSVC build tools (Visual Studio “Desktop development with C++”) + `rustup` stable | WebView2 Runtime | GitHub `windows-2025` runners already include WebView2 and MSVC. Local machines need the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) if it is not present. |
| macOS (Apple Silicon) | Xcode 26+ (command-line tools included) + `rustup` stable | WKWebView (system) | No extra download; Xcode supplies the SDK and the linker. |
| Linux (x64) | C/C++ toolchain + `rustup` stable | WebKitGTK 4.1 | On Ubuntu 24.04: `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf`. |

Install Rust with [rustup](https://rustup.rs/) and use the stable toolchain (`rustup toolchain install stable && rustup default stable`). After cloning, run:

```sh
npm ci
npm run plugins:setup
```

> `npm ci` requires `package-lock.json` to be in sync with `package.json`. The Tauri npm packages (`@tauri-apps/cli` as a dev dependency and `@tauri-apps/api` as a runtime dependency) are pinned in `package.json`; regenerate the lockfile with `npm install` when those versions change.

### Configuration contract

The npm scripts below own starting the Next dev server and running the Next build. Keep `build.beforeDevCommand` and `build.beforeBuildCommand` **empty** in `src-tauri/tauri.conf.json`; otherwise `tauri dev` starts a second Next server and `tauri build` reruns the build. `devUrl` points at the Next dev server (`http://localhost:3000`); `frontendDist` is a URL because the window is created in Rust against the spawned loopback server, while the curated payload ships through `bundle.resources`.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run desktop:tauri:dev` | Runs `npm run dev` (plugin builds + `next dev`) and `npx tauri dev` together, stopping both on Ctrl-C (`concurrently -k`). The Tauri process gets `LH_DEV_URL=http://localhost:3000`, so the Rust shell attaches to the existing dev server instead of spawning a second one. |
| `npm run desktop:tauri:build` | `npm run build` (plugin builds + `next build`), then `node scripts/build-server.mjs` (static-copy and server curation), then `npx tauri build`. |
| `npm run desktop:tauri:check` | `cargo check` against `src-tauri/Cargo.toml`, without linking or packaging. Use this for a fast Rust-side check. |

Bundles land under `src-tauri/target/release/bundle/` (DMG/app on macOS, MSI/EXE on Windows, AppImage/deb on Linux, according to `tauri.conf.json` targets).

Before packaging, `scripts/build-server.mjs` applies the same cargo-curation guards as the Electron build: it refuses a traced `data/` directory or leaked credential files and removes only build-only payloads. Inspect a changed bundle manually; the guards are not a substitute for that.

## Signing

Tauri signs automatically when the relevant credentials are present in the environment, so the scripts stay unsigned by default and CI is unsigned unless secrets are configured.

- **macOS:** `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` (app-specific password), `APPLE_TEAM_ID`. These enable Developer ID signing and notarization.
- **Windows:** Authenticode code signing requires a certificate configured in `tauri.conf.json` (`bundle.windows`) plus its credential environment variables. None are configured for the experimental port, so Windows bundles are unsigned.
- **Updater signatures:** `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are only needed once an updater feed exists (see gaps below).

Never commit certificates, keys, or passwords. The experimental workflow passes the Apple secrets only to the macOS build step.

## CI

[`.github/workflows/tauri.yml`](../.github/workflows/tauri.yml) is a **separate** workflow for the experimental shell; it does not modify the Electron [CI](../.github/workflows/ci.yml) or [release](../.github/workflows/release.yml) workflows.

- Triggers on pushes and pull requests targeting `tauri-port`, and on manual dispatch.
- One job per OS (macOS arm64, Windows x64, Linux x64), each running `npm run desktop:tauri:check` followed by `npm run desktop:tauri:build`.
- Linux installs the WebKitGTK prerequisites first; Windows/macOS rely on the runner images' WebView2/Xcode toolchains.
- Artifacts are retained for seven days. The workflow never creates or publishes a GitHub release and never uploads installer feeds.
- Signing happens only where the secrets above are configured; otherwise bundles are unsigned.

## Known gaps

- The Electron shell is still the production download. Tauri artifacts are experimental and are not attached to releases or verified by `scripts/verify-release.ts`.
- No in-app updater is wired up: there is no Tauri updater feed, no signature artifacts, and no update settings UI for this shell. Electron's Squirrel.Mac/NSIS/AppImage update path is unchanged.
- The packaged-runtime gates used for Electron (`smoke-provider-runtime.mjs`, `smoke-server.mjs`, `smoke-demo-runtime.mjs`) are not yet part of the Tauri build or CI. Passing a Tauri build proves compilation and bundling, not provider initialization, native renderers, or the demo helper.
- macOS signing/notarization and Windows code signing are not configured for the experimental port; only the environment-hook described above exists.
- The full Electron shell/updater IPC surface and custom window-controls surface have not been ported; the experimental shell has a minimal native menu (settings, updates, reload, zoom, fullscreen, quit) instead of Electron's Edit/View/About menu. Do not assume Electron-only IPC channels or preload behaviour exist here.
- The Electron icon pipeline (`build/icon.icon` + `actool`) is not reused; Tauri uses its own icon set from `src-tauri/icons`.
- No migration tooling exists for moving a user's Electron-local data into the Tauri app.

Changes to the Rust shell, bundling, or the server payload warrant focused manual checks: install/open, window behaviour, setup/resume, PDF/SVG rendering, and the demo helper. Fixture gates do not prove account functionality or lesson quality.
