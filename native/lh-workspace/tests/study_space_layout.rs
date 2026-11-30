//! One-for-one port of `tests/study-space-layout.test.ts`.
mod common;

use common::{
    apply_action, assert_approx, assert_noop, approx_vec, close, column, column_width, focus,
    json, open, state_of, tile,
};
use lh_workspace::kinds::{TileKind, TileRef};
use lh_workspace::layout::{
    column_tile_ids, empty_study_space, parse_study_space, read_study_space,
    serialize_study_space, visible_context, write_study_space, Column, ColumnWidth, MemoryStorage,
    OpenOpts, StudySpaceAction, StudySpaceState, TileStorage, COLUMN_CYCLE, COLUMN_FRACTIONS,
    STUDY_SPACE_STORAGE_KEY,
};
use lh_workspace::shortcuts::follow_up_open_action;
use serde_json::json as j;
use std::collections::BTreeMap;

fn ids(state: &StudySpaceState) -> Vec<String> {
    state.columns.iter().map(|column| column.id.clone()).collect()
}

fn tile_ids(state: &StudySpaceState) -> Vec<Vec<String>> {
    state.columns.iter().map(column_tile_ids).collect()
}

fn page_tile(id: &str, file_id: Option<&str>, page: serde_json::Value) -> TileRef {
    let mut state = BTreeMap::new();
    state.insert("page".to_owned(), page);
    TileRef {
        file_id: file_id.map(str::to_owned),
        state: Some(state),
        ..tile(id)
    }
}

/// A persisted pre-T155 layout: one docked tile and floating ones.
fn raw_with_floats(floating: serde_json::Value, docked_ids: &[&str], focused_tile_id: &str) -> String {
    let groups = if docked_ids.is_empty() {
        j!([])
    } else {
        j!([{
            "id": "g-col-1",
            "tabIds": docked_ids,
            "activeTabId": docked_ids[0],
        }])
    };
    j!({
        "columns": [{ "id": "col-1", "width": "full", "groups": groups, "split": 0.5 }],
        "tiles": {
            "a": { "id": "a", "kind": "pdf", "subjectId": "s1", "title": "A" },
            "b": { "id": "b", "kind": "pdf", "subjectId": "s1", "title": "B" },
            "c": { "id": "c", "kind": "chat", "subjectId": "s1", "title": "C" },
        },
        "floating": floating,
        "focusedTileId": focused_tile_id,
        "filesWidth": 280,
        "filesCollapsed": false,
        "overviewOpen": false,
    })
    .to_string()
}

// ── constants and emptyStudySpace ────────────────────────────────────────

#[test]
fn has_the_four_closure_fractions_and_cycle() {
    assert_eq!(
        COLUMN_CYCLE,
        [
            ColumnWidth::Third,
            ColumnWidth::Half,
            ColumnWidth::Twothirds,
            ColumnWidth::Full,
        ]
    );
    let names: Vec<&str> = COLUMN_FRACTIONS.iter().map(|(name, _)| *name).collect();
    let values: Vec<f64> = COLUMN_FRACTIONS.iter().map(|(_, value)| *value).collect();
    assert_eq!(names, vec!["third", "half", "twothirds", "full"]);
    approx_vec(&values, &[1.0 / 3.0, 1.0 / 2.0, 2.0 / 3.0, 1.0]);
}

#[test]
fn starts_with_one_empty_half_width_column_and_defaults() {
    let s = empty_study_space();
    assert_eq!(
        s.columns,
        vec![Column::new("col-1", ColumnWidth::Half, vec![], None)]
    );
    assert!(s.tiles.is_empty());
    assert_eq!(s.focused_tile_id, None);
    assert_eq!(s.files_width, 280.0);
    assert!(!s.files_collapsed);
    assert!(!s.overview_open);
}

// ── open ─────────────────────────────────────────────────────────────────

#[test]
fn opens_a_new_tile_in_the_last_column_and_focuses_by_default() {
    let t = tile("a");
    let s0 = empty_study_space();
    let s1 = apply_action(&s0, open(t.clone()));
    assert_eq!(
        s1.columns,
        vec![Column::new(
            "col-1",
            ColumnWidth::Half,
            vec![common::group("g-1", &["a"])],
            None
        )]
    );
    assert_eq!(s1.tiles.get("a"), Some(&t));
    assert_eq!(s1.focused_tile_id.as_deref(), Some("a"));
    assert_ne!(s1, s0);
    assert_eq!(
        s0.columns,
        vec![Column::new("col-1", ColumnWidth::Half, vec![], None)],
        "input untouched"
    );
}

#[test]
fn focuses_an_already_open_tile_instead_of_duplicating_it() {
    let s0 = state_of(
        vec![column("col-1", &["a"]), column("col-2", &[])],
        vec![tile("a"), tile("b")],
        Some("b"),
    );
    let s1 = apply_action(
        &s0,
        open(TileRef {
            title: "Changed".to_owned(),
            ..tile("a")
        }),
    );
    assert_eq!(s1.focused_tile_id.as_deref(), Some("a"));
    assert_eq!(s1.columns, vec![column("col-1", &["a"])], "empty columns are pruned on every action");
    assert_eq!(s1.tiles.get("a"), s0.tiles.get("a"), "the stored tile object is not replaced");
}

#[test]
fn honours_focus_false_on_a_duplicate_open() {
    let s0 = state_of(vec![column("col-1", &["a"])], vec![tile("a")], Some("a"));
    assert_noop(
        &s0,
        StudySpaceAction::Open {
            tile: tile("a"),
            opts: Some(OpenOpts {
                column_id: None,
                new_column: None,
                focus: Some(false),
            }),
        },
    );
}

#[test]
fn new_column_inserts_right_of_column_id_without_focusing_when_asked() {
    let s0 = state_of(
        vec![column("col-1", &["a"]), column("col-3", &[])],
        vec![tile("a")],
        Some("a"),
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::Open {
            tile: tile("b"),
            opts: Some(OpenOpts {
                column_id: Some("col-1".to_owned()),
                new_column: Some(true),
                focus: Some(false),
            }),
        },
    );
    assert_eq!(ids(&s1), vec!["col-1", "col-4"], "the empty target column is pruned");
    assert_eq!(column_tile_ids(&s1.columns[1]), vec!["b"]);
    assert_eq!(s1.focused_tile_id.as_deref(), Some("a"), "focus:false keeps the old focus");
}

#[test]
fn new_column_with_no_column_id_appends_at_the_end() {
    let s0 = state_of(vec![column("col-1", &["a"])], vec![tile("a")], Some("a"));
    let s1 = apply_action(
        &s0,
        StudySpaceAction::Open {
            tile: tile("b"),
            opts: Some(OpenOpts {
                column_id: None,
                new_column: Some(true),
                focus: None,
            }),
        },
    );
    assert_eq!(ids(&s1), vec!["col-1", "col-2"]);
    assert_eq!(column_tile_ids(&s1.columns[1]), vec!["b"]);
}

#[test]
fn opens_into_the_focused_tiles_group_as_a_new_active_tab() {
    let s0 = state_of(
        vec![column("col-1", &["a", "b"]), column("col-2", &[])],
        vec![tile("a"), tile("b")],
        Some("a"),
    );
    let s1 = apply_action(&s0, open(tile("c")));
    assert_eq!(tile_ids(&s1), vec![vec!["a", "b", "c"]], "empty columns are pruned");
    assert_eq!(s1.columns[0].groups[0].active_tab_id, "c", "the new tab becomes active");
    assert_eq!(s1.active_group_id.as_deref(), Some("g-col-1"));
}

#[test]
fn a_duplicate_open_with_new_column_does_not_create_a_column() {
    let s0 = state_of(vec![column("col-1", &["a"])], vec![tile("a")], None);
    let s1 = apply_action(
        &s0,
        StudySpaceAction::Open {
            tile: tile("a"),
            opts: Some(OpenOpts {
                column_id: None,
                new_column: Some(true),
                focus: None,
            }),
        },
    );
    assert_eq!(s1.columns, s0.columns);
}

#[test]
fn an_unknown_target_column_is_a_no_op() {
    let s0 = empty_study_space();
    assert_noop(
        &s0,
        StudySpaceAction::Open {
            tile: tile("a"),
            opts: Some(OpenOpts {
                column_id: Some("nope".to_owned()),
                new_column: None,
                focus: None,
            }),
        },
    );
}

// ── close ────────────────────────────────────────────────────────────────

#[test]
fn removes_the_tile_from_every_column_and_focuses_the_preceding_tile_else_the_next() {
    let tiles = vec![tile("a"), tile("b"), tile("c")];
    let s0 = state_of(
        vec![column("col-1", &["a", "b"]), column("col-2", &["c"])],
        tiles,
        Some("b"),
    );
    let s1 = apply_action(&s0, close("b"));
    assert_eq!(tile_ids(&s1), vec![vec!["a"], vec!["c"]]);
    assert_eq!(s1.focused_tile_id.as_deref(), Some("a"));
    assert!(!s1.tiles.contains_key("b"));

    let s2 = apply_action(&s0, close("a"));
    assert_eq!(s2.focused_tile_id.as_deref(), Some("b"), "closing a non-focused tile keeps focus");

    let focused_a = StudySpaceState {
        focused_tile_id: Some("a".to_owned()),
        ..s0.clone()
    };
    let s3 = apply_action(&focused_a, close("a"));
    assert_eq!(s3.focused_tile_id.as_deref(), Some("b"), "first tile falls forward to the next tile");

    let focused_c = StudySpaceState {
        focused_tile_id: Some("c".to_owned()),
        ..s0
    };
    let s4 = apply_action(&focused_c, close("c"));
    assert_eq!(s4.focused_tile_id.as_deref(), Some("b"), "last tile falls back to the preceding tile");
}

#[test]
fn drops_an_emptied_column_only_when_another_exists_and_never_reaches_zero_columns() {
    let s0 = state_of(
        vec![column("col-1", &["a"]), column("col-2", &["b"])],
        vec![tile("a"), tile("b")],
        Some("a"),
    );
    let s1 = apply_action(&s0, close("b"));
    assert_eq!(ids(&s1), vec!["col-1"]);
    let s2 = apply_action(&s1, close("a"));
    assert_eq!(
        s2.columns,
        vec![Column::new("col-1", ColumnWidth::Full, vec![], None)],
        "one empty column remains"
    );
    assert_eq!(s2.focused_tile_id, None);
}

#[test]
fn removes_an_id_that_somehow_appears_in_two_columns() {
    let s0 = state_of(
        vec![column("col-1", &["a"]), column("col-2", &["a", "b"])],
        vec![tile("a"), tile("b")],
        Some("b"),
    );
    let s1 = apply_action(&s0, close("a"));
    assert_eq!(tile_ids(&s1), vec![vec!["b"]], "the emptied column is dropped");
}

#[test]
fn ignores_unknown_ids_when_closing() {
    let s0 = empty_study_space();
    assert_noop(&s0, close("missing"));
}

// ── focus and reading-order moves ────────────────────────────────────────

#[test]
fn focus_only_changes_for_an_existing_tile() {
    let s0 = state_of(vec![column("col-1", &["a"])], vec![tile("a")], Some("a"));
    assert_noop(&s0, focus("nope"));
    assert_noop(&s0, focus("a"));
    assert_noop(&s0, focus("b"));
}

#[test]
fn move_focus_walks_columns_then_tiles_wraps_and_starts_at_the_first_tile_from_null() {
    let s = state_of(
        vec![column("col-1", &["a", "b"]), column("col-2", &["c"])],
        vec![tile("a"), tile("b"), tile("c")],
        None,
    );
    let focused_after = |state: &StudySpaceState, direction: i8| {
        apply_action(state, StudySpaceAction::MoveFocus { direction }).focused_tile_id
    };
    assert_eq!(focused_after(&s, 1).as_deref(), Some("a"));
    assert_eq!(focused_after(&s, -1).as_deref(), Some("c"));
    let middle = apply_action(&s, focus("b"));
    assert_eq!(focused_after(&middle, 1).as_deref(), Some("c"));
    assert_eq!(focused_after(&middle, -1).as_deref(), Some("a"));
    let last = apply_action(&s, focus("c"));
    assert_eq!(focused_after(&last, 1).as_deref(), Some("a"), "wrap forward");
}

#[test]
fn move_focus_on_an_empty_strip_clears_a_stale_focus_and_is_otherwise_a_no_op() {
    let empty = empty_study_space();
    assert_noop(&empty, StudySpaceAction::MoveFocus { direction: 1 });
    let stale = StudySpaceState {
        focused_tile_id: Some("ghost".to_owned()),
        ..empty
    };
    assert_eq!(
        apply_action(&stale, StudySpaceAction::MoveFocus { direction: 1 }).focused_tile_id,
        None
    );
}

#[test]
fn move_focused_column_shifts_the_focused_column_one_slot_and_no_ops_at_the_ends() {
    let s = state_of(
        vec![
            column("col-1", &["a"]),
            column("col-2", &["b"]),
            column("col-3", &["c"]),
        ],
        vec![tile("a"), tile("b"), tile("c")],
        Some("b"),
    );
    let left = apply_action(&s, StudySpaceAction::MoveFocusedColumn { direction: -1 });
    assert_eq!(ids(&left), vec!["col-2", "col-1", "col-3"]);
    assert_eq!(left.focused_tile_id.as_deref(), Some("b"));
    let right = apply_action(&s, StudySpaceAction::MoveFocusedColumn { direction: 1 });
    assert_eq!(ids(&right), vec!["col-1", "col-3", "col-2"]);
    let first = apply_action(&s, focus("a"));
    assert_noop(&first, StudySpaceAction::MoveFocusedColumn { direction: -1 });
    let last = apply_action(&s, focus("c"));
    assert_noop(&last, StudySpaceAction::MoveFocusedColumn { direction: 1 });
}

// ── moveTile / stackTile / splitTile ─────────────────────────────────────

#[test]
fn removes_the_id_from_every_column_before_inserting() {
    let s0 = state_of(
        vec![column("col-1", &["a", "x"]), column("col-2", &["b"])],
        vec![tile("a"), tile("b"), tile("x")],
        Some("x"),
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::MoveTile {
            id: "x".to_owned(),
            to_column_id: "col-2".to_owned(),
            index: None,
            new_column: None,
            insert_before: None,
            width: None,
        },
    );
    assert_eq!(tile_ids(&s1), vec![vec!["a"], vec!["b", "x"]], "no second x remains");
    let s2 = apply_action(
        &s0,
        StudySpaceAction::MoveTile {
            id: "x".to_owned(),
            to_column_id: "col-1".to_owned(),
            index: Some(0),
            new_column: None,
            insert_before: None,
            width: None,
        },
    );
    assert_eq!(tile_ids(&s2), vec![vec!["x", "a"], vec!["b"]]);
}

#[test]
fn new_column_creates_a_column_next_to_the_target_and_prunes_the_emptied_source() {
    let s0 = state_of(
        vec![column("col-1", &["a"]), column("col-2", &["b"])],
        vec![tile("a"), tile("b")],
        Some("a"),
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::MoveTile {
            id: "b".to_owned(),
            to_column_id: "col-1".to_owned(),
            index: None,
            new_column: Some(true),
            insert_before: None,
            width: None,
        },
    );
    assert_eq!(ids(&s1), vec!["col-1", "col-3"]);
    assert_eq!(column_tile_ids(&s1.columns[1]), vec!["b"]);
}

#[test]
fn a_tile_moved_into_a_full_column_joins_a_new_group_there_and_prunes_the_source() {
    let s0 = state_of(
        vec![column("col-1", &["a", "b"]), column("col-2", &["x"])],
        vec![tile("a"), tile("b"), tile("x")],
        Some("x"),
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::MoveTile {
            id: "x".to_owned(),
            to_column_id: "col-1".to_owned(),
            index: None,
            new_column: None,
            insert_before: None,
            width: None,
        },
    );
    assert_eq!(tile_ids(&s1), vec![vec!["a", "b", "x"]]);
}

#[test]
fn invalid_tiles_and_targets_are_no_ops() {
    let s0 = state_of(vec![column("col-1", &["a"])], vec![tile("a")], None);
    assert_noop(
        &s0,
        StudySpaceAction::MoveTile {
            id: "missing".to_owned(),
            to_column_id: "col-1".to_owned(),
            index: None,
            new_column: None,
            insert_before: None,
            width: None,
        },
    );
    assert_noop(
        &s0,
        StudySpaceAction::MoveTile {
            id: "a".to_owned(),
            to_column_id: "missing".to_owned(),
            index: None,
            new_column: None,
            insert_before: None,
            width: None,
        },
    );
    assert_noop(
        &s0,
        StudySpaceAction::StackTile {
            id: "a".to_owned(),
            onto_id: "a".to_owned(),
        },
    );
    assert_noop(
        &s0,
        StudySpaceAction::StackTile {
            id: "a".to_owned(),
            onto_id: "missing".to_owned(),
        },
    );
    assert_noop(
        &s0,
        StudySpaceAction::SplitTile {
            id: "missing".to_owned(),
            new_column: None,
        },
    );
}

#[test]
fn stack_tile_inserts_directly_after_onto_id_including_from_the_same_column() {
    let s0 = state_of(vec![column("col-1", &["a", "b"])], vec![tile("a"), tile("b")], None);
    let s1 = apply_action(
        &s0,
        StudySpaceAction::StackTile {
            id: "a".to_owned(),
            onto_id: "b".to_owned(),
        },
    );
    assert_eq!(column_tile_ids(&s1.columns[0]), vec!["b", "a"], "index adjusted after atomic removal");
    let s2 = apply_action(
        &s0,
        StudySpaceAction::StackTile {
            id: "b".to_owned(),
            onto_id: "a".to_owned(),
        },
    );
    assert_eq!(column_tile_ids(&s2.columns[0]), vec!["a", "b"]);
}

#[test]
fn stack_tile_into_a_full_target_keeps_every_tab() {
    let s0 = state_of(
        vec![column("col-1", &["a"]), column("col-2", &["x", "y"])],
        vec![tile("a"), tile("x"), tile("y")],
        None,
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::StackTile {
            id: "a".to_owned(),
            onto_id: "x".to_owned(),
        },
    );
    let count: usize = s1.columns.iter().map(|c| column_tile_ids(c).len()).sum();
    assert_eq!(count, 3);
}

#[test]
fn split_tile_moves_a_tile_into_its_own_new_column_right_of_the_current_one() {
    let s0 = state_of(
        vec![column("col-1", &["a", "b"]), column("col-2", &["c"])],
        vec![tile("a"), tile("b"), tile("c")],
        None,
    );
    let s1 = apply_action(
        &s0,
        StudySpaceAction::SplitTile {
            id: "a".to_owned(),
            new_column: None,
        },
    );
    assert_eq!(ids(&s1), vec!["col-1", "col-3", "col-2"]);
    assert_eq!(tile_ids(&s1), vec![vec!["b"], vec!["a"], vec!["c"]]);
}

// ── resize / split / column order / panel state ──────────────────────────

#[test]
fn resize_column_and_cycle_width_wrap_through_the_closure() {
    let s0 = state_of(vec![column("col-1", &["a"])], vec![tile("a")], None);
    let s1 = apply_action(
        &s0,
        StudySpaceAction::ResizeColumn {
            column_id: "col-1".to_owned(),
            width: ColumnWidth::Third,
        },
    );
    assert_eq!(s1.columns[0].width, ColumnWidth::Third);
    // The TS "bogus" width case has no representation in the closed Rust enum.
    let mut s = s0.clone();
    for width in COLUMN_CYCLE {
        s = apply_action(
            &s,
            StudySpaceAction::CycleWidth {
                column_id: "col-1".to_owned(),
            },
        );
        assert_eq!(s.columns[0].width, width);
    }
    let wrapped = apply_action(
        &s,
        StudySpaceAction::CycleWidth {
            column_id: "col-1".to_owned(),
        },
    );
    assert_eq!(wrapped.columns[0].width, ColumnWidth::Third, "wraps");
    assert_noop(
        &s0,
        StudySpaceAction::CycleWidth {
            column_id: "missing".to_owned(),
        },
    );
}

#[test]
fn set_split_clamps_and_ignores_non_finite_values() {
    let s0 = state_of(vec![column("col-1", &["a", "b"])], vec![tile("a"), tile("b")], None);
    let low = apply_action(
        &s0,
        StudySpaceAction::SetSplit {
            column_id: "col-1".to_owned(),
            split: 0.1,
        },
    );
    assert_approx(low.columns[0].split, 0.2);
    let high = apply_action(
        &s0,
        StudySpaceAction::SetSplit {
            column_id: "col-1".to_owned(),
            split: 4.0,
        },
    );
    assert_approx(high.columns[0].split, 0.8);
    assert_noop(
        &s0,
        StudySpaceAction::SetSplit {
            column_id: "col-1".to_owned(),
            split: f64::NAN,
        },
    );
    assert_noop(
        &s0,
        StudySpaceAction::SetSplit {
            column_id: "col-1".to_owned(),
            split: 0.5,
        },
    );
    assert_noop(
        &s0,
        StudySpaceAction::SetSplit {
            column_id: "missing".to_owned(),
            split: 0.5,
        },
    );
}

#[test]
fn move_column_clamps_the_index_and_no_ops_when_unchanged() {
    let s0 = state_of(
        vec![
            column("col-1", &["a"]),
            column("col-2", &["b"]),
            column("col-3", &["c"]),
        ],
        vec![tile("a"), tile("b"), tile("c")],
        None,
    );
    let last = apply_action(
        &s0,
        StudySpaceAction::MoveColumn {
            column_id: "col-1".to_owned(),
            to_index: 99,
        },
    );
    assert_eq!(ids(&last), vec!["col-2", "col-3", "col-1"]);
    let front = apply_action(
        &s0,
        StudySpaceAction::MoveColumn {
            column_id: "col-3".to_owned(),
            to_index: -5,
        },
    );
    assert_eq!(ids(&front), vec!["col-3", "col-1", "col-2"], "negative index clamps to the first slot");
    assert_noop(
        &s0,
        StudySpaceAction::MoveColumn {
            column_id: "col-2".to_owned(),
            to_index: 1,
        },
    );
    assert_noop(
        &s0,
        StudySpaceAction::MoveColumn {
            column_id: "missing".to_owned(),
            to_index: 0,
        },
    );
}

#[test]
fn set_files_width_clamps_toggle_files_collapsed_flips_set_overview_sets() {
    let s0 = empty_study_space();
    let narrow = apply_action(&s0, StudySpaceAction::SetFilesWidth { width: 10.0 });
    assert_eq!(narrow.files_width, 220.0);
    let wide = apply_action(&s0, StudySpaceAction::SetFilesWidth { width: 999.0 });
    assert_eq!(wide.files_width, 360.0);
    assert_noop(&s0, StudySpaceAction::SetFilesWidth { width: f64::NAN });
    assert_noop(&s0, StudySpaceAction::SetFilesWidth { width: 280.0 });
    assert!(apply_action(&s0, StudySpaceAction::ToggleFilesCollapsed).files_collapsed);
    assert!(apply_action(&s0, StudySpaceAction::SetOverview { open: true }).overview_open);
    assert_noop(&s0, StudySpaceAction::SetOverview { open: false });
}

#[test]
fn unknown_actions_return_the_same_object_reference() {
    let s0 = empty_study_space();
    assert_noop(&s0, StudySpaceAction::NoOp);
}

// ── serialization and repair ─────────────────────────────────────────────

#[test]
fn round_trips_with_columns_first_and_tiles_sorted_by_id() {
    let t1 = TileRef {
        state: Some(BTreeMap::from([("page".to_owned(), j!(3))])),
        ..tile("b")
    };
    let t2 = tile("a");
    let s0 = state_of(
        vec![column_width("col-1", &["b", "a"], ColumnWidth::Half, 0.35)],
        vec![t1, t2],
        Some("a"),
    );
    let raw = serialize_study_space(&s0);
    let value = json(&raw);
    let keys: Vec<&str> = value
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        vec![
            "columns",
            "rows",
            "tiles",
            "focusedTileId",
            "filesWidth",
            "filesCollapsed",
            "overviewOpen",
        ]
    );
    let tile_keys: Vec<&str> = value["tiles"]
        .as_object()
        .expect("tile object")
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(tile_keys, vec!["a", "b"]);
    let parsed = parse_study_space(Some(&raw));
    assert_eq!(
        json(&serialize_study_space(&parsed)),
        json(&serialize_study_space(&s0))
    );
}

#[test]
fn repairs_duplicate_orphan_tiles_bad_widths_duplicate_columns_and_bad_splits() {
    let raw = j!({
        "columns": [
            { "id": "col-1", "width": "bogus", "tileIds": ["a", "a", "ghost"], "split": 9 },
            { "id": "col-1", "width": "half", "tileIds": ["b"], "split": 0.5 },
            { "id": "col-2", "width": "third", "tileIds": ["b"], "split": null },
        ],
        "tiles": {
            "a": { "id": "a", "kind": "pdf", "subjectId": "s1", "title": "A" },
            "a2": { "id": "a", "kind": "pdf", "subjectId": "s1", "title": "A dup" },
            "b": { "id": "b", "kind": "video", "subjectId": "s1", "title": "B" },
            "c": { "id": "c", "kind": "note", "subjectId": "s1", "title": "C" },
            "d": { "id": "d", "kind": "note", "subjectId": "s1" },
        },
        "focusedTileId": "ghost",
        "filesWidth": 9999,
        "filesCollapsed": "no",
        "overviewOpen": true,
    })
    .to_string();
    let s = parse_study_space(Some(&raw));
    assert_eq!(ids(&s), vec!["col-1", "col-2"]);
    assert_eq!(s.columns[0].width, ColumnWidth::Full, "unknown width repaired");
    assert_approx(s.columns[0].split, 0.8);
    assert_approx(s.columns[1].split, 0.5);
    let mut tile_keys: Vec<&str> = s.tiles.keys().map(String::as_str).collect();
    tile_keys.sort_unstable();
    assert_eq!(
        tile_keys,
        vec!["a", "c"],
        "unknown kind and missing title dropped, duplicate id kept first"
    );
    assert_eq!(
        column_tile_ids(&s.columns[0]),
        vec!["a"],
        "ghost reference dropped, invalid b dropped"
    );
    assert_eq!(column_tile_ids(&s.columns[1]), vec!["c"], "orphan moved into the last column");
    assert_eq!(s.focused_tile_id, None);
    assert_eq!(s.files_width, 360.0);
    assert!(!s.files_collapsed);
    assert!(s.overview_open);
}

#[test]
fn never_throws_on_malformed_raw_values() {
    for raw in ["{", "null", "[]", "\"x\"", "{ bad"] {
        assert_eq!(parse_study_space(Some(raw)), empty_study_space());
    }
    assert_eq!(parse_study_space(None), empty_study_space());
}

#[test]
fn write_study_space_uses_the_one_key_and_tolerates_unavailable_storage() {
    let store = MemoryStorage::default();
    let s = apply_action(&empty_study_space(), open(tile("a")));
    write_study_space(&s, Some(&store));
    assert!(store.get_item(STUDY_SPACE_STORAGE_KEY).is_some());
    let loaded = read_study_space(None, Some(&store));
    assert_eq!(
        json(&serialize_study_space(&loaded)),
        json(&serialize_study_space(&s))
    );
    // The Rust storage seam has no throwing implementation; `None` is the
    // unavailable-storage case and both calls stay infallible.
    write_study_space(&s, None);
    assert_eq!(read_study_space(None, None), empty_study_space());
}

// ── visibleContext ───────────────────────────────────────────────────────

#[test]
fn reports_one_compact_entry_per_open_tile_in_reading_order_with_only_valid_pages() {
    let tiles = vec![
        page_tile("a", Some("f1"), j!(7.9)),
        page_tile("b", None, j!(3)),
        page_tile("c", None, j!(0)),
        page_tile("d", None, j!(-2)),
        page_tile("e", None, j!(f64::INFINITY)),
        page_tile("f", None, j!("4")),
    ];
    let s = state_of(
        vec![column("col-1", &["a", "b"]), column("col-2", &["c", "d", "e", "f"])],
        tiles,
        None,
    );
    let expected = j!([
        { "kind": "pdf", "fileId": "f1", "title": "Tile a" },
        { "kind": "pdf", "title": "Tile b", "page": 3 },
        { "kind": "pdf", "title": "Tile c" },
        { "kind": "pdf", "title": "Tile d" },
        { "kind": "pdf", "title": "Tile e" },
        { "kind": "pdf", "title": "Tile f" },
    ]);
    assert_eq!(serde_json::to_value(visible_context(&s)).unwrap(), expected);
    assert_eq!(visible_context(&s).len(), 6, "nothing is truncated");
}

// ── floating tile migration (T155) ───────────────────────────────────────

#[test]
fn appends_every_floating_tile_as_a_new_column_at_the_end() {
    let raw = raw_with_floats(
        j!({
            "b": { "x": 40, "y": 60, "width": 400, "height": 300, "z": 2 },
            "c": { "x": 10, "y": 20, "width": 300, "height": 200, "z": 1 },
        }),
        &["a"],
        "a",
    );
    let s = parse_study_space(Some(&raw));
    assert_eq!(ids(&s), vec!["col-1", "col-2"]);
    assert_eq!(tile_ids(&s), vec![vec!["a"], vec!["b", "c"]]);
    let mut tile_keys: Vec<&str> = s.tiles.keys().map(String::as_str).collect();
    tile_keys.sort_unstable();
    assert_eq!(tile_keys, vec!["a", "b", "c"], "no tile is lost");
    assert!(s.floating.is_none());
    let context = visible_context(&s);
    let titles: Vec<&str> = context.iter().map(|entry| entry.title.as_str()).collect();
    assert_eq!(titles, vec!["A", "B", "C"]);
}

#[test]
fn rescues_the_tabs_carried_by_a_multi_tab_float_and_ignores_unknown_ids() {
    let raw = raw_with_floats(
        j!({
            "b": { "x": 40, "y": 60, "width": 400, "height": 300, "z": 1,
                   "tabIds": ["b", "ghost", "c"], "activeTabId": "c" },
            "ghost": { "x": 0, "y": 0, "width": 1, "height": 1, "z": 3 },
            "bad": { "x": "nope", "y": 0, "width": 300, "height": 200, "z": 4 },
        }),
        &["a"],
        "a",
    );
    let s = parse_study_space(Some(&raw));
    assert_eq!(tile_ids(&s), vec![vec!["a"], vec!["b", "c"]]);
    let mut tile_keys: Vec<&str> = s.tiles.keys().map(String::as_str).collect();
    tile_keys.sort_unstable();
    assert_eq!(tile_keys, vec!["a", "b", "c"]);
    assert_eq!(s.columns[1].groups[0].active_tab_id, "c", "the float's active tab survives the migration");
    // The rendered window must agree with focus, not hide it behind b.
    let focused_raw = raw_with_floats(
        j!({
            "b": { "x": 40, "y": 60, "width": 400, "height": 300, "z": 1,
                   "tabIds": ["b", "c"], "activeTabId": "c" },
        }),
        &["a"],
        "c",
    );
    let focused = parse_study_space(Some(&focused_raw));
    assert_eq!(focused.focused_tile_id.as_deref(), Some("c"));
    assert_eq!(focused.columns[1].groups[0].active_tab_id, "c");
}

#[test]
fn never_duplicates_a_tile_that_is_both_docked_and_floating() {
    let raw = raw_with_floats(
        j!({
            "b": { "x": 40, "y": 60, "width": 400, "height": 300, "z": 1 },
        }),
        &["a", "b"],
        "a",
    );
    let s = parse_study_space(Some(&raw));
    assert_eq!(ids(&s), vec!["col-1"]);
    assert_eq!(tile_ids(&s), vec![vec!["a", "b", "c"]]);
}

#[test]
fn migrated_layouts_round_trip_through_serialize_parse() {
    let raw = raw_with_floats(
        j!({
            "b": { "x": 40, "y": 60, "width": 400, "height": 300, "z": 1 },
        }),
        &["a"],
        "a",
    );
    let s = parse_study_space(Some(&raw));
    let serialized = serialize_study_space(&s);
    assert!(!json(&serialized).as_object().unwrap().contains_key("floating"));
    assert_eq!(parse_study_space(Some(&serialized)), s);
}

// ── follow-up placement (T139) ───────────────────────────────────────────

#[test]
fn adds_a_child_tile_beside_the_parent_and_never_removes_the_parent() {
    let parent = TileRef {
        kind: TileKind::Chat,
        ..tile("parent")
    };
    let s0 = state_of(
        vec![column("col-1", &["parent"])],
        vec![parent.clone()],
        Some("parent"),
    );
    let child = TileRef {
        kind: TileKind::Chat,
        ..tile("child")
    };
    let action = follow_up_open_action(&s0, "parent", "some text", child).expect("a follow-up action");
    let next = apply_action(&s0, action);
    assert_eq!(next.tiles.get("parent"), Some(&parent), "parent is untouched");
    assert_eq!(next.tiles["child"].state_str("parentTileId"), Some("parent"));
    assert_eq!(next.tiles["child"].state_str("selection"), Some("some text"));
    assert_eq!(next.focused_tile_id.as_deref(), Some("parent"), "focus stays on the parent");
    let at = next
        .columns
        .iter()
        .position(|candidate| column_tile_ids(candidate).contains(&"child".to_owned()))
        .expect("child column");
    assert!(at > 0, "child is right of the parent");
    assert!(
        column_tile_ids(&next.columns[at - 1]).contains(&"parent".to_owned()),
        "child's left neighbour holds the parent"
    );
    assert!(next.floating.is_none(), "a follow-up is always a docked tile");
}
