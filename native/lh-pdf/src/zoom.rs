//! Pure zoom/fit maths mirrored from `lib/reader-zoom.ts` so the native PDF
//! viewer zooms exactly like the web reader (same steps, wheel sensitivity and
//! clamps). No UI or pdfium types here.

/// Discrete toolbar steps: 25% … 500%, identical to the web.
pub const ZOOM_STEPS: [f32; 15] = [0.25, 0.5, 0.67, 0.75, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0];
pub const MIN_SCALE: f32 = ZOOM_STEPS[0];
pub const MAX_SCALE: f32 = ZOOM_STEPS[14];

const EPSILON: f32 = 1e-6;

pub fn clamp_scale(value: f32) -> f32 {
    if !value.is_finite() {
        return 1.0;
    }
    value.clamp(MIN_SCALE, MAX_SCALE)
}

pub fn next_zoom_step(scale: f32) -> f32 {
    let value = clamp_scale(scale);
    ZOOM_STEPS.into_iter().find(|step| *step > value + EPSILON).unwrap_or(MAX_SCALE)
}

pub fn previous_zoom_step(scale: f32) -> f32 {
    let value = clamp_scale(scale);
    ZOOM_STEPS.into_iter().rev().find(|step| *step < value - EPSILON).unwrap_or(MIN_SCALE)
}

/// Pixel, line and page wheel deltas all map through the web's exp(-dy*0.002).
pub fn wheel_delta_to_scale(scale: f32, delta_y: f32, delta_mode: u8) -> f32 {
    let pixels = match delta_mode {
        1 => delta_y * 16.0,
        2 => delta_y * 120.0,
        _ => delta_y,
    };
    clamp_scale(scale * (-pixels * 0.002).exp())
}

/// Fit the page width into a viewport with `padding` pixels of breathing room.
pub fn fit_width(viewport_width: f32, page_width: f32, padding: f32) -> f32 {
    if !(page_width > 0.0) {
        return 1.0;
    }
    clamp_scale((viewport_width - padding) / page_width)
}

/// Fit the whole page (width *and* height) into the viewport.
pub fn fit_page(viewport_width: f32, viewport_height: f32, page_width: f32, page_height: f32, padding: f32) -> f32 {
    if !(page_width > 0.0) || !(page_height > 0.0) {
        return 1.0;
    }
    clamp_scale(((viewport_width - padding) / page_width).min((viewport_height - padding) / page_height))
}

/// Scroll offset that keeps a point `anchor` pixels inside the viewport over
/// the same document point when the scale changes.
pub fn zoom_anchor_offset(scroll_offset: f32, anchor: f32, old_scale: f32, new_scale: f32) -> f32 {
    if !(old_scale > 0.0) || !(new_scale > 0.0) {
        return scroll_offset;
    }
    (scroll_offset + anchor) * (new_scale / old_scale) - anchor
}

pub fn zoom_percent(scale: f32) -> i32 {
    (scale * 100.0).round() as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_handles_nan_and_the_web_limits() {
        assert_eq!(clamp_scale(f32::NAN), 1.0);
        assert_eq!(clamp_scale(0.01), MIN_SCALE);
        assert_eq!(clamp_scale(99.0), MAX_SCALE);
        assert_eq!(clamp_scale(1.4), 1.4);
    }

    #[test]
    fn steps_are_strictly_adjacent() {
        assert_eq!(next_zoom_step(1.0), 1.1);
        assert_eq!(next_zoom_step(1.1), 1.25);
        assert_eq!(next_zoom_step(5.0), MAX_SCALE);
        assert_eq!(previous_zoom_step(1.0), 0.9);
        assert_eq!(previous_zoom_step(0.25), MIN_SCALE);
    }

    #[test]
    fn wheel_zoom_matches_the_web_sensitivity_and_modes() {
        let zoomed_in = wheel_delta_to_scale(1.0, -100.0, 0);
        assert!((zoomed_in - 1.2214).abs() < 0.001, "got {zoomed_in}");
        let zoomed_out = wheel_delta_to_scale(1.0, 100.0, 0);
        assert!((zoomed_out - 0.8187).abs() < 0.001, "got {zoomed_out}");
        assert_eq!(wheel_delta_to_scale(1.0, -1.0, 1), wheel_delta_to_scale(1.0, -16.0, 0));
        assert_eq!(wheel_delta_to_scale(1.0, -1.0, 2), wheel_delta_to_scale(1.0, -120.0, 0));
    }

    #[test]
    fn fit_width_and_fit_page_use_the_same_padding_as_the_web() {
        assert_eq!(fit_width(1024.0, 612.0, 64.0), clamp_scale(960.0 / 612.0));
        assert_eq!(fit_page(1024.0, 768.0, 612.0, 792.0, 64.0), clamp_scale(704.0 / 792.0));
        assert_eq!(fit_width(1024.0, 0.0, 64.0), 1.0);
        assert_eq!(fit_page(1024.0, 768.0, 0.0, 792.0, 64.0), 1.0);
    }

    #[test]
    fn anchor_keeps_the_point_under_the_cursor_fixed() {
        assert_eq!(zoom_anchor_offset(100.0, 200.0, 1.0, 2.0), 400.0);
        assert_eq!(zoom_anchor_offset(100.0, 200.0, 2.0, 1.0), -50.0);
        assert_eq!(zoom_anchor_offset(100.0, 200.0, 0.0, 2.0), 100.0);
    }

    #[test]
    fn percent_label_rounds_like_the_web() {
        assert_eq!(zoom_percent(0.67), 67);
        assert_eq!(zoom_percent(1.0), 100);
        assert_eq!(zoom_percent(1.666), 167);
    }
}
