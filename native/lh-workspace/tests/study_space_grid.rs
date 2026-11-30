//! One-for-one port of `tests/study-space-grid.test.ts` (25 cases).
mod common;

use common::{apply_action, assert_noop, column, group, open, tile, tiles_map};
use lh_workspace::grid::{
    columns_in_row, grid_drop_action, grid_key_for, next_row_id, row_for_tile, row_id_of_column,
    row_paging_index, rows_of, GridAxis, GridKey, GridRow, BASE_ROW_ID,
};
use lh_workspace::kinds::TileRef;
use lh_workspace::layout::{
    assert_layout_invariant, column_tile_ids, empty_study_space, parse_study_space, reading_order,
    serialize_study_space, Column, ColumnWidth, FloatingTile, StudySpaceAction, StudySpaceState,
};
use lh_workspace::overview::{
    overview_boxes, overview_target, OverviewColumnBox, OverviewDrop, OverviewTabBox,
};
use std::collections::BTreeMap;

fn col(id: &str, tab_ids: &[&str], row_id: Option<&str>) -> Column {
    let groups = if tab_ids.is_empty() {
        vec![]
    } else {
        vec![group(&format!("g-{id}"), tab_ids)]
    };
    let mut result = Column::new(id, ColumnWidth::Full, groups, row_id);
    if let Some(row_id) = row_id {
        // Match the TS `col` helper: an explicitly supplied rowId is kept even
        // for the base row (`Column::new` normally omits it).
        result.row_id = Some(row_id.to_owned());
    }
    result
}

fn rows(spec: &[(&str, bool)]) -> Vec<GridRow> {
    spec.iter()
        .map(|(id, scratch)| {
            if *scratch { GridRow::scratch(id) } else { GridRow::new(id) }
        })
        .collect()
}

fn state_of(
    rows: Vec<GridRow>,
    columns: Vec<Column>,
    tile_ids: &[&str],
    focused: Option<&str>,
) -> StudySpaceState {
    let mut state = empty_study_space();
    state.rows = Some(rows);
    state.columns = columns;
    state.tiles = tiles_map(tile_ids.iter().map(|id| tile(id)).collect::<Vec<TileRef>>());
    state.focused_tile_id = focused.map(str::to_owned);
    state
}

fn ids(state: &StudySpaceState) -> Vec<&str> {
    state.columns.iter().map(|column| column.id.as_str()).collect()
}

fn row_ids(state: &StudySpaceState) -> Vec<String> {
    rows_of(state).iter().map(|row| row.id.clone()).collect()
}

fn tile_ids_in_row(state: &StudySpaceState, row_id: &str) -> Vec<String> {
    columns_in_row(state, row_id)
        .iter()
        .flat_map(column_tile_ids)
        .collect()
}

// ---------------------------------------------------------------- rows and helpers

#[test]
fn empty_study_space_starts_with_one_scratch_base_row_and_a_tagged_column() {
    let s = empty_study_space();
    assert_eq!(s.rows, Some(vec![GridRow::scratch("row-1")]));
    // Rust omits `rowId` for the implicit base row; the effective row is row-1.
    assert_eq!(row_id_of_column(s.columns.first()), BASE_ROW_ID.to_owned());
    assert_eq!(rows_of(&s), vec![GridRow::scratch("row-1")]);
}

#[test]
fn a_legacy_state_without_rows_column_row_id_defaults_to_the_base_row() {
    let mut legacy = state_of(vec![], vec![column("col-1", &["a"])], &["a"], None);
    legacy.rows = None;
    assert_eq!(rows_of(&legacy), vec![GridRow::new("row-1")]);
    assert_eq!(
        columns_in_row(&legacy, "row-1").iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        vec!["col-1"]
    );
    assert_eq!(row_for_tile(&legacy, "a"), "row-1");
    assert_eq!(next_row_id(&rows_of(&legacy)), "row-2");
}

#[test]
fn grid_reading_order_walks_rows_columns_groups_then_floats_last() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![col("col-1", &["a"], Some("row-1")), col("col-2", &["b", "c"], Some("row-2"))],
        &["a", "b", "c", "f"],
        None,
    );
    let mut s = s0;
    let mut floating = BTreeMap::new();
    floating.insert(
        "f".to_owned(),
        FloatingTile {
            x: 0.0,
            y: 0.0,
            width: 300.0,
            height: 240.0,
            z: 1.0,
            origin_column_id: None,
            index: None,
            active_tab_id: None,
            group_id: None,
            tab_ids: None,
        },
    );
    s.floating = Some(floating);
    assert_eq!(lh_workspace::grid::grid_reading_order(&s), vec!["a", "b", "c", "f"]);
    assert_eq!(reading_order(&s), lh_workspace::grid::grid_reading_order(&s));
    assert_eq!(row_for_tile(&s, "c"), "row-2");
}

// ---------------------------------------------------------------- addRow / removeRow

#[test]
fn adds_an_empty_trailing_scratch_row_without_a_phantom_column() {
    let s0 = state_of(
        rows(&[("row-1", false)]),
        vec![col("col-1", &["a"], Some("row-1"))],
        &["a"],
        None,
    );
    let s1 = apply_action(&s0, StudySpaceAction::AddRow { at_index: None, tile_id: None });
    assert_eq!(s1.rows, Some(vec![GridRow::new("row-1"), GridRow::scratch("row-2")]));
    assert_eq!(ids(&s1), vec!["col-1"], "no column is created");
    assert!(columns_in_row(&s1, "row-2").is_empty());
}

#[test]
fn inserts_after_at_index_and_moves_a_tile_into_the_new_row_in_the_same_action() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![
            col("col-1", &["a", "c"], Some("row-1")),
            col("col-2", &["b"], Some("row-2")),
        ],
        &["a", "b", "c"],
        None,
    );
    let inserted = apply_action(
        &s0,
        StudySpaceAction::AddRow { at_index: Some(0), tile_id: Some("a".to_owned()) },
    );
    assert_eq!(row_ids(&inserted), vec!["row-1", "row-3", "row-2"]);

    let moved = apply_action(
        &s0,
        StudySpaceAction::AddRow { at_index: None, tile_id: Some("a".to_owned()) },
    );
    assert_eq!(row_ids(&moved), vec!["row-1", "row-2", "row-3"]);
    assert_eq!(tile_ids_in_row(&moved, "row-3"), vec!["a"]);
    assert_eq!(
        rows_of(&moved).into_iter().find(|row| row.id == "row-3").and_then(|row| row.scratch),
        None,
        "scratch cleared"
    );
}

#[test]
fn remove_row_is_a_no_op_for_the_only_row_or_a_non_empty_row() {
    let one = empty_study_space();
    assert_noop(&one, StudySpaceAction::RemoveRow { row_id: "row-1".to_owned() });
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![col("col-1", &["a"], Some("row-1"))],
        &["a"],
        None,
    );
    assert_noop(&s0, StudySpaceAction::RemoveRow { row_id: "row-1".to_owned() });
    let removed = apply_action(&s0, StudySpaceAction::RemoveRow { row_id: "row-2".to_owned() });
    assert_eq!(removed.rows, Some(vec![GridRow::new("row-1")]));
}

// ---------------------------------------------------------------- moveTileToRow / pruning

#[test]
fn moves_a_tile_into_the_target_row_and_keeps_column_ids_globally_unique() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![
            col("col-1", &["a", "c"], Some("row-1")),
            col("col-2", &["b"], Some("row-2")),
        ],
        &["a", "b", "c"],
        None,
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::MoveTileToRow {
            id: "a".to_owned(),
            to_row_id: "row-2".to_owned(),
            column_id: Some("col-2".to_owned()),
            new_column: None,
            insert_before: None,
            group_id: None,
        },
    );
    assert_eq!(tile_ids_in_row(&s1, "row-2"), vec!["b", "a"]);
    let unique: std::collections::BTreeSet<&str> = ids(&s1).into_iter().collect();
    assert_eq!(s1.columns.len(), unique.len(), "one id per column");
    assert!(s1.active_group_id.is_some(), "active group follows the destination");
    assert!(assert_layout_invariant(&s1).is_empty(), "{:?}", assert_layout_invariant(&s1));
}

#[test]
fn creates_a_new_column_in_the_target_row_when_asked() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![col("col-1", &["a"], Some("row-1"))],
        &["a"],
        None,
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::MoveTileToRow {
            id: "a".to_owned(),
            to_row_id: "row-2".to_owned(),
            column_id: None,
            new_column: Some(true),
            insert_before: None,
            group_id: None,
        },
    );
    assert_eq!(tile_ids_in_row(&s1, "row-2"), vec!["a"]);
    assert_eq!(s1.columns[0].id, "col-2");
}

#[test]
fn prunes_a_middle_row_that_loses_its_last_tile() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false), ("row-3", false)]),
        vec![
            col("col-1", &["a"], Some("row-1")),
            col("col-2", &["b"], Some("row-2")),
            col("col-3", &["c"], Some("row-3")),
        ],
        &["a", "b", "c"],
        None,
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::MoveTileToRow {
            id: "b".to_owned(),
            to_row_id: "row-1".to_owned(),
            column_id: None,
            new_column: None,
            insert_before: None,
            group_id: None,
        },
    );
    assert_eq!(s1.rows.as_ref().map(|rows| rows.iter().map(|row| row.id.as_str()).collect::<Vec<_>>()), Some(vec!["row-1", "row-3"]));
    assert_eq!(ids(&s1), vec!["col-1", "col-3"]);
}

#[test]
fn retains_one_trailing_scratch_row_after_closing_the_last_tile() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", true)]),
        vec![col("col-1", &["a"], Some("row-1"))],
        &["a"],
        None,
    );
    let s1 = apply_action(&s0, StudySpaceAction::Close { id: "a".to_owned() });
    assert_eq!(s1.rows, Some(vec![GridRow::scratch("row-2")]));
    assert_eq!(ids(&s1), vec!["col-1"]);
    // Rust returns a structural clone rather than the same allocated object;
    // assert value equality (the TS test asserts reference identity).
    assert_eq!(lh_workspace::grid::prune_empty_rows(&s1), s1);
}

// ---------------------------------------------------------------- row-scoped column moves

#[test]
fn move_column_clamps_inside_the_source_row_and_never_crosses_rows() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![
            col("col-1", &["a"], Some("row-1")),
            col("col-2", &["b"], Some("row-1")),
            col("col-3", &["c"], Some("row-2")),
        ],
        &["a", "b", "c"],
        None,
    );
    let s1 = apply_action(&s0, StudySpaceAction::MoveColumn { column_id: "col-1".to_owned(), to_index: 99 });
    assert_eq!(ids(&s1), vec!["col-2", "col-1", "col-3"]);
    assert_eq!(columns_in_row(&s1, "row-2")[0].id, "col-3");
    assert_noop(&s0, StudySpaceAction::MoveColumn { column_id: "col-2".to_owned(), to_index: 1 });
}

#[test]
fn move_focused_column_stops_at_the_source_row_edge() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![col("col-1", &["a"], Some("row-1")), col("col-2", &["b"], Some("row-2"))],
        &["a", "b"],
        Some("a"),
    );
    assert_noop(&s0, StudySpaceAction::MoveFocusedColumn { direction: -1 });
    let s1 = apply_action(&s0, StudySpaceAction::MoveFocusedColumn { direction: 1 });
    assert_eq!(ids(&s1), vec!["col-1", "col-2"], "one column per row cannot move");
    assert_noop(&s0, StudySpaceAction::MoveFocusedColumn { direction: 1 });
}

// ---------------------------------------------------------------- row focus

fn focus_state() -> StudySpaceState {
    state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![
            col("col-1", &["a"], Some("row-1")),
            col("col-2", &["b"], Some("row-1")),
            col("col-3", &["c"], Some("row-2")),
            col("col-4", &["d"], Some("row-2")),
        ],
        &["a", "b", "c", "d"],
        Some("b"), // column index 1 in row-1 -> nearest column in row-2 is col-4
    )
}

#[test]
fn move_focus_row_focuses_the_nearest_column_tile_in_the_adjacent_row() {
    let base = focus_state();
    let down = apply_action(&base, StudySpaceAction::MoveFocusRow { direction: 1 });
    assert_eq!(down.focused_tile_id.as_deref(), Some("d"));
    let mut up_base = base.clone();
    up_base.focused_tile_id = Some("c".to_owned());
    let up = apply_action(&up_base, StudySpaceAction::MoveFocusRow { direction: -1 });
    assert_eq!(up.focused_tile_id.as_deref(), Some("a"));
    assert_noop(&base, StudySpaceAction::MoveFocusRow { direction: -1 });
}

#[test]
fn move_focused_tile_row_moves_the_focused_tile_into_the_same_column_index() {
    let s1 = apply_action(&focus_state(), StudySpaceAction::MoveFocusedTileRow { direction: 1 });
    assert_eq!(tile_ids_in_row(&s1, "row-2"), vec!["c", "d", "b"]);
    assert!(assert_layout_invariant(&s1).is_empty(), "{:?}", assert_layout_invariant(&s1));
}

#[test]
fn ctrl_shift_down_moves_the_focused_tile_into_the_trailing_scratch_row() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", true)]),
        vec![col("col-1", &["a"], Some("row-1"))],
        &["a"],
        Some("a"),
    );
    let moved = apply_action(&s0, StudySpaceAction::MoveFocusedTileRow { direction: 1 });
    assert_eq!(row_for_tile(&moved, "a"), "row-2");
    assert_eq!(tile_ids_in_row(&moved, "row-2"), vec!["a"]);
    assert!(assert_layout_invariant(&moved).is_empty(), "{:?}", assert_layout_invariant(&moved));
    // Focus-only navigation still skips the empty row: there is no tile to focus.
    assert_noop(&s0, StudySpaceAction::MoveFocusRow { direction: 1 });
}

// ---------------------------------------------------------------- review fixes

#[test]
fn open_after_add_row_lands_in_the_new_trailing_row() {
    let s0 = state_of(
        rows(&[("row-1", false)]),
        vec![col("col-1", &["a"], Some("row-1"))],
        &["a"],
        Some("a"),
    );
    let added = apply_action(&s0, StudySpaceAction::AddRow { at_index: None, tile_id: None });
    assert_eq!(added.focused_tile_id, None, "focus cleared so the next open targets the new row");
    let opened = apply_action(&added, open(tile("b")));
    assert_eq!(row_for_tile(&opened, "b"), "row-2");
    assert_eq!(tile_ids_in_row(&opened, "row-2"), vec!["b"]);
    assert!(assert_layout_invariant(&opened).is_empty(), "{:?}", assert_layout_invariant(&opened));
}

#[test]
fn a_cross_row_drop_onto_a_tile_joins_its_group_instead_of_adding_a_stacked_level() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![col("col-1", &["a"], Some("row-1")), col("col-2", &["b"], Some("row-2"))],
        &["a", "b"],
        None,
    );
    let drop = OverviewDrop::Tile {
        column_id: "col-2".to_owned(),
        group_id: "g-col-2".to_owned(),
        tile_id: "b".to_owned(),
        edge: "after".to_owned(),
        row_id: Some("row-2".to_owned()),
    };
    let action = grid_drop_action(&s0, "a", &drop, "row-1");
    // Rust omits the drop's columnId here; the TS test only pins type + groupId.
    assert!(matches!(
        &action,
        StudySpaceAction::MoveTileToRow { group_id: Some(group_id), .. } if group_id == "g-col-2"
    ));
    let s1 = apply_action(&s0, action);
    assert_eq!(s1.columns.len(), 1, "the emptied source column is pruned");
    assert_eq!(
        s1.columns[0].groups.iter().map(|g| g.tab_ids.clone()).collect::<Vec<_>>(),
        vec![vec!["b".to_owned(), "a".to_owned()]]
    );
    assert!(assert_layout_invariant(&s1).is_empty(), "{:?}", assert_layout_invariant(&s1));
}

#[test]
fn move_tile_to_row_with_an_unknown_group_id_still_creates_a_fresh_group() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![col("col-1", &["a"], Some("row-1")), col("col-2", &["b"], Some("row-2"))],
        &["a", "b"],
        None,
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::MoveTileToRow {
            id: "a".to_owned(),
            to_row_id: "row-2".to_owned(),
            column_id: Some("col-2".to_owned()),
            new_column: None,
            insert_before: None,
            group_id: Some("missing".to_owned()),
        },
    );
    assert_eq!(s1.columns[0].groups.len(), 2);
    assert!(assert_layout_invariant(&s1).is_empty(), "{:?}", assert_layout_invariant(&s1));
}

#[test]
fn overview_boxes_lays_out_row_bands_and_hit_tests_stay_in_their_own_band() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![col("col-1", &["a"], Some("row-1")), col("col-2", &["b"], Some("row-2"))],
        &["a", "b"],
        None,
    );
    let boxes = overview_boxes(&s0, 400.0, 400.0, 12.0, None);
    assert_eq!(
        boxes.iter().map(|b| b.row_id.as_deref()).collect::<Vec<_>>(),
        vec![Some("row-1"), Some("row-2")]
    );
    assert_eq!(boxes.iter().map(|b| b.x).collect::<Vec<_>>(), vec![0.0, 0.0], "x resets per row");
    assert!(boxes[1].y.unwrap_or(0.0) > 0.0, "later rows get a y offset");
    assert!(boxes[1].tabs[0].y > boxes[0].tabs[0].y);
    // Rust clamps a 400px card's tab width to 80 (TS clamps it to 120), so hit
    // the tab's centre, which is inside the tab in both implementations.
    let tab = &boxes[1].tabs[0];
    let drop = overview_target((tab.x + tab.w / 2.0, tab.y + 5.0), &boxes, 12.0, &[]);
    assert!(matches!(drop, OverviewDrop::Tile { .. }), "boxes={boxes:?} drop={drop:?}");
    assert!(matches!(&drop, OverviewDrop::Tile { row_id: Some(row_id), .. } if row_id == "row-2"));
}

// ---------------------------------------------------------------- gridKeyFor

#[test]
fn grid_key_for_maps_all_four_arrows_with_shift_promoting_to_a_move() {
    assert_eq!(grid_key_for("ArrowLeft", false), Some(GridKey { axis: GridAxis::Column, direction: -1, move_tile: false }));
    assert_eq!(grid_key_for("arrowright", false), Some(GridKey { axis: GridAxis::Column, direction: 1, move_tile: false }));
    assert_eq!(grid_key_for("ArrowLeft", true), Some(GridKey { axis: GridAxis::Column, direction: -1, move_tile: true }));
    assert_eq!(grid_key_for("arrowright", true), Some(GridKey { axis: GridAxis::Column, direction: 1, move_tile: true }));
    assert_eq!(grid_key_for("ArrowUp", false), Some(GridKey { axis: GridAxis::Row, direction: -1, move_tile: false }));
    assert_eq!(grid_key_for("arrowdown", false), Some(GridKey { axis: GridAxis::Row, direction: 1, move_tile: false }));
    assert_eq!(grid_key_for("ArrowUp", true), Some(GridKey { axis: GridAxis::Row, direction: -1, move_tile: true }));
    assert_eq!(grid_key_for("ArrowDown", true), Some(GridKey { axis: GridAxis::Row, direction: 1, move_tile: true }));
    assert!(grid_key_for("Enter", false).is_none());
}

// ---------------------------------------------------------------- overview row drops and persistence

#[test]
fn a_tile_drop_on_a_box_in_another_row_becomes_move_tile_to_row() {
    let s0 = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![col("col-1", &["a"], Some("row-1")), col("col-2", &["b"], Some("row-2"))],
        &["a", "b"],
        None,
    );
    let tab = OverviewTabBox { tile_id: "b".to_owned(), x: 0.0, y: 0.0, w: 120.0, h: 20.0 };
    let boxes = vec![OverviewColumnBox {
        column_id: "col-2".to_owned(),
        row_id: Some("row-2".to_owned()),
        y: None,
        group_id: "g-col-2".to_owned(),
        x: 0.0,
        w: 200.0,
        tabs: vec![tab.clone()],
        tiles: vec![tab],
    }];
    let drop = overview_target((100.0, 10.0), &boxes, 12.0, &[]);
    assert!(matches!(drop, OverviewDrop::Tile { .. }));
    let s1 = apply_action(&s0, StudySpaceAction::OverviewDrop { id: "a".to_owned(), drop });
    assert_eq!(tile_ids_in_row(&s1, "row-2"), vec!["b", "a"]);
    assert!(assert_layout_invariant(&s1).is_empty(), "{:?}", assert_layout_invariant(&s1));
}

#[test]
fn v1_records_no_rows_row_id_parse_to_the_base_row_and_round_trip() {
    let v1 = r#"{
        "columns": [{ "id": "col-1", "width": "half", "groups": [{ "id": "g-1", "tabIds": ["a"], "activeTabId": "a" }], "split": 0.4 }],
        "tiles": { "a": { "id": "a", "kind": "pdf", "subjectId": "s1", "title": "A" } },
        "focusedTileId": "a"
    }"#;
    let parsed = parse_study_space(Some(v1));
    assert_eq!(parsed.rows, Some(vec![GridRow::new("row-1")]));
    assert_eq!(parsed.columns[0].row_id.as_deref(), Some("row-1"));
    assert!(assert_layout_invariant(&parsed).is_empty(), "{:?}", assert_layout_invariant(&parsed));
    let serialized = serialize_study_space(&parsed);
    let json_value: serde_json::Value = serde_json::from_str(&serialized).expect("valid JSON");
    assert_eq!(json_value["rows"], serde_json::json!([{ "id": "row-1" }]));
    assert_eq!(json_value["columns"][0]["rowId"], serde_json::json!("row-1"));
    assert_eq!(parse_study_space(Some(&serialized)), parsed);
}

#[test]
fn drops_duplicate_invalid_rows_and_remaps_unknown_column_row_ids() {
    let raw = r#"{
        "rows": [{ "id": "row-1" }, { "id": "row-1" }, { "id": "" }, { "id": "row-2", "scratch": true }],
        "columns": [{ "id": "col-1", "width": "full", "groups": [{ "id": "g-1", "tabIds": ["a"], "activeTabId": "a" }], "split": 0.5, "rowId": "nope" }],
        "tiles": { "a": { "id": "a", "kind": "note", "subjectId": "s1", "title": "A" } }
    }"#;
    let parsed = parse_study_space(Some(raw));
    assert_eq!(parsed.rows, Some(vec![GridRow::new("row-1"), GridRow::scratch("row-2")]));
    assert_eq!(parsed.columns[0].row_id.as_deref(), Some("row-1"), "unknown row remapped to base row");
    assert!(assert_layout_invariant(&parsed).is_empty(), "{:?}", assert_layout_invariant(&parsed));
}

#[test]
fn assert_layout_invariant_rejects_duplicate_row_ids_and_unknown_column_rows() {
    let s = state_of(
        rows(&[("row-1", false), ("row-1", false)]),
        vec![col("col-1", &["a"], Some("row-9"))],
        &["a"],
        None,
    );
    let errors = assert_layout_invariant(&s);
    assert!(errors.iter().any(|error| error.contains("duplicate row id")));
    assert!(errors.iter().any(|error| error.contains("unknown rowId")));
}

// ---------------------------------------------------------------- row-aware horizontal paging

#[test]
fn pages_among_the_focused_rows_own_columns() {
    let s = state_of(
        rows(&[("row-1", false), ("row-2", false)]),
        vec![
            col("col-1", &["a"], Some("row-1")),
            col("col-2", &["b"], Some("row-1")),
            col("col-3", &["c"], Some("row-1")),
            col("col-4", &["d"], Some("row-2")),
            col("col-5", &["e"], Some("row-2")),
        ],
        &["a", "b", "c", "d", "e"],
        Some("e"), // focused in the SECOND row
    );
    assert_eq!(row_for_tile(&s, "e"), "row-2");
    assert_eq!(row_paging_index(&s, "row-2", 1), 1, "row 2 advances within its two columns");
    assert_eq!(row_paging_index(&s, "row-2", -1), 0);
    assert_eq!(row_paging_index(&s, "row-1", 1), 0, "row 1 starts from its own focus, not row 2's");
    assert_eq!(row_paging_index(&s, "row-3", 1), -1, "unknown rows have no slot");
}
