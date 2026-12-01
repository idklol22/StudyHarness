//! Native shell entry point: paint the snapshot synchronously, then refresh
//! it in the background through the sidecar. All UI updates go back to the
//! Slint event loop with `slint::invoke_from_event_loop`.

use futures::StreamExt;
use lh_client::launch::{self, DataDirLock, LaunchError};
use lh_client::SidecarClient;
use lh_core::model::{snapshot_route, Look, Mode, SNAPSHOT_PATHS, SNAPSHOT_VERSION};
use lh_core::{data_dir, Snapshot};
use serde_json::Value;
use std::cell::Cell;
use std::time::{Duration, Instant};

mod study;
// T178: the Workspace page owns its layout and persistence; the shell only
// installs it, paints it from the snapshot and wires its callbacks.
mod workspace;
mod notes;
mod pdf_view;
mod chat;
mod graph;

slint::include_modules!();

mod view;

fn main() -> Result<(), slint::PlatformError> {
    let started = Instant::now();

    // The window exists even when startup fails: the "no loading states" rule
    // (swarm/DECISIONS.md) also forbids a double-clicked .exe that paints
    // nothing. Construct App before acquiring the lock so the failure path can
    // put its reason on screen and still enter the event loop.
    let app = App::new()?;
    app.window().set_size(slint::LogicalSize::new(1440.0, 900.0));

    // Electron and native must never write the same library at once. Acquire
    // the shared lock before reading anything; a clear message is the whole
    // failure path (never a spinner or a blank window).
    let data_dir = data_dir();
    let lock = match DataDirLock::acquire(&data_dir) {
        Ok(lock) => lock,
        Err(error) => {
            eprintln!("lh-app: {error}");
            let message = lock_message(&error);
            apply_visible_message(&app, &message);
            return app.run();
        }
    };

    // Synchronous read: the very first frame already shows cached content.
    let snapshot = Snapshot::read_sync(&data_dir);
    if let Some(snapshot) = snapshot.clone() {
        // One owner for the cold read, every refresh and POST reconciliation.
        study::install_snapshot(snapshot);
    }
    let cached = snapshot.clone().unwrap_or_default();
    let initial = cached.clone();
    // The cached first frame includes Today and Settings, not just captions.
    view::apply_snapshot(&app, &initial, &data_dir);
    // Layout and shortcut bindings come from the native settings file; both
    // are ready before the first frame, so the Workspace never shows a loader.
    workspace::install(&data_dir);
    apply_snapshot(&app);
    chat::apply_snapshot(&app, &cached);
    graph::apply_snapshot(&app, &cached);
    study::wire(&app);
    workspace::wire(&app);
    // The page-scoped Workspace key scope must own focus before any chord is
    // pressed; the rail keeps focus while any other page is shown.
    let weak_for_page = app.as_weak();
    app.on_page_changed(move |index| {
        if index == 2 {
            if let Some(app) = weak_for_page.upgrade() {
                app.invoke_focus_workspace_keys();
            }
        }
    });
    notes::wire(&app);
    pdf_view::wire(&app);
    graph::wire(&app);
    app.invoke_focus_rail();

    // Only a lightweight request handle goes to the view model. The Tokio
    // runtime and sidecar client stay on the background thread below, so the
    // shell wiring remains a few lines and parallel native lanes do not clash.
    let (requests, receiver) = tokio::sync::mpsc::unbounded_channel();
    let (streams, stream_receiver) = tokio::sync::mpsc::unbounded_channel();
    chat::wire(
        &app,
        chat::Requests {
            sender: view::RequestHandle::new(requests.clone()),
            streams: chat::StreamHandle::new(streams),
        },
    );
    view::wire(&app, view::RequestHandle::new(requests), data_dir.clone());

    // The graph animates on demand: 16 ms is the 60 fps budget. Without a
    // pending glide, drag or idle rotation the callback does no work at all.
    let weak_for_timer = app.as_weak();
    let graph_timer: &'static slint::Timer = Box::leak(Box::new(slint::Timer::default()));
    graph_timer.start(slint::TimerMode::Repeated, Duration::from_millis(16), move || {
        if let Some(app) = weak_for_timer.upgrade() {
            graph::tick(&app);
        }
    });

    // Background refresh on a Tokio runtime thread; the UI thread never blocks.
    let weak = app.as_weak();
    let refresh_dir = data_dir.clone();
    std::thread::spawn(move || {
        let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
            Ok(runtime) => runtime,
            Err(error) => {
                eprintln!("lh-app: cannot start tokio runtime: {error}");
                return;
            }
        };
        runtime.block_on(async move {
            // Keep the data-dir lock for as long as the supervisor/sidecar
            // lives, i.e. for the whole app session.
            let _lock = lock;
            let config = match launch::sidecar_config(&refresh_dir) {
                Ok(config) => config,
                Err(error) => {
                    eprintln!("lh-app: cannot configure sidecar: {error}");
                    return;
                }
            };
            let client = match SidecarClient::spawn(config) {
                Ok(client) => client,
                Err(error) => {
                    eprintln!("lh-app: cannot start sidecar: {error}");
                    return;
                }
            };
            study::install_client(client.clone(), tokio::runtime::Handle::current());
            for path in SNAPSHOT_PATHS {
                // Cache keys stay stable; the real dispatcher needs its own
                // route names (see lh_core::model::snapshot_route).
                let route = snapshot_route(path).unwrap_or(path);
                match client.get_json::<Value>(route).await {
                    Ok(value) => study::refresh_snapshot(path, &value),
                    Err(error) => eprintln!("lh-app: refresh {path} ({route}) failed: {error}"),
                }
            }
            study::update_snapshot(|snapshot| snapshot.version = SNAPSHOT_VERSION);
            study::commit_snapshot();
            let weak_for_ui = weak.clone();
            let snapshot_for_ui = study::snapshot();
            let dir_for_ui = refresh_dir.clone();
            let _ = slint::invoke_from_event_loop(move || {
                if let Some(app) = weak_for_ui.upgrade() {
                    view::apply_snapshot(&app, &snapshot_for_ui, &dir_for_ui);
                    apply_snapshot(&app);
                    chat::apply_snapshot(&app, &snapshot_for_ui);
                    graph::apply_snapshot(&app, &snapshot_for_ui);
                }
            });
            // Serve UI writes and chat streams on the runtime thread. Waiting
            // for the next request also keeps the supervisor alive.
            let mut receiver = receiver;
            let mut stream_receiver = stream_receiver;
            loop {
                tokio::select! {
                    request = receiver.recv() => {
                        let Some(request) = request else { break };
                        let result = match request.method {
                            "GET" => client.get_json::<Value>(&request.path).await,
                            "POST" => client.post_json::<Value, Value>(&request.path, &request.body).await,
                            "PUT" => client.put_json::<Value, Value>(&request.path, &request.body).await,
                            "PATCH" => client.patch_json::<Value, Value>(&request.path, &request.body).await,
                            "DELETE" => client.delete_json::<Value>(&request.path).await,
                            _ => Err(lh_client::Error::HttpStatus { status: 405, body: "unsupported method".into() }),
                        };
                        (request.reply)(result);
                    }
                    stream = stream_receiver.recv() => {
                        let Some(stream) = stream else { break };
                        let mut chunks = client.stream_method(stream.method, stream.path, stream.body);
                        let mut on_chunk = stream.on_chunk;
                        while let Some(chunk) = chunks.next().await {
                            on_chunk(chunk.to_vec());
                        }
                        (stream.on_end)();
                    }
                    else => break,
                }
            }
        });
    });

    // Cold-start metric: measure the first *rendered* frame, not the first
    // event-loop tick (which happens before anything is on screen). The
    // notifier fires once per window renderer; the Cell guards against extra
    // frames from resizes or animations.
    let exit_after_first_frame = std::env::var_os("LH_NATIVE_EXIT_AFTER_FIRST_FRAME").is_some();
    let rendered = Cell::new(false);
    let weak_for_graph = app.as_weak();
    let notifier_result = app.window().set_rendering_notifier(move |state, graphics_api| {
        if let Some(app) = weak_for_graph.upgrade() {
            graph::notify(state.clone(), graphics_api, &app);
        }
        if matches!(state, slint::RenderingState::AfterRendering) && !rendered.replace(true) {
            report_startup(started, exit_after_first_frame, "first-frame");
        }
    });
    if notifier_result.is_err() {
        // Fallback for renderers without notifier support: this is *not* a
        // rendered frame, so the label says exactly what was measured.
        let exit = exit_after_first_frame;
        slint::Timer::single_shot(Duration::ZERO, move || {
            report_startup(started, exit, "first-event-loop-tick");
        });
    }

    app.run()
}

/// Print the startup measurement and honour the exit hook used in benchmarks.
fn report_startup(started: Instant, exit: bool, label: &str) {
    println!("lh-app: {label}: {} ms", started.elapsed().as_millis());
    if exit {
        let _ = slint::invoke_from_event_loop(|| {
            let _ = slint::quit_event_loop();
        });
    }
}

/// Text shown in the window when startup cannot continue. Every page caption
/// and the status line carry it, so it is visible whichever page is active.
#[derive(Debug, Clone, PartialEq, Eq)]
struct VisibleMessage {
    status: String,
    details: [String; 4],
}

fn lock_message(error: &LaunchError) -> VisibleMessage {
    let text = format!("LearnHarness cannot start. {error}");
    VisibleMessage { status: text.clone(), details: [text.clone(), text.clone(), text.clone(), text] }
}

fn apply_visible_message(app: &App, message: &VisibleMessage) {
    app.set_snapshot_status(message.status.clone().into());
    let [today, subjects, workspace, settings] = &message.details;
    app.set_today_detail(today.clone().into());
    app.set_subjects_detail(subjects.clone().into());
    app.set_workspace_detail(workspace.clone().into());
    app.set_settings_detail(settings.clone().into());
}

fn apply_snapshot(app: &App) {
    let snapshot = study::snapshot();
    let snapshot = &snapshot;
    app.set_today_detail(detail(snapshot, "/api/today").into());
    app.set_subjects_detail(detail(snapshot, "/api/subjects").into());
    app.set_workspace_detail(detail(snapshot, "/api/workspace").into());
    app.set_settings_detail(detail(snapshot, "/api/settings").into());
    study::apply_snapshot(app);
    workspace::apply_snapshot(app, snapshot);
    app.set_snapshot_status(
        if snapshot.saved_at.is_empty() {
            String::new()
        } else {
            format!("Snapshot {}", snapshot.saved_at)
        }
        .into(),
    );
    apply_settings(app, snapshot);
}

/// A short, honest caption from cached JSON — never a spinner or placeholder.
/// Real dispatcher shapes are preferred; older/mocked `status`/`version`/`name`
/// records still work. Strings are used as-is (no JSON quotes).
fn detail(snapshot: &Snapshot, path: &str) -> String {
    let Some(value) = snapshot.get(path) else { return String::new() };
    let caption = match path {
        "/api/today" => today_caption(value),
        "/api/settings" => settings_caption(value),
        "/api/health" => health_caption(value),
        "/api/subjects" => subjects_caption(value),
        "/api/workspace" => workspace_caption(value),
        _ => None,
    };
    caption.or_else(|| legacy_caption(value)).unwrap_or_default()
}

fn count(n: usize, noun: &str) -> String {
    format!("{n} {noun}{}", if n == 1 { "" } else { "s" })
}

/// `GET /api/today` → `{date, synced, groups:[{tasks:[…]}], month, …}`.
fn today_caption(value: &Value) -> Option<String> {
    let map = value.as_object()?;
    let date = map.get("date")?.as_str()?;
    let tasks = map
        .get("groups")
        .and_then(Value::as_array)
        .map(|groups| {
            groups
                .iter()
                .filter_map(|group| group.get("tasks").and_then(Value::as_array).map(Vec::len))
                .sum::<usize>()
        })
        .unwrap_or(0);
    Some(format!("{date} · {}", count(tasks, "task")))
}

/// `GET /api/settings` → `{settings: <UserSettings|null>}`; the record's
/// presence is the source, not a guessed "status" field.
fn settings_caption(value: &Value) -> Option<String> {
    let record = value.as_object()?.get("settings")?;
    let source = if record.is_null() { "Factory defaults" } else { "Saved settings" };
    let theme = record
        .get("appearance")
        .and_then(|appearance| appearance.get("theme"))
        .and_then(Value::as_str);
    Some(match theme {
        Some(theme) => format!("{source} · theme {theme}"),
        None => source.to_string(),
    })
}

/// `/api/health` is filled from `GET /api/themes` (see `snapshot_route`).
fn health_caption(value: &Value) -> Option<String> {
    let themes = value.as_object()?.get("themes").and_then(Value::as_array)?;
    Some(format!("Backend ready · {}", count(themes.len(), "theme")))
}

/// `/api/subjects` is filled from `GET /api/study/library`.
fn subjects_caption(value: &Value) -> Option<String> {
    let subjects = value
        .as_object()?
        .get("library")?
        .get("subjects")
        .and_then(Value::as_array)?;
    Some(count(subjects.len(), "subject"))
}

/// `/api/workspace` is filled from `GET /api/graph`.
fn workspace_caption(value: &Value) -> Option<String> {
    let nodes = value.as_object()?.get("nodes").and_then(Value::as_array)?;
    Some(format!("{} ready", count(nodes.len(), "graph node")))
}

fn legacy_caption(value: &Value) -> Option<String> {
    let chosen = match value {
        Value::Object(map) => map
            .get("status")
            .or_else(|| map.get("version"))
            .or_else(|| map.get("name")),
        other => Some(other),
    };
    chosen.and_then(|value| match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Array(_) | Value::Object(_) => Some(value.to_string()),
        Value::Null => None,
    })
}

/// The native look is the web's `Look × Mode` choice plus its motion setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SettingsView {
    look: Look,
    mode: Mode,
    reduced_motion: bool,
}

/// Resolve a real `GET /api/settings` payload into native theme choices.
/// Absent keys use the web's FACTORY_SETTINGS appearance defaults; the real
/// dispatcher has no reduced-motion setting, so that one comes from the OS.
fn settings_view(snapshot: &Snapshot, os_reduced_motion: bool) -> SettingsView {
    // The light built-ins (core/themes.ts) let the first, cached frame be
    // right before the theme catalog arrives; the catalog is authoritative.
    const LIGHT_BUILTINS: &[&str] = &["default-light", "catppuccin-latte", "rose-pine-dawn", "ivory", "pastel"];

    let record = snapshot
        .get("/api/settings")
        .and_then(|value| value.get("settings"))
        .filter(|value| !value.is_null());
    let appearance = record.and_then(|value| value.get("appearance"));
    let theme = appearance
        .and_then(|value| value.get("theme"))
        .and_then(Value::as_str)
        .unwrap_or("default");
    // FACTORY_SETTINGS.appearance.glassPanels = true (glassPanels=false opts out).
    let glass_panels = appearance
        .and_then(|value| value.get("glassPanels"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    // A legacy/mock record may carry reducedMotion; the real one never does.
    let reduced_motion = appearance
        .and_then(|value| value.get("reducedMotion"))
        .and_then(Value::as_bool)
        .unwrap_or(os_reduced_motion);

    SettingsView {
        look: if glass_panels { Look::Glass } else { Look::Minimal },
        mode: theme_mode(snapshot, theme, LIGHT_BUILTINS),
        reduced_motion,
    }
}

fn theme_mode(snapshot: &Snapshot, theme: &str, light_builtins: &[&str]) -> Mode {
    // `/api/health` caches the theme catalog (`GET /api/themes`); a custom
    // theme's mode is only knowable from that entry.
    if let Some(themes) = snapshot
        .get("/api/health")
        .and_then(|value| value.get("themes"))
        .and_then(Value::as_array)
    {
        for entry in themes {
            if entry.get("id").and_then(Value::as_str) == Some(theme) {
                return if entry.get("mode").and_then(Value::as_str) == Some("light") {
                    Mode::Light
                } else {
                    Mode::Dark
                };
            }
        }
    }
    if light_builtins.contains(&theme) {
        Mode::Light
    } else {
        Mode::Dark
    }
}

/// Windows maps prefers-reduced-motion to "Show animations in Windows"
/// (SPI_GETCLIENTAREAANIMATION). No web setting exists for this knob.
#[cfg(windows)]
fn os_prefers_reduced_motion() -> bool {
    const SPI_GETCLIENTAREAANIMATION: u32 = 0x1042;
    #[link(name = "user32")]
    extern "system" {
        fn SystemParametersInfoW(action: u32, param: u32, value: *mut std::ffi::c_void, flags: u32) -> i32;
    }
    let mut animations: i32 = 1;
    let ok = unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &mut animations as *mut i32 as *mut _, 0) };
    ok != 0 && animations == 0
}

#[cfg(not(windows))]
fn os_prefers_reduced_motion() -> bool {
    false
}

fn apply_settings(app: &App, snapshot: &Snapshot) {
    let view = settings_view(snapshot, os_prefers_reduced_motion());
    app.set_glass(view.look == Look::Glass);
    app.set_dark(view.mode == Mode::Dark);
    app.set_reduced_motion(view.reduced_motion);
}

#[cfg(test)]
mod tests {
    use super::*;
    use lh_core::tokens;
    use serde_json::json;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT_DIR: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("lh-app-test-{}-{id}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn caption_uses_string_values_without_json_quotes() {
        let mut snapshot = Snapshot::default();
        snapshot.set("/api/today", json!({"status": "ok"}));
        snapshot.set("/api/subjects", json!({"version": 1}));
        snapshot.set("/api/workspace", json!({"name": "Plan"}));
        snapshot.set("/api/settings", json!({"status": true}));

        assert_eq!(detail(&snapshot, "/api/today"), "ok");
        assert_eq!(detail(&snapshot, "/api/subjects"), "1");
        assert_eq!(detail(&snapshot, "/api/workspace"), "Plan");
        assert_eq!(detail(&snapshot, "/api/settings"), "true");
        assert_eq!(detail(&snapshot, "/api/missing"), "");
    }

    #[test]
    fn cold_first_frame_shows_cached_content_from_real_payloads() {
        let dir = TempDir::new();
        let mut snapshot = Snapshot::default();
        // Exactly the shapes the dispatcher returns (after snapshot_route).
        snapshot.set("/api/health", json!({"themes": [{"id": "default", "mode": "dark"}]}));
        snapshot.set("/api/settings", json!({"settings": {"appearance": {"theme": "default", "glassPanels": true}}}));
        snapshot.set("/api/today", json!({
            "date": "2026-11-30", "synced": false,
            "groups": [{"name": "Study", "tasks": [{"id": "1"}, {"id": "2"}]}, {"name": "Other", "tasks": []}],
            "month": {"year": 2026, "month": 11, "marks": {}, "counts": {}}
        }));
        snapshot.set("/api/subjects", json!({"library": {"version": 1, "subjects": [{"id": "a"}, {"id": "b"}], "topics": [], "materials": []}}));
        snapshot.set("/api/workspace", json!({"nodes": [{"id": "n"}], "edges": []}));
        snapshot.set("/api/study/library", json!({"version": 1, "subjects": [], "topics": [], "materials": []}));
        snapshot.set("/api/study/links", json!({"version": 1, "links": []}));
        snapshot.set("/api/note-attachments", json!({"version": 1, "attachments": []}));
        assert!(!SNAPSHOT_PATHS.iter().any(|path| path.contains("mat_md_guide")), "note pages are fetched per material");
        // Slots the view models read but this test does not caption (NC lane).
        for path in SNAPSHOT_PATHS {
            if snapshot.get(path).is_none() {
                snapshot.set(*path, json!({}));
            }
        }
        for path in SNAPSHOT_PATHS {
            assert!(snapshot.get(path).is_some(), "no cached response for {path}");
        }
        snapshot.stamp();
        snapshot.write_atomic(&dir.0).unwrap();

        // The startup path: one synchronous read before the first frame.
        let cached = Snapshot::read_sync(&dir.0).unwrap();
        assert_eq!(cached.version, SNAPSHOT_VERSION);
        assert!(!cached.saved_at.is_empty());
        for (path, caption) in [
            ("/api/today", "2026-11-30 · 2 tasks"),
            ("/api/subjects", "2 subjects"),
            ("/api/workspace", "1 graph node ready"),
            ("/api/health", "Backend ready · 1 theme"),
            ("/api/settings", "Saved settings · theme default"),
        ] {
            assert_eq!(detail(&cached, path), caption, "empty/inaccurate caption for {path}");
        }
        assert_eq!(settings_view(&cached, false), SettingsView { look: Look::Glass, mode: Mode::Dark, reduced_motion: false });
    }

    #[test]
    fn real_settings_payload_maps_to_theme_tokens() {
        let mut snapshot = Snapshot::default();
        // Fresh data dir: GET /api/settings returns exactly {"settings":null}.
        snapshot.set("/api/settings", json!({"settings": null}));
        snapshot.set("/api/health", json!({"themes": [{"id": "default", "mode": "dark"}, {"id": "ivory", "mode": "light"}]}));
        let view = settings_view(&snapshot, false);
        assert_eq!(view, SettingsView { look: Look::Glass, mode: Mode::Dark, reduced_motion: false });
        assert_eq!(tokens(view.look, view.mode).card.a, 184, "Glass card is translucent");
        assert_eq!(detail(&snapshot, "/api/settings"), "Factory defaults");

        // Saved record: theme id resolves through the catalog; glassPanels
        // opts out of Glass; reduced motion follows the OS preference.
        snapshot.set("/api/settings", json!({"settings": {"appearance": {"theme": "ivory", "glassPanels": false}}}));
        let view = settings_view(&snapshot, true);
        assert_eq!(view, SettingsView { look: Look::Minimal, mode: Mode::Light, reduced_motion: true });
        assert_eq!(tokens(view.look, view.mode).card.hex(), "#f0f0f0");
    }

    #[test]
    fn locked_data_dir_failure_produces_visible_text() {
        let error = LaunchError::Locked { path: PathBuf::from("data/.lh-data.lock"), pid: 4242 };
        let message = lock_message(&error);
        for text in std::iter::once(&message.status).chain(message.details.iter()) {
            assert!(!text.is_empty());
            assert!(text.contains("locked"), "reason missing from: {text}");
            assert!(text.contains("close that app"), "remedy missing from: {text}");
        }
        // The failure path must apply that text to the window and run the
        // event loop — a stderr line alone paints nothing.
        let source = include_str!("main.rs").replace("\r\n", "\n"); // CRLF-safe on Windows checkouts
        assert!(source.contains("apply_visible_message(&app, &message);\n            return app.run();"));
    }
}
