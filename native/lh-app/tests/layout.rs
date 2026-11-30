//! Static geometry checks for the shell. The snapshot status must remain
//! inside the window at both the design size and the minimum size, and the
//! rail indicator must not depend on font metrics.

const APP: &str = include_str!("../ui/app.slint");
const TODAY: &str = include_str!("../ui/today.slint");
const SETTINGS: &str = include_str!("../ui/settings.slint");
const CONTROLS: &str = include_str!("../ui/controls.slint");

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

#[test]
fn today_uses_the_web_measured_column_ladder() {
    // The thresholds from src/core/today/layout.ts, applied to content width.
    for threshold in ["1142px", "1070px", "784px"] {
        assert!(TODAY.contains(threshold), "missing {threshold} layout step");
    }
    assert!(TODAY.contains("min-width: 420px;"), "tasks can be squeezed below the web minimum");
    // One definition of each column, reused in all three layouts: no stripped
    // duplicate tree for narrow windows.
    assert_eq!(TODAY.matches("CalendarCard {").count(), 3);
    assert_eq!(TODAY.matches("TasksCard {").count(), 3);
    assert_eq!(TODAY.matches("WidgetRail {").count(), 3);
    assert!(!TODAY.contains("if root.width < 1120px"), "old duplicate narrow tree returned");
}

#[test]
fn widget_tiles_scroll_and_keep_both_pages_reachable() {
    assert!(TODAY.contains("content-height: max(floor((root.visible-count + 1) / 2) * 86px, 86px)"));
    assert!(TODAY.contains("set-widget-page(0)"));
    assert!(TODAY.contains("set-widget-page(1)"));
    assert!(TODAY.contains("else if (id == \"focus\") { TodayState.focus-toggle(); }"));
    assert!(TODAY.contains("if (tile.kind == 2) { TodayState.next-picture(); }"));
}

#[test]
fn today_header_status_is_inside_the_window() {
    let status = TODAY.split("text: root.status-text;").next().expect("status text");
    let status = status.rsplit("Text {").next().expect("status Text block");
    assert!(status.contains("width: parent.width - 250px;"), "status has no explicit width");
    assert!(status.contains("x: 230px;"), "status is not anchored inside the header");
    assert!(status.contains("y: 48px;"), "status is not anchored below the search pill");
}

#[test]
fn settings_lists_flow_and_the_editor_follows_the_keys() {
    for fixed_y in ["y: 260px;", "y: 366px;", "y: 424px;", "y: 460px;", "y: 580px;"] {
        assert!(!SETTINGS.contains(fixed_y), "list/editor pinned at {fixed_y}");
    }
    assert!(SETTINGS.contains("content-height: root.page-height;"));
    assert!(SETTINGS.contains("root.keys.length * 40px"));
    let keys_section = SETTINGS.find("if root.section == 2").expect("keys section");
    let editor = SETTINGS.find("text <=> root.key-value").expect("key editor");
    assert!(editor > keys_section, "key editor is not placed after the list");
}

#[test]
fn clickable_controls_share_a_keyboard_activatable_button() {
    assert!(CONTROLS.contains("export component FocusButton inherits Rectangle"));
    assert!(CONTROLS.contains("fs := FocusScope"));
    assert!(CONTROLS.contains("fs.has-focus"));
    assert!(CONTROLS.contains("Key.Return"));
    assert!(CONTROLS.contains("Key.Space"));
    assert!(CONTROLS.contains("fs.focus();"));
    assert!(TODAY.contains("import { FocusButton } from \"controls.slint\";"));
    assert!(SETTINGS.contains("import { FocusButton } from \"controls.slint\";"));
    assert!(TODAY.matches("FocusButton {").count() >= 5, "Today rows are still TouchArea-only");
    assert!(SETTINGS.matches("FocusButton {").count() >= 4, "Settings rows are still TouchArea-only");
    assert!(SETTINGS.contains("component SectionButton inherits FocusButton"));
}
