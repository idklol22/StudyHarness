//! One-for-one port of `tests/study-space-drag-label.test.ts` (4 cases).
mod common;

use lh_workspace::geometry::{clamp_drag_label, Point};

// The TS helper omits `offset`; the Rust API requires it (default is 12).
const SIZE: (f64, f64) = (240.0, 30.0);
const VIEWPORT: (f64, f64) = (1280.0, 800.0);

fn clamp(x: f64, y: f64, viewport: (f64, f64), offset: f64) -> (f64, f64) {
    let result = clamp_drag_label(Point { x, y }, SIZE, viewport, offset);
    (result.x, result.y)
}

#[test]
fn a_drag_label_near_the_right_bottom_edge_stays_fully_on_screen() {
    assert_eq!(clamp(1275.0, 795.0, VIEWPORT, 12.0), (1032.0, 762.0));
}

#[test]
fn a_drag_label_near_the_left_top_edge_keeps_its_margin() {
    assert_eq!(clamp(0.0, 0.0, VIEWPORT, 12.0), (12.0, 12.0));
    assert_eq!(clamp(-50.0, -50.0, VIEWPORT, 12.0), (8.0, 8.0));
}

#[test]
fn a_mid_viewport_pointer_keeps_the_normal_pointer_offset() {
    assert_eq!(clamp(400.0, 300.0, VIEWPORT, 12.0), (412.0, 312.0));
}

#[test]
fn a_missing_viewport_falls_back_to_the_raw_offset_and_never_emits_nan() {
    assert_eq!(clamp(10.0, 20.0, (0.0, 0.0), 12.0), (22.0, 32.0));
    assert_eq!(clamp(f64::NAN, f64::NAN, VIEWPORT, 12.0), (12.0, 12.0));
}
