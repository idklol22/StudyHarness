//! Minimal native application menu: settings, owned zoom ladder, fullscreen,
//! reload and an honest update-check entry point.

use tauri::menu::{MenuItem, Menu, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager};

use crate::commands;

/// Menu navigation needs a visible target: on macOS the app stays resident
/// with the window minimized, and an `lh:open-settings` push would land on
/// nothing the user can see. Same posture as Electron's `focusOrReopenWindow`.
fn activate_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = window.set_focus();
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let settings = MenuItem::with_id(app, "lh.settings", "Settings…", true, None::<&str>)?;
    let check_updates = MenuItem::with_id(
        app,
        "lh.check-updates",
        "Check for Updates…",
        true,
        None::<&str>,
    )?;
    let separator1 = PredefinedMenuItem::separator(app)?;
    let quit = PredefinedMenuItem::quit(app, None)?;
    let app_menu = Submenu::with_items(
        app,
        "LearnHarness",
        true,
        &[&settings, &check_updates, &separator1, &quit],
    )?;

    let reload = MenuItem::with_id(app, "lh.view.reload", "Reload", true, None::<&str>)?;
    let separator2 = PredefinedMenuItem::separator(app)?;
    let actual = MenuItem::with_id(
        app,
        "lh.zoom.actual",
        "Actual Size",
        true,
        Some("CommandOrControl+0"),
    )?;
    let zoom_in = MenuItem::with_id(
        app,
        "lh.zoom.in",
        "Zoom In",
        true,
        Some("CommandOrControl+="),
    )?;
    let zoom_out = MenuItem::with_id(
        app,
        "lh.zoom.out",
        "Zoom Out",
        true,
        Some("CommandOrControl+-"),
    )?;
    let separator3 = PredefinedMenuItem::separator(app)?;
    let fullscreen = PredefinedMenuItem::fullscreen(app, None)?;
    let view_menu = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &reload,
            &separator2,
            &actual,
            &zoom_in,
            &zoom_out,
            &separator3,
            &fullscreen,
        ],
    )?;

    let menu = Menu::with_items(app, &[&app_menu, &view_menu])?;
    app.set_menu(menu)?;

    app.on_menu_event(|app, event| match event.id().as_ref() {
        "lh.view.reload" => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.reload();
            }
        }
        "lh.settings" => {
            activate_main_window(app);
            commands::emit_open_settings(app, Some("general".into()));
        }
        "lh.check-updates" => {
            let state = app.state::<crate::state::AppState>();
            let _ = commands::lh_check_for_updates(app.clone(), state);
            activate_main_window(app);
            commands::emit_open_settings(app, Some("general".into()));
        }
        "lh.zoom.actual" => commands::apply_zoom(app, 1.0),
        "lh.zoom.in" => commands::zoom_step(app, 1),
        "lh.zoom.out" => commands::zoom_step(app, -1),
        _ => {}
    });

    Ok(())
}
