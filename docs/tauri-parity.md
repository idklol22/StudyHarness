# Tauri port — desktop parity matrix (T4 audit)

Audit date: 2026-11-30. Branch: `tauri-port` (baseline `ae5b4b97`).
Sources of truth: `AGENTS.md`, `electron/main.cjs`, `electron/preload.cjs`,
the other `electron/*.cjs` helpers, and **every** `window.lh` call site in
`components/`, `scripts/`, and `tests/`.

## Status legend

| Status | Meaning |
| --- | --- |
| **GAP** | Required behaviour exists in Electron; no Tauri implementation was present in this worktree at audit time. |
| **GAP (fallback)** | A web fallback exists in the renderer, but the native capability (and its bridge) is still missing. |
| **IMPL (T2)** | Tauri renderer source landed and satisfies the Electron `window.lh` shape. |
| **IMPL (T1)** | Tauri native/Rust source landed and implements the capability. |

The worktree changed during this audit. Final observed state:

- **T2 renderer bridge landed** — `lib/tauri-bridge.ts` (pure factory/installer),
  `components/tauri-bridge.ts` (module-load bootstrap), `app/layout.tsx`
  mounts `<TauriBridgeBootstrap />`, and `tests/tauri-bridge.test.ts` pins its
  command/event tables. It exposes all 21 `window.lh` members, maps 12
  commands (`lh_*`) plus 6 events (`lh:*`), and guards injection on
  `__TAURI_INTERNALS__.invoke`. Rows below marked **IMPL (T2)** are verified by
  `tests/tauri-bridge-contract.test.ts`.
- **T1 native shell is still a stub** — `src-tauri/src/lib.rs` contains only
  `// LearnHarness Tauri shell — modules are added in the implementation step.`
  and `src-tauri/src/main.rs` is `fn main() {}`. `Cargo.toml` declares the
  intended plugins (`dialog`, `shell`, `deep-link`) and crates (`screenshots`,
  `image`), but **no command or event is registered yet**. All native rows
  remain **GAP**; the two Rust-side tests are skipped with that explicit reason.
- T2 delegates `chatgpt` / `subscriptions` to the existing **web** transports
  (`subscriptionTransport: "web"`), so no duplicate native OAuth/SDK was added.
  That preserves the bridge shape but is a functional deviation from Electron's
  main-process credential stores — called out as **GAP (web-only)** below.

No source owned by T1/T2/T3 was edited by this audit. `tests/tauri-bridge-contract.test.ts`
and `tests/tauri-browser-mode.test.tsx` re-check both halves automatically:
Electron-side assertions always run; Tauri-side assertions are skipped only if
source is absent, and the Rust assertions currently skip on the stub.

## 1. The `window.lh` bridge contract (21 members)

`electron/preload.cjs` is the renderer's only access to Electron
(`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`). The exact
top-level key set is also declared as the global `Window["lh"]` type in
`components/sidebar.tsx` (lines 77–117). A Tauri port must expose **the same
shape** for the existing renderer to work unchanged; browser mode must expose
**nothing**.

| Member | Electron implementation | Renderer call sites | Tauri status |
| --- | --- | --- | --- |
| `platform` | `process.platform` | `components/sidebar.tsx:150` (native gutter), `components/settings/login-item-settings.tsx:22,37` (Linux hides login row) | **IMPL (T2)** navigator-derived + `lh_platform` refine; **GAP (T1)** Rust command |
| `getPathForFile(file)` | `webUtils.getPathForFile` — path only, no copy/upload | `components/attach-files-button.tsx:50,132,155`; `components/file-path-drop-zone.tsx:71,124`; `scripts/smoke-file-paths.mjs:153,386,392` | **IMPL (T2)** only forwards `file.path` when present (throws otherwise); **GAP** — Tauri webviews generally do not supply an OS path |
| `chooseAttachmentFolder()` | invoke `lh:attachment:pick` `"folder"` | `components/attach-files-button.tsx:132` | **IMPL (T2)** → `lh_choose_attachment_folder`; **GAP (T1)** native dialog |
| `captureScreen()` | invoke `lh:capture-screen` → PNG data URL | `components/screen-capture.ts:5,10,11` | **IMPL (T2)** → `lh_capture_screen`; **GAP (T1)** native capture |
| `subscriptionTransport` (`"web"` dev-only) | `process.argv` flag `--lh-web-subscriptions` | `components/settings/subscription-client.ts:31,72,76` | **IMPL (T2)** always `"web"` (deviates from Electron's desktop default) |
| `openSubscriptionBrowser(action)` | invoke `lh:subscriptions:web-browser` | `components/settings/subscription-client.ts:31,39` | **IMPL (T2)** same-origin action validation + shell plugin/`window.open`; **GAP** — no trusted-main-frame check in the webview path |
| `chatgpt.status/login/cancel/select/disconnect/logout/consent/onChange` | invoke `lh:chatgpt:control` `{op,…}`; listen `lh:chatgpt:changed` | `components/sidebar.tsx:130`; `components/settings/chatgpt-connection.tsx:48`; ChatGPT connection UI | **IMPL (T2, shape)** web transports + native change event; **GAP (web-only)** — no main-process OAuth/credential store |
| `subscriptions.status/login/cancel/respond/open/retry/disconnect/consent/onChange` | invoke `lh:subscriptions:control` `{op,…}`; listen `lh:subscriptions:changed` | `components/settings/subscription-client.ts:76`; `components/settings/subscription-connections.tsx:22` | **IMPL (T2, shape)** web transports + native change event; **GAP (web-only)** — no native provider SDK/store |
| `expandWindow()` | send `lh:expand-window` (main clamps to 928px) | `components/sidebar.tsx:193` | **IMPL (T2)** → `lh_expand_window`; **GAP (T1)** native resize + 928 clamp |
| `setAppearance({mode,background})` | send `lh:appearance` → native theme + chrome repaint | `components/settings/appearance.tsx:232` | **IMPL (T2)** → `lh_set_appearance`; **GAP (T1)** native theme/chrome |
| `onZoom(cb)` / `getZoom()` | `lh:zoom` push / `lh:zoom:get` snapshot | `components/sidebar.tsx:160,161`; `components/top-bar.tsx:74` | **IMPL (T2)** event + command mapping; **GAP (T1)** zoom ladder/native emission |
| `onPowerState(cb)` / `getPowerState()` | `lh:power-state` push / `lh:power:get` snapshot | `components/power-mode.ts:23–35` | **IMPL (T2)** event + command mapping; **GAP (T1)** native monitor, throttling, `power-state.json` |
| `onUpdateStatus(cb)` / `getUpdateState()` / `checkForUpdates()` / `installUpdate()` | `lh:update-status` push, `lh:update:get`, `lh:update:check`, `lh:update-install` | `components/update-banner.tsx:33`; `components/settings/update-settings.tsx:28,38,39,81,98` | **IMPL (T2)** event + command mapping; **GAP (T1)** updater feed/install |
| `getOpenAtLogin()` / `setOpenAtLogin(on)` | `lh:login-item:get` / `lh:login-item:set` | `components/settings/login-item-settings.tsx:21,24,35,36,42` | **IMPL (T2)** → `lh_get/set_open_at_login`; **GAP (T1)** OS login item |
| `onOpenSettings(cb)` | buffered `lh:open-settings` push | `components/settings/settings-dialog.tsx:174` | **IMPL (T2)** buffered listener; **GAP (T1)** native menu emission |

Nested shapes (also pinned by `tests/tauri-bridge-contract.test.ts`):

- `lh.chatgpt`: `status`, `login`, `cancel`, `select`, `disconnect`, `logout`, `consent`, `onChange`.
- `lh.subscriptions`: `status`, `login`, `cancel`, `respond`, `open`, `retry`, `disconnect`, `consent`, `onChange`.

### IPC channel set (20 channels)

`lh:attachment:pick`, `lh:capture-screen`, `lh:subscriptions:web-browser`,
`lh:chatgpt:control`, `lh:chatgpt:changed`, `lh:subscriptions:control`,
`lh:subscriptions:changed`, `lh:expand-window`, `lh:appearance`, `lh:zoom`,
`lh:zoom:get`, `lh:power-state`, `lh:power:get`, `lh:update-status`,
`lh:update-install`, `lh:update:get`, `lh:update:check`, `lh:login-item:get`,
`lh:login-item:set`, `lh:open-settings`.

Internal child-process channels (`lh:chatgpt`, `lh:subscriptions` in
`electron/chatgpt-ipc.cjs` / `electron/subscription-ipc.cjs`) are **not** bridge
channels — they carry leases from the server child and must stay out of the
renderer.

T2 maps this contract to 12 Rust commands (`lh_platform`, `lh_expand_window`,
`lh_get_zoom`, `lh_choose_attachment_folder`, `lh_capture_screen`,
`lh_set_appearance`, `lh_get_power_state`, `lh_get_update_state`,
`lh_check_for_updates`, `lh_install_update`, `lh_get_open_at_login`,
`lh_set_open_at_login`) and 6 events (`lh:zoom`, `lh:power-state`,
`lh:update-status`, `lh:open-settings`, `lh:chatgpt:changed`,
`lh:subscriptions:changed`). The remaining Electron channels are server-side
controls that stay behind the web transports in the Tauri port.

## 2. Shell capabilities behind the bridge

T2 supplies the renderer-side command/event mapping for every row; T1's native
side has not landed, so the shell behaviour itself is still missing. Statuses
below describe the **native** capability.

| Capability | Electron behaviour | Tauri requirement | Tauri status |
| --- | --- | --- | --- |
| Server launch | Spawns `server/standalone/server.js` via `process.execPath` + `ELECTRON_RUN_AS_NODE=1`; unpacked `extraResources`; loopback port; env `LH_DATA_DIR`, `LH_AUTH_FILE`, `LH_DESKTOP_SERVER`, `LH_DESKTOP_API_SECRET`; 150×200ms readiness poll with abort; stdout/stderr → `userData/logs/main.log`; SIGTERM→SIGKILL; cleanup on `before-quit`/`exit`/`SIGHUP` | Sidecar or equivalent child; same env contract; readiness, log and teardown guarantees | **GAP** |
| Desktop API capability | `session.webRequest.onBeforeSendHeaders` injects `x-learnharness-desktop` only for owned main-frame `/api` requests at the exact app origin; strips it on every redirect/other origin | Intercept webview requests or proxy locally with the same fail-closed rule | **GAP** |
| Data/state dirs | `userData/LearnHarness` (`-dev` suffix for `LH_DEV_URL`), `auth.json` (0600, server-managed), `data/`, `logs/`, `chatgpt-credentials.json` | App data dir + per-mode separation; credentials never in renderer | **GAP** |
| Single instance | `requestSingleInstanceLock` + `second-instance` → `focusOrReopenWindow` | Single-instance plugin and focus/reopen on second launch | **GAP** |
| Window chrome | 1440×900, min 640×600, hidden title bar, macOS traffic lights `{x:16,y:22.5}`, Win/Linux title-bar overlay, background colour before first paint, `ready-to-show`, appearance repaint, platform gutter | Equivalent window options/appearance API; preserve 640/928 layout contract | **GAP** |
| Security guards | `contextIsolation`/`sandbox` on, `nodeIntegration` off; permission handler allows only `media`, `clipboard-sanitized-write`, `local-fonts` from own origin; `will-navigate` pinned; `window.open` denied; `shell.openExternal` restricted to `http:`/`https:`/`mailto:` | Tauri capability ACLs, navigation guard, external-link allow-list (no `file:`/`smb:`/custom schemes) | **GAP** |
| Trusted sender | Every mutating IPC requires owned `BrowserWindow` + main-frame URL exactly at the app origin (preload also runs in iframes) | Validate invoking webview/window and origin on the Rust side for every command | **GAP** |
| Native menu | macOS Edit roles (undo/copy/paste), View (reload/devtools/zoom/fullscreen), About, Check for Updates, Quit | Native menu or accelerator equivalents; Cmd+C/V/A must work | **GAP** |
| Zoom ladder | `ZOOM_LADDER = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]`; menu and ⌘±/⌘0 push `lh:zoom`; `getZoom` covers first paint; `--lh-zoom` keeps native lights physical-fixed | Same ladder and push/snapshot contract; renderer CSS depends on it | **GAP** |
| Appearance | `readAppearance` before window creation; `nativeTheme.themeSource`; `setBackgroundColor` + Windows overlay on live `lh:appearance` | Native theme/background sync on boot and on live settings write | **GAP** |
| Power | `powerMonitor` seed → `data/power-state.json` for the server scheduler; `on-battery`/`on-ac` push; background throttling off on AC so animations run unfocused | Native power monitor + file + push/snapshot; preserve battery throttling | **GAP (fallback)** |
| Updates | `electron-updater`: signed GitHub feed (`LH_UPDATE_FEED` override), startup + 24h checks, Settings toggle, revision-tagged status, kill server before `quitAndInstall` | Tauri updater plugin or equivalent; same status shape/revision semantics | **GAP** |
| Login item | `getLoginItemSettings().openAtLogin` / `setLoginItemSettings`; `false` on Linux | OS autostart plugin; Linux reported as false | **GAP** |
| Attachment picker | `dialog.showOpenDialog({properties:["openDirectory"]})`, one original path, cancelled/empty → `null`, trust checks first | Native directory dialog; no enumeration or file contents | **GAP** |
| Screen capture | `desktopCapturer.getSources({types:["screen"]})` at native pixel size → PNG data URL; renderer crops | Native screenshot command returning PNG data URL | **GAP** |
| ChatGPT connection | Main-only public-client OAuth, `chatgpt-credentials.json`, child IPC leases; renderer gets status/control only, never tokens | Native OAuth + secure credential store + child/server IPC | **GAP** |
| Subscriptions | Main-only Copilot/xai SDK loaded from server bundle, credential validation, child IPC leases; web sign-in action opens externally | Native provider support; preserve opaque one-use action URLs | **GAP** |
| Browser-service helper | Second binary instance with `--browser-service`, CDP port handshake, parent-IPC lifetime; used by Next server to execute DEMOS (system Chrome fallback) | Equivalent helper process (or documented fallback) for the server's browser jobs | **GAP** |
| Dev shell | `LH_DEV_URL` short-circuits spawn, separate userData, dev-server readiness, `--lh-web-subscriptions` transport, one-use browser action opener | Equivalent dev launch path with web subscription transport | **GAP** |
| Open-settings navigation | Menu "Check for Updates…" opens Settings → General, buffered in preload until React subscribes | Native menu action → buffered bridge push | **GAP** |
| Crash policy | `uncaughtException` logs and continues; updater/permission failures are log lines, never boot-breaking | Match log-and-continue posture | **GAP** |

## 3. Browser mode is bridge-free

Every renderer call site is optional-chained or guarded, so a plain browser
build must have **no** `window.lh` at all:

- `useSyncExternalStore(..., () => Boolean(window.lh?.getPathForFile), () => false)`
  — SSR snapshot is `false` (`components/attach-files-button.tsx:50`).
- `subscribePowerState` falls back to `navigator.getBattery`, then to a no-op
  (`components/power-mode.ts:22–63`).
- `canCaptureScreen` falls back to `getDisplayMedia`
  (`components/screen-capture.ts:4–7`).
- `useChatGPTBridge` / `useNativeSubscriptionBridge` fall back to HTTP/web bridges
  when `subscriptionTransport !== "web"` has no native bridge
  (`components/settings/subscription-client.ts:70–77`).
- Update banner and login-item row render nothing without the bridge
  (`components/update-banner.tsx`, `components/settings/login-item-settings.tsx:37`).

A Tauri web build must not inject `window.lh` in browser mode. T2 implements
this by gating `installTauriBridge` on `__TAURI_INTERNALS__.invoke` and by
mounting `<TauriBridgeBootstrap />` in `app/layout.tsx`; the guard test now runs
and passes. `tests/tauri-browser-mode.test.tsx` covers the clean-window and
fallback paths as well as the desktop bridge path (push + snapshot +
unsubscribe).

## 4. Test coverage added by T4

- `tests/tauri-bridge-contract.test.ts` — derives the top-level `window.lh`
  key set (including the two dev-only keys inside a conditional spread), the
  nested `chatgpt`/`subscriptions` shapes from the core contracts, and the 20
  IPC channel names from the Electron sources and the `Window` type
  declaration; asserts the Tauri bridge exposes the same keys and is gated on
  a Tauri runtime. Two Rust tests skip on the current `lib.rs` stub and will
  enforce command/event registration when T1 lands it.
- `tests/tauri-browser-mode.test.tsx` — asserts a clean browser window has no
  bridge, that screen capture/power fallbacks work without one, and that the
  bridge path (push + snapshot + unsubscribe) still wins when present.

Result at audit time: **15 passed, 2 skipped, 0 failed**.

## 5. Gaps handed to the parent

1. **T1 native shell is a stub.** `src-tauri/src/lib.rs` has no commands/events;
   `src-tauri/src/main.rs` is empty. All rows in section 2 remain GAP: server
   launch/sidecar, desktop-API secret injection, data dirs, single instance,
   window chrome, security guards/trusted sender, native menu, zoom ladder,
   appearance sync, power monitor, updater, login item, attachment picker,
   screenshot, native ChatGPT/subscription credentials, browser-service helper,
   dev shell, menu→settings navigation, crash policy. The two Rust tests in
   `tests/tauri-bridge-contract.test.ts` are the acceptance gate.
2. **T2 web-only deviation.** `subscriptionTransport` is always `"web"` and
   `chatgpt`/`subscriptions` delegate to HTTP transports, unlike Electron's
   main-process OAuth/SDK and credential stores. The bridge *shape* matches,
   but native account features are not at parity.
3. **`getPathForFile` is not equivalent.** T2 forwards `file.path` only when a
   webview supplies it; Tauri webviews generally do not, so path attachments
   will be skipped. Needs a native file/drop path solution.
4. The repo has **no vitest dependency or config** (`package.json` uses
   `tsx --test tests/*.test.ts*`). T4 tests use `node:test`, which is the
   harness that actually runs here; they are structured as pure contract
   checks so they can also be ported if T1/T2 add vitest.
5. `npm run typecheck` already fails on this baseline with pre-existing
   `plugins/*` errors (`learnharness-plugin-api` and `@codemirror/*` modules
   are generated by `npm run plugins:build-core`/`plugins:setup`). None of the
   reported errors come from the new T4 files.
