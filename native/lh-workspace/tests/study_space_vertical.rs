//! One-for-one port of `tests/study-space-vertical.test.ts` (14 cases).
//!
//! The final case ("both openTile entry points route stackOn through
//! stackWindow with an explicit edge") reads two `.tsx` files and asserts their
//! source text. It is not a logic test and has no counterpart in the pure Rust
//! port; see the final report.
mod common;

use common::{apply_action, assert_noop, group, rect, state_of, tile};
use lh_workspace::dnd::{apply_drop, DndTarget, DragSource};
use lh_workspace::grid::GridRow;
use lh_workspace::keyboard::{action_for_binding, all_keyboard_actions, Overrides};
use lh_workspace::layout::{
    clamp_group_heights_num, column_tile_ids, parse_study_space, resize_group_heights,
    serialize_study_space, Column, ColumnWidth, StackEdge, StudySpaceAction, StudySpaceState,
    GROUP_MIN_HEIGHT, MAX_GROUPS_PER_COLUMN,
};
use lh_workspace::shortcuts::{stack_below_previous_action, study_space_action_for_workspace};

fn group_with_active(id: &str, tab_ids: &[&str], active: &str) -> lh_workspace::layout::TabGroup {
    let mut g = group(id, tab_ids);
    g.active_tab_id = active.to_owned();
    g
}

fn col(
    id: &str,
    groups: Vec<lh_workspace::layout::TabGroup>,
    heights: Option<Vec<f64>>,
) -> Column {
    Column {
        id: id.to_owned(),
        width: ColumnWidth::Half,
        groups,
        split: 0.5,
        heights,
        px_width: None,
        row_id: None,
    }
}

fn state(columns: Vec<Column>, tiles: &[&str], focused: Option<&str>) -> StudySpaceState {
    state_of(columns, tiles.iter().map(|id| tile(id)).collect(), focused)
}

fn ids(s: &StudySpaceState, column_id: &str) -> Vec<String> {
    column_tile_ids(s.columns.iter().find(|c| c.id == column_id).expect("column exists"))
}

fn zero_marker() -> lh_workspace::geometry::Rect {
    rect(0.0, 0.0, 0.0, 0.0)
}

fn stack(column_id: &str, group_id: &str, edge: StackEdge) -> DndTarget {
    DndTarget::Stack {
        column_id: column_id.to_owned(),
        group_id: group_id.to_owned(),
        edge,
        marker: zero_marker(),
        row_id: None,
    }
}

fn tab_source(tab_id: &str, from_group_id: &str) -> DragSource {
    DragSource::Tab { tab_id: tab_id.to_owned(), from_group_id: from_group_id.to_owned() }
}

// ── T154 — stack drop is a window, never a tab ──────────────────────────────

#[test]
fn stack_top_and_stack_bottom_add_a_separate_group_with_split_heights() {
    let before = || {
        state(
            vec![
                col("col-1", vec![group("g-1", &["a"])], Some(vec![600.0])),
                col("col-2", vec![group("g-2", &["b"])], None),
            ],
            &["a", "b"],
            Some("b"),
        )
    };
    let above = apply_drop(&before(), &tab_source("b", "g-2"), &stack("col-1", "g-1", StackEdge::Top));
    assert_eq!(ids(&above, "col-1"), ["b", "a"]);
    assert_eq!(
        above.columns[0].groups.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
        ["g-2", "g-1"]
    );
    assert_eq!(above.columns[0].heights, Some(vec![300.0, 300.0]));

    let below = apply_drop(&before(), &tab_source("b", "g-2"), &stack("col-1", "g-1", StackEdge::Bottom));
    assert_eq!(ids(&below, "col-1"), ["a", "b"]);
    assert_eq!(below.columns[0].groups.len(), 2, "two windows, not one two-tab window");
    assert_eq!(below.focused_tile_id.as_deref(), Some("b"));
}

#[test]
fn a_column_holds_at_most_three_windows_the_fourth_stack_is_a_no_op() {
    assert_eq!(MAX_GROUPS_PER_COLUMN, 3);
    let full = state(
        vec![
            col(
                "col-1",
                vec![group("g-1", &["a"]), group("g-2", &["b"]), group("g-3", &["c"])],
                None,
            ),
            col("col-2", vec![group("g-4", &["d"])], None),
        ],
        &["a", "b", "c", "d"],
        Some("d"),
    );
    assert_noop(
        &full,
        StudySpaceAction::Drop {
            source: tab_source("d", "g-4"),
            target: stack("col-1", "g-2", StackEdge::Bottom),
        },
    );
    assert_noop(
        &full,
        StudySpaceAction::StackWindow {
            id: "d".to_owned(),
            onto_id: "b".to_owned(),
            edge: Some(StackEdge::Bottom),
        },
    );
}

// ── T154 — the reducer's vertical actions ───────────────────────────────────

#[test]
fn stack_window_moves_the_whole_window_all_its_tabs_below_the_target() {
    let before = state(
        vec![
            col(
                "col-1",
                vec![group("g-1", &["a"]), group_with_active("g-2", &["x", "y"], "y")],
                None,
            ),
            col("col-2", vec![group("g-3", &["c"])], None),
        ],
        &["a", "x", "y", "c"],
        Some("y"),
    );
    let after = apply_action(
        &before,
        StudySpaceAction::StackWindow {
            id: "y".to_owned(),
            onto_id: "a".to_owned(),
            edge: Some(StackEdge::Bottom),
        },
    );
    assert_eq!(ids(&after, "col-1"), ["a", "x", "y"], "the two-tab window travels intact");
    assert_eq!(
        after.columns[0].groups.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
        ["g-1", "g-2"]
    );
    assert_eq!(after.columns[0].groups[1].active_tab_id, "y");
    assert_eq!(after.focused_tile_id.as_deref(), Some("y"));
    assert_eq!(
        after.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["col-1", "col-2"],
        "the unrelated column stays"
    );
    assert_eq!(ids(&after, "col-2"), ["c"]);
}

#[test]
fn unstack_window_pulls_a_stacked_window_out_into_its_own_column() {
    let before = state(
        vec![col(
            "col-1",
            vec![group("g-a", &["a"]), group("g-b", &["b"]), group("g-c", &["c"])],
            None,
        )],
        &["a", "b", "c"],
        Some("b"),
    );
    let after = apply_action(&before, StudySpaceAction::UnstackWindow { id: "b".to_owned() });
    assert_eq!(
        after.columns.iter().map(|c| column_tile_ids(c)).collect::<Vec<_>>(),
        [vec!["a", "c"], vec!["b"]]
    );
    assert_eq!(after.focused_tile_id.as_deref(), Some("b"));
    assert_eq!(
        after.columns[0].groups.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
        ["g-a", "g-c"]
    );

    let solo = state(vec![col("col-1", vec![group("g-a", &["a"])], None)], &["a"], Some("a"));
    assert_noop(&solo, StudySpaceAction::UnstackWindow { id: "a".to_owned() });
}

#[test]
fn move_window_swaps_windows_inside_a_column_above_and_below() {
    let before = || {
        state(
            vec![col(
                "col-1",
                vec![group("g-a", &["a"]), group("g-b", &["b"]), group("g-c", &["c"])],
                Some(vec![300.0, 400.0, 500.0]),
            )],
            &["a", "b", "c"],
            Some("b"),
        )
    };
    let up = apply_action(&before(), StudySpaceAction::MoveWindow { id: "b".to_owned(), direction: -1 });
    assert_eq!(ids(&up, "col-1"), ["b", "a", "c"]);
    assert_eq!(up.columns[0].heights, Some(vec![400.0, 300.0, 500.0]), "the heights follow their windows");
    assert_eq!(up.focused_tile_id.as_deref(), Some("b"));
    let down = apply_action(&before(), StudySpaceAction::MoveWindow { id: "b".to_owned(), direction: 1 });
    assert_eq!(ids(&down, "col-1"), ["a", "c", "b"]);
    assert_eq!(down.columns[0].heights, Some(vec![300.0, 500.0, 400.0]));
}

#[test]
fn at_an_edge_a_window_splits_into_the_neighbouring_column() {
    let two = || {
        state(
            vec![
                col("col-1", vec![group("g-a", &["a"])], Some(vec![600.0])),
                col("col-2", vec![group("g-b", &["b"])], Some(vec![600.0])),
            ],
            &["a", "b"],
            Some("b"),
        )
    };
    let up = apply_action(&two(), StudySpaceAction::MoveWindow { id: "b".to_owned(), direction: -1 });
    assert_eq!(
        up.columns.iter().map(|c| column_tile_ids(c)).collect::<Vec<_>>(),
        [vec!["b", "a"]],
        "Up takes the left neighbour"
    );
    assert_eq!(
        up.columns[0].groups.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
        ["g-b", "g-a"]
    );
    assert_eq!(up.focused_tile_id.as_deref(), Some("b"));
    let down = apply_action(&two(), StudySpaceAction::MoveWindow { id: "a".to_owned(), direction: 1 });
    assert_eq!(
        down.columns.iter().map(|c| column_tile_ids(c)).collect::<Vec<_>>(),
        [vec!["b", "a"]],
        "Down takes the right neighbour"
    );

    let solo = state(vec![col("col-1", vec![group("g-a", &["a"])], None)], &["a"], Some("a"));
    assert_noop(&solo, StudySpaceAction::MoveWindow { id: "a".to_owned(), direction: -1 });
}

#[test]
fn focus_stacked_window_walks_the_groups_of_one_column() {
    let before = state(
        vec![col(
            "col-1",
            vec![group("g-a", &["a"]), group("g-b", &["b"]), group("g-c", &["c"])],
            None,
        )],
        &["a", "b", "c"],
        Some("b"),
    );
    assert_eq!(
        apply_action(
            &before,
            StudySpaceAction::FocusStackedWindow { id: "b".to_owned(), direction: -1 }
        )
        .focused_tile_id
        .as_deref(),
        Some("a")
    );
    assert_eq!(
        apply_action(
            &before,
            StudySpaceAction::FocusStackedWindow { id: "b".to_owned(), direction: 1 }
        )
        .focused_tile_id
        .as_deref(),
        Some("c")
    );
    assert_noop(
        &before,
        StudySpaceAction::FocusStackedWindow { id: "a".to_owned(), direction: -1 },
    );
    assert_noop(
        &before,
        StudySpaceAction::FocusStackedWindow { id: "c".to_owned(), direction: 1 },
    );
}

#[test]
fn closing_a_stacked_window_gives_its_pixels_to_its_neighbour() {
    let before = state(
        vec![col(
            "col-1",
            vec![group("g-a", &["a"]), group("g-b", &["b"]), group("g-c", &["c"])],
            Some(vec![300.0, 400.0, 500.0]),
        )],
        &["a", "b", "c"],
        Some("a"),
    );
    let closed = apply_action(&before, StudySpaceAction::Close { id: "a".to_owned() });
    assert_eq!(ids(&closed, "col-1"), ["b", "c"]);
    assert_eq!(closed.columns[0].heights, Some(vec![700.0, 500.0]), "a's 300px go to b above the gap");

    let first = apply_action(&before, StudySpaceAction::Close { id: "c".to_owned() });
    assert_eq!(first.columns[0].heights, Some(vec![300.0, 900.0]), "the last group gives its pixels to b");
}

// ── T154 — persisted heights and the divider rule ───────────────────────────

#[test]
fn set_group_heights_floors_each_window_at_240px_and_is_persisted() {
    let before = state(
        vec![col("col-1", vec![group("g-a", &["a"]), group("g-b", &["b"])], None)],
        &["a", "b"],
        Some("a"),
    );
    let after = apply_action(
        &before,
        StudySpaceAction::SetGroupHeights {
            column_id: "col-1".to_owned(),
            heights: vec![100.0, 900.0],
        },
    );
    assert_eq!(after.columns[0].heights, Some(vec![GROUP_MIN_HEIGHT, 900.0]));
    assert_noop(
        &after,
        StudySpaceAction::SetGroupHeights {
            column_id: "col-1".to_owned(),
            heights: vec![240.0, 900.0],
        },
    );

    let mut expected = after.clone();
    expected.rows = Some(vec![GridRow::new("row-1")]);
    expected.columns = after
        .columns
        .iter()
        .map(|column| Column { row_id: Some("row-1".to_owned()), ..column.clone() })
        .collect();
    assert_eq!(
        parse_study_space(Some(&serialize_study_space(&after))),
        expected,
        "heights survive a save/load round trip"
    );
    assert_eq!(
        clamp_group_heights_num(&[100.0, -2.0, 500.0], None),
        Some(vec![240.0, 240.0, 500.0])
    );
}

#[test]
fn resizing_a_divider_trades_pixels_without_either_neighbour_going_below_240() {
    assert_eq!(resize_group_heights(&[400.0, 400.0], 0.0, 300.0), [300.0, 500.0]);
    assert_eq!(resize_group_heights(&[400.0, 400.0], 0.0, 10.0), [240.0, 560.0]);
    assert_eq!(resize_group_heights(&[400.0, 400.0], 0.0, 900.0), [560.0, 240.0]);
}

// ── T154 — shortcut map and cheat-sheet registry ────────────────────────────

#[test]
fn ws_stack_is_a_vertical_split_and_ws_split_tab_is_still_a_tab_split() {
    let before = || {
        state(
            vec![
                col("col-1", vec![group_with_active("g-a", &["a", "b"], "a")], None),
                col("col-2", vec![group("g-c", &["c"])], None),
            ],
            &["a", "b", "c"],
            Some("c"),
        )
    };
    let stack = study_space_action_for_workspace("ws-stack", &before()).expect("ws-stack maps");
    assert_eq!(
        stack,
        StudySpaceAction::StackWindow {
            id: "c".to_owned(),
            onto_id: "a".to_owned(),
            edge: Some(StackEdge::Bottom),
        }
    );
    assert_eq!(
        apply_action(&before(), stack).columns[0]
            .groups
            .iter()
            .map(|g| g.tab_ids.clone())
            .collect::<Vec<_>>(),
        [vec!["a", "b"], vec!["c"]]
    );
    assert_eq!(
        study_space_action_for_workspace("ws-split-tab", &before()),
        Some(StudySpaceAction::SplitTile { id: "c".to_owned(), new_column: None })
    );
}

#[test]
fn the_four_new_chords_have_unique_registry_bindings_and_cheat_sheet_labels() {
    let bindings: [(&str, &str); 4] = [
        ("ws-move-up", "mod+shift+arrowup"),
        ("ws-move-down", "mod+shift+arrowdown"),
        ("ws-focus-prev-window", "alt+shift+arrowup"),
        ("ws-focus-next-window", "alt+shift+arrowdown"),
    ];
    let actions = all_keyboard_actions();
    for (id, binding) in bindings {
        let def = actions.iter().find(|entry| entry.id == id).expect("id is in the cheat-sheet registry");
        assert_eq!(def.binding, binding);
        assert_eq!(def.scope, "workspace");
        assert!(!def.label.is_empty());
        assert_eq!(action_for_binding(binding, &Overrides::new()).as_deref(), Some(id));
    }
    let stack = actions.iter().find(|entry| entry.id == "ws-stack").expect("ws-stack is registered");
    assert!(stack.label.to_lowercase().contains("below previous window"));
    let split = actions.iter().find(|entry| entry.id == "ws-split-tab").expect("ws-split-tab is registered");
    assert!(split.label.to_lowercase().contains("tab"));
}

// ── review fixes — every stack control makes a window, never a tab ──────────

#[test]
fn the_tile_menu_and_ws_stack_share_the_same_previous_window_in_reading_order_action() {
    let before = || {
        state(
            vec![
                col(
                    "col-1",
                    vec![group_with_active("g-a", &["a", "b"], "a"), group("g-b", &["c"])],
                    None,
                ),
                col("col-2", vec![group("g-c", &["d"])], None),
            ],
            &["a", "b", "c", "d"],
            Some("d"),
        )
    };
    let expected = StudySpaceAction::StackWindow {
        id: "d".to_owned(),
        onto_id: "c".to_owned(),
        edge: Some(StackEdge::Bottom),
    };
    assert_eq!(stack_below_previous_action(&before(), "d"), Some(expected.clone()));
    assert_eq!(
        study_space_action_for_workspace("ws-stack", &before()),
        Some(expected),
        "the chord and the menu handler agree exactly"
    );
    assert_eq!(
        stack_below_previous_action(&before(), "c"),
        Some(StudySpaceAction::StackWindow {
            id: "c".to_owned(),
            onto_id: "a".to_owned(),
            edge: Some(StackEdge::Bottom),
        }),
        "a stacked window's predecessor is the previous GROUP's active tab, not its own tab mate"
    );
    assert_eq!(stack_below_previous_action(&before(), "a"), None, "the first window has no predecessor");
}
