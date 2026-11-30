//! Boot-time native chrome projection, ported from
//! `electron/appearance-chrome.cjs`. Keeps the preset catalog pinned so the
//! window paints the right color before the renderer reports a theme.

use std::fs;
use std::path::Path;

use tauri::window::Color;

use crate::state::Appearance;

/// Copy of core's BUILTIN_THEMES projection. Keep in sync with
/// `tests/appearance-chrome.test.ts`.
const PRESETS: &[(&str, &str, &str)] = &[
    ("default", "dark", "#050505"),
    ("midnight", "dark", "#060606"),
    ("smoke", "dark", "#060606"),
    ("graphite", "dark", "#1c1d20"),
    ("contrast", "dark", "#000000"),
    ("red", "dark", "#0b0707"),
    ("orange", "dark", "#0b0805"),
    ("ember", "dark", "#140a07"),
    ("emerald", "dark", "#04110c"),
    ("ocean", "dark", "#041218"),
    ("sapphire", "dark", "#070b1a"),
    ("citrus", "dark", "#0e1206"),
    ("blue", "light", "#f5f8fe"),
    ("nimbus", "dark", "#05060f"),
    ("uzumaki", "dark", "#0b0b0a"),
    ("grove", "dark", "#030814"),
    ("cyberpunk", "dark", "#070414"),
    ("neon-drive", "dark", "#0b0420"),
    ("game-of-life", "dark", "#04070e"),
    ("cozy-room", "dark", "#110b13"),
    ("default-light", "light", "#fafafa"),
    ("catppuccin-latte", "light", "#eff1f5"),
    ("catppuccin-frappe", "dark", "#303446"),
    ("catppuccin-macchiato", "dark", "#24273a"),
    ("catppuccin-mocha", "dark", "#1e1e2e"),
    ("rose-pine", "dark", "#191724"),
    ("rose-pine-dawn", "light", "#faf4ed"),
    ("gruvbox-dark", "dark", "#282828"),
    ("ivory", "light", "#faf9f5"),
    ("pastel", "light", "#f2f0e8"),
    ("nvchad-onedark", "dark", "#1e222a"),
];

const COLOR_KEYS: &[&str] = &[
    "background", "surface", "border", "text", "textMuted", "accent", "bold", "italic",
    "code", "error", "success", "warning",
];

fn is_hex(value: &str) -> bool {
    let body = value.strip_prefix('#').unwrap_or(value);
    (body.len() == 3 || body.len() == 6) && body.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `normalizeAppearance` in the Electron shell.
pub fn normalize(mode: Option<&str>, background: Option<&str>) -> Appearance {
    Appearance {
        mode: if mode == Some("light") { "light" } else { "dark" }.into(),
        background: background.filter(|v| is_hex(v)).map(str::to_string),
    }
}

/// Read the same `settings.json` / custom theme the server reads.
pub fn read(data_dir: &Path) -> Appearance {
    let settings: Option<serde_json::Value> = fs::read_to_string(data_dir.join("settings.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());
    let appearance = settings
        .as_ref()
        .and_then(|v| v.get("appearance"))
        .and_then(|v| v.as_object());
    let override_bg = appearance
        .and_then(|a| a.get("background"))
        .and_then(|v| v.as_str());
    let theme_id = appearance
        .and_then(|a| a.get("theme"))
        .and_then(|v| v.as_str())
        .unwrap_or("default");

    let preset: (String, String) = PRESETS
        .iter()
        .find(|(id, _, _)| *id == theme_id)
        .map(|(_, mode, bg)| ((*mode).to_string(), (*bg).to_string()))
        .or_else(|| {
            if theme_id.len() <= 64
                && !theme_id.is_empty()
                && theme_id
                    .bytes()
                    .enumerate()
                    .all(|(i, b)| b.is_ascii_lowercase() || (b == b'-' && i > 0))
            {
                let path = data_dir.join("themes").join(format!("{theme_id}.json"));
                let custom: Option<serde_json::Value> =
                    fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok());
                if let Some(theme) = custom {
                    let name_ok = theme
                        .get("name")
                        .and_then(|v| v.as_str())
                        .is_some_and(|n| !n.trim().is_empty() && n.bytes().any(|b| b.is_ascii_alphanumeric()));
                    let colors_ok = theme.get("colors").and_then(|v| v.as_object()).is_some_and(|colors| {
                        COLOR_KEYS.iter().all(|key| {
                            colors
                                .get(*key)
                                .and_then(|v| v.as_str())
                                .is_some_and(is_hex)
                        })
                    });
                    if name_ok && colors_ok {
                        let colors = theme.get("colors").and_then(|v| v.as_object()).unwrap();
                        let mode = if theme.get("mode").and_then(|v| v.as_str()) == Some("light") {
                            "light"
                        } else {
                            "dark"
                        };
                        let background = colors
                            .get("background")
                            .and_then(|v| v.as_str())
                            .unwrap_or("#050505")
                            .to_string();
                        return Some((mode.to_string(), background));
                    }
                }
            }
            None
        })
        .unwrap_or_else(|| ("dark".to_string(), "#050505".to_string()));

    normalize(Some(&preset.0), override_bg.or(Some(preset.1.as_str())))
}

fn parse_hex(value: &str) -> (u8, u8, u8) {
    let body = value.strip_prefix('#').unwrap_or(value);
    let full = if body.len() == 3 {
        format!(
            "{}{}{}{}{}{}",
            &body[0..1], &body[0..1], &body[1..2], &body[1..2], &body[2..3], &body[2..3]
        )
    } else {
        body.to_string()
    };
    let byte = |from: usize| u8::from_str_radix(&full[from..from + 2], 16).unwrap_or(0);
    (byte(0), byte(2), byte(4))
}

/// Native window background; the alpha byte is opaque.
pub fn chrome_color(appearance: &Appearance) -> Color {
    let hex = appearance
        .background
        .as_deref()
        .unwrap_or(if appearance.mode == "light" { "#f5f5f3" } else { "#050505" });
    let (r, g, b) = parse_hex(hex);
    Color(r, g, b, 255)
}
