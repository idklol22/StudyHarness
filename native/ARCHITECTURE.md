# Native app architecture (T170 — foundation)

Phase 1 of option 4 in `.swarm/NATIVE-PLAN.md`. This lane builds the shell and
its plumbing; pages are intentionally empty. Everything later lands under a
crate in this workspace — the web app is untouched.

## Crate map

| crate | kind | responsibility |
| --- | --- | --- |
| `lh-core` | lib | Shared types (`Page`, `Look`, `Mode`); the JSON-lines wire structs (`Request`, `Response`, `Message`); the snapshot cache; the pure-Rust theme/motion token mirror. No UI or async dependencies. |
| `lh-client` | lib | Async sidecar client: one supervisor task multiplexes requests by id, applies per-request timeouts, restarts the child, exposes `get_json`, `post_json` and `stream`. |
| `lh-mock-sidecar` | bin | Test/dev sidecar speaking the same protocol: every `SNAPSHOT_PATHS` endpoint with representative JSON, plus `/api/echo`, so the UI and tests run without the backend. |
| `lh-app` | bin | Slint shell, compiled with `slint-build` from `ui/*.slint`; owns the event loop and starts the Tokio runtime thread. |

Pinned direct dependencies: Slint 1.19.1 (`backend-winit` + `renderer-femtovg`,
no Skia, no MSVC), Tokio 1.54.1, serde 1.0.229, serde_json 1.0.154, futures
0.3.34, bytes 1.12.2, base64 0.22.1, thiserror 2.0.21. `native/Cargo.lock`
commits the full resolution. `[profile.release]` uses `opt-level = 3`, `lto`,
`codegen-units = 1` and `strip`.

## Threading model

* **Slint/UI thread** — `lh-app::main`. Reads the snapshot synchronously,
  constructs the window, sets the first-frame properties, then runs the event
  loop. All UI work stays here.
* **Tokio thread(s)** — a dedicated `std::thread` builds a multi-thread Tokio
  runtime. The sidecar supervisor task, child process I/O and background
  refresh live there. It does not touch Slint objects.
* **Crossing back** — background results are applied with
  `slint::invoke_from_event_loop`, which queues a closure onto the UI thread.
  The runtime stays alive with `std::future::pending()`, keeping the sidecar
  alive for later phases.

No page ever shows a spinner, skeleton or blank panel: the snapshot is read
before `App::new()`/`app.run()`, and refresh failures only leave the previous
cached value in place (DECISIONS.md, "No loading states").

## Snapshot cache

`<data-dir>/native/snapshot.json`, with `LH_DATA_DIR` as the same seam the
Electron app uses (`config.ts`). Unset, the default walks up from
`std::env::current_exe()` to the checkout root (the directory with both
`native/Cargo.toml` and `config.ts`) and uses `<repo>/data`. Because this
workspace's shared target dir is outside the checkout, a second anchor at the
compile-time source directory is consulted when the executable path has no
markers. Packaged builds without either marker use `data` beside the
executable. The previous
`./data` depended on the current working directory, so a native app launched
from elsewhere could not find the snapshot; `data_dir` now has unit tests for
both resolution paths. Shape:

```json
{"version":1,"savedAt":"2026-11-30T12:34:56Z","responses":{"/api/health":{...},"/api/settings":{...},"/api/today":{...},"/api/subjects":{...},"/api/workspace":{...}}}
```

`lh-core::Snapshot::read_sync` ignores missing, corrupt and wrong-version
files. `write_atomic` writes a sibling `.tmp-<pid>` file, `sync_all`s it, then
renames it over the target (with a remove-and-rename fallback for Windows
filesystems that refuse replace). The client refreshes `SNAPSHOT_PATHS` in the
background and writes the result atomically; a failed endpoint keeps its
cached value. Cache keys stay stable across backends; `lh_core::model::
snapshot_route` maps them to real dispatcher routes for the refresh and the
real-sidecar test: health → `/api/themes`, subjects → `/api/study/library`,
workspace → `/api/graph` (settings and today use their own routes).

## Theme and motion

`ui/theme.slint` exposes one global, `ThemeTokens`, with four combinations of
Glass/Minimal × light/dark. Values mirror `app/globals.css` (`:root, .dark`)
and `src/core/themes.ts` (`Default Light` through `themeVars`/`deriveTune`);
the pure-Rust mirror and its tests live in `lh-core::theme`. A test in
`lh-app/tests/theme_parity.rs` parses `ui/theme.slint` and compares every
colour, duration, font and easing literal with the Rust mirror, so a restyle
cannot silently update only one copy. Glass uses a 72%-alpha card surface,
Minimal is flat and opaque. Fonts are Inter with Slint's system-font fallback.

**Fidelity gap (documented, not fixed here):** Slint's femtovg renderer has no
`backdrop-filter`, so Glass is only the translucent card fill. The web app's
glass tile also applies `blur(14px) saturate(1.15)` in
`app/globals.css:801-811`; matching that needs a shader or a composited
underlay in a later phase.

Motion: fast 120 ms, base 200 ms, slow 320 ms, standard easing
`cubic-bezier(0.2, 0.8, 0.2, 1)` (the same curve as `globals.css`). The
selection indicator uses `base`; toggling reduced motion sets every duration
to `0ms`, so changes appear instantly. Page switches have no animation and
every page stays instantiated in the tree.

## Shell details

* Window: initial 1440×900 (set from Rust via `Window::set_size`), minimum
  640×600 (`min-width`/`min-height` in Slint — the compiler forbids declaring
  both a fixed and a minimum size on one `Window`).
* Left rail: Today / Subjects / Workspace / Settings. Every row is its own
  `FocusScope`, so Tab reaches it and Enter/Space selects it; ↑/↓ move focus
  and selection together. Each row owns an indicator rectangle that fades in
  with the `base` motion token when selected — no font-metric-derived offsets.
  The selected row takes focus on startup.
* Settings is a real page with three keyboard-reachable toggles (Glass,
  Dark mode, Reduced motion) wired to the public theme functions; hidden
  pages disable their focus scopes so Tab cannot reach them.
* `App` exposes `dark`, `glass`, `reduced-motion`, the four page captions and
  `snapshot-status` to Rust; `apply_snapshot` derives honest captions from
  the real dispatcher shapes (Today's date and task count, the settings
  envelope's source, library subjects, graph nodes, the theme catalog).
  Settings resolve from `GET /api/settings` with the web's factory defaults,
  the catalog's theme mode, and the OS reduced-motion preference. The status
  line is bottom-anchored (`parent.height - 44px`), so it stays visible at
  1440×900 and at the 640×600 minimum; `lh-app/tests/layout.rs` guards that
  geometry. A locked data dir is shown in those same window properties (the
  App is constructed before the lock is acquired), never only on stderr.

## Sidecar transport (T171)

`electron/backend/stdio-host.ts` is a thin JSON-lines adapter around CA's
`dispatch`: one compact request line → one web `Request` at `http://lh.local`
→ one response line, or `{id, chunk}` base64 lines and a final `{id, end:true}`
for `text/event-stream` bodies. Chunks are written as they arrive; requests
are multiplexed concurrently by id and stdout writes are serialized one frame
per line. Logs go to stderr only, and malformed lines return a `400` error
frame instead of killing child or connection. The Rust supervisor sees the
same protocol as the mock, so no client wire changes were needed.

## How later phases plug in

* **Graph underlay (phase 5)** — add `lh-graph` and draw behind the Slint
  window on the same OpenGL context, or composite a Slint `Texture`; the
  snapshot already carries graph data via `SNAPSHOT_PATHS`.
* **Markdown / notes (phase 3)** — add `lh-md` (pulldown-cmark → Slint
  elements). It consumes `lh-core` shared types and renders into the Subjects
  page's `PageFrame`, which is already instantiated.
* **PDF (phase 3)** — add `lh-pdf` (pdfium-render) with page images fed to a
  Slint `Image`; keep decode work off the UI thread and hand frames back via
  `invoke_from_event_loop`.
* **Workspace (phase 4)** — port the pure state in `src/core/study-space`
  (`layout.ts`, `grid.ts`, `fill.ts`, `shortcuts.ts`, `dnd.ts`, `geometry.ts`)
  into `lh-core`, with its pure tests ported too; the Workspace `PageFrame` is
  the mount point. Snapshot path `/api/workspace` already reserves its state.
* **Real sidecar (T171)** — done. `scripts/build-sidecar.mjs` bundles
  `electron/backend/stdio-host.ts` together with CA's `dispatch.ts` (all 74
  handlers) into one ESM file, then wraps it with Node's SEA
  (`node --experimental-sea-config` + postject) as
  `native/dist/lh-sidecar.exe`; runtime assets are copied beside it. The
  wire format is unchanged (`PROTOCOL.md`). `lh-client::launch` resolves the
  executable (`LH_SIDECAR`, else `lh-sidecar` beside the app, else the mock),
  passes the shared `LH_DATA_DIR`/`LH_AUTH_FILE` seam and a fresh per-launch
  desktop capability token through the child's **environment only**; the
  host turns that token into the trusted-client header on each Request. Both
  apps take the same `<data-dir>/.lh-data.lock` before writing (Electron in
  `backend/host.cjs`, native in `DataDirLock`), with a clear fatal message
  when the other app owns it and one reclaim of a stale lock. No UI file
  changed for this lane.

## Build / run / test

```powershell
$env:CARGO_TARGET_DIR='C:/Users/wadhw/OneDrive/Documents/code/LearnHarness/.cargo-target-native'

# Tests (the CHECK command)
cargo +stable-x86_64-pc-windows-gnu test --manifest-path native/Cargo.toml

# Run the shell against the mock sidecar
cargo +stable-x86_64-pc-windows-gnu build --manifest-path native/Cargo.toml -p lh-app -p lh-mock-sidecar
$env:LH_SIDECAR="$env:CARGO_TARGET_DIR/x86_64-pc-windows-gnu/debug/lh-mock-sidecar.exe"
cargo +stable-x86_64-pc-windows-gnu run --manifest-path native/Cargo.toml -p lh-app

# Release
cargo +stable-x86_64-pc-windows-gnu build --release --manifest-path native/Cargo.toml -p lh-app -p lh-mock-sidecar
```

`LH_NATIVE_EXIT_AFTER_FIRST_FRAME=1` makes the release binary quit after its
first *rendered* frame (`RenderingState::AfterRendering`); it is the
measurement hook used below. If a renderer does not support notifiers, the
binary falls back to a timer and labels the metric `first-event-loop-tick`
instead of claiming a frame was drawn.

## Measurements (2026-11-30, this machine)

* **Release binary size** — `lh-app.exe`: 9,352,704 bytes (8.92 MiB);
  `lh-mock-sidecar.exe`: 396,800 bytes (0.38 MiB).
* **Cold start to first frame** — process launch to the first *rendered* frame
  (the `AfterRendering` notifier, reported as `lh-app: first-frame: N ms`),
  10 consecutive release runs against the mock sidecar launched from a
  directory outside the checkout: **median 241 ms**, range 224–286 ms. The
  previous 380 ms figure measured the first event-loop tick, before any frame
  was drawn. Those runs also confirmed the snapshot is written to
  `<repo>/data/native/snapshot.json` (not the launch directory) and contains
  all five `SNAPSHOT_PATHS` with non-empty captions.

## T172 — Today screen and Settings

Phase 2's first lane adds the real Today and Settings surfaces without touching
the web app (`components/workspace.tsx` is untouched). All new UI lives in
`ui/today.slint` and `ui/settings.slint`; `app.slint` only imports them and
swaps two page instances. Both panels publish a Slint global (`TodayState`,
`SettingsState`) so Rust can paint and receive actions without aliasing dozens
of properties through the shell.

* `lh-core::fixtures` is the single source of representative JSON for every
  endpoint below. `lh-mock-sidecar` returns those bytes; `lh-core`'s tests
  decode the same constants, so a fixture cannot drift from the view models.
* `lh-core::today` holds the serde shapes, the pure task reducer
  (`TaskState`: add/toggle/delete/rollback/rebase), the Monday-first 42-cell
  calendar and the widget list. `lh-core::settings` holds the settings
  diff/save (`SettingsDraft`), catalog decoders and length-only key masking.
* `SNAPSHOT_PATHS` now also covers `/api/settings/prompts`,
  `/api/today/widget-pictures`, `/api/usage`, `/api/keys`, `/api/themes` and
  `/api/models`. The first frame paints from these cached responses; the
  background refresh keeps any cached value that fails and paints quietly.
* Every write is optimistic: `lh-app/src/view.rs` applies the reducer change
  immediately, sends it through `lh-client` on the Tokio handle, and rolls the
  change back by id if the sidecar rejects it. Settings write one whole section
  per click; a late acknowledgement becomes the new baseline.
* Keys only exist as an in-memory `KeyDraft` on their way to `PUT /api/keys/:id`.
  Its `Debug` prints the mask, the status rows are rebuilt from length alone,
  and neither the client nor the mock sidecar logs a key value.

Documented assumptions (the interactive design-question tool was unavailable):

* The web API has no delete route for Today tasks. The native app extends the
  same JSON-lines protocol with `DELETE /api/today/tasks/:id`, implemented in
  the mock sidecar, so delete is optimistic and rollback works like add/tick.
* The fixtures include a `reducedMotion` appearance flag (the web record does
  not persist it) and a top-level `status` caption per endpoint, so the shell's
  honest captions keep working. Unknown fields are ignored by the decoders.
* Data-backed widgets (readiness, cards due, next exam, continue, least read,
  date, focus timer, usage and pictures) render natively. The canvas/game/router
  tiles (map, pond, swirl, clouds, dino, notes, rain) render as a tidy
  "Open in web" tile, never an error.

## T179 — streaming chat and the 3D knowledge graph

The fifth native lane adds two features without touching the web app (`components/workspace.tsx`
is untouched). All new UI lives in `ui/chat.slint` and `ui/graph.slint`; `app.slint` gains
imports/re-exports, two page instances and one `visible` binding, while `main.rs` adds the
module declarations, one stream channel and one composed rendering notifier.

### Crates

| crate | responsibility |
| --- | --- |
| `lh-chat` | Pure chat model: `GET /api/chats` summaries, native agent message decoding, incremental SSE decoder, `StreamAssembler` (full partial messages replace by slot, stop/cancel keeps the partial), and a Rust port of the web's Workspace subject inference. |
| `lh-graph` | Pure `layout`/`camera`/`model` modules (tree layout, fit frame, 700 ms ease-in-out glide, 0.5775-speed idle rotation with a 3 s drag pause and 600 ms ramp) plus a `gl` renderer on Slint's femtovg OpenGL context, drawn with `glow`. |

### Chat wire

A send follows the web exactly: `POST /api/chat` with `{chatId, input:{type:"text",text},
viewContext?,viewSubjects?}` only acknowledges; every reply then arrives on
`GET /api/chats/:id/stream` as SSE. `lh-client::stream_method` reads that GET stream over the
same `{id,chunk}` frames as any other stream. Each `message_update` carries the FULL partial
assistant message, so the assembler replaces the slot instead of concatenating deltas — the
same contract as `components/session-core.ts`. Stop generation posts
`{kind:"turn",id:chatId}` to `/api/activity/abort`; the partial answer is kept and marked
stopped, and late stream events are ignored. Assistant Markdown is parsed with `lh-md` and
rendered as styled Slint runs; user text stays plain, as in the web.

Subject chips mirror the web chat tile: an "All subjects (clear)" chip plus one per library
subject; choosing one writes `PUT /api/chats/:id/placement`. Workspace chats (`workspace:true`)
never ask for a subject: the server infers it at turn admission from the open tiles and the
question, and the chip shows the resulting placement. The pure inference and its precedence
rules live in `lh-chat` and carry the open subject ids in `viewSubjects`.

### Graph underlay

The graph paints from `GET /api/study/map` (now in `SNAPSHOT_PATHS`), folded into the same
subject → topic → idea tree the web's `knowledgeGraph(map, links)` builds: subject hubs,
topic/idea children, explicit parents, anchors and interconnections. `lh-graph` ports the
web's fit-frame maths (8% Study margin, 40-unit radius floor), per-kind focus distances and
the 700 ms cubic easing; the renderer orbits with drag, zooms with the wheel, focuses a
subject cluster on the first click and opens that subject on the second, and auto-rotates at
the web's speed, paused only by a drag for exactly 3 s (then ramped over 600 ms). The
3D/List toggle swaps the graph for the existing 2D subjects list.

Slint permits only one rendering notifier per window, so the existing first-frame metric and
the graph underlay share it: `main.rs` calls `graph::notify` from the same callback. The
renderer is created in `RenderingSetup` from `GraphicsAPI::NativeOpenGL`'s proc-address loader
(the femtovg context), draws in `BeforeRendering`, and saves/restores viewport, program,
VAO, array buffer and blend state so the following femtovg pass is unchanged. A 16 ms timer
drives redraws while something animates; idle is zero work.

### Assumptions (the interactive design-question tool was unavailable)

* The chat view opens as an overlay over the current page, keeping the four rail items; the
  Workspace tile is exported (`ChatTile`) so lane NG can also mount it in its own layout.
* `/api/study/map` is the graph source because it carries the subject/topic hierarchy and
  per-subject hues; `/api/graph` remains the cached `/api/workspace` snapshot slot.
* GL state is restored rather than wrapped in a second context, so no MSVC, prebuilt Skia or
  new system dependency is introduced — GNU toolchain only, as in the rest of the workspace.

## Phase-1 assumptions (documented, not guessed at implementation time)

The interactive design-question tool was unavailable in this lane, so these
choices were made and are recorded here for the owner to overrule:

* Snapshot location/shape: `<data-dir>/native/snapshot.json` with a versioned
  envelope keyed by request path (version mismatch → ignored).
* Wire details: numeric `id`, string→string `headers`, raw UTF-8 `body`,
  base64 `chunk`; non-2xx is an error to the caller; an interrupted non-stream
  request is retried on the replacement child (up to three attempts).
* Sidecar discovery: `LH_SIDECAR` executable, defaulting to
  `lh-mock-sidecar`; optional `LH_SIDECAR_ARGS`.
* Reduced motion collapses every duration to `0ms`, not a smaller duration;
  it is driven by `/api/settings` on startup and can also be toggled on the
  Settings page (the public theme functions are used by those controls).
* Pages stay "empty but real": a title plus an honest caption derived from the
  cached snapshot (Settings adds the three minimal theme toggles); no feature
  content and no loading indicators.

## T178 — Workspace UI on the Rust layout engine

Phase 4's native Workspace replaces the placeholder page with a real
`ui/workspace.slint` + `lh-app/src/workspace.rs`, both owned by this lane.
`app.slint` gains one import and one page swap; `main.rs` adds `mod workspace`,
three calls (`install`, `wire`, and a repaint inside `apply_snapshot`) and no
shell geometry changes. `components/workspace.tsx` is untouched.

* **Paint inputs** come from `<data-dir>/native/settings.json` (layout and
  shortcut bindings) plus the lh-core snapshot (subject folders, materials and
  cached note pages). Both are read synchronously before the first frame; a
  quiet refresh only repaints from the snapshot, so no loading state exists.
* **Strip geometry** is measured once by `lh_app::workspace::measure` from the
  pure reducer: `rows_of` + `fill_strip_widths` (half-width default, 240px
  floor, horizontal scroll), stacked `TabGroup`s with 34px title bars and
  28px Chrome-style tab strips, and `overview::overview_boxes` for the zoomed
  card stage. The same rectangles feed `dnd::DndGeometry`, so the painted
  feedback and the applied drop always agree.
* **Pointer DnD** maps `TouchArea.mouse-x/y` to a `Point`, classifies it with
  `dnd::drop_target_at`, paints `DndTarget` markers (120px expanded gap, 2px
  tab insertion line, top/bottom stack halves, row edges) and commits with
  `dnd::apply_drop`. Column edges use `width_from_pointer`,
  `width_from_left_pointer` and `width_from_free_pointer`; stacked groups use
  `resize_group_heights`. Every mutation goes through `layout::apply` on the
  active workflow and is persisted immediately.
* **Shortcuts** use `shortcut_map::resolve_workspace_shortcut` for the tiling
  chords and `shortcuts::study_space_shortcut_action` for the gallery, with
  custom `{actionId: binding}` overrides honored on both paths. `Ctrl+/`
  toggles a searchable gallery; rebinding captures the next key, rejects
  conflicts and writes the overrides to the native settings file.
* **Tiles** host the real Markdown note renderer (`lh-md`) for `note` tiles.
  PDF, slides, chat and generated tiles are tidy tiles naming their kind:
  NF (PDF) and NH (chat) are not merged into this branch. The seams are
  already kind-dispatched, so those renderers can be hosted without changing
  the strip or the reducer.
* **Import** is a toolbar menu action with two inputs: pasted JSON or a file
  path. Both feed `workflows::parse_workflow_state`, the exact reader for the
  web's `lh.studyspace.v2` root (v1 grids are migrated in place); invalid
  input leaves the current layout untouched.

Documented assumptions (the interactive design-question tool was unavailable):

* The app had no native settings file of its own — settings writes go through
  the sidecar to the shared `data/settings.json`. T178 therefore creates
  `<data-dir>/native/settings.json`, version 1, with a namespaced
  `{"workspace":{"workflow":<v2 root>,"shortcuts":{...}}}` section. It never
  touches the shared file and keeps the web's exact v2 bytes inside.
* Only Markdown/notes can be a real hosted view on this branch, so other
  kinds use the "… opens here" tile rather than an error or an empty panel.
* Drag geometry is captured at drag start from the current viewport width; a
  scroll during a drag does not re-measure the strip, matching the reducer's
  pure `DndGeometry` input.

## T177 — notes editor and PDF viewer

New UI lives in `ui/notes.slint` (editor, slash menu, new/rename/delete dialog)
and `ui/pdf.slint` (viewer); new Rust modules are `lh-app/src/notes.rs` and
`lh-app/src/pdf_view.rs`. `app.slint`/`main.rs` gain only import/overlay/wiring
lines, `study.slint` gains one click callback per rendered block, one file-tools
instance and a live Edit button. `components/workspace.tsx` is untouched.

The interactive design-question tool was unavailable in this lane, so these
choices are recorded for the owner to overrule:

* **Save route.** Autosave uses `POST /api/study/materials/:id/text` with
  `{text}` — the route the web Markdown reader uses — debounced 600 ms. Note
  creation uses `POST /api/study/note {action:"create", …}`, rename uses
  `POST /api/study/library {action:"set-meta", meta:{title}}` (the web has no
  rename-material route; `meta.title` is the web's display title), and delete
  uses `{action:"remove-material"}`. The web's `noteSaveDecision` is mirrored
  as a pure guard in `lh_md::editor`: no write before load, no blank overwrite
  without an explicit clear (which carries an undo baseline).
* **Editor surface.** One Slint `TextEdit` holds the whole document; clicking a
  rendered block opens it with that block's raw Markdown and the caret at its
  start. Enter splits, Backspace at offset 0 merges with the previous block.
  Slint's `TextEdit` exposes selection state but not byte offsets, so keyboard
  navigation is tracked in the Slint component and converted to byte offsets
  in Rust for Ctrl+B/I/K; a mouse-only selection wraps the whole block.
* **PDF bytes.** The managed copy is read from the shared data dir
  (`<data-dir>/study/materials/<sha256>.pdf`), the same file the web route
  streams. The JSON-lines transport carries UTF-8 text, so sending binary
  through it would corrupt the PDF; the mock sidecar additionally streams a
  real sample PDF for offline tests.
* **PDFium.** `pdfium-render` 0.9.6 binds `pdfium_8125` at runtime via
  `libloading` — no MSVC import library and no prebuilt Skia. The DLL is not
  committed: `scripts/fetch-pdfium.ps1` downloads and verifies the pinned
  bblanchon `pdfium-win-x64.tgz`; `LH_PDFIUM` or a copy beside the exe also
  works. Without it the viewer paints a "PDF engine missing" tile, never a
  spinner. A GNU-built Rust exe can load the C-ABI DLL because the boundary is
  the C ABI, not a compiler-specific Rust/CRT one.
* **Rendering.** One background thread owns pdfium and a 12-page LRU of raw
  RGBA frames; only the current page and its neighbours are rendered. Frames
  are converted to `slint::Image` on the UI thread. Zoom/fit maths mirror
  `lib/reader-zoom.ts` exactly.
* **Theme.** Every new surface reads `ThemeTokens`; Glass/Minimal and
  light/dark are inherited from the shell with no second token copy.
