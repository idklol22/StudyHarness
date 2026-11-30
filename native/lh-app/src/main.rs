//! Native shell entry point: paint the snapshot synchronously, then refresh
//! it in the background through the sidecar. All UI updates go back to the
//! Slint event loop with `slint::invoke_from_event_loop`.

use lh_client::{ClientConfig, SidecarClient};
use lh_core::model::SNAPSHOT_VERSION;
use lh_core::{data_dir, Snapshot, SNAPSHOT_PATHS};
use serde_json::Value;
use std::path::PathBuf;
use std::time::{Duration, Instant};

slint::include_modules!();

fn main() -> Result<(), slint::PlatformError> {
    let started = Instant::now();

    // Synchronous read: the very first frame already shows cached content.
    let data_dir = data_dir();
    let snapshot = Snapshot::read_sync(&data_dir);
    let app = App::new()?;
    app.window().set_size(slint::LogicalSize::new(1440.0, 900.0));
    if let Some(ref snapshot) = snapshot {
        apply_snapshot(&app, snapshot);
    }
    app.invoke_focus_rail();

    // Background refresh on a Tokio runtime thread; the UI thread never blocks.
    let weak = app.as_weak();
    let refresh_dir = data_dir.clone();
    let initial = snapshot.unwrap_or_default();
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
            let _ = slint::invoke_from_event_loop(move || {
                if let Some(app) = weak_for_ui.upgrade() {
                    apply_snapshot(&app, &snapshot_for_ui);
                }
            });
            // Keep the supervisor (and the sidecar) alive for later phases.
            std::future::pending::<()>().await;
        });
    });

    // Cold-start measurement hook: fires on the first event-loop tick.
    slint::Timer::single_shot(Duration::ZERO, move || {
        println!("lh-app: first-frame: {} ms", started.elapsed().as_millis());
        if std::env::var_os("LH_NATIVE_EXIT_AFTER_FIRST_FRAME").is_some() {
            let _ = slint::quit_event_loop();
        }
    });

    app.run()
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
fn detail(snapshot: &Snapshot, path: &str) -> String {
    match snapshot.get(path) {
        Some(Value::Object(map)) => map
            .get("status")
            .or_else(|| map.get("version"))
            .or_else(|| map.get("name"))
            .map(Value::to_string)
            .unwrap_or_default(),
        Some(value) => value.to_string(),
        None => String::new(),
    }
}

fn apply_settings(app: &App, settings: Option<&Value>) {
    let Some(settings) = settings else { return };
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
