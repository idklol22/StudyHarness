BUGS FOUND: 41

# 01-AQC-r1 — Audit round 1: Subjects, study pages, topics, uploads and notes

Scope: `components/study/*`, `app/subjects/*`, `app/api/study/*`, `src/server/study*`,
`src/agent/subagents/study-workers.ts`, the notes editor/reader, PDF viewing and the
3D subjects graph. All 41 bugs below were fixed in the single commit
`fix(audit): Subjects, study pages, topics, uploads and notes round 1 (01-AQC-r1)`.
No `.swarm` file, `components/workspace.tsx`, `native/*` or `src-tauri/*` was touched.
Every new UI test uses linkedom (never jsdom). Each fix has a regression test in
`tests/study-*.test.ts*`, `tests/note-*.test.ts*` or `tests/graph-*.test.ts`.

Verification: `npx tsc --noEmit -p . --incremental false` has no errors outside the
pre-existing `plugins/` typing noise the CHECK filters; the area suite is
**1095 pass, 0 fail**. A throwaway `LH_DATA_DIR` was used for the service tests.
The dev server and packaged Electron could not be driven from this worktree: as in
sibling audit lanes, `next dev` cannot resolve `next/package.json` because
`node_modules` is a junction outside the worktree root, and a full
`npm run desktop:dist:win` is not runnable here; the browser-facing contracts were
exercised through mounted linkedom components with stubbed transports and through
the live service with temp stores instead.

---

## Bug 1 — HIGH — Custom hue slider never sends a write

**Where:** `components/study/subject-color.tsx:92-94` (before the fix).
**Repro:** Open the colour picker, drag "Custom hue" to a new value, release; reload.
**Expected:** the hue is POSTed and persists. **Actual:** no POST; the old colour returns.
**Root cause:** `onChange` updated `value` immediately, then `onPointerUp` called
`commit(value)`; the `next === value` "unchanged swatch" guard was therefore always
true for the slider.
**Fix:** track the last committed hue in a ref, read the slider's DOM value on
`onPointerUp`/`onKeyUp`, and compare against the committed ref. Regression:
`tests/study-color-picker.test.tsx` fires an input + pointerup and asserts the POST body.

## Bug 2 — MEDIUM — A failed colour write is unhandled and leaves a false swatch

**Where:** `components/study/subject-color.tsx:36-51`.
**Repro:** Go offline and pick a swatch, or make the POST return 500.
**Expected:** the failure is visible and the optimistic colour rolls back. **Actual:**
`fetch` had no `catch` (callers used `void commit`), so a network error became an
unhandled rejection; a 5xx did not reject, so `onChanged` ran and the unsaved hue stuck.
**Fix:** check `response.ok`, catch all failures, restore the committed hue and render a
`role="alert"`. Regression: the rollback case in `tests/study-color-picker.test.tsx`.

## Bug 3 — HIGH — A newly added subject is hidden by an older GET

**Where:** `components/study/subject-panel.tsx:40-55` (`useLibrary`).
**Repro:** Load `/subjects`, click `+`, add a subject. **Expected:** the row appears from
the POST response. **Actual:** `useLibrary` rendered `fetched ?? snapshot`; after the
mount GET landed, `writeSnapshot("library", result.library)` could never override
`fetched`, so the new subject appeared only if an unrelated `sources-changed` event
triggered a second GET. The T180 fix had a snapshot-drop effect that was lost when
the T176 and T180 branches were merged.
**Fix:** restore the effect that clears `fetched` when a snapshot commits.
Regression: `tests/study-library-snapshot.test.tsx`.

## Bug 4 — HIGH — A stale map response replaces the current subject's graph

**Where:** `components/study/subject-map.tsx:293-305`.
**Repro:** On `/subjects/s1`, throttle the map API, navigate to `s2`, then let the s1
response land last. **Expected:** s2's graph, fitted. **Actual:** the late closure wrote
`s1` into `map` and `loadedKey`, so the data effect returned at its fit guard and the
page showed s1's nodes with an unfitted camera.
**Fix:** a request-generation ref; a response whose generation is no longer current is
discarded. Regression: the overlapping-request case in `tests/subject-map-zoom.test.ts`.

## Bug 5 — MEDIUM — Fit/zoom loses the camera to a running focus glide

**Where:** `components/study/subject-map.tsx:502-525` (`fit`), `:493-500` (`zoomStep`),
`:481-490` (`refreshFloor`).
**Repro:** Click a node to start the 700 ms focus glide, then press `f` within 700 ms.
**Expected:** the view ends fitted. **Actual:** only the wheel animation was cancelled;
the glide kept writing `applyCamera` every frame and overrode the fit.
**Fix:** one `cancelCameraAnimations()` (wheel + focus + glide) owned by every explicit
camera command; `glideCamera` also cancels a wheel animation. Regression:
`tests/study-map-qc.test.ts`.

## Bug 6 — LOW — Interrupted focus fade jumps to full dim

**Where:** `components/study/subject-map.tsx:420-433` (`fadeFocus`).
**Repro:** Double-click a node within 300 ms (or focus a second node mid fade-out).
**Expected:** the alpha reverses smoothly from where it is. **Actual:** a fresh `start`
made `focusAlpha(now - start, false)` return 1 at t=0 — a full-dim flash.
**Fix:** ramp from `focusAlphaRef.current` to the target over a distance-scaled duration.
Regression: `tests/study-map-qc.test.ts`.

## Bug 7 — LOW — Emoji labels are truncated mid-surrogate

**Where:** `components/study/subject-map-graph.ts:74-76` (`shortLabel`).
**Repro:** A label of ≥13 emoji; `slice(0, 23)` ends on a lone high surrogate.
**Expected:** truncate on a whole character. **Actual:** U+FFFD before the ellipsis.
**Fix:** count Unicode code points with `Array.from`. Regression: `tests/study-map-qc.test.ts`.

## Bug 8 — LOW — WebGL fallback drops the library prop

**Where:** `components/study/knowledge-3d.tsx:325` (`if (noGl) return <SubjectMap />`).
**Repro:** With WebGL unavailable, click an idea that was promoted into a subtopic.
**Expected:** the idea card resolves the redirect to its new topic page. **Actual:** the
fallback map had no `library`, so `topicHref` was undefined.
**Fix:** pass `library={library}`. Regression: `tests/study-qc-misc.test.ts`.

## Bug 9 — LOW — Renderer setup outside the constructor guard; centre timer leak

**Where:** `components/study/knowledge-3d.tsx:239-242`, `:128-134`.
**Repro:** A bad stored tuning makes `setTuning` throw, or rapid centre toggles.
**Expected:** fall back to the 2D map; a newer toggle owns the crossfade timer.
**Actual:** the async init rejected unhandled, leaving a blank host; stale timers could
clear a newer transition and none were cleaned on unmount.
**Fix:** guard `setSettings`/`setTuning` with the same fallback as construction and keep
one cancellable centre timer. Regression: `tests/study-qc-misc.test.ts`.

## Bug 10 — HIGH — Pasting an image into a filed note always fails

**Where:** `components/study/material-reader.tsx:176-189` (`onImagePaste`).
**Repro:** Edit a `.md` note in the reader and paste an image.
**Expected:** the image is stored and embedded. **Actual:** "Could not store that image";
nothing is inserted. The code posted `files` to `/api/study/materials`, which only
accepts PDFs and text, and the URL it built needed `material.phone`, which that route
never sets.
**Fix:** use `/api/study/note-image` with an `image` field and use the returned URL,
matching the note tile. Regression: `tests/note-reader-media.test.tsx`.

## Bug 11 — HIGH — Leaving the reader discards a pending autosave

**Where:** `components/study/material-reader.tsx:103,154-161`.
**Repro:** Edit a note, then click Back within the 600 ms debounce window.
**Expected:** the latest keystrokes persist. **Actual:** the cleanup only called
`clearTimeout`; `saveRef` was assigned but never used, so the edit vanished.
**Fix:** flush the debounced save on unmount via `saveRef.current()`.
Regression: `tests/note-reader-media.test.tsx`.

## Bug 12 — MEDIUM — `AudioPlayer.onError` is a dead prop

**Where:** `components/study/audio-player.tsx:50,187-202`.
**Repro:** A note references a missing audio file.
**Expected:** `NoteContent.AudioToken` shows "File not available." **Actual:** `onError`
was destructured but never wired to the `<audio>` element, so a dead player stayed.
**Fix:** forward the media element's `onError`. Regression: `tests/note-reader-media.test.tsx`.

## Bug 13 — MEDIUM — A failed media token stays failed after the note changes

**Where:** `components/study/note-content.tsx:23-25,57-58`.
**Repro:** Open a note with a broken image, then navigate to one whose image at the same
segment index is valid. **Expected:** the valid image renders. **Actual:** segments are
keyed by index, React reused the token component and its `failed` state.
**Fix:** reset `failed` when `src` changes. Regression: `tests/note-reader-media.test.tsx`.

## Bug 14 — MEDIUM — "Undo ink" removes the wrong stroke

**Where:** `components/study/notes-view.tsx:298`.
**Repro:** Draw on page 1, then page 3, then page 1 again; click Undo ink.
**Expected:** undo the page-1 stroke. **Actual:** `pages.findLast(...)` picked by page order
so the page-3 stroke was removed (`undoStroke` is per page).
**Fix:** remember the page of the most recent `onStroke` in a ref and use it for undo,
falling back to page order after a reload. Regression: `tests/study-notes-undo.test.tsx`.

## Bug 15 — LOW — An unknown stored mark kind crashes the notes view

**Where:** `components/study/notes-geometry.ts:26-51`.
**Repro:** Render a hand-edited/legacy notebook with `mark.kind` this build does not know.
**Expected:** skip that mark. **Actual:** `markShapes` returned `undefined` and the
caller's `.map` threw. **Fix:** a `default: return []` branch.
Regression: `tests/study-notes-undo.test.tsx`.

## Bug 16 — HIGH — Failed "Create notes" publishes an empty default notebook

**Where:** `src/server/study-notes.ts:288,304,307` (route: `app/api/study/notes/route.ts:76-83`).
**Repro:** With no API key, create notes in a subject that already has notes; reload.
**Expected:** the previous default stays. **Actual:** the index entry was committed before
any model work and never removed on failure, so an empty notebook became the default and
hid the learner's real notes.
**Fix:** a catch that removes the index entry and its document when generation fails.
Regression: `tests/study-notes-failure.test.ts` (throwaway `LH_DATA_DIR`).

## Bug 17 — HIGH — Inbox note can be lost by remove-then-add

**Where:** `src/server/study-inbox.ts:118-131`.
**Repro:** While a capture is extracting, delete/rename `Class inbox.md` or make the
re-add fail. **Expected:** the note survives. **Actual:** `removeMaterial` deleted the
stored blob first; a failed `addMaterial` left no note, and the fallback swallowed its
own error. **Fix:** re-point the existing material in place with `editText` and restore
the original text on failure. Regression: `tests/study-backend-qc.test.ts`.

## Bug 18 — HIGH — Legacy note endpoint can corrupt a PDF or filed media material

**Where:** `app/api/study/note/route.ts:44-47`, `src/server/study.ts:456-476`.
**Repro:** `POST /api/study/note {"materialId":"<PDF id>","text":"hello"}`.
**Expected:** 400 "Only notes can have their text edited" (as the newer text route does).
**Actual:** `saveNoteText` re-pointed the material at a text hash while `phone` metadata
survived; the file route then 404'd. **Fix:** guard `kind !== "text"` in `saveNoteText`.
Regression: `tests/study-backend-qc.test.ts`.

## Bug 19 — MEDIUM — Superseded note blobs are never reclaimed

**Where:** `src/server/study.ts:456-476` and `:208-237`.
**Repro:** Create a note, save it several times, delete it.
**Expected:** every unreferenced old hash is removed. **Actual:** each rewrite left its old
stored copy, memory and page images on disk; `sweep()` was never called.
**Fix:** after a rewrite, delete the old hash when no material still references it.
Regression: the two reclaim cases in `tests/study-backend-qc.test.ts`.

## Bug 20 — LOW — `guard()` cannot normalize async errors

**Where:** `src/server/study.ts:90-92,208-209`.
**Repro:** Make `store.saveMaterial` throw a raw fs error inside `editText`.
**Expected:** a `StudyInputError` like every synchronous service method. **Actual:** the
`try/catch` in `guard` never saw the async rejection.
**Fix:** normalize errors inside the async body. Regression: covered by the backend suite.

## Bug 21 — MEDIUM — A missing material leaks the digest running guard

**Where:** `src/server/study-digest-job.ts:41-46`.
**Repro:** Delete a file immediately after `understand-material`; the async body sees no
material. **Expected:** the guard is released. **Actual:** `if (!first) return` ran before
the `try/finally` that calls `running.delete`, so all later retries were silently skipped.
**Fix:** release on the early return and add a `.catch` on the IIFE.
Regression: `tests/study-backend-qc.test.ts`.

## Bug 22 — MEDIUM — Model-supplied page numbers trusted in material memory

**Where:** `src/server/study-reading.ts:56-58`, `src/agent/subagents/study-workers.ts:74`.
**Repro:** A reader submit returns `pages:[{n:999,...}]` for a 6-page batch.
**Expected:** ignore facts about pages it was not shown. **Actual:** `recordBatch` wrote
`pages[999]` and marked it read forever, so fabricated content poisoned note context.
**Fix:** a pure `withinBatch()` filter for pages, TOC and figures.
Regression: `tests/study-backend-qc.test.ts`.

## Bug 23 — MEDIUM — Concurrent context refreshes overwrite each other

**Where:** `src/server/study-context.ts:22-41`.
**Repro:** Upload two files into one subject in quick succession.
**Expected:** both updates are folded in. **Actual:** both read the same `current`,
awaited the model, then wrote the whole document; the later write discarded the earlier.
**Fix:** serialize per-scope writes with a promise queue and re-read inside it.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 24 — MEDIUM — The subject Board paints a skeleton

**Where:** `components/study/subject-board.tsx:65,129-137`.
**Repro:** Open the Board tab, offline or on first paint.
**Expected:** topic names from cached data, never a wait frame (DECISIONS "no loading states").
**Actual:** three placeholder boxes on every mount; unlike `CardsPanel`, no snapshot seed.
**Fix:** seed from the shared `cards:*` snapshot with a keyed fetched value and render the
honest topic-only board on a cold miss. Regression: `tests/study-board-firstpaint.test.ts`.

## Bug 25 — MEDIUM — "Edit details" closes before saving

**Where:** `components/study/files-table.tsx:100-110`.
**Repro:** Change fields, make the POST fail, submit.
**Expected:** the draft stays with an error. **Actual:** `onDone()` closed the form before
the request, so every typed field was lost. **Fix:** close only after a successful result
and report failures through the message area. Regression: `tests/study-qc-misc.test.ts`.

## Bug 26 — MEDIUM — Sidebar actions swallow errors and discard the draft

**Where:** `components/study/subject-panel.tsx:133-139,469,488-496`.
**Repro:** Make `create-subject`/`create-topic`/`accept-suggestion` fail; type a name.
**Expected:** an error and the inline input still open. **Actual:** `act` caught fetch
errors into `{}` and never checked `response.ok`; `done()` then cleared `adding` as if
the write succeeded. **Fix:** return a failure string, only close on success, and show an
inline `role="alert"`. Regression: `tests/study-qc-misc.test.ts`.

## Bug 27 — MEDIUM — Create-subject failure is silent on `/subjects`

**Where:** `components/study/subjects-overview.tsx:362-371`.
**Repro:** Go offline, add a subject. **Expected:** visible feedback. **Actual:**
`if (!result.ok) return;` kept the form open but rendered no message.
**Fix:** keep the error in state and render it beside the form.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 28 — LOW — Double-clicking "Study Due" creates two chats

**Where:** `components/study/cards-panel.tsx:136-142,150`.
**Repro:** Double-click a study mode. **Expected:** one practice chat. **Actual:** each
call built a fresh `SessionStarter`, defeating its identity dedup, and buttons were never
disabled. **Fix:** a ref guard plus `disabled`/`aria-busy`.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 29 — LOW — Double Enter creates duplicate topics

**Where:** `components/study/topic-tree.tsx:150-157`.
**Repro:** Press Enter twice quickly in a new-topic input. **Actual:** two POSTs; the
server does not dedupe topic names. **Fix:** an in-flight ref guard.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 30 — LOW — The subject page allows a second concurrent upload

**Where:** `components/study/subject-page.tsx:146-161,221`.
**Repro:** While an upload runs, click "Add files" again. **Actual:** two uploads run and
each commits its own library response. **Fix:** guard `upload` with `busy` and disable the
header button. Regression: `tests/study-qc-misc.test.ts`.

## Bug 31 — MEDIUM — Hash-derived tab state mismatches hydration

**Where:** `components/study/subject-page.tsx:71`, `components/study/scope-page.tsx:79`.
**Repro:** Open `/subjects/s1#flashcards` directly in the static export.
**Expected:** the prerendered shell and the client's first render agree.
**Actual:** the `useState` initializer read `window.location.hash` on the client but the
fallback on the server, producing a hydration mismatch.
**Fix:** capture the hash at module scope, render the fallback first, and apply the hash
in a mount effect (ScopeTabs then syncs it back). Regression: `tests/study-qc-misc.test.ts`.

## Bug 32 — LOW — The 2D subject map has no snapshot-backed first paint

**Where:** `components/study/subject-map.tsx:204,293-305`.
**Repro:** Reload a subject page offline. **Expected:** the last map on the device.
**Actual:** empty canvas and "Could not load your subjects." (`Knowledge3D` already did
this). **Fix:** read/write the shared `STUDY_MAP_SNAPSHOT_KEY`.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 33 — LOW — ImageViewer can be left in a stuck drag

**Where:** `components/study/image-viewer.tsx:69-83`.
**Repro:** Zoom in, start dragging, release outside the window / `pointercancel`.
**Actual:** `drag.current` stays set and later mouse moves pan without a held button.
**Fix:** clear on `onPointerCancel` and `onLostPointerCapture`.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 34 — LOW — Idea overlay Escape only works from inside the overlay

**Where:** `components/study/subject-idea-overlay.tsx:17-25`.
**Repro:** Click an idea on the map (focus stays on the node), press Escape.
**Actual:** the overlay stays open; its `onKeyDown` never receives the event.
**Fix:** a window `keydown` listener. Regression: `tests/study-qc-misc.test.ts`.

## Bug 35 — LOW — `?format=text` answers empty for an unextracted page

**Where:** `app/api/study/pages/[materialId]/[page]/route.ts:13-15`.
**Repro:** A PDF page whose text extraction was interrupted; request its text.
**Expected:** fetch it from the PDF on demand. **Actual:** `{"text":""}` forever.
**Fix:** use `study.lookupPages`, which fetches and remembers missing pages.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 36 — LOW — Material byte route lacks sandbox headers and echoes raw errors

**Where:** `app/api/study/materials/[materialId]/file/route.ts:25-35`.
**Repro:** Serve an uploaded PDF from `app://`; trigger a non-input error.
**Expected:** the same `sandbox`/`nosniff` hardening as the media/photos routes and a
generic client error. **Actual:** inline PDF in the app origin and a raw error message
that can contain the data-dir path. **Fix:** add the shared headers and stop echoing
non-input messages. Regression: `tests/study-qc-misc.test.ts`.

## Bug 37 — LOW — A foreign `cardTopicId` silently files a card under General

**Where:** `src/server/study-cards.ts:36`.
**Repro:** POST `{action:"add", subjectId, cardTopicId:"<another subject's topic>"}`.
**Expected:** 400. **Actual:** `?? all[0]` quietly wrote the card to the subject's General
set. **Fix:** throw when the requested topic is not in the scope.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 38 — LOW — A text note containing `%PDF-` is misclassified as a PDF

**Where:** `src/server/study.ts:320`.
**Repro:** Upload a `.md` note whose first 1 KB mentions `%PDF-`.
**Expected:** a text material. **Actual:** the PDF reader was invoked and the upload
failed. **Fix:** let a text extension win over the magic-header heuristic.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 39 — MEDIUM — File removal has no confirmation

**Where:** `components/study/files-table.tsx:301`.
**Repro:** Open a file's ⋯ menu and click Remove. **Expected:** an explicit confirmation,
as for subject/topic deletion. **Actual:** the POST ran immediately and could delete the
stored copy irreversibly. **Fix:** a `confirm()` in `actAndClose` for `remove-material`.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 40 — MEDIUM — JSON write routes trust the client's Content-Length

**Where:** `app/api/study/notes/route.ts:16,55-56`, `app/api/study/cards/route.ts:23-24`.
**Repro:** POST with no/lying `content-length` and a huge body. **Expected:** a streamed
byte cap (as `materials/[materialId]/text` does). **Actual:** `Number(null) === 0` passed
the only check and `request.json()` buffered everything.
**Fix:** use the existing `readBoundedJson` helper in both routes.
Regression: `tests/study-qc-misc.test.ts`.

## Bug 41 — MEDIUM — Bulk suggestion accept never seeds topic context

**Where:** `app/api/study/library/route.ts:122-125`, `src/core/study/ideas.ts:228-239`.
**Repro:** Upload files that generate suggestions, then "accept all".
**Expected:** the same post-accept context seeding as a single accept. **Actual:** only
single accept called `seedAcceptedTopics`; the bulk branch returned early.
**Fix:** return the accepted records from `acceptAllSuggestions` and seed them.
Regression: `tests/study-qc-misc.test.ts`.

## Outside my scope

* `components/workspace.tsx` was not reviewed or edited (owner file).
* `native/*` and `src-tauri/*` were not touched.
* `components/study-space/tiles/*` and `components/host-markdown.tsx` were read as
  reference material for the notes editor, not modified.
* `src/lib/snapshot-cache.ts` and `src/lib/use-snapshot.ts` were read but not changed;
  the snapshot-shadowing bug was fixed at its consumer (`useLibrary`), matching the T180
  contract.
* Lower-confidence observations not counted as bugs here: the context picker's Tab
  cycling between its two columns is a documented keyboard shortcut with Enter/Ctrl+Enter
  and Escape exits; the slide modal relies on the shared interaction-layer focus handling;
  the per-frame label candidate list on the 2D map is rebuilt each frame but measured
  keyboard/pointer behaviour is correct. These were deliberately left unchanged rather
  than reported as invented defects.
