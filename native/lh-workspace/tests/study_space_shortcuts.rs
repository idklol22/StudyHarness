//! One-for-one ports of `tests/study-space-shortcuts.test.ts` (18 cases).
//!
//! TS deep-equal checks on plain action objects are expressed as enum
//! `assert_eq!`s: the native `StudySpaceAction` serializes its variant fields
//! in snake_case, so comparing serialized JSON would encode a serde detail
//! rather than the action the TS test asserted.

mod common;

use common::{apply_action, assert_approx, column, column_width, group, state_of, tile};
use lh_workspace::keyboard::all_keyboard_actions;
use lh_workspace::kinds::{TileKind, TileState};
use lh_workspace::layout::{
    column_tile_ids, empty_study_space, Column, ColumnWidth, StackEdge, StudySpaceAction,
    StudySpaceState, SPLIT_MAX, SPLIT_MIN,
};
use lh_workspace::shortcuts::{
    follow_up_open_action, follow_up_title, scroll_delta_for, study_space_action_for_workspace,
    FOLLOW_UP_MAX_DEPTH,
};
use serde_json::json as j;

/// A three-column strip: col-1=[a,b], col-2=[c], col-3=[d]; c focused.
fn base() -> StudySpaceState {
    state_of(
        vec![
            column_width("col-1", &["a", "b"], ColumnWidth::Third, 0.5),
            column_width("col-2", &["c"], ColumnWidth::Half, 0.5),
            column_width("col-3", &["d"], ColumnWidth::Half, 0.35),
        ],
        vec![tile("a"), tile("b"), tile("c"), tile("d")],
        Some("c"),
    )
}

fn two_group_column(split: f64) -> Column {
    Column { split, ..Column::new("col-1", ColumnWidth::Full, vec![group("g-a", &["a"]), group("g-b", &["b"])], None) }
}

fn stacked_tiles(ids: &[&str]) -> Vec<lh_workspace::kinds::TileRef> {
    ids.iter().map(|id| tile(id)).collect()
}

fn group_ids(column: &Column) -> Vec<Vec<String>> {
    column.groups.iter().map(|g| g.tab_ids.clone()).collect()
}

fn expected_groups(groups: &[Vec<String>]) -> Vec<Vec<String>> {
    groups.to_vec()
}

fn split_of(actual: Option<StudySpaceAction>) -> f64 {
    match actual.expect("action") {
        StudySpaceAction::SetSplit { split, .. } => split,
        other => panic!("expected setSplit, got {other:?}"),
    }
}

fn marked_tile(id: &str, parent: &str, depth: i64) -> lh_workspace::kinds::TileRef {
    let mut state = TileState::new();
    state.insert("parentTileId".to_owned(), j!(parent));
    state.insert("depth".to_owned(), j!(depth));
    lh_workspace::kinds::TileRef { state: Some(state), ..tile(id) }
}

// ---------------------------------------------------------------- studySpaceActionForWorkspace — window control

#[test]
fn snap_left_right_moves_the_tile_to_a_new_column_on_that_side_at_half_width() {
    let s = base();
    let move_tile = |to_column_id: &str| StudySpaceAction::MoveTile {
        id: "c".to_owned(),
        to_column_id: to_column_id.to_owned(),
        index: None,
        new_column: Some(true),
        insert_before: None,
        width: Some(ColumnWidth::Half),
    };
    assert_eq!(study_space_action_for_workspace("ws-snap-left", &s), Some(move_tile("col-1")));
    assert_eq!(study_space_action_for_workspace("ws-snap-right", &s), Some(move_tile("col-2")));
    assert_eq!(study_space_action_for_workspace("ws-snap-left", &empty_study_space()), None);
}

#[test]
fn maximize_restore_resize_the_focused_column() {
    let s = base();
    assert_eq!(
        study_space_action_for_workspace("ws-maximize", &s),
        Some(StudySpaceAction::ResizeColumn { column_id: "col-2".to_owned(), width: ColumnWidth::Full })
    );
    assert_eq!(
        study_space_action_for_workspace("ws-restore", &s),
        Some(StudySpaceAction::ResizeColumn { column_id: "col-2".to_owned(), width: ColumnWidth::Third })
    );
    assert_eq!(study_space_action_for_workspace("ws-maximize", &empty_study_space()), None);
}

#[test]
fn column_prev_next_move_the_focused_column() {
    let s = base();
    assert_eq!(
        study_space_action_for_workspace("ws-col-prev", &s),
        Some(StudySpaceAction::MoveFocusedColumn { direction: -1 })
    );
    assert_eq!(
        study_space_action_for_workspace("ws-col-next", &s),
        Some(StudySpaceAction::MoveFocusedColumn { direction: 1 })
    );
    // The reducer itself no-ops when there is no focused column.
    assert_eq!(
        study_space_action_for_workspace("ws-col-prev", &empty_study_space()),
        Some(StudySpaceAction::MoveFocusedColumn { direction: -1 })
    );
}

#[test]
fn scroll_prev_next_are_owned_by_the_effect_so_the_pure_mapping_returns_null() {
    let s = base();
    assert_eq!(study_space_action_for_workspace("ws-scroll-prev", &s), None);
    assert_eq!(study_space_action_for_workspace("ws-scroll-next", &s), None);
}

// ------------------------------------------------------- focus, close, overview

#[test]
fn ws_focus_n_focuses_the_nth_tile_in_reading_order_or_no_ops_out_of_range() {
    let s = base();
    let ids = ["a", "b", "c", "d"];
    for n in 1..=4 {
        assert_eq!(
            study_space_action_for_workspace(&format!("ws-focus-{n}"), &s),
            Some(StudySpaceAction::Focus { id: ids[n - 1].to_owned() })
        );
    }
    for n in 5..=9 {
        assert_eq!(study_space_action_for_workspace(&format!("ws-focus-{n}"), &s), None);
    }
}

#[test]
fn ws_close_closes_the_focused_tile_ws_overview_toggles_the_boolean() {
    let s = base();
    assert_eq!(
        study_space_action_for_workspace("ws-close", &s),
        Some(StudySpaceAction::Close { id: "c".to_owned() })
    );
    assert_eq!(study_space_action_for_workspace("ws-close", &empty_study_space()), None);
    assert_eq!(
        study_space_action_for_workspace("ws-overview", &s),
        Some(StudySpaceAction::SetOverview { open: true })
    );
    let mut open = s.clone();
    open.overview_open = true;
    assert_eq!(
        study_space_action_for_workspace("ws-overview", &open),
        Some(StudySpaceAction::SetOverview { open: false })
    );
}

// ---------------------------------------------------------------------- sizing

#[test]
fn grow_shrink_width_nudges_the_focused_column_by_40_exact_pixels() {
    let s = base(); // col-2 is "half" → measured 594px on the 1200px nominal strip
    assert_eq!(
        study_space_action_for_workspace("ws-grow-width", &s),
        Some(StudySpaceAction::SetColumnPxWidth { column_id: "col-2".to_owned(), width: 634.0 })
    );
    assert_eq!(
        study_space_action_for_workspace("ws-shrink-width", &s),
        Some(StudySpaceAction::SetColumnPxWidth { column_id: "col-2".to_owned(), width: 554.0 })
    );
    let mut explicit = s.clone();
    explicit.columns[1].px_width = Some(500.0);
    assert_eq!(
        study_space_action_for_workspace("ws-grow-width", &explicit),
        Some(StudySpaceAction::SetColumnPxWidth { column_id: "col-2".to_owned(), width: 540.0 })
    );
}

#[test]
fn grow_shrink_height_changes_the_split_only_for_a_two_group_column_clamped() {
    let two = state_of(vec![two_group_column(0.5)], stacked_tiles(&["a", "b"]), Some("a"));
    assert_eq!(
        study_space_action_for_workspace("ws-grow-height", &two).map(|action| match action {
            StudySpaceAction::SetSplit { column_id, .. } => column_id,
            other => panic!("expected setSplit, got {other:?}"),
        }),
        Some("col-1".to_owned())
    );
    assert_approx(split_of(study_space_action_for_workspace("ws-grow-height", &two)), 0.55);
    assert_approx(split_of(study_space_action_for_workspace("ws-shrink-height", &two)), 0.45);

    let near_max = state_of(vec![two_group_column(SPLIT_MAX)], stacked_tiles(&["a", "b"]), Some("a"));
    assert_approx(split_of(study_space_action_for_workspace("ws-grow-height", &near_max)), SPLIT_MAX);
    let near_min = state_of(vec![two_group_column(SPLIT_MIN)], stacked_tiles(&["a", "b"]), Some("a"));
    assert_approx(split_of(study_space_action_for_workspace("ws-shrink-height", &near_min)), SPLIT_MIN);

    let one = state_of(vec![column("col-1", &["a"])], stacked_tiles(&["a"]), Some("a"));
    assert_eq!(study_space_action_for_workspace("ws-grow-height", &one), None);
    assert_eq!(study_space_action_for_workspace("ws-shrink-height", &one), None);
}

#[test]
fn reset_size_resets_every_column() {
    assert_eq!(
        study_space_action_for_workspace("ws-reset-size", &base()),
        Some(StudySpaceAction::ResetSizes)
    );
}

// ------------------------------------------- tabs, stack, split, shell actions

#[test]
fn prev_next_tab_cycles_the_tabs_of_a_two_tile_group_no_op_otherwise() {
    let two = state_of(vec![column("col-1", &["a", "b"])], stacked_tiles(&["a", "b"]), Some("a"));
    let to_b = Some(StudySpaceAction::SetActiveTab { group_id: "g-col-1".to_owned(), tab_id: "b".to_owned() });
    assert_eq!(study_space_action_for_workspace("ws-prev-tab", &two), to_b);
    assert_eq!(study_space_action_for_workspace("ws-next-tab", &two), to_b.clone());
    let mut focused_b = two.clone();
    focused_b.focused_tile_id = Some("b".to_owned());
    assert_eq!(
        study_space_action_for_workspace("ws-next-tab", &focused_b),
        Some(StudySpaceAction::SetActiveTab { group_id: "g-col-1".to_owned(), tab_id: "a".to_owned() })
    );
    assert_eq!(study_space_action_for_workspace("ws-prev-tab", &base()), None);
}

#[test]
fn ws_stack_stacks_the_focused_window_below_its_predecessor_ws_split_tab_stays_a_tab_split() {
    let s = base(); // c is its own window in col-2; the previous window is col-1's [a, b]
    let stack = StudySpaceAction::StackWindow {
        id: "c".to_owned(),
        onto_id: "a".to_owned(),
        edge: Some(StackEdge::Bottom),
    };
    assert_eq!(study_space_action_for_workspace("ws-stack", &s), Some(stack.clone()));
    assert_eq!(
        study_space_action_for_workspace("ws-split-tab", &s),
        Some(StudySpaceAction::SplitTile { id: "c".to_owned(), new_column: None })
    );
    let stacked = apply_action(&s, stack);
    assert_eq!(
        group_ids(&stacked.columns[0]),
        expected_groups(&[vec!["a".into(), "b".into()], vec!["c".into()]]),
        "a separate group below the target, never a tab"
    );
    assert_eq!(stacked.focused_tile_id.as_deref(), Some("c"));
    let single = state_of(vec![column("col-1", &["a"])], stacked_tiles(&["a"]), Some("a"));
    assert_eq!(study_space_action_for_workspace("ws-stack", &single), None);
}

#[test]
fn ctrl_shift_up_down_and_alt_up_down_map_to_whole_window_moves_and_focus() {
    let s = state_of(
        vec![Column::new(
            "col-1",
            ColumnWidth::Half,
            vec![group("g-a", &["a"]), group("g-b", &["b"]), group("g-c", &["c"])],
            None,
        )],
        stacked_tiles(&["a", "b", "c"]),
        Some("b"),
    );
    assert_eq!(
        study_space_action_for_workspace("ws-move-up", &s),
        Some(StudySpaceAction::MoveWindow { id: "b".to_owned(), direction: -1 })
    );
    assert_eq!(
        study_space_action_for_workspace("ws-move-down", &s),
        Some(StudySpaceAction::MoveWindow { id: "b".to_owned(), direction: 1 })
    );
    assert_eq!(
        study_space_action_for_workspace("ws-focus-prev-window", &s),
        Some(StudySpaceAction::FocusStackedWindow { id: "b".to_owned(), direction: -1 })
    );
    assert_eq!(
        study_space_action_for_workspace("ws-focus-next-window", &s),
        Some(StudySpaceAction::FocusStackedWindow { id: "b".to_owned(), direction: 1 })
    );
    assert_eq!(study_space_action_for_workspace("ws-move-up", &empty_study_space()), None);
}

#[test]
fn new_chat_and_new_note_are_shell_flows_never_pure_actions() {
    let s = base();
    assert_eq!(study_space_action_for_workspace("ws-new-chat", &s), None);
    assert_eq!(study_space_action_for_workspace("ws-new-note", &s), None);
}

// ------------------------------------------------------------------ scrollDeltaFor

#[test]
fn scroll_delta_for_returns_the_previous_next_column_index_for_the_focused_tile() {
    let s = base(); // c is in col-2 (index 1)
    assert_eq!(scroll_delta_for(&s, -1, None), 0);
    assert_eq!(scroll_delta_for(&s, 1, None), 2);
    assert_eq!(scroll_delta_for(&s, 1, Some(3)), 2, "clamped to the last column");
    assert_eq!(scroll_delta_for(&s, -1, Some(3)), 0);
}

// ---------------------------------------------------------------- follow-up helpers

#[test]
fn title_is_capped_at_the_first_28_characters_of_the_selection() {
    assert_eq!(follow_up_title("short"), "Follow-up: short");
    assert_eq!(follow_up_title(&"x".repeat(60)), format!("Follow-up: {}…", "x".repeat(28)));
    assert_eq!(follow_up_title(""), "Follow-up");
}

#[test]
fn opens_beside_the_parent_with_parent_tile_id_selection_and_never_removes_the_parent() {
    let s = base();
    let child = lh_workspace::kinds::TileRef {
        kind: TileKind::Chat,
        title: "Follow-up: hello".to_owned(),
        ..tile("child")
    };
    let action = follow_up_open_action(&s, "c", "hello", child).expect("follow-up action");
    let next = apply_action(&s, action);
    assert_eq!(next.tiles.get("c"), s.tiles.get("c"), "parent stays open and unchanged");
    assert_eq!(next.tiles["child"].state_str("parentTileId"), Some("c"));
    assert_eq!(next.tiles["child"].state_str("selection"), Some("hello"));
    assert!(column_tile_ids(&next.columns[1]).contains(&"c".to_owned()));
    assert!(column_tile_ids(&next.columns[2]).contains(&"child".to_owned()),
        "new column directly right of the parent");
    let index = next.columns.iter()
        .position(|column| column_tile_ids(column).contains(&"child".to_owned()))
        .unwrap();
    assert!(column_tile_ids(&next.columns[index - 1]).contains(&"c".to_owned()));
}

#[test]
fn caps_depth_at_3_ignores_self_parents_and_walks_the_chain_for_cycles() {
    let marked = state_of(
        vec![column("col-1", &["a", "b", "c"])],
        vec![
            marked_tile("a", "b", 1),
            marked_tile("b", "c", 2),
            marked_tile("c", "a", 3),
        ],
        Some("a"),
    );
    assert_eq!(follow_up_open_action(&marked, "c", "x", tile("child")), None, "cycle is ignored");
    assert_eq!(follow_up_open_action(&marked, "a", "x", tile("self")), None, "self-parent is ignored");
    let deep = state_of(
        vec![column("col-1", &["a"])],
        vec![marked_tile("a", "", FOLLOW_UP_MAX_DEPTH)],
        Some("a"),
    );
    assert_eq!(follow_up_open_action(&deep, "a", "x", tile("child")), None, "max depth is ignored");
}

// ------------------------------------------------------------------- registry parity

#[test]
fn every_workspace_action_has_a_pure_mapping_entry_new_chat_note_deliberately_null() {
    // A predecessor window plus a multi-tab focused window keeps every
    // sizing/stack/tab/move chord live.
    let s = state_of(
        vec![Column::new(
            "col-1",
            ColumnWidth::Half,
            vec![group("g-1", &["a"]), group("g-2", &["b", "c"])],
            None,
        )],
        stacked_tiles(&["a", "b", "c"]),
        Some("b"),
    );
    let shell_only = |id: &str| matches!(
        id,
        "ws-new-chat" | "ws-new-note"
            | "ws-scale-up" | "ws-scale-down"
            | "ws-pane-move-left" | "ws-pane-move-right" | "ws-pane-move-up" | "ws-pane-move-down"
    );
    for def in all_keyboard_actions() {
        if def.scope != "workspace" || def.display_only {
            continue;
        }
        let result = study_space_action_for_workspace(def.id, &s);
        // Paging is owned by the DOM effect; the pane chords are claimed
        // in capture phase and never reach the bubble listener.
        if shell_only(def.id) || def.id.starts_with("ws-scroll-") {
            assert!(result.is_none(), "{}", def.id);
        } else if matches!(def.id,
            "ws-focus-4" | "ws-focus-5" | "ws-focus-6" | "ws-focus-7" | "ws-focus-8" | "ws-focus-9")
        {
            assert!(result.is_none(), "{} is out of range for three tiles", def.id);
        } else {
            assert!(result.is_some(), "{} must map to an action", def.id);
        }
    }
    // FIX D — the dead float chord is now a live fullscreen toggle in the
    // study space (floating was removed in T155).
    assert_eq!(
        study_space_action_for_workspace("ws-toggle-float", &s),
        Some(StudySpaceAction::SetFullscreen { id: Some("b".to_owned()) })
    );
    assert_eq!(
        study_space_action_for_workspace("ws-row-move-up", &s),
        Some(StudySpaceAction::MoveFocusedTileRow { direction: -1 })
    );
    assert_eq!(
        study_space_action_for_workspace("ws-row-move-down", &s),
        Some(StudySpaceAction::MoveFocusedTileRow { direction: 1 })
    );
}
