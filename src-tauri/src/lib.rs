//! LearnHarness desktop shell (Tauri v2).
//!
//! Boot order mirrors `electron/main.cjs`: resolve the runtime data dir and
//! appearance, spawn the curated Next standalone server on a free loopback
//! port, poll until it answers, then create the single pinned window.

mod appearance;
mod commands;
mod deep_link;
mod menu;
mod power;
mod screen;
mod server;
mod state;

use std::io;

use tauri::{Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

use state::{kill_server, lock, AppState};

fn boxed(message: String) -> Box<dyn std::error::Error> {
    Box::new(io::Error::other(message))
}

pub fn run() {
    let context = tauri::generate_context!();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_deep_link::init())
        .invoke_handler(tauri::generate_handler![
            commands::lh_platform,
            commands::lh_expand_window,
            commands::lh_get_zoom,
            commands::lh_set_zoom,
            commands::lh_on_open_settings,
            commands::lh_take_open_settings,
            commands::lh_get_path_for_file,
            commands::lh_choose_attachment_folder,
            commands::lh_capture_screen,
            commands::lh_set_appearance,
            commands::lh_check_for_updates,
            commands::lh_get_update_state,
            commands::lh_install_update,
            commands::lh_power_state,
            commands::lh_desktop_api_headers,
            commands::lh_chatgpt_control,
            commands::lh_subscriptions_control,
            commands::lh_open_subscription_browser,
            commands::lh_get_open_at_login,
            commands::lh_set_open_at_login,
        ])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                kill_server(&window.state::<AppState>());
            }
        })
        .setup(|app| {
            let state = AppState::new();
            let runtime = server::prepare(app.handle()).map_err(boxed)?;

            *lock(&state.origin) = runtime.origin.clone();
            *lock(&state.secret) = runtime.secret.clone();
            *lock(&state.data_dir) = Some(runtime.data_dir.clone());
            *lock(&state.appearance) = appearance::read(&runtime.data_dir);
            app.manage(state.clone());

            if !runtime.dev {
                let mut child = server::spawn(&runtime).map_err(boxed)?;
                if let Err(error) = server::wait_until_up(&runtime.url, &mut child) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(boxed(error));
                }
                *lock(&state.server) = Some(child);
                eprintln!("[lh] server up: {}", runtime.url);
            } else {
                eprintln!("[lh] dev mode: {} (no server spawned)", runtime.url);
            }

            let url = tauri::Url::parse(&runtime.url)
                .map_err(|e| boxed(format!("invalid server URL: {e}")))?;
            let owned_origin = runtime.origin.clone();
            let color = appearance::chrome_color(&lock(&state.appearance).clone());
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("LearnHarness")
                .inner_size(1440.0, 900.0)
                .min_inner_size(640.0, 600.0)
                .background_color(color)
                // Deny-by-default navigation, same posture as Electron's
                // will-navigate guard: external links go to the OS browser,
                // never into the app window.
                .on_navigation(move |url| {
                    url.scheme() == "about" || url.origin().ascii_serialization() == owned_origin
                })
                .build()?;

            menu::install(app.handle())?;
            deep_link::install(app.handle());
            power::initialize(app.handle(), &state);
            power::spawn_monitor(app.handle().clone(), state.clone());

            // Pushes for the first paint; getters cover listeners attaching late.
            let _ = window.emit("lh:zoom", 1.0_f64);
            let _ = window.emit("lh:update-status", lock(&state.update).clone());
            Ok(())
        })
        .build(context)
        .expect("failed to build LearnHarness");

    app.run(|app, event| {
        if matches!(event, RunEvent::Exit) {
            kill_server(&app.state::<AppState>());
        }
    });
}
