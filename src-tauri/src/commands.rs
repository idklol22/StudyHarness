//! The `window.lh` surface, exposed as `lh_*` Tauri commands.
//!
//! Events pushed to the renderer (subscribe with `@tauri-apps/api/event`):
//! `lh:zoom`, `lh:power-state`, `lh:update-status`, `lh:open-settings`.
//! Getters cover the first-paint race for each of them.

use std::collections::HashMap;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalSize, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_shell::ShellExt;

use crate::appearance;
use crate::screen;
use crate::state::{lock, AppState, Appearance, UpdateState};

/// Mirrored from `electron/main.cjs` (SIDEBAR_AUTOCLOSE).
pub const SIDEBAR_AUTOCLOSE: u32 = 928;
pub const HEADER: &str = "x-learnharness-desktop";
const ZOOM_LADDER: [f64; 8] = [0.75, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0];
const WEB_FALLBACK_ERROR: &str = "Native desktop transport is unavailable in the Tauri shell; the renderer uses the server's web API (/api/subscriptions) instead.";

// ── Platform / window ─────────────────────────────────────────────────────

/// Electron's `process.platform` spelling, used by the renderer's
/// `data-lh-platform` CSS hook.
#[tauri::command]
pub fn lh_platform() -> String {
    if cfg!(windows) {
        "win32".into()
    } else if cfg!(target_os = "macos") {
        "darwin".into()
    } else {
        "linux".into()
    }
}

/// Pure geometry for `lh_expand_window`. `SIDEBAR_AUTOCLOSE` is a CSS-px
/// value (the renderer compares it to `window.innerWidth`), so a physical
/// size must be divided by the window's scale factor before comparing.
/// Returns the logical size to apply, or `None` when already wide enough.
fn expanded_logical_size(
    physical: PhysicalSize<u32>,
    scale_factor: f64,
    min_width: f64,
) -> Option<LogicalSize<f64>> {
    // `PhysicalSize::to_logical` asserts a normal, positive factor — guard
    // here so a bad value fails closed instead of panicking the command.
    if !scale_factor.is_sign_positive() || !scale_factor.is_normal() {
        return None;
    }
    let logical = physical.to_logical::<f64>(scale_factor);
    (logical.width < min_width).then_some(LogicalSize {
        width: min_width,
        height: logical.height,
    })
}

#[tauri::command]
pub fn lh_expand_window(window: WebviewWindow) -> Result<(), String> {
    let physical = window
        .inner_size()
        .map_err(|e| format!("cannot read window size: {e}"))?;
    let scale_factor = window
        .scale_factor()
        .map_err(|e| format!("cannot read window scale factor: {e}"))?;
    let target = expanded_logical_size(physical, scale_factor, SIDEBAR_AUTOCLOSE as f64);
    if let Some(logical) = target {
        window
            .set_size(tauri::Size::Logical(logical))
            .map_err(|e| format!("cannot resize window: {e}"))?;
    }
    Ok(())
}

// ── Zoom ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn lh_get_zoom(state: State<'_, AppState>) -> f64 {
    *lock(&state.zoom)
}

#[tauri::command]
pub fn lh_set_zoom(
    window: WebviewWindow,
    state: State<'_, AppState>,
    factor: f64,
) -> Result<f64, String> {
    let factor = factor.clamp(0.75, 2.0);
    window
        .set_zoom(factor)
        .map_err(|e| format!("cannot apply zoom: {e}"))?;
    *lock(&state.zoom) = factor;
    let _ = window.emit("lh:zoom", factor);
    Ok(factor)
}

pub(crate) fn apply_zoom(app: &AppHandle, factor: f64) {
    let factor = factor.clamp(0.75, 2.0);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_zoom(factor);
        let _ = window.emit("lh:zoom", factor);
    }
    let state = app.state::<AppState>();
    *lock(&state.zoom) = factor;
}

pub(crate) fn zoom_step(app: &AppHandle, direction: i32) {
    let state = app.state::<AppState>();
    let current = *lock(&state.zoom);
    let next = if direction > 0 {
        ZOOM_LADDER
            .iter()
            .copied()
            .find(|factor| *factor > current + 0.001)
            .unwrap_or(*ZOOM_LADDER.last().unwrap())
    } else {
        ZOOM_LADDER
            .iter()
            .copied()
            .rev()
            .find(|factor| *factor < current - 0.001)
            .unwrap_or(*ZOOM_LADDER.first().unwrap())
    };
    apply_zoom(app, next);
}

// ── Settings navigation ───────────────────────────────────────────────────

pub(crate) fn remember_open_settings(state: &AppState, section: Option<String>) {
    *lock(&state.pending_settings) = section;
}

pub(crate) fn emit_open_settings(app: &AppHandle, section: Option<String>) {
    let section = section.unwrap_or_else(|| "general".into());
    remember_open_settings(&app.state::<AppState>(), Some(section.clone()));
    let _ = app.emit("lh:open-settings", section);
}

/// Menu / deep-link entry point. The renderer subscribes with
/// `listen("lh:open-settings", e => cb(e.payload))`.
#[tauri::command]
pub fn lh_on_open_settings(app: AppHandle, section: Option<String>) {
    emit_open_settings(&app, section);
}

/// Flush a navigation requested before React subscribed (preload buffering).
#[tauri::command]
pub fn lh_take_open_settings(state: State<'_, AppState>) -> Option<String> {
    lock(&state.pending_settings).take()
}

// ── Files ──────────────────────────────────────────────────────────────────

/// Resolve a Tauri-backed `File.path` the same way `webUtils.getPathForFile`
/// does. The renderer must read `file.path` first — a DOM `File` is not
/// serializable across IPC.
#[tauri::command]
pub fn lh_get_path_for_file(path: String) -> Result<String, String> {
    let resolved = std::fs::canonicalize(&path)
        .map_err(|e| format!("Cannot resolve file path: {e}"))?;
    Ok(resolved.to_string_lossy().to_string())
}

/// Directory-only picker; returns one original OS path or `null` on cancel.
#[tauri::command]
pub fn lh_choose_attachment_folder(app: AppHandle) -> Result<Option<String>, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |picked| {
        let value = picked.map(|path| match path {
            FilePath::Path(path) => path.to_string_lossy().to_string(),
            FilePath::Url(url) => url.to_string(),
        });
        let _ = sender.send(value);
    });
    receiver
        .recv_timeout(Duration::from_secs(180))
        .map_err(|e| format!("Attachment folder picker failed: {e}"))
}

#[tauri::command]
pub fn lh_capture_screen() -> Result<String, String> {
    screen::capture_data_url()
}

// ── Appearance ─────────────────────────────────────────────────────────────

#[tauri::command]
pub fn lh_set_appearance(
    app: AppHandle,
    state: State<'_, AppState>,
    appearance: Option<Appearance>,
) {
    let next = appearance.unwrap_or_default();
    let normalized = appearance::normalize(Some(next.mode.as_str()), next.background.as_deref());
    let color = appearance::chrome_color(&normalized);
    *lock(&state.appearance) = normalized;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_background_color(Some(color));
    }
}

// ── Updates (no updater backend in the Tauri shell) ────────────────────────

fn bump_update(state: &AppState, status: &str, version: Option<String>) -> UpdateState {
    let mut guard = lock(&state.update);
    // A staged update is never hidden by a later check/error snapshot.
    if guard.status == "downloaded" && status != "downloaded" {
        return guard.clone();
    }
    guard.status = status.to_string();
    guard.version = version;
    guard.revision += 1;
    guard.clone()
}

#[tauri::command]
pub fn lh_get_update_state(state: State<'_, AppState>) -> UpdateState {
    lock(&state.update).clone()
}

#[tauri::command]
pub fn lh_check_for_updates(app: AppHandle, state: State<'_, AppState>) -> UpdateState {
    let snapshot = bump_update(&state, "disabled", None);
    let _ = app.emit("lh:update-status", snapshot.clone());
    snapshot
}

#[tauri::command]
pub fn lh_install_update(app: AppHandle, state: State<'_, AppState>) -> UpdateState {
    // There is no electron-updater / signed feed here. Report honestly and do
    // not kill the server or restart into an unchanged binary.
    eprintln!("[lh] update install requested but no Tauri updater is configured");
    let snapshot = bump_update(&state, "disabled", None);
    let _ = app.emit("lh:update-status", snapshot.clone());
    snapshot
}

// ── Power ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn lh_power_state(state: State<'_, AppState>) -> String {
    lock(&state.power).clone()
}

// ── Desktop API header injection (electron/desktop-api.cjs equivalent) ─────

/// Return the capability header for a same-origin `/api` request. The bridge
/// wraps `fetch`/`XHR` and calls this for every outgoing request, so redirects
/// cannot carry the secret to another origin. Empty map = no header.
#[tauri::command]
pub fn lh_desktop_api_headers(
    state: State<'_, AppState>,
    url: String,
) -> HashMap<String, String> {
    let mut headers = HashMap::new();
    let Some(secret) = lock(&state.secret).clone() else {
        return headers;
    };
    let Ok(parsed) = tauri::Url::parse(&url) else {
        return headers;
    };
    let origin = lock(&state.origin).clone();
    let is_api = parsed.path() == "/api" || parsed.path().starts_with("/api/");
    if parsed.origin().ascii_serialization() == origin
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && is_api
    {
        headers.insert(HEADER.to_string(), secret);
    }
    headers
}

// ── ChatGPT / subscriptions: web-mode fallback ─────────────────────────────

/// Minimal transport. The private inherited-IPC channel Electron uses does not
/// exist for a Tauri-spawned Node child, so the bridge must set
/// `subscriptionTransport: "web"` and let `/api/subscriptions` drive sign-in.
#[tauri::command]
pub fn lh_chatgpt_control(command: Value) -> Value {
    let op = command.get("op").and_then(Value::as_str).unwrap_or("status");
    json!({
        "available": false,
        "pending": false,
        "allowBackgroundUse": false,
        "activeId": null,
        "accounts": [],
        "error": WEB_FALLBACK_ERROR,
        "webMode": true,
        "op": op,
    })
}

#[tauri::command]
pub fn lh_subscriptions_control(command: Value) -> Value {
    let op = command.get("op").and_then(Value::as_str).unwrap_or("status");
    if op == "status" {
        return json!([]);
    }
    json!({ "error": WEB_FALLBACK_ERROR, "webMode": true, "op": op })
}

/// Open a one-use, same-origin sign-in action in the OS browser. The strict
/// action regex mirrors `components/settings/subscription-client.ts`.
#[tauri::command]
#[allow(deprecated)]
pub fn lh_open_subscription_browser(
    app: AppHandle,
    state: State<'_, AppState>,
    action: String,
) -> Result<(), String> {
    const PREFIX: &str = "/api/subscriptions/browser?id=";
    let valid = action.starts_with(PREFIX)
        && action.len() == PREFIX.len() + 36
        && action
            .chars()
            .skip(PREFIX.len())
            .all(|c| c.is_ascii_hexdigit() || c == '-');
    if !valid {
        return Err("Invalid sign-in action.".into());
    }
    let origin = lock(&state.origin).clone();
    app.shell()
        .open(format!("{origin}{action}"), None)
        .map_err(|e| format!("Could not open the sign-in browser: {e}"))
}

// ── Login item (no OS integration in this milestone) ──────────────────────

#[tauri::command]
pub fn lh_get_open_at_login() -> bool {
    false
}

#[tauri::command]
pub fn lh_set_open_at_login(enabled: bool) -> bool {
    let _ = enabled;
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn widen_hidpi_window_using_css_pixels() {
        // 1600 physical px at 2x is only 800 CSS px — below 928, so it must
        // widen even though the raw physical width already exceeds 928.
        let target = expanded_logical_size(PhysicalSize::new(1600_u32, 1200_u32), 2.0, 928.0)
            .expect("HiDPI window below the CSS breakpoint must resize");
        assert_eq!(target.width, 928.0);
        assert_eq!(target.height, 600.0);
    }

    #[test]
    fn leave_wide_window_untouched() {
        assert_eq!(
            expanded_logical_size(PhysicalSize::new(2000_u32, 1200_u32), 2.0, 928.0),
            None
        );
        assert_eq!(
            expanded_logical_size(PhysicalSize::new(928_u32, 600_u32), 1.0, 928.0),
            None
        );
    }

    #[test]
    fn ignore_invalid_scale_factor() {
        for factor in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(
                expanded_logical_size(PhysicalSize::new(800_u32, 600_u32), factor, 928.0),
                None
            );
        }
    }
}
