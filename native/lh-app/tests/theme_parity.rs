//! The theme table lives in `ui/theme.slint` and is mirrored in Rust for
//! testing. This check makes any silent divergence a failing test, so a
//! restyle cannot leave one copy behind (review fix #8).

use lh_core::{motion, tokens, Look, Mode};
use std::time::Duration;

const THEME: &str = include_str!("../ui/theme.slint");
const APP: &str = include_str!("../ui/app.slint");

/// The expression assigned to `property <kind> name` in theme.slint.
fn declaration(kind: &str, name: &str) -> String {
    let prefix = format!("property <{kind}> {name}:");
    let line = THEME
        .lines()
        .find(|line| line.contains(&prefix))
        .unwrap_or_else(|| panic!("{prefix} missing from theme.slint"));
    line.split_once(':').unwrap().1.trim().trim_end_matches(';').trim().to_string()
}

/// Split `condition ? yes : no` into its two branches.
fn branches(expr: &str) -> (String, String) {
    let (_, rest) = expr.split_once(" ? ").expect("expected a conditional token");
    let (yes, no) = rest.split_once(" : ").expect("expected ? : branches");
    (yes.trim().to_string(), no.trim().to_string())
}

macro_rules! check_color {
    ($slint:literal, $field:ident) => {{
        let (dark, light) = branches(&declaration("color", $slint));
        assert_eq!(dark, tokens(Look::Minimal, Mode::Dark).$field.hex(), "dark {}", $slint);
        assert_eq!(light, tokens(Look::Minimal, Mode::Light).$field.hex(), "light {}", $slint);
    }};
}

#[test]
fn slint_colors_match_the_rust_mirror() {
    check_color!("background", background);
    check_color!("foreground", foreground);
    check_color!("card-foreground", card_foreground);
    check_color!("border", border);
    check_color!("accent", accent);
    check_color!("accent-foreground", accent_foreground);
    check_color!("muted", muted);
    check_color!("muted-foreground", muted_foreground);
    check_color!("ring", ring);
    check_color!("selection", selection);
    check_color!("surface-2", surface2);
    check_color!("raised", raised);
    check_color!("border-strong", border_strong);
    check_color!("text-faint", text_faint);
    check_color!("error", error);
    check_color!("success", success);
    check_color!("warning", warning);

    // `card` is a two-step conditional (mode, then look).
    let (dark_ref, light_ref) = branches(&declaration("color", "card"));
    assert_eq!(dark_ref, "dark-card");
    assert_eq!(light_ref, "light-card");
    let (glass, minimal) = branches(&declaration("color", "dark-card"));
    assert_eq!(glass, tokens(Look::Glass, Mode::Dark).card.hex());
    assert_eq!(minimal, tokens(Look::Minimal, Mode::Dark).card.hex());
    let (glass, minimal) = branches(&declaration("color", "light-card"));
    assert_eq!(glass, tokens(Look::Glass, Mode::Light).card.hex());
    assert_eq!(minimal, tokens(Look::Minimal, Mode::Light).card.hex());

    assert_eq!(
        declaration("string", "font-family"),
        format!("\"{}\"", tokens(Look::Glass, Mode::Dark).font_family)
    );
}

#[test]
fn slint_motion_matches_the_rust_mirror() {
    for (name, milliseconds, rust_duration) in [
        ("fast", 120, motion(false).fast),
        ("base", 200, motion(false).base),
        ("slow", 320, motion(false).slow),
    ] {
        let (reduced, normal) = branches(&declaration("duration", name));
        assert_eq!(reduced, "0ms", "{name} does not collapse under reduced motion");
        assert_eq!(normal, format!("{milliseconds}ms"), "{name} duration drifted");
        assert_eq!(rust_duration, Duration::from_millis(milliseconds));
    }

    let reduced = motion(true);
    assert_eq!((reduced.fast, reduced.base, reduced.slow), (Duration::ZERO, Duration::ZERO, Duration::ZERO));
    // The easing appears in the animated indicator; it must stay the same
    // curve the Rust mirror reports from globals.css.
    let easing = motion(false).easing;
    assert!(APP.contains(easing), "app.slint no longer uses {easing}");
}
