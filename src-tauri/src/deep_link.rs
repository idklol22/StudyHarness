//! `learnharness://` handling. The deep-link plugin registers the scheme and
//! emits `deep-link://new-url`; here we map it to the renderer's buffered
//! settings navigation (the only deep link the shell currently understands).

use tauri::{AppHandle, Listener, Manager, Url};

use crate::commands;

pub fn install(app: &AppHandle) {
    let handle = app.clone();
    app.listen("deep-link://new-url", move |event| {
        let urls: Vec<Url> = serde_json::from_str(event.payload()).unwrap_or_default();
        for url in urls {
            handle_url(&handle, &url);
        }
    });
}

fn handle_url(app: &AppHandle, url: &Url) {
    if url.scheme() != "learnharness" {
        return;
    }
    // learnharness://settings/general or learnharness://open?section=general
    let section = url
        .query_pairs()
        .find(|(key, _)| key == "section")
        .map(|(_, value)| value.into_owned())
        .or_else(|| {
            if url.host_str() == Some("settings") {
                url.path()
                    .trim_start_matches('/')
                    .split('/')
                    .next()
                    .filter(|part| !part.is_empty())
                    .map(str::to_string)
            } else {
                None
            }
        })
        .unwrap_or_else(|| "general".to_string());

    commands::emit_open_settings(app, Some(section));
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_focus();
    }
}
