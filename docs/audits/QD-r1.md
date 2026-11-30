BUGS FOUND: 16

# 01-AQD-r1 — Workspace and chat audit, round 1

Scope: `components/study-space/*` (never `components/workspace.tsx`), `src/core/study-space/*`, chat (`components/chat*`, `app/api/chat*`, `app/api/chats*`), the library index, shortcuts and the gallery.

Evidence gathered: read every file in scope; `npx tsc --noEmit -p .` clean; `NODE_ENV=test npx tsx --test tests/study-space-*.test.ts* tests/chat-*.test.ts*` — 607/607 pass at baseline, 624/624 after the regression tests below. Packaged app: `npm run desktop:dist:win`, then `LH_E2E_PORT=9404 node scripts/e2e-desktop-serverless.cjs` with the harness's throwaway `HOME`/`APPDATA`/`LH_DATA_DIR`; cold start, reload, Subjects, subject page, Workspace, Settings, library GET/POST, SSE, PDF upload and deep link all rendered with zero console errors, page errors, failed requests, HTTP errors or off-origin requests. Dev server on port 3104 (`/workspace` 200, compiled clean). No visible loading states were introduced; all new UI tests use linkedom, never jsdom.

## 1. Restoring a quarter resurrects closed tabs and orphans new ones — HIGH

- **Where:** `src/core/study-space/layout.ts:1469-1483` (snapshot captured at `:1760-1768`).
- **Repro:** open `a` and `b`; `setQuarter(a, tl)`; `close(b)`; `restoreQuarter()`. (Variant: open `c` after the quarter, then restore.)
- **Expected:** the strip contains exactly the live tiles. **Actual:** `readingOrder()` returns `["a","b"]` while `tiles` is `{a}` (`assertLayoutInvariant` → `"tab b has no tile"`); in the variant, `c` stays in `tiles` but has no slot and silently disappears.
- **Root cause:** the snapshot remembers columns only and was applied verbatim; `close`/`open` never invalidated it and `pruneGrid` does not reconcile tab ids against the tile map.
- **Fix:** commit `fix(audit): Workspace and chat round 1 (01-AQD-r1)` — `reconcileQuarterSnapshot()` drops tabs that no longer exist, repairs active tabs/groups, and gives tiles opened meanwhile a fresh, globally unique column. Regression: `tests/study-space-audit-r1.test.ts` (two cases).

## 2. New group ids are only unique inside one column — HIGH

- **Where:** `src/core/study-space/layout.ts:936` (also `:901`, `:783`, `:1284`, `:1406`, `:1708`, `:2190`), helper documented at `:448`.
- **Repro:** three columns with groups `g-1[a]`, `g-2[b]`, `g-3[c]`; `stackWindow(a onto b, top)`.
- **Expected:** a globally unique group id. **Actual:** col-2 becomes `g-3[a],g-2[b]` while col-3 still has `g-3[c]`; `setActiveTab({groupId:"g-3",tabId:"c"})` becomes a no-op, and a later `unstackToSide` removes both colliding groups, orphaning a tile.
- **Root cause:** callers passed only the destination column's groups to `nextGroupId` instead of `allGroupsOf(columns)`.
- **Fix:** same commit — every caller now passes all groups. Regression: `tests/study-space-audit-r1.test.ts` plus the corrected `g-4` expectation in `tests/study-space-vertical.test.ts`.

## 3. Closing the shortcut gallery while recording mutes the whole app — HIGH

- **Where:** `components/study-space/shortcut-gallery.tsx:70-110` (listener/flag) and `:56-63` (open effect).
- **Repro:** open the gallery, click a card's **Change**, then click **×** (or the backdrop); afterwards try typing in a note or pressing any shortcut.
- **Expected:** closing cancels recording, removes the capture listener and restores the shell. **Actual:** `listening` was not cleared on `open → false`; the invisible window-capture handler kept calling `preventDefault()`/`stopPropagation()` on every keydown and `isShortcutRecording()` stayed true, so the shell permanently stood down.
- **Root cause:** `open` was missing from the recording effect's dependencies, and its cleanup was the only place that released the flag/listener.
- **Fix:** same commit — the effect now depends on `open` and releases both on close/unmount. Regression: `tests/study-space-audit-r1-ui.test.tsx`.

## 4. Alt+[ / Alt+] focused a hidden tab instead of switching tabs — HIGH

- **Where:** `src/core/study-space/shortcut-map.ts:50-51,96-97`; `components/study-space/study-space.tsx:235,398`.
- **Repro:** stack two tabs in one window, focus it, press Alt+] (or the gallery card's "Next tab").
- **Expected:** the active tab switches (`setActiveTab`) — the promise of the gallery card, cheat sheet and pure registry mapping (`shortcuts.ts:268-281`). **Actual:** the canonical map ran first and dispatched `moveFocus`, which only rewrote `focusedTileId`; the rendered `activeTabId` stayed put. Card click and keyboard disagreed.
- **Root cause:** the canonical `prev-tab`/`next-tab` intents resolved to `moveFocus` and had no tab-strip facts.
- **Fix:** same commit — the intents now resolve to `setActiveTab` using the focused window's `groupId`/`tabIds`/`activeTabId`, supplied by the shell. Regression: `tests/study-space-audit-r1-ui.test.tsx`.

## 5. Rebinding a gallery shortcut never changed the keyboard — HIGH

- **Where:** `components/study-space/study-space.tsx:172-187,262,426`; `src/core/study-space/shortcut-map.ts:47-72`.
- **Repro:** in the gallery rebind "Top-left quarter" from Ctrl/⌘+Alt+1 to Ctrl/⌘+Alt+Y; press the old chord.
- **Expected:** the old chord is released (so the registry binding applies) and the new chord quarters the window. **Actual:** the old chord still quartered the window and the new one did nothing: the static canonical map was consulted before the override-aware gallery map and knew nothing about saved overrides.
- **Root cause:** two competing shortcut sources, with the override-blind one winning.
- **Fix:** same commit — pure `canonicalShortcutActive()` guard stops the canonical map from claiming a chord that has been rebound away or claimed by another card, while unmodified defaults keep their existing resolution. Regression: `tests/study-space-audit-r1.test.ts`.

## 6. A legal third-level follow-up was blocked after creating an orphan chat — MEDIUM

- **Where:** `src/core/study-space/shortcuts.ts:123-135`; shell impact at `components/study-space/study-space.tsx:1254-1302`.
- **Repro:** a depth-2 chat asks for a follow-up; `followUpOpenAction()` is called for a depth-3 child.
- **Expected:** an `open` action with `depth: 3`. **Actual:** `null`. The shell had already started a real chat via `SessionStarter`, so the session existed with no tile and the gesture silently failed.
- **Root cause:** `followUpDepth()` already walks the whole parent chain; the extra `while (cursor)` loop walked it again and double-counted every ancestor into the cap.
- **Fix:** same commit — removed the redundant walk. Regression: `tests/study-space-audit-r1.test.ts`.

## 7. A wiki candidate without `fileName` threw on every editor render — MEDIUM

- **Where:** `src/core/study-space/wiki-links.ts:88,112,134`.
- **Repro:** `resolveWikiLink("Foo Bar", [{id:"m1", title:"Foo Bar", subjectId:"s1"}])` (candidate with only a title, which `resolveWikiLinks` explicitly tolerates).
- **Expected:** resolves to `m1`. **Actual:** `TypeError: Cannot read properties of undefined (reading 'toLowerCase')` — the note editor calls this on every render/keypress.
- **Root cause:** `kindOf()` and the exact-file tie-break dereferenced `candidate.fileName` without the string guard used by the sibling helper and `resolveWikiLinks`.
- **Fix:** same commit — both paths now treat a non-string file name as absent. Regression: `tests/study-space-audit-r1.test.ts`.

## 8. Corrupt shortcut overrides crashed the global key handler — MEDIUM

- **Where:** `src/core/study-space/shortcuts.ts:473-484,510-518`.
- **Repro:** set `localStorage["lh.studyspace.keys"] = '{"ws-gather":123}'`, then press any key that reaches `studySpaceShortcutForBinding()`.
- **Expected:** malformed value ignored, defaults keep working. **Actual:** `normalizeShortcutBinding()` called `.replace` on the number → `TypeError` in the capture-phase key handler.
- **Root cause:** `loadShortcutOverrides()` trusted arbitrary JSON values and ids.
- **Fix:** same commit — the loader keeps only known ids with non-empty string bindings, and `bindingForShortcut()` defensively falls back to the default. Regression: `tests/study-space-audit-r1.test.ts`.

## 9. Two gallery cards advertised actions they never ran — MEDIUM

- **Where:** `src/core/study-space/shortcuts.ts:807-837`; `components/study-space/study-space.tsx:1371-1383`.
- **Repro:** open the gallery and click "Cycle size: current → half → full" or "Restore layout before quarter".
- **Expected:** the advertised action runs (the keyboard chords work). **Actual:** nothing happened: `studySpaceShortcutAction()` had no case for these ids, `studySpaceActionForWorkspace()` has none either, and they are not `KEYBOARD_ACTIONS`.
- **Root cause:** the card-action resolver omitted the two canonical ids.
- **Fix:** same commit — both cases now dispatch the same reducer actions as their chords (`cycleWindowSize` / `restoreQuarter`). Regression: `tests/study-space-audit-r1.test.ts`.

## 10. Narrow Files panel stayed open after opening a file or chat — MEDIUM

- **Where:** `components/study-space/files-panel.tsx:132-137,327`; `components/study-space/study-space.tsx:1089,1143`.
- **Repro:** viewport ≤719 px, Files panel expanded, click a file or the folder's "New chat here" button.
- **Expected:** the overlay collapses so the opened tile is visible. **Actual:** both the panel and the shell called `toggleFilesCollapsed`; the two toggles cancelled and the overlay kept covering the strip.
- **Root cause:** two owners for one toggle, each reasoning from pre-commit state.
- **Fix:** same commit — the shell owns the single collapse for every open path; the panel no longer toggles. Regression: `tests/study-space-audit-r1-ui.test.tsx`.

## 11. Fullscreen Esc stole Esc from the open gallery (v2) — MEDIUM

- **Where:** `components/study-space/study-space.tsx:224-232` (v1 at `:391` already had the guard).
- **Repro:** open the gallery, run "Fullscreen window" from a card, press Esc.
- **Expected:** the topmost overlay (gallery) closes first. **Actual:** the window-capture handler exited fullscreen and `stopPropagation()`ed before the gallery's document-capture listener ran; the gallery stayed open with its toolbar hidden.
- **Root cause:** the v2 key handler omitted the `galleryOpen` check present in the v1 handler.
- **Fix:** same commit — the v2 path honours `options.galleryOpen`. Regression: `tests/study-space-audit-r1-ui.test.tsx`.

## 12. Unicode study queries silently retrieved nothing — MEDIUM

- **Where:** `src/core/library-index.ts:58-59` (also `:147-150,264-267`).
- **Repro:** `rankSections(index, "周期函数")` (or `"café"` / `"semáforos"`) against an index whose titles/headings contain those words.
- **Expected:** matching sections ranked. **Actual:** `[]` — `tokenize` used `/[a-z0-9]+/g`, discarding CJK entirely and fragmenting accented words, so `meaningful()` refused the query. `find_in_library`, the overflow branch of `buildIndexHeader` and Workspace subject inference all lost their signal.
- **Root cause:** ASCII-only tokenizer in an otherwise Unicode-safe retrieval path.
- **Fix:** same commit — tokenizer uses `/[\p{L}\p{N}]+/gu`. Regression: `tests/chat-audit-r1.test.ts`.

## 13. A file title containing `" - "` lost its `fileId` — MEDIUM

- **Where:** `src/core/library-index.ts:124` (contract comment at `:112-117`).
- **Repro:** fold `- Econ - Game Theory (slides) p. 3` through `sanitizeViewContext`, then call `parseViewContextEntries(text, index)` with a file titled `Econ - Game Theory`.
- **Expected:** one entry with that title and its `fileId`. **Actual:** the text was split into `Econ`, `Game Theory` and a stray entry; the title lookup never matched and the open file could be dropped from the capped index header.
- **Root cause:** `/\s-\s(?=[^-])/` treated the separator and an intra-title dash identically.
- **Fix:** same commit — adjacent fragments are greedily re-joined when they form a known index title, and one suffix-stripping rule is shared. Regression: `tests/chat-audit-r1.test.ts`.

## 14. `overviewTarget` always reported `"after"` for partial tab boxes — LOW

- **Where:** `src/core/study-space/overview.ts:163-172`.
- **Repro:** `overviewTarget({x:50,y:10}, [{x:0,w:200,tabs:[{y:0,h:48}]}], 100)` — the documented row-band call shape without `tab.x`/`tab.w`.
- **Expected:** `"before"` in the left half. **Actual:** `"after"`, because the midpoint used `tab.w` (`undefined`) → `NaN` → comparison always false.
- **Root cause:** the full-card fallback (`box.w * 0.15 … 0.85`) was not used for the midpoint.
- **Fix:** same commit — midpoint derived from the effective `(right - left)` band. Regression: `tests/study-space-audit-r1.test.ts`.

## 15. Malformed JSON to the steer route escaped as a 500 — LOW

- **Where:** `app/api/chats/[id]/steer/route.ts:21-26`.
- **Repro:** `POST /api/chats/<valid-id>/steer` with body `{`.
- **Expected:** `400` like every sibling chat route. **Actual:** `request.json()` threw `SyntaxError`, the catch rethrew non-`ChatInputError`, and the framework returned 500.
- **Root cause:** missing `.catch(() => null)` on body parsing.
- **Fix:** same commit — invalid JSON becomes a null body, which `parseUserSteerInput()` rejects with `ChatInputError` (400). Regression: `tests/chat-audit-r1.test.ts`.

## 16. Malformed JSON to `POST /api/chats` created a real session — LOW

- **Where:** `app/api/chats/route.ts:24`.
- **Repro:** `POST /api/chats` with body `{`.
- **Expected:** `400`. **Actual:** the parse error was swallowed as `{}` and a genuine "Untitled session" was created, hiding the client's transport error.
- **Root cause:** `.catch(() => ({}))` conflated "no body" (valid) with "bad body" (invalid).
- **Fix:** same commit — an empty body still creates a default session; malformed JSON and non-object JSON return 400. Regression: `tests/chat-audit-r1.test.ts`.

## Outside my scope

Observed but not changed (different owner/file), listed for the owning lane:

- `scripts/e2e-desktop-serverless.cjs:255` — packaged run stopped at `06-click-today: no RSC payload was fetched`. The captured requests show the nav committed with **no new document** (a soft navigation) but the RSC payloads had already been prefetched by earlier loads, so the harness's "new `.txt` request" assertion produced a false negative. There were no console/page/HTTP/request errors. The script is outside this audit's scope.
- `components/session-core.ts:946-965` vs `:1029-1054` — a failed thinking/"Next" POST leaves its optimistic card in the transcript; rollback is hard-coded to text/answer input kinds.
- `components/image-attachments.tsx:58-63` with `components/chat-image-input.ts:79` — two image batches added in one tick both sample a zero count before decode and can exceed the six-image cap.
- `src/core/input-events.ts:242-248,272-281` — no length ceiling on chat `text`/`thinking` (side questions do cap).
- `app/api/chats/[id]/side-chats/[threadId]/stop/route.ts:9` — unknown chat/thread is reported as 409 rather than 404.
- `next.config.ts:54` — in this worktree `node_modules` is a junction outside the project; `turbopack.root` is widened only for static export, so a plain `next dev` fails to resolve `next/package.json`. The dev server was exercised with `LH_STATIC_EXPORT=1` on port 3104. Config is outside this audit's scope.
