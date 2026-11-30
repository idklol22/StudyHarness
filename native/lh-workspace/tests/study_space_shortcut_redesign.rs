//! One-for-one ports of `tests/study-space-shortcut-redesign.test.ts` (10 cases).
//! TS plain action objects are expressed as native `StudySpaceAction` enums.

mod common;

use common::{apply_action, assert_noop, column, group, state_of, tile};
use lh_workspace::keyboard::KeyEvent;
use lh_workspace::layout::{
    Column, ColumnWidth, MovePaneDirection, PaneAnchor, PaneDirection, PaneScale, PaneState,
    StudySpaceAction, StudySpaceState,
};
use lh_workspace::shortcuts::{context_move_action, merge_nearest_action, resize_pane_action_for_event};

fn grid(ids: &[&str]) -> StudySpaceState {
    state_of(
        vec![column("col-1", ids)],
        ids.iter().map(|id| tile(id)).collect(),
        ids.first().copied(),
    )
}

fn two_groups() -> StudySpaceState {
    state_of(
        vec![Column::new(
            "col-1",
            ColumnWidth::Full,
            vec![group("g-1", &["a"]), group("g-2", &["b"])],
            None,
        )],
        vec![tile("a"), tile("b")],
        Some("a"),
    )
}

fn key(name: &str, ctrl: bool, alt: bool, meta: bool, shift: bool) -> KeyEvent {
    KeyEvent {
        key: name.to_owned(),
        code: name.to_owned(),
        ctrl_key: ctrl,
        alt_key: alt,
        meta_key: meta,
        shift_key: shift,
    }
}

fn quarter_pane(id: &str) -> Option<PaneState> {
    Some(PaneState {
        tile_id: id.to_owned(),
        scale: PaneScale::Quarter,
        anchor: PaneAnchor::TopLeft,
    })
}

fn tab_ids_of(state: &StudySpaceState, column: usize, group: usize) -> Vec<String> {
    state.columns[column].groups[group].tab_ids.clone()
}

// -------------------------------------------------------- Alt+M — merge nearest

#[test]
fn merges_into_the_nearest_tile_outside_its_own_group() {
    assert_eq!(
        merge_nearest_action(&two_groups()),
        Some(StudySpaceAction::JoinTab { id: "a".to_owned(), onto_id: "b".to_owned() })
    );
}

#[test]
fn does_nothing_when_nothing_else_exists() {
    assert_eq!(merge_nearest_action(&grid(&["a"])), None);
}

// ------------------------------------------- Ctrl+Alt+Arrow — context-dependent

#[test]
fn swaps_with_the_neighbouring_window_while_tabbed_never_merges() {
    let state = grid(&["a"]);
    let event = key("ArrowRight", true, true, false, false);
    assert_eq!(
        context_move_action(&state, &event),
        Some(StudySpaceAction::SwapWithNeighbour { id: "a".to_owned(), direction: 1 })
    );
}

#[test]
fn moves_a_quartered_pane_between_quarters() {
    let mut state = grid(&["a"]);
    state.pane = quarter_pane("a");
    let event = key("ArrowRight", true, true, false, false);
    assert_eq!(
        context_move_action(&state, &event),
        Some(StudySpaceAction::MovePane { direction: MovePaneDirection::Step(1) })
    );
}

// -------------------------------------------------------------- swapWithNeighbour

#[test]
fn exchanges_whole_windows_keeping_each_windows_tabs_together() {
    let state = state_of(
        vec![
            column("col-1", &["a", "b"]),
            column("col-2", &["c"]),
        ],
        vec![tile("a"), tile("b"), tile("c")],
        Some("a"),
    );
    let next = apply_action(&state, StudySpaceAction::SwapWithNeighbour { id: "a".to_owned(), direction: 1 });
    assert_eq!(tab_ids_of(&next, 0, 0), vec!["c".to_owned()], "the single window moved left");
    assert_eq!(tab_ids_of(&next, 1, 0), vec!["a".to_owned(), "b".to_owned()], "the tabbed window moved right intact");
}

// ---------------------------------------------------------------- cycleWindowSize

#[test]
fn steps_current_half_fullscreen_current() {
    let state = grid(&["a"]);
    let half = apply_action(&state, StudySpaceAction::CycleWindowSize { id: "a".to_owned() });
    assert_eq!(half.columns[0].width, ColumnWidth::Half);
    let cycle = half.size_cycle.as_ref().unwrap();
    assert_eq!(cycle.previous_width, ColumnWidth::Full);
    let fullscreen = apply_action(&half, StudySpaceAction::CycleWindowSize { id: "a".to_owned() });
    assert_eq!(fullscreen.fullscreen_tile_id.as_deref(), Some("a"));
    let restored = apply_action(&fullscreen, StudySpaceAction::CycleWindowSize { id: "a".to_owned() });
    assert_eq!(restored.fullscreen_tile_id, None);
    assert_eq!(restored.columns[0].width, ColumnWidth::Full);
    assert!(restored.size_cycle.is_none());
}

// ----------------------------------------------------------------- unstackToSide

#[test]
fn can_place_the_unstacked_windows_to_the_left() {
    let next = apply_action(&two_groups(), StudySpaceAction::UnstackToSide { id: "a".to_owned(), direction: Some(-1) });
    let ids: Vec<Vec<String>> = next.columns.iter()
        .map(|column| column.groups[0].tab_ids.clone())
        .collect();
    assert_eq!(ids, vec![vec!["b".to_owned()], vec!["a".to_owned()]]);
}

#[test]
fn turns_a_vertical_stack_into_side_by_side_columns() {
    let next = apply_action(&two_groups(), StudySpaceAction::UnstackToSide { id: "a".to_owned(), direction: None });
    assert_eq!(next.columns.len(), 2);
    let ids: Vec<Vec<String>> = next.columns.iter()
        .map(|column| column.groups[0].tab_ids.clone())
        .collect();
    assert_eq!(ids, vec![vec!["a".to_owned()], vec!["b".to_owned()]]);
}

// -------------------------------------------------- Ctrl+Shift+Arrow — grow pane

#[test]
fn maps_each_arrow_to_a_resize_action() {
    assert_eq!(
        resize_pane_action_for_event(&key("ArrowDown", true, false, false, true)),
        Some(StudySpaceAction::ResizePane { direction: PaneDirection::Down })
    );
    assert_eq!(resize_pane_action_for_event(&key("ArrowDown", true, false, false, false)), None);
}

#[test]
fn grows_quarter_half_full_and_sets_the_anchor_from_the_arrow() {
    let mut state = grid(&["a"]);
    state.pane = quarter_pane("a");
    state = apply_action(&state, StudySpaceAction::ResizePane { direction: PaneDirection::Down });
    assert_eq!(state.pane, Some(PaneState {
        tile_id: "a".to_owned(),
        scale: PaneScale::Half,
        anchor: PaneAnchor::Bottom,
    }));
    state = apply_action(&state, StudySpaceAction::ResizePane { direction: PaneDirection::Right });
    assert_eq!(state.pane, Some(PaneState {
        tile_id: "a".to_owned(),
        scale: PaneScale::Full,
        anchor: PaneAnchor::Right,
    }));
    assert_noop(&state, StudySpaceAction::ResizePane { direction: PaneDirection::Right });
}
