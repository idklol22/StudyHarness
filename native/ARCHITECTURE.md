# Native app architecture (T170 — foundation)

Phase 1 of option 4 in `.swarm/NATIVE-PLAN.md`. This lane builds the shell and
its plumbing; pages are intentionally empty. Everything later lands under a
crate in this workspace — the web app is untouched.

## Crate map

| crate | kind | responsibility |
| --- | --- | --- |
| `lh-core` | lib | Shared types (`Page`, `Look`, `Mode`); the JSON-lines wire structs (`Request`, `Response`, `Message`); the snapshot cache; the pure-Rust theme/motion token mirror. No UI or async dependencies. |
| `lh-client` | lib | Async sidecar client: one supervisor task multiplexes requests by id, applies per-request timeouts, restarts the child, exposes `get_json`, `post_json` and `stream`. |
| `lh-mock-sidecar` | bin | Test/dev sidecar speaking the same protocol (`/api/health`, `/api/settings`, `/api/echo`) so the UI and tests run without the backend. |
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
Electron app uses (`config.ts`); unset, it resolves to `./data`. Shape:

```json
{"version":1,"savedAt":"2026-11-30T12:34:56Z","responses":{"/api/health":{...},"/api/settings":{...},"/api/today":{...},"/api/subjects":{...},"/api/workspace":{...}}}
```

`lh-core::Snapshot::read_sync` ignores missing, corrupt and wrong-version
files. `write_atomic` writes a sibling `.tmp-<pid>` file, `sync_all`s it, then
renames it over the target (with a remove-and-rename fallback for Windows
filesystems that refuse replace). The client refreshes `SNAPSHOT_PATHS` in the
background and writes the result atomically; a failed endpoint keeps its
cached value.

## Theme and motion

`ui/theme.slint` exposes one global, `ThemeTokens`, with four combinations of
Glass/Minimal × light/dark. Values mirror `app/globals.css` (`:root, .dark`)
and `src/core/themes.ts` (`Default Light` through `themeVars`/`deriveTune`);
the pure-Rust mirror and its tests live in `lh-core::theme`. Glass uses a
72%-alpha card surface, Minimal is flat and opaque. Fonts are Inter with
Slint's system-font fallback.

Motion: fast 120 ms, base 200 ms, slow 320 ms, standard easing
`cubic-bezier(0.2, 0.8, 0.2, 1)` (the same curve as `globals.css`). The
selection indicator uses `base`; toggling reduced motion sets every duration
to `0ms`, so changes appear instantly. Page switches have no animation and
every page stays instantiated in the tree.

## Shell details

* Window: initial 1440×900 (set from Rust via `Window::set_size`), minimum
  640×600 (`min-width`/`min-height` in Slint — the compiler forbids declaring
  both a fixed and a minimum size on one `Window`).
* Left rail: Today / Subjects / Workspace / Settings. Click or focus the rail
  and use ↑/↓; Enter/Space accept. The animated indicator slides with the
  `base` motion token. The rail takes focus on startup.
* `App` exposes `dark`, `glass`, `reduced-motion`, the four page captions and
  `snapshot-status` to Rust; `apply_snapshot` derives honest captions from
  cached JSON (no placeholders).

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
* **Real sidecar (CA)** — replace `LH_SIDECAR` with the dispatcher binary; the
  wire format is unchanged (`PROTOCOL.md`), so `lh-client` needs no edits.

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
first event-loop tick; it is the measurement hook used below.

## Measurements (2026-11-30, this machine)

* **Release binary size** — `lh-app.exe`: 9,319,424 bytes (8.89 MiB);
  `lh-mock-sidecar.exe`: 396,800 bytes (0.38 MiB).
* **Cold-start to first frame** — process launch to the first Slint event-loop
  tick (reported as `lh-app: first-frame: N ms`), 20 consecutive release runs
  against the mock sidecar: **median 380 ms**, range 115–2779 ms. The spread is
  dominated by window creation on this shared desktop; the synchronous
  snapshot read itself is a single small file read before `App::new()`.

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
* Reduced motion collapses every duration to `0ms`, not a smaller duration.
* Pages stay "empty but real": a title plus an honest caption derived from the
  cached snapshot; no feature content and no loading indicators.
