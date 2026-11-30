//! One-for-one port of `tests/study-space-t156-review.test.ts` (4 logic cases;
//! the CSS source-text case is intentionally not ported — see the final report).
mod common;

use common::{action_value, apply_action, json, tile, tiles_map};
use lh_workspace::grid::{columns_in_row, GridRow};
use lh_workspace::layout::{
    assert_layout_invariant, column_tile_ids, empty_study_space, Column, ColumnWidth,
    StudySpaceState,
};
use lh_workspace::overview::{
    overview_boxes, overview_box_height, overview_drop_action, overview_marker_for, overview_target,
    OverviewColumnBox, OverviewDrop,
};

// The TS `col` helper always writes an explicit rowId. Rust's `Column::new`
// omits it for the base row, so set it back to keep the TS box shapes.
fn col(id: &str, ids: &[&str], row_id: &str) -> Column {
    let mut result = Column::new(id, ColumnWidth::Half, vec![common::group(&format!("g-{id}"), ids)], Some(row_id));
    result.row_id = Some(row_id.to_owned());
    result
}

fn state_of(columns: Vec<Column>, row_ids: &[&str], tile_ids: &[&str]) -> StudySpaceState {
    let mut result = empty_study_space();
    result.columns = columns;
    result.rows = Some(row_ids.iter().map(|id| GridRow::new(id)).collect());
    result.tiles = tiles_map(tile_ids.iter().map(|id| tile(id)).collect::<Vec<_>>());
    result.focused_tile_id = tile_ids.first().map(|id| (*id).to_owned());
    result
}

fn tile_ids_in_row(space: &StudySpaceState, row_id: &str) -> Vec<Vec<String>> {
    columns_in_row(space, row_id).iter().map(column_tile_ids).collect()
}

// Review 2 ("dndRowEdge paints a var(--color-ring) line") reads the CSS file
// with readFileSync and asserts source text; it is not a logic test and is
// intentionally skipped in this native port.

// ---------------------------------------------------------------- review 4

#[test]
fn a_lower_rows_edge_reports_a_row_local_slot_and_its_column_before_after_identity() {
    // Row 1 has one box, row 2 has two: a global box index would be 2 for
    // col-3, but its slot inside row 2 is 1.
    let state = state_of(
        vec![
            col("col-1", &["a"], "row-1"),
            col("col-2", &["b"], "row-2"),
            col("col-3", &["c"], "row-2"),
        ],
        &["row-1", "row-2"],
        &["a", "b", "c"],
    );
    let boxes = overview_boxes(&state, 480.0, 400.0, 12.0, None);
    let band: Vec<&OverviewColumnBox> = boxes.iter().filter(|b| b.row_id.as_deref() == Some("row-2")).collect();
    assert_eq!(band.len(), 2);
    let point = |box_: &OverviewColumnBox, dx: f64| (box_.x + dx, box_.tabs[0].y + 5.0);

    let at_start = overview_target(point(band[1], 2.0), &boxes, 12.0, &[]);
    assert_eq!(
        serde_json::to_value(&at_start).expect("drop serializes"),
        // Rust serializes OverviewDrop as `columnedge` with snake_case fields.
        json(r#"{
            "type": "columnedge", "index": 1, "row_id": "row-2",
            "column_id": "col-3", "edge": "before"
        }"#)
    );
    let at_end = overview_target(point(band[1], band[1].w - 2.0), &boxes, 12.0, &[]);
    assert_eq!(
        serde_json::to_value(&at_end).expect("drop serializes"),
        json(r#"{
            "type": "columnedge", "index": 2, "row_id": "row-2",
            "column_id": "col-3", "edge": "after"
        }"#)
    );
}

#[test]
fn a_tile_dropped_at_the_start_of_another_row_lands_before_that_rows_column() {
    let state = state_of(
        vec![col("col-1", &["a"], "row-1"), col("col-2", &["b"], "row-2")],
        &["row-1", "row-2"],
        &["a", "b"],
    );
    let boxes = overview_boxes(&state, 480.0, 400.0, 12.0, None);
    let row2 = boxes.iter().find(|b| b.row_id.as_deref() == Some("row-2")).unwrap();
    let start = overview_target((row2.x + 2.0, row2.tabs[0].y + 5.0), &boxes, 12.0, &[]);
    assert!(matches!(start, OverviewDrop::ColumnEdge { .. }));

    let action = overview_drop_action(&state, "a", &start);
    assert_eq!(
        action_value(&action),
        // Rust serializes action fields in snake_case (TS uses camelCase).
        json(r#"{
            "type": "moveTileToRow", "id": "a", "to_row_id": "row-2",
            "column_id": "col-2", "new_column": true, "insert_before": true
        }"#)
    );
    let next = apply_action(&state, action);
    assert_eq!(tile_ids_in_row(&next, "row-2"), vec![vec!["a"], vec!["b"]]);
    assert!(assert_layout_invariant(&next).is_empty(), "{:?}", assert_layout_invariant(&next));

    let end = overview_target((row2.x + row2.w - 2.0, row2.tabs[0].y + 5.0), &boxes, 12.0, &[]);
    assert!(matches!(end, OverviewDrop::ColumnEdge { .. }));
    let after = apply_action(&state, overview_drop_action(&state, "a", &end));
    assert_eq!(tile_ids_in_row(&after, "row-2"), vec![vec!["b"], vec!["a"]]);
}

#[test]
fn an_edge_marker_uses_the_target_rows_own_x_y_and_height() {
    let state = state_of(
        vec![
            col("col-1", &["a"], "row-1"),
            col("col-2", &["b"], "row-2"),
            col("col-3", &["c"], "row-3"),
        ],
        &["row-1", "row-2", "row-3"],
        &["a", "b", "c"],
    );
    let boxes = overview_boxes(&state, 480.0, 400.0, 12.0, None);
    let (row1, row2, row3) = (&boxes[0], &boxes[1], &boxes[2]);
    assert!(
        row2.y.unwrap_or(0.0) > row1.y.unwrap_or(0.0) && row3.y.unwrap_or(0.0) > row2.y.unwrap_or(0.0),
        "three distinct row bands"
    );

    let at_start = overview_target((row2.x + 2.0, row2.tabs[0].y + 5.0), &boxes, 12.0, &[]);
    let start_marker = overview_marker_for(&at_start, &boxes).unwrap();
    let expected_h = (overview_box_height(row2) - row2.y.unwrap_or(0.0)).max(1.0);
    assert_eq!(
        serde_json::to_value(&start_marker).expect("marker serializes"),
        serde_json::json!({
            "kind": "edge", "x": row2.x, "y": row2.y.unwrap_or(0.0),
            "w": 2.0, "h": expected_h
        })
    );
    assert_ne!(start_marker.y, row3.y.unwrap_or(0.0), "not drawn in the last row's band");

    let at_end = overview_target((row2.x + row2.w - 2.0, row2.tabs[0].y + 5.0), &boxes, 12.0, &[]);
    let end_marker = overview_marker_for(&at_end, &boxes).unwrap();
    assert_eq!(end_marker.x, row2.x + row2.w, "x is the target column's trailing edge");
    assert_eq!(end_marker.y, row2.y.unwrap_or(0.0));
}

#[test]
fn a_legacy_flat_drop_keeps_its_original_marker_and_action_shapes() {
    let state = state_of(vec![col("col-1", &["a"], "row-1")], &["row-1"], &["a"]);
    let boxes = overview_boxes(&state, 480.0, 400.0, 12.0, None);
    let legacy = OverviewDrop::ColumnEdge { index: 1, row_id: None, column_id: None, edge: None };
    let expected_h = (overview_box_height(&boxes[0]) - boxes[0].y.unwrap_or(0.0)).max(1.0);
    assert_eq!(
        serde_json::to_value(&overview_marker_for(&legacy, &boxes).unwrap()).expect("marker serializes"),
        serde_json::json!({
            "kind": "edge", "x": boxes[0].x + boxes[0].w,
            "y": boxes[0].y.unwrap_or(0.0), "w": 2.0, "h": expected_h
        })
    );
    // Rust always serializes insertBefore:false here; TS omits the key for a
    // legacy drop with no explicit edge.
    assert_eq!(
        action_value(&overview_drop_action(&state, "a", &legacy)),
        json(r#"{
            "type": "moveTile", "id": "a", "to_column_id": "col-1",
            "new_column": true, "insert_before": false
        }"#)
    );
}
