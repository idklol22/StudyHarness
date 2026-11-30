//! One-for-one port of `tests/study-space-geometry.test.ts` (8 cases).
mod common;

use common::rect;
use lh_workspace::geometry::{
    drop_target_from_point, scroll_left_for_drag, ColumnBox, DropTarget, Point, TileBox, EDGE_ZONE,
};

fn columns() -> Vec<ColumnBox> {
    vec![
        ColumnBox { id: "col-1".to_owned(), rect: rect(100.0, 50.0, 400.0, 450.0), row_id: None },
        ColumnBox { id: "col-2".to_owned(), rect: rect(460.0, 50.0, 760.0, 450.0), row_id: None },
    ]
}

fn tiles() -> Vec<TileBox> {
    vec![
        TileBox { id: "a".to_owned(), rect: rect(100.0, 50.0, 400.0, 248.0), tabs: None, row_id: None },
        TileBox { id: "b".to_owned(), rect: rect(100.0, 258.0, 400.0, 450.0), tabs: None, row_id: None },
        TileBox { id: "c".to_owned(), rect: rect(460.0, 50.0, 760.0, 450.0), tabs: None, row_id: None },
    ]
}

fn kind(target: &Option<DropTarget>) -> &'static str {
    match target {
        Some(DropTarget::Edge { .. }) => "edge",
        Some(DropTarget::Stack { .. }) => "stack",
        Some(DropTarget::Tab { .. }) => "tab",
        Some(DropTarget::Background { .. }) => "background",
        None => "none",
    }
}

// ---------------------------------------------------------------- dropTargetFromPoint

#[test]
fn detects_the_left_edge_within_24_px() {
    let target = drop_target_from_point(&Point { x: 110.0, y: 200.0 }, &columns(), &tiles());
    assert_eq!(kind(&target), "edge");
    assert!(matches!(&target, Some(DropTarget::Edge { column_id, .. }) if column_id == "col-1"));
    assert_eq!(EDGE_ZONE, 24.0);
}

#[test]
fn detects_the_right_edge_within_24_px() {
    let target = drop_target_from_point(&Point { x: 390.0, y: 200.0 }, &columns(), &tiles());
    assert_eq!(kind(&target), "edge");
    assert!(matches!(&target, Some(DropTarget::Edge { column_id, .. }) if column_id == "col-1"));
}

#[test]
fn does_not_treat_points_further_in_as_edges() {
    let target = drop_target_from_point(&Point { x: 130.0, y: 200.0 }, &columns(), &tiles());
    assert_ne!(kind(&target), "edge");
}

#[test]
fn detects_the_upper_and_lower_bands_of_a_tiles_middle_60_percent_as_stack_targets() {
    // Tile a spans y 50..248: middle 60% is 89.6..208.4.
    let above = drop_target_from_point(&Point { x: 250.0, y: 120.0 }, &columns(), &tiles());
    assert_eq!(kind(&above), "stack");
    assert!(matches!(&above, Some(DropTarget::Stack { tile_id, before: true, .. }) if tile_id == "a"));

    let below = drop_target_from_point(&Point { x: 250.0, y: 180.0 }, &columns(), &tiles());
    assert_eq!(kind(&below), "stack");
    assert!(matches!(&below, Some(DropTarget::Stack { tile_id, before: false, .. }) if tile_id == "a"));

    // The top/bottom 20% bands are not stack targets.
    let top = drop_target_from_point(&Point { x: 250.0, y: 70.0 }, &columns(), &tiles());
    assert_ne!(kind(&top), "stack");
    let bottom = drop_target_from_point(&Point { x: 250.0, y: 240.0 }, &columns(), &tiles());
    assert_ne!(kind(&bottom), "stack");
}

#[test]
fn reports_the_column_background_between_columns_with_a_thin_insertion_line() {
    let target = drop_target_from_point(&Point { x: 430.0, y: 400.0 }, &columns(), &tiles());
    assert_eq!(kind(&target), "background");
    assert!(matches!(&target, Some(DropTarget::Background { column_id, .. }) if column_id == "col-1"));
    // A plain background drop is a thin insertion line at the nearest edge,
    // never a translucent phantom column outline.
    match &target {
        Some(DropTarget::Background { marker, .. }) => {
            assert_eq!(marker.width, 0.0);
            assert!(marker.height > 0.0);
        }
        _ => panic!("expected a background target"),
    }
}

#[test]
fn returns_none_when_there_are_no_columns() {
    assert!(drop_target_from_point(&Point { x: 100.0, y: 100.0 }, &[], &[]).is_none());
}

// ---------------------------------------------------------------- scrollLeftForDrag

#[test]
fn dragging_left_increases_scroll_left_and_dragging_right_decreases_it() {
    assert_eq!(scroll_left_for_drag(100.0, 500.0, 400.0, 1000.0), 200.0);
    assert_eq!(scroll_left_for_drag(100.0, 500.0, 600.0, 1000.0), 0.0);
}

#[test]
fn clamps_to_zero_max_and_tolerates_non_finite_input() {
    assert_eq!(scroll_left_for_drag(100.0, 500.0, -1000.0, 300.0), 300.0);
    assert_eq!(scroll_left_for_drag(100.0, f64::NAN, 400.0, 300.0), 100.0);
    assert_eq!(scroll_left_for_drag(100.0, 500.0, 400.0, f64::NAN), 0.0);
}
