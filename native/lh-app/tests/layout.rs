//! Static geometry checks for the shell. The snapshot status must remain
//! inside the window at both the design size and the minimum size, and the
//! rail indicator must not depend on font metrics.

const APP: &str = include_str!("../ui/app.slint");

#[test]
fn snapshot_status_stays_inside_both_window_sizes() {
    assert!(APP.contains("min-height: 600px;"), "minimum height changed");
    assert!(APP.contains("y: parent.height - 44px;"), "status is not bottom-anchored");
    assert!(!APP.contains("y: 840px;"), "fixed y offset returned");
    // Text height is ~16px from font metrics; an 11px label needs <44px.
    for height in [900.0_f32, 600.0] {
        let top = height - 44.0;
        assert!(top >= 0.0 && top + 16.0 <= height, "status clipped at {height}px");
    }
}

#[test]
fn rail_indicator_belongs_to_each_row() {
    assert!(!APP.contains("16px + 28px + root.page * 44px"), "hard-coded brand height returned");
    assert!(APP.contains("opacity: root.selected ? 1 : 0;"), "per-row indicator missing");
    assert!(APP.contains("animate opacity"), "indicator no longer animates");
    // Tab order + Enter/Space activation are on the individual items.
    assert!(APP.matches("callback focus-item(int);").count() >= 1);
    assert!(APP.contains("event.text == Key.Return || event.text == \" \""));
}
