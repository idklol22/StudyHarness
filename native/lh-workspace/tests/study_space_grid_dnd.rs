//! One-for-one port of `tests/study-space-grid-dnd.test.ts` (7 cases).
mod common;

use common::{json, rect, tile, tiles_map};
use lh_workspace::dnd::{apply_drop, drop_target_at, DndColumn, DndGeometry, DndGroup, DndRow, DndTab, DndTarget, DragSource};
use lh_workspace::geometry::Point;
use lh_workspace::grid::{columns_in_row, row_for_tile, GridRow};
use lh_workspace::layout::{
    assert_layout_invariant, column_tile_ids, empty_study_space, Column, ColumnWidth,
    StudySpaceState,
};

fn col(id: &str, ids: &[&str], row_id: &str) -> Column {
    Column::new(id, ColumnWidth::Half, vec![common::group(&format!("g-{id}"), ids)], Some(row_id))
}

fn state() -> StudySpaceState {
    let mut result = empty_study_space();
    result.columns = vec![col("col-1", &["a"], "row-1"), col("col-2", &["b"], "row-2")];
    result.rows = Some(vec![GridRow::new("row-1"), GridRow::new("row-2")]);
    result.tiles = tiles_map(vec![tile("a"), tile("b")]);
    result.focused_tile_id = Some("a".to_owned());
    result
}

fn dnd_column(id: &str, x: f64, y: f64, ids: &[&str], group_id: &str) -> DndColumn {
    let tabs: Vec<DndTab> = ids
        .iter()
        .enumerate()
        .map(|(index, tab_id)| DndTab {
            id: (*tab_id).to_owned(),
            rect: rect(
                x + index as f64 * 100.0,
                y,
                x + index as f64 * 100.0 + 100.0,
                y + 30.0,
            ),
        })
        .collect();
    DndColumn {
        id: id.to_owned(),
        index: 0,
        rect: rect(x, y, x + 400.0, y + 300.0),
        groups: vec![DndGroup {
            id: group_id.to_owned(),
            rect: rect(x, y, x + 400.0, y + 300.0),
            tab_bar: rect(x, y, x + 400.0, y + 30.0),
            tabs,
        }],
    }
}

fn geometry() -> DndGeometry {
    let row1 = rect(0.0, 0.0, 1000.0, 300.0);
    let row2 = rect(0.0, 400.0, 1000.0, 700.0);
    DndGeometry {
        strip: rect(0.0, 0.0, 1000.0, 700.0),
        columns: vec![dnd_column("col-1", 0.0, 0.0, &["a"], "g-col-1")],
        rows: Some(vec![
            DndRow {
                id: "row-1".to_owned(),
                strip: row1,
                columns: vec![dnd_column("col-1", 0.0, 0.0, &["a"], "g-col-1")],
            },
            DndRow {
                id: "row-2".to_owned(),
                strip: row2,
                columns: vec![dnd_column("col-2", 0.0, 400.0, &["b"], "g-col-2")],
            },
        ]),
    }
}

fn window_source() -> DragSource {
    DragSource::Window { group_id: "g-col-1".to_owned() }
}

fn tile_ids_in_row(space: &StudySpaceState, row_id: &str) -> Vec<String> {
    columns_in_row(space, row_id).iter().flat_map(column_tile_ids).collect()
}

// ---------------------------------------------------------------- dropTargetAt

#[test]
fn a_tab_bar_drop_in_another_row_carries_the_target_row_id() {
    let target = drop_target_at(&geometry(), &Point { x: 25.0, y: 410.0 }, &window_source());
    assert_eq!(
        serde_json::to_value(&target).expect("target serializes"),
        // Rust serializes DndTarget fields in snake_case (group_id/row_id);
        // the TS object uses camelCase. Same values, different key spelling.
        json(r#"{
            "kind": "tabbar", "group_id": "g-col-2", "index": 0, "row_id": "row-2",
            "marker": { "left": 0.0, "top": 400.0, "right": 2.0, "bottom": 430.0, "width": 2.0, "height": 30.0 }
        }"#)
    );
}

#[test]
fn a_gap_at_the_start_end_of_another_row_is_row_local() {
    let start = drop_target_at(&geometry(), &Point { x: 0.0, y: 500.0 }, &window_source());
    assert!(matches!(&start, DndTarget::Gap { .. }));
    match &start {
        DndTarget::Gap { column_index, row_id, .. } => {
            assert_eq!(*column_index, 0);
            assert_eq!(row_id.as_deref(), Some("row-2"));
        }
        _ => unreachable!(),
    }
    // A row with no columns accepts a gap at its start.
    let mut empty = geometry();
    empty.rows.as_mut().unwrap()[1] = DndRow {
        id: "row-2".to_owned(),
        strip: rect(0.0, 400.0, 1000.0, 700.0),
        columns: vec![],
    };
    let gap = drop_target_at(&empty, &Point { x: 20.0, y: 500.0 }, &window_source());
    assert!(matches!(&gap, DndTarget::Gap { .. }));
    assert!(matches!(&gap, DndTarget::Gap { row_id: Some(row_id), .. } if row_id == "row-2"));
}

#[test]
fn a_drop_between_rows_creates_a_new_row() {
    let target = drop_target_at(&geometry(), &Point { x: 100.0, y: 350.0 }, &window_source());
    assert!(matches!(&target, DndTarget::RowEdge { .. }));
    match &target {
        DndTarget::RowEdge { row_index, marker } => {
            assert_eq!(*row_index, 0);
            assert_eq!(marker.height, 2.0);
        }
        _ => unreachable!(),
    }
}

#[test]
fn legacy_flat_geometry_keeps_the_single_strip_behaviour() {
    let flat = DndGeometry {
        strip: rect(0.0, 0.0, 1000.0, 300.0),
        columns: geometry().rows.as_ref().unwrap()[0].columns.clone(),
        rows: None,
    };
    let target = drop_target_at(
        &flat,
        &Point { x: 50.0, y: 10.0 },
        &DragSource::Tab { tab_id: "b".to_owned(), from_group_id: "g-col-2".to_owned() },
    );
    assert!(matches!(target, DndTarget::Tabbar { .. }));
}

// ---------------------------------------------------------------- applyDrop

#[test]
fn a_tab_bar_target_in_another_row_joins_that_rows_group() {
    let target = drop_target_at(&geometry(), &Point { x: 50.0, y: 410.0 }, &window_source());
    let next = apply_drop(&state(), &window_source(), &target);
    assert_eq!(row_for_tile(&next, "a"), "row-2");
    assert_eq!(tile_ids_in_row(&next, "row-2"), vec!["b", "a"]);
    assert!(assert_layout_invariant(&next).is_empty(), "{:?}", assert_layout_invariant(&next));
}

#[test]
fn a_gap_in_another_row_creates_a_column_there() {
    let mut geo = geometry();
    geo.rows.as_mut().unwrap()[1] = DndRow {
        id: "row-2".to_owned(),
        strip: rect(0.0, 400.0, 1000.0, 700.0),
        columns: vec![],
    };
    let target = drop_target_at(&geo, &Point { x: 20.0, y: 500.0 }, &window_source());
    let next = apply_drop(&state(), &window_source(), &target);
    assert_eq!(row_for_tile(&next, "a"), "row-2");
    assert_eq!(columns_in_row(&next, "row-2").len(), 2, "the gap adds a column beside the existing row-2 column");
    assert!(assert_layout_invariant(&next).is_empty(), "{:?}", assert_layout_invariant(&next));
}

#[test]
fn a_row_edge_drop_moves_the_whole_window_into_a_new_row() {
    let target = drop_target_at(&geometry(), &Point { x: 100.0, y: 350.0 }, &window_source());
    let next = apply_drop(&state(), &window_source(), &target);
    assert_eq!(next.rows.as_ref().map(|rows| rows.len()), Some(2), "the emptied source row is pruned");
    assert_eq!(row_for_tile(&next, "a"), "row-3");
    assert_eq!(row_for_tile(&next, "b"), "row-2");
    assert!(assert_layout_invariant(&next).is_empty(), "{:?}", assert_layout_invariant(&next));
}
