//! Native shell entry point: paint the snapshot synchronously, then refresh
//! it in the background through the sidecar. All UI updates go back to the
//! Slint event loop with `slint::invoke_from_event_loop`.

use lh_client::{ClientConfig, SidecarClient};
use lh_core::model::SNAPSHOT_VERSION;
use lh_core::{data_dir, Snapshot, SNAPSHOT_PATHS};
use serde_json::Value;
use std::cell::Cell;
use std::path::PathBuf;
use std::time::{Duration, Instant};

slint::include_modules!();

mod view;

fn main() -> Result<(), slint::PlatformError> {
    let started = Instant::now();

    // Synchronous read: the very first frame already shows cached content.
    let data_dir = data_dir();
    let snapshot = Snapshot::read_sync(&data_dir);
    let app = App::new()?;
    app.window().set_size(slint::LogicalSize::new(1440.0, 900.0));
    let initial = snapshot.clone().unwrap_or_default();
    // The cached first frame includes Today and Settings, not just captions.
    view::apply_snapshot(&app, &initial, &data_dir);
    apply_snapshot(&app, &initial);
    app.invoke_focus_rail();

    // Only a lightweight request handle goes to the view model. The Tokio
    // runtime and sidecar client stay on the background thread below, so the
    // shell wiring remains a few lines and parallel native lanes do not clash.
    let (requests, receiver) = tokio::sync::mpsc::unbounded_channel();
    view::wire(&app, view::RequestHandle::new(requests), data_dir.clone());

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
            let mut config = ClientConfig::new(sidecar_command());
            for arg in sidecar_args() {
                config = config.arg(arg);
            }
            let client = match SidecarClient::spawn(config) {
                Ok(client) => client,
                Err(error) => {
                    eprintln!("lh-app: cannot start sidecar: {error}");
                    return;
                }
            };
            let mut snapshot = initial;
            for path in SNAPSHOT_PATHS {
                match client.get_json::<Value>(path).await {
                    Ok(value) => snapshot.set(*path, value),
                    Err(error) => eprintln!("lh-app: refresh {path} failed: {error}"),
                }
            }
            snapshot.version = SNAPSHOT_VERSION;
            snapshot.stamp();
            if let Err(error) = snapshot.write_atomic(&refresh_dir) {
                eprintln!("lh-app: cannot write snapshot: {error}");
            }
            let weak_for_ui = weak.clone();
            let snapshot_for_ui = snapshot.clone();
            let dir_for_ui = refresh_dir.clone();
            let _ = slint::invoke_from_event_loop(move || {
                if let Some(app) = weak_for_ui.upgrade() {
                    view::apply_snapshot(&app, &snapshot_for_ui, &dir_for_ui);
                    apply_snapshot(&app, &snapshot_for_ui);
                }
            });
            // Serve UI writes on the runtime thread. Waiting for the next
            // request also keeps the supervisor (and the sidecar) alive.
            let mut receiver = receiver;
            while let Some(request) = receiver.recv().await {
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
        });
    });

    // Cold-start metric: measure the first *rendered* frame, not the first
    // event-loop tick (which happens before anything is on screen). The
    // notifier fires once per window renderer; the Cell guards against extra
    // frames from resizes or animations.
    let exit_after_first_frame = std::env::var_os("LH_NATIVE_EXIT_AFTER_FIRST_FRAME").is_some();
    let rendered = Cell::new(false);
    let notifier_result = app.window().set_rendering_notifier(move |state, _| {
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

/// `LH_SIDECAR` names the executable; the mock sidecar is the default so the
/// UI runs without the real backend. See `../ARCHITECTURE.md`.
fn sidecar_command() -> PathBuf {
    std::env::var_os("LH_SIDECAR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("lh-mock-sidecar"))
}

fn sidecar_args() -> Vec<String> {
    std::env::var("LH_SIDECAR_ARGS")
        .unwrap_or_default()
        .split_whitespace()
        .map(str::to_string)
        .collect()
}

fn apply_snapshot(app: &App, snapshot: &Snapshot) {
    app.set_today_detail(detail(snapshot, "/api/today").into());
    app.set_subjects_detail(detail(snapshot, "/api/subjects").into());
    app.set_workspace_detail(detail(snapshot, "/api/workspace").into());
    app.set_settings_detail(detail(snapshot, "/api/settings").into());
    app.set_snapshot_status(
        if snapshot.saved_at.is_empty() {
            String::new()
        } else {
            format!("Snapshot {}", snapshot.saved_at)
        }
        .into(),
    );
    apply_settings(app, snapshot.get("/api/settings"));
}

/// A short, honest caption from cached JSON — never a spinner or placeholder.
/// Strings are used as-is; calling `to_string()` on them would add JSON quotes.
fn detail(snapshot: &Snapshot, path: &str) -> String {
    let value = match snapshot.get(path) {
        Some(Value::Object(map)) => map.get("status").or_else(|| map.get("version")).or_else(|| map.get("name")),
        Some(value) => Some(value),
        None => None,
    };
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        Some(value @ (Value::Array(_) | Value::Object(_))) => value.to_string(),
        Some(Value::Null) | None => String::new(),
    }
}

fn apply_settings(app: &App, settings: Option<&Value>) {
    let Some(settings) = settings else { return };
    // The web API wraps the record; older cache files may not.
    let settings = settings.get("settings").unwrap_or(settings);
    let appearance = settings.get("appearance");
    let style = appearance.and_then(|value| value.get("style")).and_then(Value::as_str);
    let theme = appearance.and_then(|value| value.get("theme")).and_then(Value::as_str);
    let reduced = appearance
        .and_then(|value| value.get("reducedMotion"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if let Some(style) = style {
        app.set_glass(style != "minimal");
    }
    if let Some(theme) = theme {
        app.set_dark(!theme.contains("light"));
    }
    app.set_reduced_motion(reduced);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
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
    fn cold_first_frame_shows_cached_content() {
        let dir = TempDir::new();
        let mut snapshot = Snapshot::default();
        snapshot.set("/api/health", json!({"status": "ok", "version": 1}));
        snapshot.set("/api/settings", json!({"appearance": {"style": "minimal", "theme": "default", "reducedMotion": false}}));
        snapshot.set("/api/today", json!({"status": "4 tasks due today"}));
        snapshot.set("/api/subjects", json!({"status": "12 subjects"}));
        snapshot.set("/api/workspace", json!({"status": "3 columns ready"}));
        for path in SNAPSHOT_PATHS {
            snapshot.set(*path, json!({"status": "cached"}));
        }
        snapshot.set("/api/today", json!({"status": "4 tasks due today"}));
        snapshot.set("/api/subjects", json!({"status": "12 subjects"}));
        snapshot.set("/api/workspace", json!({"status": "3 columns ready"}));
        snapshot.set("/api/health", json!({"status": "ok", "version": 1}));
        snapshot.set("/api/settings", json!({"status": "Settings ready", "settings": {"appearance": {"style": "minimal", "theme": "default", "reducedMotion": false}}}));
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
            ("/api/today", "4 tasks due today"),
            ("/api/subjects", "12 subjects"),
            ("/api/workspace", "3 columns ready"),
            ("/api/health", "ok"),
        ] {
            assert_eq!(detail(&cached, path), caption, "empty caption for {path}");
        }
    }
}
