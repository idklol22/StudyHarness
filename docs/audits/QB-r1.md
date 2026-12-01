BUGS FOUND: 23

# 01-AQB-r1 — Today, Settings, widgets, themes and navigation

All findings below are in scope. Fixes are in commit `fix(audit): Today, Settings, widgets, themes and navigation round 1 (01-AQB-r1)` unless a section says otherwise. Regression coverage lives in `tests/today-audit-r1.test.tsx`, `tests/motion-route.test.tsx` and the existing focused suites. UI regressions use linkedom, never jsdom.

## 1. Chunked theme scenes painted an opaque black canvas before their painter arrived

- Severity: high
- Where: `components/theme-scene.tsx:205` (backdrop fill), `:241` (resize)
- Repro: select an imported (chunked) scene theme, or throttle the chunk request; the canvas is created with `alpha: false` and nothing is drawn until the dynamic import resolves. The whole page background flashes/stays black; if the chunk fails it never recovers.
- Expected: the promised still theme background is painted from the first frame and remains when a chunk cannot load.
- Actual: an uninitialised opaque canvas covered the page with black until (and unless) the painter drew its first frame.
- Root cause: the idle painter's `frame()`/`resize()` were no-ops, so the backing store was never initialised for chunked scenes.
- Fix: `paintBackdrop()` fills the canvas with the theme background before any painter runs and on every idle resize; the idle loop keeps that buffer until a real painter is installed.

## 2. A slow Today write was folded into the date the learner switched to

- Severity: high
- Where: `components/today/tasks-card.tsx:99`, `components/today/today-screen.tsx:163`
- Repro: add/tick a task on date A, switch to date B before the POST/PATCH resolves, then let the response land.
- Expected: the response belongs to A only; B's data and its device snapshot are untouched.
- Actual: `onAdded`/`onPatched` folded the server row into whatever `state.data` was current (B), and the snapshot effect persisted it as B's data — cross-date data corruption.
- Root cause: write callbacks carried only the task; the write's date was not captured, so reconciliation used the *current* selected date.
- Fix: the card captures `writeDate` at write time and passes it as a second callback argument; `TodayScreen` folds only when `previous.data?.date === writeDate`. Regression: `tests/today-audit-r1.test.tsx` asserts both sides.

## 3. A palette query ending in a high surrogate threw inside the debounce timer

- Severity: medium
- Where: `components/search-palette.tsx:50`
- Repro: type enough text so a truncated query ends in the first half of an emoji surrogate pair (or paste a long string with a surrogate at the 200th code unit), then wait for the debounce.
- Expected: the request uses a valid truncated query; search stays usable.
- Actual: `encodeURIComponent(query.slice(0, MAX))` received a lone surrogate and threw `URIError` in a timer callback, with no catch; no search ran.
- Root cause: slicing a UTF-16 string by code units can split a surrogate pair.
- Fix: `paletteRequestQuery()` steps back one code unit when the cut lands on a high surrogate.

## 4. The search palette kept a stale row index when the row set changed

- Severity: medium
- Where: `components/search-palette.tsx:123`
- Repro: highlight row N, delete enough characters that fewer than N rows remain, press Enter.
- Expected: Enter acts on a visible row (or asks), never on a phantom index.
- Actual: `selected` still pointed past the end of the new row list, so Enter fell through to "Ask" instead of the highlighted row.
- Root cause: a query change replaced `sections` synchronously without resetting the cursor.
- Fix: `setSelected(0)` whenever the query's request/refresh effect replaces the rows.

## 5. An out-of-order `/api/themes` response resurrected a removed theme

- Severity: medium
- Where: `components/settings/appearance.tsx:235`
- Repro: import theme A, immediately delete it, and make the slower import refresh land after the delete refresh.
- Expected: the final grid reflects the last user action (A absent).
- Actual: the stale response called `setThemes` last and A reappeared.
- Root cause: concurrent `refreshThemes()` calls had no request generation; any response could win.
- Fix: a `refreshSeq` ref stamps every request; responses whose id is no longer current are discarded both before and after `json()`.

## 6. Font-menu keyboard picking could commit an invisible row while fonts loaded

- Severity: medium
- Where: `components/settings/model-menu.tsx:325`
- Repro: open the reading-font picker while `document.fonts.ready`/enumeration is still pending and press ↓ or Enter.
- Expected: no invisible/unknown choice is committed.
- Actual: with `families === undefined`, `customFamilyFor(query, [])` offered a custom row and Enter committed it (or reset to default) even though no rows were painted.
- Root cause: the keyboard machine did not distinguish "pending" from "empty".
- Fix: arrow/Enter are claimed but ignored while `families === undefined`; the keys do not reach a parent dialog either.

## 7. Failed theme deletion looked like success

- Severity: medium
- Where: `components/settings/theme-cards.tsx:123`, `:156`
- Repro: go offline (or have the DELETE return 4xx/5xx) and click Remove on a custom theme.
- Expected: an honest error; the card stays with an explanation.
- Actual: `onRemoved()` was called only on success but the failure path was silent — the card simply stayed, indistinguishable from a slow success; offline users had no idea why.
- Root cause: the fetch result's failure branch had no user-visible state.
- Fix: a `removeError` state reports HTTP status or an offline message, cleared on the next attempt.

## 8. `sceneCovered(document)` was queried on every animation frame

- Severity: medium
- Where: `components/theme-scene.tsx:223`, `:275`
- Repro: open a scene theme on a large display and watch long tasks/CPU while animating.
- Expected: the visibility predicate is sampled at a modest rate, not once per frame.
- Actual: a document-wide selector query ran at display rate, adding avoidable work to every frame.
- Root cause: `paused()` called `sceneCovered(document)` directly.
- Fix: cache `covered`, initialise it once, and refresh it on the existing 1s poll; the loop checks the cached boolean. Closing a layer is picked up within one second.

## 9. Grove's flying leaves were dead code

- Severity: low
- Where: `components/theme-scenes/grove.ts:166`
- Repro: watch the Grove scene for leaf motion; no flying leaves ever spawned.
- Expected: occasional drifting leaves; the spawn condition `dt > 0` must be satisfiable.
- Actual: `dt` was hard-coded to `0`, so the spawn branch could never run.
- Root cause: a placeholder delta was never replaced with a real frame-to-frame delta.
- Fix: derive a clamped delta from the previous frame timestamp (`lastMs`), capped at 50 ms so a backgrounded tab does not spawn a burst.

## 10. Holding Enter in Add a task created many tasks

- Severity: medium
- Where: `components/today/tasks-card.tsx:92`
- Repro: focus the add row, type a title, hold Enter for a second.
- Expected: one task.
- Actual: every auto-repeat keydown issued a POST and added a row.
- Root cause: the handler ignored only `shiftKey`, not `event.repeat` (and did not exclude IME confirmation).
- Fix: ignore `event.repeat` and `nativeEvent.isComposing`. Regression: `tests/today-audit-r1.test.tsx` dispatches repeat and non-repeat Enter keys and counts POSTs.

## 11. A confirmed added task was retained as if it were an unsynced local write

- Severity: medium
- Where: `components/today/tasks-card.tsx:124`
- Repro: add a task, let the server confirm it, then have a later quiet refetch that omits it (deleted on another device).
- Expected: the server is authoritative after confirmation; the row may disappear on refetch.
- Actual: `retain(saved.task, null)` was never released for the add path (the tick path did release), so `mergeRetainedTasks` resurrected a deleted task on every refetch.
- Root cause: asymmetric retained-view cleanup between add and tick.
- Fix: delete the retained entry once a confirmed response has `synced !== false`. Regression: source/behavioral coverage in `tests/today-audit-r1.test.tsx`.

## 12. Picture aspect hints could be silently ignored by React's bailout

- Severity: medium
- Where: `components/today/widget-rail.tsx:727`
- Repro: load a picture widget whose stored layout has no explicit `size`; its aspect hint should resize the tile.
- Expected: the hint writes a concrete size and the tile re-renders at that size.
- Actual: `registerPictureWidgets()` mutated the module registry *before* the `setLayout` updater; when the updater then read `widgetSize(id, current.sizes)`, the registry already made it equal the hint, so `current` was returned and React bailed out. The tile stayed square until an unrelated re-render.
- Root cause: reading back a just-mutated registry inside the state updater.
- Fix: drop the equality check; write the `resize` action unless the learner has an explicit stored size.

## 13. Ambient canvases never animated when `IntersectionObserver` was absent

- Severity: medium
- Where: `components/today/widgets/shared.ts:94`, `components/today/widgets/rain-widget.tsx:47`
- Repro: run the renderer in an environment/webview without `IntersectionObserver` (the same seam the dino widget already handled); click an ambient tile.
- Expected: the canvas loop runs; clicks produce animated frames.
- Actual: `visible` started `false` and no observer callback ever flipped it, so the loop stayed paused and only still frames were painted.
- Root cause: visibility defaulted to "offscreen" while assuming an observer would correct it.
- Fix: default to visible when the API is missing, matching `dino-widget.tsx`. Regression: `tests/today-audit-r1.test.tsx` checks both seams.

## 14. Narrow-window toggle inverted the persisted sidebar preference

- Severity: medium
- Where: `components/sidebar.tsx:202`
- Repro: with the sidebar preference already open (`"1"`), narrow the window so the drawer auto-closes, then click the Chats handle.
- Expected: the drawer opens when the window widens.
- Actual: the old code saw `narrow && !open`, wrote `"0"` and called `expandWindow()`; widening then honoured the now-closed preference, so the first click appeared to do nothing.
- Root cause: using the rendered `open` state instead of the stored preference, then overwriting it with the opposite value.
- Fix: at a narrow width always persist `"1"` (the user's intent is "show chats") and let the resize listener render the drawer; `open` is no longer a dependency of `toggle`.

## 15. A malformed `/api/chats` payload crashed the sidebar shell

- Severity: medium
- Where: `components/sidebar.tsx:567`
- Repro: return a non-OK response or a JSON error envelope (`{error: ...}`) from `/api/chats`; `d.chats` is `undefined` and later `chats.flatMap(...)` runs during render.
- Expected: keep the last good device snapshot; ignore the bad response.
- Actual: a React render exception took down the shell.
- Root cause: no status/shape validation of the fetch result before storing it as `ChatListItem[]`.
- Fix: require `res.ok`, an array, and rows with string `id`/`title`; otherwise keep the snapshot. Regression: `tests/today-audit-r1.test.tsx` checks the validation seam.

## 16. A chat row without a valid timestamp rendered `NaN-NaN-NaN`

- Severity: low
- Where: `components/sidebar.tsx:570`
- Repro: stub `/api/chats` to return `{id: "c1", title: "T"}` with no `updatedAt`.
- Expected: the row is rejected or shows a safe meta line.
- Actual: `sessionMeta()` called `timeAgo(undefined)`, whose invalid-date fallback produced `NaN-NaN-NaN`.
- Root cause: the row filter checked only `id` and `title`, not the timestamp used for rendering.
- Fix: require a string `updatedAt` with a finite `Date.parse()` before accepting a row.

## 17. IME confirmation in the session walk activated a chat

- Severity: low
- Where: `components/sidebar.tsx:886`
- Repro: with a Chinese/Japanese IME, confirm a composed character with Enter while the session list has focus.
- Expected: the composition is left to the IME.
- Actual: the confirming Enter also ran the session-walk action and could open/close a chat.
- Root cause: no `isComposing` guard in the row's `onKeyDown`.
- Fix: return early when `nativeEvent.isComposing` is true. Regression: `tests/motion-audit-r1.test.tsx` checks the guard.

## 18. A repeated rail click left a transition and highlight stuck

- Severity: medium
- Where: `components/ui/route-transition.tsx:73`
- Repro: click a rail door, then click the *same* door again before the pathname commits (common on slow dev compiles or a cancelled push).
- Expected: the optimistic highlight and the view-transition waiter are released.
- Actual: `navigate()` returned `false` for `href === pathname` without clearing `pending`; if Next never changed the pathname (the command was a no-op) nothing released the promise and the rail stayed highlighted.
- Root cause: "no navigation needed" was treated as "nothing to clean up".
- Fix: a same-route click clears the pending state/commit promise; a new command also supersedes the old waiter explicitly.

## 19. The commit promise was resolved by a 2-second timer, popping in the old page

- Severity: medium
- Where: `components/ui/route-transition.tsx:84`
- Repro: throttle a route so committing takes >2 s, then click a rail door.
- Expected: the cross-fade waits for the destination to commit (the file's documented contract).
- Actual: the backstop timer called `clearPending()`, which resolved the promise handed to `startViewTransition`; the browser snapshotted the *old* page as "new", finished the fade, then the real page popped in.
- Root cause: the timeout shared the same resolution path as a genuine commit.
- Fix: remove that timer; the commit promise is released by a real pathname change, a superseded/cancelled navigation, or unmount. Regression: `tests/motion-route.test.tsx` waits past 2 s and asserts the promise is still pending.

## 20. Holding Space on a task row toggled the task repeatedly

- Severity: medium
- Where: `components/today/tasks-card.tsx:280`
- Repro: focus a task row, hold Space for one second.
- Expected: one toggle and one PATCH.
- Actual: each auto-repeat keydown called `toggle()`, sending many PATCHes and flipping the task back and forth.
- Root cause: the row keydown guard checked the key and target but not `event.repeat` or composition.
- Fix: ignore repeat and IME-confirmation events. Regression: `tests/today-audit-r1.test.tsx` dispatches repeat and non-repeat Space keys and counts PATCHes.

## 21. Toast timers accumulated for the life of the session

- Severity: low
- Where: `components/ui/toast.tsx:59`
- Repro: show many toasts in one session; inspect the timer ref.
- Expected: timer handles are removed once they fire.
- Actual: every `setTimeout` handle stayed in `timers.current`, growing without bound until unmount.
- Root cause: handles were pushed but never filtered on completion.
- Fix: a local `after()` helper removes its own handle before running the callback; both the close and remove timers use it.

## 22. `sceneCovered` could be stale for up to one second after a layer closed

- Severity: low
- Where: `components/theme-scene.tsx:275`
- Repro: open a full-screen modal over a scene, close it, then immediately focus/resize the window.
- Expected: the scene resumes without waiting for the next poll.
- Actual: `run()` reads the cached `covered` flag until the 1s poll refreshes it.
- Root cause: the cached predicate was sampled only on a timer, while event handlers called `run()` with the cached value.
- Fix: `run()` re-samples `sceneCovered(document)` on each re-arm event (focus, visibility, resize, power, poll) — a low-frequency query, not a per-frame one. The display-rate loop still reads the cached flag, so finding 8 stays fixed. Regression: `tests/theme-audit-r1.test.tsx` asserts `run()` refreshes the flag.

## 23. Search-palette composition check relies on one IME signal

- Severity: low
- Where: `components/search-palette.tsx:204`
- Repro: an IME that confirms with `keyCode === 229` but reports `isComposing === false`.
- Expected: the confirming Enter is left to the IME.
- Actual: the row walk still handled Enter and could create/open a chat.
- Root cause: the palette checked only `isComposing`; the app's shared `composingQuestionKey` helper checks both signals.
- Fix: also return when `nativeEvent.keyCode === 229`. Regression: `tests/motion-audit-r1.test.tsx` checks both signals.

## Outside my scope

- **Theme export/import silently drops a theme's scene and glass tuning.** `components/settings/theme-cards.tsx:179` promises that re-importing an exported theme reproduces what is on screen, but `ThemeFile` (`src/core/themes.ts:66`) carries only `name`, `mode` and `colors`; `tune` is discarded on import and `deriveTune` falls back to `scene: "none"`. Fixing the wire format belongs to the core theme lane (`src/core/themes.ts`), so it is reported here, not changed.
- **Packaged-app verification.** After stopping the dev server, `npm run desktop:dist:win` completed and produced `dist/win-unpacked/LearnHarness.exe`. Driven with `--remote-debugging-port=9402/9403` and throwaway `HOME`/`APPDATA`/`LH_DATA_DIR` (with `CLAUDECODE`/`AI_AGENT`/`CLAUDE_CODE*` unset), `scripts/e2e-desktop-serverless.cjs` rendered Today, Subjects, a subject page, Workspace and Settings from `app://lh` with **zero console errors, page errors, failed requests or HTTP errors** and no loading state. It stopped at the script's own `06-click-today: no RSC payload was fetched` assertion: the click was on the already-active `/` route (after closing Settings), so Next correctly issued no flight payload. That assertion belongs to the e2e lane (`scripts/e2e-desktop-serverless.cjs:255/:600`), not to this audit's scope; the remaining in-app click-through is owner-verification. The first dev-server attempt on port 3102 aborted with a transient Turbopack "Could not find the Next.js package" resolution error while `plugins:setup` was installing; no owner data was used. All in-scope behaviour is covered by the linkedom render tests and the focused suites named in the CHECK.
