# Tauri port — desktop parity matrix (T4 audit)

Audit date: 2026-11-30. Integration follow-up: 2026-11-30.
Branch: `tauri-port` (baseline `ae5b4b97`).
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
  command/event tables. It exposes all 21 `window.lh` members, maps 14
  commands (`lh_*`) plus 6 events (`lh:*`), and guards injection on
  `__TAURI_INTERNALS__.invoke`. Rows below marked **IMPL (T2)** are verified by
  `tests/tauri-bridge-contract.test.ts`.
- **T1 native shell has landed** — `src-tauri/src/lib.rs` registers the `lh_*`
  command set, spawns the bundled Next server on a free loopback port, installs
  the menu/deep-link/power handlers and emits desktop events; `commands.rs`,
  `server.rs`, `appearance.rs`, `power.rs`, `screen.rs`, `state.rs` and
  `menu.rs` hold the implementations. The command/event contract tests
  (`tests/tauri-bridge-contract.test.ts`) now run instead of skipping. Native
  capabilities that are stubbed or web-only (updates, login item, OAuth stores)
  are still marked **GAP** in the rows below.
- T2 delegates `chatgpt` / `subscriptions` to the existing **web** transports
  (`subscriptionTransport: "web"`), so no duplicate native OAuth/SDK was added.
  That preserves the bridge shape but is a functional deviation from Electron's
  main-process credential stores — called out as **GAP (web-only)** below.

The integration follow-up reconciled bridge/Rust event names, added the
desktop API header wrapper, synced `package-lock.json` with `package.json`,
and tightened the contract tests. `tests/tauri-bridge-contract.test.ts` and
`tests/tauri-browser-mode.test.tsx` re-check both halves automatically:
Electron-side assertions always run; Tauri-side assertions are skipped only if
source is absent, and the Rust assertions now enforce the registered commands
and canonical `lh:*` emit names.

A second follow-up fixed two activation defects: `lh_expand_window` now
compares logical (CSS) pixels using the window scale factor before widening to
928, and deep-link activation unminimizes/shows the main window before focusing
it (Electron's `focusOrReopenWindow()` posture). The single-instance plugin
itself is still a gap (§2).

## 1. The `window.lh` bridge contract (21 members)

`electron/preload.cjs` is the renderer's only access to Electron
(`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`). The exact
top-level key set is also declared as the global `Window["lh"]` type in
`components/sidebar.tsx` (lines 77–117). A Tauri port must expose **the same
shape** for the existing renderer to work unchanged; browser mode must expose
**nothing**.

| Member | Electron implementation | Renderer call sites | Tauri status |
| --- | --- | --- | --- |
| `platform` | `process.platform` | `components/sidebar.tsx:150` (native gutter), `components/settings/login-item-settings.tsx:22,37` (Linux hides login row) | **IMPL (T2)** navigator-derived + `lh_platform` refine; **IMPL (T1)** Rust command |
| `getPathForFile(file)` | `webUtils.getPathForFile` — path only, no copy/upload | `components/attach-files-button.tsx:50,132,155`; `components/file-path-drop-zone.tsx:71,124`; `scripts/smoke-file-paths.mjs:153,386,392` | **IMPL (T2)** only forwards `file.path` when present (throws otherwise); **GAP** — Tauri webviews generally do not supply an OS path |
| `chooseAttachmentFolder()` | invoke `lh:attachment:pick` `"folder"` | `components/attach-files-button.tsx:132` | **IMPL (T2)** → `lh_choose_attachment_folder`; **IMPL (T1)** directory-only dialog |
| `captureScreen()` | invoke `lh:capture-screen` → PNG data URL | `components/screen-capture.ts:5,10,11` | **IMPL (T2)** → `lh_capture_screen`; **IMPL (T1)** primary-display PNG data URL |
| `subscriptionTransport` (`"web"` dev-only) | `process.argv` flag `--lh-web-subscriptions` | `components/settings/subscription-client.ts:31,72,76` | **IMPL (T2)** always `"web"` (deviates from Electron's desktop default) |
| `openSubscriptionBrowser(action)` | invoke `lh:subscriptions:web-browser` | `components/settings/subscription-client.ts:31,39` | **IMPL (T2)** same-origin action validation + native `lh_open_subscription_browser` with shell-plugin/`window.open` fallback; **GAP** — no trusted-main-frame check in the fallback path |
| `chatgpt.status/login/cancel/select/disconnect/logout/consent/onChange` | invoke `lh:chatgpt:control` `{op,…}`; listen `lh:chatgpt:changed` | `components/sidebar.tsx:130`; `components/settings/chatgpt-connection.tsx:48`; ChatGPT connection UI | **IMPL (T2, shape)** web transports + native change event; **GAP (web-only)** — no main-process OAuth/credential store |
| `subscriptions.status/login/cancel/respond/open/retry/disconnect/consent/onChange` | invoke `lh:subscriptions:control` `{op,…}`; listen `lh:subscriptions:changed` | `components/settings/subscription-client.ts:76`; `components/settings/subscription-connections.tsx:22` | **IMPL (T2, shape)** web transports + native change event; **GAP (web-only)** — no native provider SDK/store |
| `expandWindow()` | send `lh:expand-window` (main clamps to 928px) | `components/sidebar.tsx:193` | **IMPL (T1)** → `lh_expand_window` widens to 928 CSS px after converting the physical size with the window scale factor |
| `setAppearance({mode,background})` | send `lh:appearance` → native theme + chrome repaint | `components/settings/appearance.tsx:232` | **IMPL (T2)** → `lh_set_appearance`; **IMPL (T1)** boot background + live repaint; no OS theme-source sync |
| `onZoom(cb)` / `getZoom()` | `lh:zoom` push / `lh:zoom:get` snapshot | `components/sidebar.tsx:160,161`; `components/top-bar.tsx:74` | **IMPL (T2)** event + command mapping; **IMPL (T1)** owned ladder, menu accelerators and push/snapshot |
| `onPowerState(cb)` / `getPowerState()` | `lh:power-state` push / `lh:power:get` snapshot | `components/power-mode.ts:23–35` | **IMPL (T2)** event + command mapping; **IMPL (T1)** 30s poll + `power-state.json`; no throttling integration |
| `onUpdateStatus(cb)` / `getUpdateState()` / `checkForUpdates()` / `installUpdate()` | `lh:update-status` push, `lh:update:get`, `lh:update:check`, `lh:update-install` | `components/update-banner.tsx:33`; `components/settings/update-settings.tsx:28,38,39,81,98` | **IMPL (T2)** event + command mapping; **GAP (T1)** updater feed/install |
| `getOpenAtLogin()` / `setOpenAtLogin(on)` | `lh:login-item:get` / `lh:login-item:set` | `components/settings/login-item-settings.tsx:21,24,35,36,42` | **IMPL (T2)** → `lh_get/set_open_at_login`; **GAP (T1)** OS login item |
| `onOpenSettings(cb)` | buffered `lh:open-settings` push | `components/settings/settings-dialog.tsx:174` | **IMPL (T2)** buffered listener; **IMPL (T1)** native menu emission |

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

T2 maps this contract to 14 Rust commands (`lh_platform`, `lh_expand_window`,
`lh_get_zoom`, `lh_choose_attachment_folder`, `lh_capture_screen`,
`lh_set_appearance`, `lh_power_state`, `lh_get_update_state`,
`lh_check_for_updates`, `lh_install_update`, `lh_get_open_at_login`,
`lh_set_open_at_login`, `lh_take_open_settings`,
`lh_open_subscription_browser`) and listens to 6 events
(`lh:zoom`, `lh:power-state`, `lh:update-status`, `lh:open-settings`,
`lh:chatgpt:changed`, `lh:subscriptions:changed`). T1 additionally registers
native-only commands (`lh_set_zoom`, `lh_on_open_settings`,
`lh_get_path_for_file`, `lh_desktop_api_headers`, `lh_chatgpt_control`,
`lh_subscriptions_control`). Rust emits the four desktop events in canonical
colon form; the bridge still accepts the old hyphen spelling as an alias.
`lh:chatgpt:changed` / `lh:subscriptions:changed` are Electron main-process
pushes; Rust still does not emit them, but the bridge listens for either
spelling and feeds a module-level change hub (see §2b). The remaining Electron
channels are server-side controls that stay behind the web transports.

## 2. Shell capabilities behind the bridge

T2 supplies the renderer-side command/event mapping for every row; T1 supplies
the native command implementations and event emitters. Some native behaviours
are still stubbed or web-only. Statuses below describe the **native**
capability.

| Capability | Electron behaviour | Tauri requirement | Tauri status |
| --- | --- | --- | --- |
| Server launch | Spawns `server/standalone/server.js` via `process.execPath` + `ELECTRON_RUN_AS_NODE=1`; unpacked `extraResources`; loopback port; env `LH_DATA_DIR`, `LH_AUTH_FILE`, `LH_DESKTOP_SERVER`, `LH_DESKTOP_API_SECRET`; 150×200ms readiness poll with abort; stdout/stderr → `userData/logs/main.log`; SIGTERM→SIGKILL; cleanup on `before-quit`/`exit`/`SIGHUP` | Sidecar or equivalent child; same env contract; readiness, log and teardown guarantees | **GAP** |
| Desktop API capability | `session.webRequest.onBeforeSendHeaders` injects `x-learnharness-desktop` only for owned main-frame `/api` requests at the exact app origin; strips it on every redirect/other origin | `lh_desktop_api_headers` command + Tauri-only `fetch`/`XHR` wrapper (see §2a) | **IMPL (T1 + T2)** for initial requests; **GAP** for post-redirect revalidation |
| Data/state dirs | `userData/LearnHarness` (`-dev` suffix for `LH_DEV_URL`), `auth.json` (0600, server-managed), `data/`, `logs/`, `chatgpt-credentials.json` | App data dir + per-mode separation; credentials never in renderer | **GAP** |
| Single instance | `requestSingleInstanceLock` + `second-instance` → `focusOrReopenWindow` | Single-instance plugin and focus/reopen on second launch | **GAP** |
| Window chrome | 1440×900, min 640×600, hidden title bar, macOS traffic lights `{x:16,y:22.5}`, Win/Linux title-bar overlay, background colour before first paint, `ready-to-show`, appearance repaint, platform gutter | Equivalent window options/appearance API; preserve 640/928 layout contract | **GAP** |
| Security guards | `contextIsolation`/`sandbox` on, `nodeIntegration` off; permission handler allows only `media`, `clipboard-sanitized-write`, `local-fonts` from own origin; `will-navigate` pinned; `window.open` denied; `shell.openExternal` restricted to `http:`/`https:`/`mailto:` | Tauri capability ACLs, navigation guard, external-link allow-list (no `file:`/`smb:`/custom schemes) | **GAP** |
| Trusted sender | Every mutating IPC requires owned `BrowserWindow` + main-frame URL exactly at the app origin (preload also runs in iframes) | Validate invoking webview/window and origin on the Rust side for every command | **GAP** |
| Native menu | macOS Edit roles (undo/copy/paste), View (reload/devtools/zoom/fullscreen), About, Check for Updates, Quit | Native menu or accelerator equivalents; Cmd+C/V/A must work | **IMPL (T1, partial)** settings/updates/reload/zoom/fullscreen/quit; no Edit roles, devtools or About |
| Zoom ladder | `ZOOM_LADDER = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]`; menu and ⌘±/⌘0 push `lh:zoom`; `getZoom` covers first paint; `--lh-zoom` keeps native lights physical-fixed | Same ladder and push/snapshot contract; renderer CSS depends on it | **IMPL (T1, partial)** owned ladder + accelerators + push/snapshot; no `--lh-zoom` light pin |
| Appearance | `readAppearance` before window creation; `nativeTheme.themeSource`; `setBackgroundColor` + Windows overlay on live `lh:appearance` | Native theme/background sync on boot and on live settings write | **IMPL (T1, partial)** boot read + live background repaint; no OS theme-source sync or overlay |
| Power | `powerMonitor` seed → `data/power-state.json` for the server scheduler; `on-battery`/`on-ac` push; background throttling off on AC so animations run unfocused | Native power monitor + file + push/snapshot; preserve battery throttling | **IMPL (T1, partial)** best-effort 30s poll + file + push/snapshot; no on-battery/on-ac events or throttling |
| Updates | `electron-updater`: signed GitHub feed (`LH_UPDATE_FEED` override), startup + 24h checks, Settings toggle, revision-tagged status, kill server before `quitAndInstall` | Tauri updater plugin or equivalent; same status shape/revision semantics | **GAP** |
| Login item | `getLoginItemSettings().openAtLogin` / `setLoginItemSettings`; `false` on Linux | OS autostart plugin; Linux reported as false | **GAP** |
| Attachment picker | `dialog.showOpenDialog({properties:["openDirectory"]})`, one original path, cancelled/empty → `null`, trust checks first | Native directory dialog; no enumeration or file contents | **IMPL (T1)** directory-only dialog (no renderer trust check yet) |
| Screen capture | `desktopCapturer.getSources({types:["screen"]})` at native pixel size → PNG data URL; renderer crops | Native screenshot command returning PNG data URL | **IMPL (T1)** primary-display PNG data URL |
| ChatGPT connection | Main-only public-client OAuth, `chatgpt-credentials.json`, child IPC leases; renderer gets status/control only, never tokens | Native OAuth + secure credential store + child/server IPC | **GAP** |
| Subscriptions | Main-only Copilot/xai SDK loaded from server bundle, credential validation, child IPC leases; web sign-in action opens externally | Native provider support; preserve opaque one-use action URLs | **GAP** |
| Browser-service helper | Second binary instance with `--browser-service`, CDP port handshake, parent-IPC lifetime; used by Next server to execute DEMOS (system Chrome fallback) | Equivalent helper process (or documented fallback) for the server's browser jobs | **GAP** |
| Dev shell | `LH_DEV_URL` short-circuits spawn, separate userData, dev-server readiness, `--lh-web-subscriptions` transport, one-use browser action opener | Equivalent dev launch path with web subscription transport | **GAP** |
| Open-settings navigation | Menu "Check for Updates…" opens Settings → General, buffered in preload until React subscribes | Native menu action → buffered bridge push | **IMPL (T1 + T2)** menu emit → buffered bridge push |
| Crash policy | `uncaughtException` logs and continues; updater/permission failures are log lines, never boot-breaking | Match log-and-continue posture | **GAP** |

### 2a. Desktop API header injection — IMPLEMENTED

The Rust shell starts the Next server with a random `LH_DESKTOP_API_SECRET`
and rejects same-origin `/api` requests that lack `x-learnharness-desktop`.
The Tauri port reproduces Electron's injection in two parts:

- **Rust** (`commands.rs::lh_desktop_api_headers`): takes the absolute request
  URL and returns a header map only when the URL parses, has no embedded
  credentials, is at the exact app origin and has path `/api` or `/api/*`.
  Anything else returns `{}`, so the renderer never learns the secret for an
  off-origin URL. The command is registered in `lib.rs`'s `generate_handler!`.
- **Renderer** (`lib/tauri-bridge.ts::installDesktopApiFetch`): called only
  from `installTauriBridge`, which itself is gated on
  `__TAURI_INTERNALS__.invoke`. It captures the original `fetch` once, resolves
  each request URL against `window.location.origin` (renderer call sites use
  relative `/api/...` paths), calls `invoke("lh_desktop_api_headers", { url })`
  once per request, merges the returned headers into a `Headers` object while
  preserving both `Request` and `init` headers (the Rust-supplied value wins),
  then calls the captured original directly — never `window.fetch` — so there
  is no recursion. Installation is idempotent per window; an IPC failure
  simply sends the request without the header. Browser builds keep their
  original `fetch`. The same bootstrap installs `installDesktopApiEventSource`,
  a minimal SSE client over the wrapped `fetch`: Electron's
  `onBeforeSendHeaders` covers every request, but `EventSource` cannot set
  headers, so `/api/events` would otherwise be refused by the desktop gate.

**XMLHttpRequest status — IMPLEMENTED with a timing caveat.** The same
installer wraps `XMLHttpRequest.prototype.open`/`setRequestHeader`/`send`:
`open` records the absolute URL, `setRequestHeader` remembers caller-set names,
and `send` is deferred until the IPC result arrives so the capability header
can be committed through the original `setRequestHeader` before the headers
are frozen. A caller-supplied copy of the header is not duplicated. Because
IPC is asynchronous, `send()` is scheduled a tick later than in a plain
browser and `readystatechange`/`load` events shift by that round-trip; callers
that depend on fully synchronous `send` semantics need review. A call made
before `open` (or an XHR from a different realm) bypasses the wrapper and gets
no header, which fails closed.

**Remaining gap:** the wrappers see only the URL passed to `fetch`/`XHR`/the
SSE client.
Redirects followed internally by the webview are not re-submitted to Rust, so
there is no per-hop revalidation like Electron's `onBeforeSendHeaders` strip
rule. The Rust guard still limits *initial* injection to the exact app origin;
verify webview redirect header behaviour before treating cross-origin
redirects as safe.

### 2b. Subscription change fan-out — IMPLEMENTED

The bootstrap creates the web transports before React mounts, so they cannot
take the React notify hub. `components/tauri-bridge.ts` passes a
`createTauriNotifyHub()` adapter backed by one module-level emitter in
`lib/tauri-bridge.ts` to both `createWebChatGPTBridge` and
`createWebNativeBridge`. Their `onChange` listeners subscribe to that hub, and
`createLhBridge` registers one listener per native change event
(`lh:chatgpt:changed`, `lh:subscriptions:changed`) that emits into the same
fan-out. `SidebarProvider` forwards the SSE `subscriptions-changed` frame and
reconnect resync into it, so the sidebar badge and connection views update
from either source without any payload or shape change. No new Rust emitter
was added; the native half stays a listener only.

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
  a Tauri runtime. The runtime-guard check inspects only the two renderer
  bridge files; Rust command registration and canonical `lh:*` emits are now
  enforced across the Rust sources.
- `tests/tauri-browser-mode.test.tsx` — asserts a clean browser window has no
  bridge, that screen capture/power fallbacks work without one, and that the
  bridge path (push + snapshot + unsubscribe) still wins when present.
- `tests/tauri-bridge.test.ts` — adds seven focused desktop-API tests with a
  mocked `invoke`: relative-URL resolution, header merge/override, no-op when
  no header is granted, IPC failure tolerance, no wrapping outside Tauri, XHR
  `open`/`setRequestHeader`/`send` injection, and the SSE `EventSource` wrapper.
  It also pins the `lh_take_open_settings` flush (including dedupe against live
  pushes).

Result after the integration pass (targeted Tauri suites): **45 passed, 0
skipped, 0 failed**. After `npm install` refreshed `node_modules`,
`npm run typecheck` exits 0 with no diagnostics (the earlier `plugins/*`
errors came from the stale junction). `rustup run stable-x86_64-pc-windows-gnu
cargo check --target x86_64-pc-windows-gnu` passes.

## 5. Gaps handed to the parent

1. **T1 native shell has landed, but native parity is incomplete.** The
   command/event registration tests now pass. Still missing or partial: data
   dirs, single instance, full window chrome, security guards/trusted sender,
   Edit-role/devtools/About menu items, `--lh-zoom` light pin, OS theme-source
   sync, power events/throttling, updater, login item, multi-display screenshot
   fidelity and native ChatGPT/subscription credentials. Server launch,
   desktop-API header injection, attachment picker, menu→settings navigation,
   the minimal native menu/zoom ladder, appearance background sync, the
   best-effort power monitor and the navigation guard have Rust
   implementations; section 2 marks the remaining Electron-parity details.
2. **T2 web-only deviation.** `subscriptionTransport` is always `"web"` and
   `chatgpt`/`subscriptions` delegate to HTTP transports, unlike Electron's
   main-process OAuth/SDK and credential stores. The bridge *shape* matches,
   but native account features are not at parity.
3. **`getPathForFile` is not equivalent.** T2 forwards `file.path` only when a
   webview supplies it; Tauri webviews generally do not, so path attachments
   will be skipped. Needs a native file/drop path solution.
4. **Desktop API header injection is not redirect-aware.** The Rust guard
   validates the URL supplied by the wrapper once per request; webview-internal
   redirects are not re-submitted for a fresh decision. Electron strips the
   header on every redirect/other origin. XHR injection also defers `send()`
   by one IPC round-trip and only covers instances created from the wrapped
   `XMLHttpRequest` prototype (see §2a).
5. The repo has **no vitest dependency or config** (`package.json` uses
   `tsx --test tests/*.test.ts*`). T4 tests use `node:test`, which is the
   harness that actually runs here; they are structured as pure contract
   checks so they can also be ported if T1/T2 add vitest.
6. `package-lock.json` was out of sync with `package.json` (the Tauri
   dependencies were missing). `npm install` added `@tauri-apps/api` and
   `@tauri-apps/cli` at the then-pinned `2.13.0` (both are now pinned to
   `2.12.5` to match the Rust crates); it also replaced the worktree's
   `node_modules` junction with a real directory (1178 packages). Only the
   lockfile changed among tracked files.
7. `npm run typecheck` initially failed with pre-existing `plugins/*` errors
   (`learnharness-plugin-api` and `@codemirror/*` are generated by
   `npm run plugins:build-core`/`plugins:setup`); after `npm install` replaced
   the stale `node_modules` junction, resolution found the generated SDKs and
   the typecheck is clean. Keep this under observation in fresh checkouts.
