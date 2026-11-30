# Tauri shell ↔ renderer bridge contract

All commands are registered via `tauri::generate_handler!` in `src/lib.rs` and
called from JS as `window.__TAURI_INTERNALS__.invoke("<name>", args)` or
`invoke("<name>", args)` from `@tauri-apps/api/core`. Names are exactly the
snake_case `lh_*` names below.

## Commands

| Command | JS args | Returns | Electron `window.lh` equivalent |
| --- | --- | --- | --- |
| `lh_platform` | – | `"win32" \| "darwin" \| "linux"` | `platform` |
| `lh_expand_window` | – | `null` | `expandWindow()` (widens to 928 CSS px; physical size is converted with the window scale factor) |
| `lh_get_zoom` | – | `number` (0.75–2) | `getZoom()` |
| `lh_set_zoom` | `{ factor: number }` | `number` (clamped) | native zoom ladder setter |
| `lh_on_open_settings` | `{ section?: string }` | `null` | menu/deep-link navigation trigger |
| `lh_take_open_settings` | – | `string \| null` | flushes the buffered section after subscribe |
| `lh_get_path_for_file` | `{ path: string }` | `string` (canonicalized) | `getPathForFile(file)` — read `file.path` in JS first |
| `lh_choose_attachment_folder` | – | `string \| null` | `chooseAttachmentFolder()` |
| `lh_capture_screen` | – | `string` (`data:image/png;base64,…`) | `captureScreen()` |
| `lh_set_appearance` | `{ appearance: { mode: "dark"\|"light", background: string } }` | `null` | `setAppearance(a)` |
| `lh_check_for_updates` | – | `UpdateState` | `checkForUpdates()` |
| `lh_get_update_state` | – | `UpdateState` | `getUpdateState()` |
| `lh_install_update` | – | `UpdateState` | `installUpdate()` (no updater backend; see below) |
| `lh_power_state` | – | `"power" \| "battery"` | `getPowerState()` |
| `lh_desktop_api_headers` | `{ url: string }` | `{ "x-learnharness-desktop"?: string }` | `electron/desktop-api.cjs` header injection |
| `lh_chatgpt_control` | `{ op: string, … }` | `ChatGPTStatus`-shaped object with `available:false`, `error`, `webMode:true` | `lh.chatgpt.*` (web fallback) |
| `lh_subscriptions_control` | `{ op: string, … }` | `[]` for `op:"status"`, otherwise `{ error, webMode:true }` | `lh.subscriptions.*` (web fallback) |
| `lh_open_subscription_browser` | `{ action: string }` | `null` | `openSubscriptionBrowser(action)` |
| `lh_get_open_at_login` | – | `false` | `getOpenAtLogin()` (stub) |
| `lh_set_open_at_login` | `{ enabled: boolean }` | `false` | `setOpenAtLogin(on)` (stub) |

`UpdateState` = `{ status: string, version: string \| null, revision: number }`.
`status` is always `"disabled"` in this shell (no signed update feed/configured
`tauri-plugin-updater`), and `lh_install_update` does **not** restart or kill
the server. Do not wire the Restart button to it expecting an install.

## Events (subscribe with `@tauri-apps/api/event` `listen`)

| Event | Payload | Maps to |
| --- | --- | --- |
| `lh:zoom` | `number` | `onZoom(cb)` |
| `lh:power-state` | `"power" \| "battery"` | `onPowerState(cb)` |
| `lh:update-status` | `UpdateState` | `onUpdateStatus(cb)` |
| `lh:open-settings` | `string` (section, e.g. `"general"`) | `onOpenSettings(cb)` |

The renderer bridge listens to both the canonical colon names and the legacy
hyphen spelling, so either emit convention reaches the same callback. The
bridge calls `lh_take_open_settings()` when it installs to flush a
menu/deep-link request that arrived before the webview had any listeners.

## Required bridge behavior

1. `subscriptionTransport: "web"` — the Tauri-spawned Node child has no
   inherited IPC channel, so native ChatGPT/subscription transports are not
   available. The renderer must use `/api/subscriptions` (its existing web
   bridge). The `lh_chatgpt_control` / `lh_subscriptions_control` commands exist
   but only report the fallback; do not expose them as working transports.
2. **Desktop API header injection**: wrap `window.fetch`, `XMLHttpRequest`
   and `EventSource` (which cannot set headers itself) so that before every
   request it calls `lh_desktop_api_headers({ url })` and merges the returned
   headers. The SSE client runs over the wrapped `fetch`. The server runs with
   `LH_DESKTOP_SERVER=1` and a random 64-hex `LH_DESKTOP_API_SECRET`; without
   `x-learnharness-desktop` on same-origin `/api` requests every API call is
   refused, including `/api/events`. The command fails closed on
   redirect/foreign origin (empty object).
3. `getPathForFile`: Tauri webviews generally do **not** expose an OS path. The
   renderer bridge returns a supplied `file.path` only when the platform
   actually provides one and throws otherwise, so path attachments are skipped.
   `lh_get_path_for_file` remains available for a future native drop path.
4. Native chrome: the shell keeps normal OS window decorations. The renderer's
   `IS_ELECTRON` check (userAgent includes `Electron`) is therefore false and
   `.lh-electron` CSS is not applied; that is expected for this milestone.

## Environment seams

- `LH_DEV_URL` — skip server spawn and point the window at a running dev server
  (desktop API secret is not set, so the server stays in browser-only mode).
- `LH_SERVER_DIR` — explicit curated `.next/standalone` location.
- `LH_NODE_BIN` — explicit Node.js executable (PATH is searched otherwise).
- `LH_DATA_DIR` / `LH_AUTH_FILE` — data and BYOK key-store seams passed to the
  child exactly as Electron does. Secrets are never compiled into the binary.

## Build hooks

`tauri.conf.json` intentionally has **empty** `build.beforeDevCommand` and
`build.beforeBuildCommand`. The npm scripts own those steps:
`desktop:tauri:dev` starts Next + `tauri dev`; `desktop:tauri:build` runs
`next build` + `scripts/build-server.mjs` + `tauri build`. Tauri must not start
a second server.
