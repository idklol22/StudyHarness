//! Pure-Rust mirror of the token tables in `app/globals.css` and
//! `src/core/themes.ts`, plus the motion tokens for the Slint global.
//!
//! Dark = the `:root, .dark` literals in `globals.css`. Light = the
//! `Default Light` preset mapped through `themeVars()`/`deriveTune()` in
//! `src/core/themes.ts` (the web app sets those values inline at first paint).
//! Glass uses a translucent card surface; Minimal is flat and opaque.

use crate::model::{Look, Mode};
use std::time::Duration;

/// `#rrggbbaa` colour, kept dependency-free so the mirror is easy to audit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub fn hex(self) -> String {
        if self.a == 255 {
            format!("#{:02x}{:02x}{:02x}", self.r, self.g, self.b)
        } else {
            format!("#{:02x}{:02x}{:02x}{:02x}", self.r, self.g, self.b, self.a)
        }
    }
}

/// The semantic tokens the shell binds. Field names mirror the CSS variables
/// (`--card`, `--muted-foreground`, `--lh-surface-2`, …).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeTokens {
    pub look: Look,
    pub mode: Mode,
    pub background: Rgba,
    pub foreground: Rgba,
    pub card: Rgba,
    pub card_foreground: Rgba,
    pub border: Rgba,
    pub accent: Rgba,
    pub accent_foreground: Rgba,
    pub muted: Rgba,
    pub muted_foreground: Rgba,
    pub ring: Rgba,
    pub selection: Rgba,
    pub surface2: Rgba,
    pub raised: Rgba,
    pub border_strong: Rgba,
    pub text_faint: Rgba,
    pub error: Rgba,
    pub success: Rgba,
    pub warning: Rgba,
    pub font_family: &'static str,
    pub shadow: &'static str,
}

/// The active palette for one look × mode combination.
pub fn tokens(look: Look, mode: Mode) -> ThemeTokens {
    let (dark, card_rgb) = match mode {
        Mode::Dark => (true, (13, 13, 13)), // --card: #0d0d0d
        Mode::Light => (false, (240, 240, 240)), // --card: #f0f0f0
    };
    let card_alpha = match look {
        Look::Glass => 184, // 72% — the web app's glass tile mix
        Look::Minimal => 255,
    };
    let (r, g, b) = card_rgb;
    let selection = if dark {
        Rgba::rgba(212, 212, 212, 71) // rgba(212,212,212,0.28)
    } else {
        Rgba::rgba(51, 51, 51, 56) // rgba(51,51,51,0.22)
    };
    ThemeTokens {
        look,
        mode,
        background: if dark { Rgba::rgb(5, 5, 5) } else { Rgba::rgb(250, 250, 250) },
        foreground: if dark { Rgba::rgb(242, 242, 242) } else { Rgba::rgb(17, 17, 17) },
        card: Rgba::rgba(r, g, b, card_alpha),
        card_foreground: if dark { Rgba::rgb(242, 242, 242) } else { Rgba::rgb(17, 17, 17) },
        border: if dark { Rgba::rgb(31, 31, 31) } else { Rgba::rgb(222, 222, 222) },
        accent: if dark { Rgba::rgb(27, 27, 27) } else { Rgba::rgb(226, 226, 226) },
        accent_foreground: if dark { Rgba::rgb(242, 242, 242) } else { Rgba::rgb(17, 17, 17) },
        muted: if dark { Rgba::rgb(13, 13, 13) } else { Rgba::rgb(240, 240, 240) },
        muted_foreground: if dark { Rgba::rgb(143, 143, 143) } else { Rgba::rgb(107, 107, 107) },
        ring: if dark { Rgba::rgb(212, 212, 212) } else { Rgba::rgb(51, 51, 51) },
        selection,
        surface2: if dark { Rgba::rgb(19, 19, 19) } else { Rgba::rgb(232, 232, 232) },
        raised: if dark { Rgba::rgb(24, 24, 24) } else { Rgba::rgb(224, 224, 224) },
        border_strong: if dark { Rgba::rgb(110, 110, 110) } else { Rgba::rgb(130, 130, 130) },
        text_faint: if dark { Rgba::rgb(118, 118, 118) } else { Rgba::rgb(150, 150, 150) },
        error: if dark { Rgba::rgb(229, 72, 77) } else { Rgba::rgb(201, 48, 56) },
        success: if dark { Rgba::rgb(70, 167, 88) } else { Rgba::rgb(47, 125, 67) },
        warning: if dark { Rgba::rgb(229, 160, 59) } else { Rgba::rgb(154, 106, 31) },
        font_family: "Inter",
        shadow: if dark { "0 18px 50px rgba(0, 0, 0, 0.55)" } else { "0 14px 40px rgba(0, 0, 0, 0.16)" },
    }
}

/// `fast` / `base` / `slow` and the standard easing from `globals.css`
/// (`cubic-bezier(0.2, 0.8, 0.2, 1)`). Reduced motion collapses every
/// duration to zero — content appears instantly, never animates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MotionTokens {
    pub fast: Duration,
    pub base: Duration,
    pub slow: Duration,
    pub easing: &'static str,
}

pub fn motion(reduced_motion: bool) -> MotionTokens {
    if reduced_motion {
        MotionTokens { fast: Duration::ZERO, base: Duration::ZERO, slow: Duration::ZERO, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
    } else {
        MotionTokens {
            fast: Duration::from_millis(120),
            base: Duration::from_millis(200),
            slow: Duration::from_millis(320),
            easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dark_matches_globals_css_literals() {
        let dark = tokens(Look::Minimal, Mode::Dark);
        assert_eq!(dark.background.hex(), "#050505");
        assert_eq!(dark.foreground.hex(), "#f2f2f2");
        assert_eq!(dark.card.hex(), "#0d0d0d");
        assert_eq!(dark.border.hex(), "#1f1f1f");
        assert_eq!(dark.muted_foreground.hex(), "#8f8f8f");
        assert_eq!(dark.ring.hex(), "#d4d4d4");
        assert_eq!(dark.surface2.hex(), "#131313");
        assert_eq!(dark.raised.hex(), "#181818");
        assert_eq!(dark.border_strong.hex(), "#6e6e6e");
        assert_eq!(dark.text_faint.hex(), "#767676");
    }

    #[test]
    fn light_matches_default_light_theme() {
        let light = tokens(Look::Minimal, Mode::Light);
        assert_eq!(light.background.hex(), "#fafafa");
        assert_eq!(light.foreground.hex(), "#111111");
        assert_eq!(light.card.hex(), "#f0f0f0");
        assert_eq!(light.border.hex(), "#dedede");
        assert_eq!(light.muted_foreground.hex(), "#6b6b6b");
        assert_eq!(light.accent.hex(), "#e2e2e2");
        assert_eq!(light.ring.hex(), "#333333");
        assert_eq!(light.surface2.hex(), "#e8e8e8");
        assert_eq!(light.raised.hex(), "#e0e0e0");
        assert_eq!(light.border_strong.hex(), "#828282");
        assert_eq!(light.text_faint.hex(), "#969696");
    }

    #[test]
    fn glass_is_translucent_minimal_is_flat() {
        assert_eq!(tokens(Look::Glass, Mode::Dark).card.a, 184);
        assert_eq!(tokens(Look::Minimal, Mode::Dark).card.a, 255);
        assert_eq!(tokens(Look::Glass, Mode::Light).card.a, 184);
        assert_eq!(tokens(Look::Minimal, Mode::Light).card.a, 255);
    }

    #[test]
    fn reduced_motion_collapses_durations() {
        let normal = motion(false);
        assert_eq!(normal.fast, Duration::from_millis(120));
        assert_eq!(normal.base, Duration::from_millis(200));
        assert_eq!(normal.slow, Duration::from_millis(320));
        assert_eq!(normal.easing, "cubic-bezier(0.2, 0.8, 0.2, 1)");

        let reduced = motion(true);
        assert_eq!(reduced.fast, Duration::ZERO);
        assert_eq!(reduced.base, Duration::ZERO);
        assert_eq!(reduced.slow, Duration::ZERO);
    }
}
