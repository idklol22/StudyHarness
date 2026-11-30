BUGS FOUND: 9

# 01-AQA-r1 — Audit round 1: Desktop shell and backend

Scope: `electron/*`, `electron/backend/*`, `scripts/build-*.mjs`,
`scripts/smoke-*.mjs`, `scripts/e2e-*.cjs`, `electron-builder.yml`, the updater,
data dir, `app://` protocol, static serving, the desktop API gate and packaging.
No `.swarm` files were touched, no `components/workspace.tsx`, no `native/*` or
`src-tauri/*`. Browser/DOM tests use linkedom (jsdom only in the pre-existing
`tests/static-e2e.test.ts`, which was not edited).

All nine bugs were fixed in the single commit named in the task:
`fix(audit): Desktop shell and backend round 1 (01-AQA-r1)`. Each fix is
described below with its regression test.

---

## Bug 1 — HIGH — macOS cold-launch `learnharness://` link is silently dropped

**Where:** `electron/main.cjs:961`, `electron/main.cjs:1076-1082` (before the
fix; `installDeepLinks` ran inside `main()` after `await app.whenReady()`).
Registration now happens at module scope, lines 234-246.

**Repro:**
1. Quit the packaged macOS app completely.
2. Click `learnharness://settings/appearance` in a browser.
3. The app launches, but Settings never opens.
   (The same link works when the app is already running.)

**Expected:** the requested Settings section opens on a cold launch — the
documented Electron/Tauri deep-link parity contract.

**Actual:** nothing happens. `open-url` is delivered by macOS before `ready`;
the listener did not exist yet. The argv replay in `main()` cannot compensate
because macOS delivers the launch URL only via `open-url`, not argv (see the
comment at the old `main.cjs:169` and `deep-link.cjs:34`). Electron's own API
docs state that a listener registered in response to `ready` misses URLs that
trigger app launch. `tests/desktop-deep-link.test.ts` only emitted `open-url`
*after* `install()`, so the ordering was never covered.

**Root cause:** lifecycle ordering — OS-level event handler installed after the
event it must receive.

**Fix:** install `open-url` at module scope, before `app.whenReady()`, buffering
the parsed section through the existing trusted `lh:open-settings` path.
Regression test: `tests/desktop-deep-link.test.ts` asserts the listener exists
at module load, emits a link before `start()`, and checks delivery after boot.

---

## Bug 2 — MEDIUM — a deep-link section queued without a window is stranded forever

**Where:** `electron/main.cjs:199-215` (`openSettingsSection`) and `:1083`
(the one-time `pendingDeepLinks` flush), before the fix.

**Repro (reproduced in the VM fixture):**
1. Start the app, then remove/lose every window while it stays resident
   (normal macOS behaviour after the last window closes).
2. Receive `learnharness://settings/appearance` → no window is available, so
   `openSettingsSection` pushes `"appearance"` into `pendingDeepLinks`.
3. Reopen a window (`activate`), then receive another link.

**Expected:** the first queued section is delivered when a window becomes
usable again.

**Actual:** only the second link reaches the renderer. `pendingDeepLinks` is
drained exactly once at boot (`main.cjs:1083`); the `activate` reopen path never
flushes it. A section put back into the queue by a `webContents.send` teardown
race was lost the same way. Verified with a fixture probe: after a no-window
link plus a reopen, `pendingDeepLinks` still held `"appearance"` and the only
IPC message was the later `"models"` link.

**Root cause:** a queue with a single, boot-only consumer and no producer-side
flush when the resource (a usable window) becomes available.

**Fix:** one `flushPendingDeepLinks()` path, called from `openSettingsSection`,
boot replay, `activate`, and `did-finish-load`; sends the whole batch, re-queues
only on send failure, and defers to `did-finish-load` while a document is still
loading. Regression test: `tests/desktop-deep-link.test.ts` ("delivers a section
queued with no window when a window later appears").

---

## Bug 3 — MEDIUM — a closing window can fail a credential change and starve other windows

**Where:** `electron/main.cjs:1013-1016` (ChatGPT `onChange`) and
`:1022-1025` (subscriptions `onChange`), before the fix.

**Repro:**
1. Have two app windows; make the first one tear down between window
   enumeration and `webContents.send`.
2. Trigger a ChatGPT state change (`chatgpt.pause()`/`notify()`) or a
   subscription state change (`subscriptions.pause()`).

**Expected:** the already-persisted state change succeeds, the destroyed window
is ignored, and the other window is notified.

**Actual:** `win.webContents.send` throws on the destroyed `WebContents`. For
ChatGPT the exception propagates through `notify()` into the serialized
credential chain and can turn a successful write into a failed IPC; the loop
also stops before the surviving window. (Subscriptions wrap `onChange` in
`try/catch`, so there the symptom is only the missing second notification.)
Every other broadcast in `main.cjs` (power state, update status) already had
this guard; these two loops did not.

**Root cause:** unguarded best-effort notification inside a durable-write
callback.

**Fix:** a guarded `broadcast(channel)` helper used by both callbacks;
enumeration and each send are independently protected. Regression tests:
`tests/desktop-credential-broadcast.test.ts` fires the real captured `onChange`
callbacks with one failing window and asserts the surviving window is notified
and no exception escapes.

---

## Bug 4 — MEDIUM — `app://` API fetch hangs forever when its request body read rejects

**Where:** `electron/backend/app-protocol.cjs:134-136` and `:187` (and `:51`
for the cold-import queue), before the fix.

**Repro:**
1. Install the protocol handler via the fake-Electron test seam, call
   `setReady(true)`.
2. Send a valid `POST /api/...` whose `Request.arrayBuffer()` rejects (a
   renderer-aborted upload). Reproduced with a request whose `arrayBuffer` was
   replaced by a rejecting function.
3. Await the handler's promise.

**Expected:** the fetch settles (error response) or rejects promptly.

**Actual:** the unguarded `await request.arrayBuffer()` rejects, no `catch` is
attached to the `void send()` promise, `finish()` is never called, and the
outer promise stays pending forever. On Node 26 the unhandled rejection alone
terminates the process; in the cold-import path `setReady(true)` invokes the
same unguarded `send`. The existing tests only covered a body-less GET while
queued.

**Root cause:** async work outside every error-settling path of the Promise.

**Fix:** catch the body read (and `MessageChannelMain` construction) and settle
the fetch with an explicit 400/503 without posting anything. Regression tests:
`tests/desktop-app-protocol.test.ts` covers both the ready and queued paths with
a rejecting body and a 1 s "hung fetch" guard.

---

## Bug 5 — MEDIUM — stdio host corrupts Unicode split across pipe reads

**Where:** `electron/backend/stdio-host.ts:183-195` (specifically `:186`),
before the fix.

**Repro:**
1. The native sidecar writes a request line containing `é`, CJK or emoji.
2. The OS pipe splits a read between the two bytes of a multibyte character.
3. `Buffer.toString("utf8")` decodes each chunk independently, producing U+FFFD
   before the line is assembled. Verified:
   `Buffer.from([0xC3]).toString("utf8") + Buffer.from([0xA9]).toString("utf8")`
   is not `"é"`.

**Expected:** the JSON line arrives byte-for-byte as written
(`native/PROTOCOL.md`: "one compact UTF-8 JSON object per line").

**Actual:** non-ASCII characters in `body`/`headers`/`path` are silently
replaced with U+FFFD; the JSON still parses, so this is silent user-content
data corruption, not a visible error. `tests/sidecar-stdio.test.ts` only passed
pre-built JS strings to `handleLine`/`serve`, never `stdinLines`.

**Root cause:** per-chunk `toString("utf8")` instead of an incremental decoder.

**Fix:** decode with `node:string_decoder`'s `StringDecoder` and flush it at
EOF; export `stdinLines` for testing. Regression tests:
`tests/backend-stdio-host.test.ts` splits a JSON line inside `é` and checks the
round-trip of `"café 中文 🎉"`.

---

## Bug 6 — LOW — stdio `path` can override the trusted in-process origin

**Where:** `electron/backend/stdio-host.ts:80` (`parseRequest`) and `:94-95`
(`buildRequest`), before the fix.

**Repro:** send a wire line such as
`{"id":9,"method":"GET","path":"//127.0.0.1:3000/api/settings"}`.
`new URL(path, "http://lh.local")` resolves to another host, changing the
`Host` header and the dispatcher's origin classification. A `/\\host/...`
variant does the same.

**Expected:** `path` is a backend-relative path and cannot change the request
origin (`native/PROTOCOL.md:24`).

**Actual:** the host is controlled by the wire path. No privilege escalation
was demonstrated — `dispatch.refusal()` strips `LH_DESKTOP_*` for non-app
origins and the browser-only gate refuses non-local hosts/cross-site writes —
but the contract and the trust boundary are wrong, and a future gate change
could turn this into an escalation.

**Root cause:** validation checked only `startsWith("/")`, which admits `//`.

**Fix:** reject a second leading slash and backslashes in `parseRequest`, and
assert `url.origin === ORIGIN` (no credentials) in `buildRequest`; malformed
paths become 400 frames. Regression tests: `tests/backend-stdio-host.test.ts`
covers `parseRequest`, `buildRequest` and the 400 frame through `handleLine`.

---

## Bug 7 — LOW — `next/headers` shim state is module-global, so concurrent dispatches cross-contaminate

**Where:** `electron/backend/next-shims.ts:83-97` and its use in
`electron/backend/dispatch.ts:69`, `:85`, before the fix.

**Repro:**
1. Two `dispatch()` calls A and B with handlers that await.
2. A binds its headers, awaits; B binds its headers, reads them and finishes.
3. A resumes and calls `headers()`.

**Expected:** each handler sees its own request headers; A's completion must
not clear B's context (nor B's binding replace A's).

**Actual:** A reads B's headers, and a handler still running when a sibling
finishes gets an empty context from the sibling's `finally {
setShimContext(null) }`. The comment in `dispatch.ts` explicitly promised
"exactly one handler call". Latent: no current handler imports `next/headers`,
but the shim exists precisely for future handlers and the dispatcher is
concurrent.

**Root cause:** a single module-level mutable binding used as request scope.

**Fix:** bind the context with `AsyncLocalStorage` via `withShimContext()`;
`headers()`/`cookies()` read the current store and `dispatch()` no longer needs
an explicit detach. Regression test: `tests/backend-shims.test.ts` interleaves
two dispatches with a gate and asserts each handler reads its own header.

---

## Bug 8 — LOW — a malformed Cookie escape turns a handler call into a 500

**Where:** `electron/backend/next-shims.ts:15-23` (`:20` before the fix).

**Repro:** a handler calls `cookies()` on a request with `Cookie: bad=%ZZ;
good=yes`. `decodeURIComponent("%ZZ")` throws `URIError`; `dispatch.ts` catches
it and returns a generic 500 for the whole request.

**Expected:** only the unparseable cookie is unusable; the rest of the jar and
the request succeed (the router and static rewrite already treat bad escapes
as "no match").

**Actual:** all cookies — and the handler — fail because `read()` decodes every
value without a guard.

**Root cause:** no `try/catch` around `decodeURIComponent` in `CookieJar.read`.

**Fix:** keep the raw value when decoding throws. Regression test:
`tests/backend-shims.test.ts` asserts a 200 and that `bad === "%ZZ"` while a
sibling cookie decodes normally.

---

## Bug 9 — LOW — a stale `.static-excluded` permanently blocks the static build

**Where:** `scripts/build-static.mjs:23-31` (`exclude()`), before the fix.

**Repro:**
1. Kill `npm run build:static` (or let it crash) while route handlers are
   parked in `.static-excluded/`.
2. Run `npm run build:static` again.

**Expected:** the next build reclaims its own staging directory and succeeds.

**Actual:** `renameSync('app/api', '.static-excluded/api')` fails with
`EPERM`/`EEXIST` before the `try/finally` is entered, so `restore()` never runs
and *no* future static build can start until someone deletes the directory
manually. Reproduced in this worktree by creating a stale
`.static-excluded/api` and running the script.

**Root cause:** `exclude()` assumed the generated parking directory was empty.

**Fix:** remove any pre-existing `.static-excluded` before staging (it is
generated, never user data), keeping the `finally { restore() }` guarantee.
Regression test: `tests/desktop-static-build.test.ts` runs the real script in
a temp checkout with a stale parking dir and a stub `next` binary, and asserts
all sources are restored and no staging dir remains.

---

## Verification evidence

* `NODE_ENV=test npx tsx --test tests/desktop-*.test.ts tests/backend-*.test.ts
  tests/static-*.test.ts tests/automatic-updates.test.ts`: **206 pass, 0 fail,
  0 cancelled** (after the fixes; 175 passed before them).
* `npx tsc --noEmit -p .`: no errors outside the known `plugins/` generated-typing
  noise that the task's CHECK filters out.
* `npm run desktop:dist:win` succeeded (static export, backend bundle + smoke
  gate, verify-static, payload gate, NSIS installer).
* `node scripts/e2e-desktop-serverless.cjs` with `LH_E2E_PORT=9401` and a
  throwaway `HOME`/`APPDATA`/`LH_DATA_DIR` drove the packaged
  `dist/win-unpacked/LearnHarness.exe` with puppeteer-core: all 11 checks passed
  (cold paint, reload, GET+POST over `app://lh`, real SSE frame, PDF upload with
  a live topics-job step, five prerendered routes, four real in-app link
  clicks, deep link, warm relaunch and reload, no standalone server). Console,
  page, failed-request, HTTP and off-origin arrays were empty; the only
  expected error was the keyless `/api/stt/token` 503.
* The dev server on port 3101 could not be exercised in this worktree:
  `next dev -H localhost -p 3101` starts but Turbopack refuses to resolve
  `next/package.json` from `./app` because `node_modules` is a junction to a
  directory outside the worktree root. This is the pre-existing environment
  limitation documented in `next.config.ts` (`linkedModulesRoot()` widens the
  root only for `LH_STATIC_EXPORT=1`); it is not caused by these changes. The
  dev-mode shell boot/readiness path is covered by the passing
  `tests/desktop-dev-startup.test.ts` and `tests/desktop-shell-polish.test.ts`.

## Outside my scope

* `scripts/verify-static.mts:36` calls `isRscRequest()` but discards the result,
  and `scripts/static-file.ts:9-12` does not strip Next's `.txt` RSC suffix, so
  the build verifier does not actually exercise the `.txt` RSC policy that the
  runtime implements. The runtime behaviour is covered by
  `tests/static-rsc.test.ts` and `tests/desktop-protocol.test.ts`. These two
  verification files are not in the explicit scope list, so they were not
  changed here.
* No bugs were reviewed or reported in `components/workspace.tsx` (owner file),
  `native/*` or `src-tauri/*`; none of those files were edited.
* No UI/design deviations were observed in the packaged e2e screenshots.
