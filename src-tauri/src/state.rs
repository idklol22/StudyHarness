//! Shared, process-lifetime state for the shell.
//!
//! Mirrors the mutable globals in `electron/main.cjs` (server process, per-launch
//! desktop-API secret, zoom, appearance, power, update snapshot). Everything is
//! behind `Arc<Mutex<_>>` so Tauri commands can reach it from any thread.

use std::path::PathBuf;
use std::process::Child;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

/// Projection of the active theme used to paint native chrome before the
/// renderer reports. Mirrors `electron/appearance-chrome.cjs:normalizeAppearance`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Appearance {
    pub mode: String,
    pub background: Option<String>,
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            mode: "dark".into(),
            background: Some("#050505".into()),
        }
    }
}

/// Observational update snapshot (no updater backend in the Tauri shell).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateState {
    pub status: String,
    pub version: Option<String>,
    pub revision: u64,
}

impl Default for UpdateState {
    fn default() -> Self {
        Self {
            status: "disabled".into(),
            version: None,
            revision: 0,
        }
    }
}

#[derive(Clone)]
pub struct AppState {
    /// The bundled Next standalone server child, if we spawned one.
    pub server: Arc<Mutex<Option<Child>>>,
    /// Origin the window is pinned to (loopback server or `LH_DEV_URL`).
    pub origin: Arc<Mutex<String>>,
    /// Per-launch desktop API capability; `None` in dev / browser-only mode.
    pub secret: Arc<Mutex<Option<String>>>,
    /// Current zoom factor (the renderer trusts our broadcasts).
    pub zoom: Arc<Mutex<f64>>,
    /// "power" | "battery" (T24 equivalent).
    pub power: Arc<Mutex<String>>,
    pub appearance: Arc<Mutex<Appearance>>,
    pub update: Arc<Mutex<UpdateState>>,
    /// Runtime data dir passed to the server (`LH_DATA_DIR`).
    pub data_dir: Arc<Mutex<Option<PathBuf>>>,
    /// Out-of-band settings navigation requested before React subscribed.
    pub pending_settings: Arc<Mutex<Option<String>>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    pub fn new() -> Self {
        Self {
            server: Arc::new(Mutex::new(None)),
            origin: Arc::new(Mutex::new(String::new())),
            secret: Arc::new(Mutex::new(None)),
            zoom: Arc::new(Mutex::new(1.0)),
            power: Arc::new(Mutex::new("power".into())),
            appearance: Arc::new(Mutex::new(Appearance::default())),
            update: Arc::new(Mutex::new(UpdateState::default())),
            data_dir: Arc::new(Mutex::new(None)),
            pending_settings: Arc::new(Mutex::new(None)),
        }
    }
}

/// Mutexes in this struct never guard anything across an unwind; recover if a
/// panic poisoned one rather than taking the whole GUI down.
pub fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Deterministic child cleanup for every quit path (menu Quit, window close,
/// `RunEvent::Exit`, update restart). Idempotent.
pub fn kill_server(state: &AppState) {
    let child = lock(&state.server).take();
    if let Some(mut child) = child {
        let _ = child.kill();
        let _ = child.wait();
    }
}
