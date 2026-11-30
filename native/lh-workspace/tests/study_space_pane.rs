//! One-for-one ports of the 11 pure cases in `tests/study-space-pane.test.ts`.
//!
//! Intentional port difference: the web `setPaneScale` with mode `"nope"` is an
//! unconstructible value in Rust, so that case asserts rejection at the
//! `serde` deserialization boundary instead of a reducer no-op.

mod common;

use common::{apply_action, assert_noop, cycle_pane, group, note, set_pane_scale, tiles_map};
use lh_workspace::geometry::pane_geometry;
use lh_workspace::layout::{
    column_tile_ids, empty_study_space, Column, ColumnWidth, MovePaneDirection, PaneAnchor,
    PaneRect, PaneScale, StudySpaceAction, StudySpaceState, DEFAULT_GROUP_HEIGHT,
};
use lh_workspace::kinds::TileRef;

/// Mirrors the web `column(id, groups)` helper (group ids `${id}-g${index}`).
fn pane_column(id: &str, groups: &[Vec<&str>]) -> Column {
    let groups: Vec<_> = groups
        .iter()
        .enumerate()
        .map(|(index, tab_ids)| group(&format!("{id}-g{index}"), tab_ids))
        .collect();
    Column::new(id, ColumnWidth::Full, groups, None)
}

fn base() -> StudySpaceState {
    let tiles: Vec<TileRef> = vec![note("a"), note("b"), note("c"), note("d")];
    StudySpaceState {
        columns: vec![
            pane_column("col-1", &[vec!["a", "b"], vec!["c"]]),
            pane_column("col-2", &[vec!["d"]]),
        ],
        tiles: tiles_map(tiles),
        focused_tile_id: Some("a".to_owned()),
        ..empty_study_space()
    }
}

fn scales(state: &StudySpaceState) -> PaneScale {
    state.pane.as_ref().map_or(PaneScale::Tabbed, |pane| pane.scale)
}

fn move_pane(direction: i8) -> StudySpaceAction {
    StudySpaceAction::MovePane { direction: MovePaneDirection::Step(direction) }
}

fn workspace() -> PaneRect {
    PaneRect { left: 100.0, top: 50.0, width: 800.0, height: 600.0 }
}

fn pane_rect(left: f64, top: f64, width: f64, height: f64) -> PaneRect {
    PaneRect { left, top, width, height }
}

// FIX C — pane scale cycle

#[test]
fn cycles_tabbed_quarter_half_full_tabbed() {
    let mut state = base();
    assert_eq!(scales(&state), PaneScale::Tabbed);
    for expected in [PaneScale::Quarter, PaneScale::Half, PaneScale::Full, PaneScale::Tabbed] {
        state = apply_action(&state, cycle_pane(1));
        assert_eq!(scales(&state), expected);
    }
}

#[test]
fn walks_the_cycle_backwards_from_tabbed_to_full() {
    let mut state = base();
    for expected in [PaneScale::Full, PaneScale::Half, PaneScale::Quarter, PaneScale::Tabbed] {
        state = apply_action(&state, cycle_pane(-1));
        assert_eq!(scales(&state), expected);
    }
}

#[test]
fn set_pane_scale_is_exact_and_tabbed_clears_the_view() {
    let half = apply_action(&base(), set_pane_scale(PaneScale::Half));
    assert_eq!(half.pane.as_ref().unwrap().scale, PaneScale::Half);
    assert_eq!(half.pane.as_ref().unwrap().tile_id, "a");
    let back = apply_action(&half, set_pane_scale(PaneScale::Tabbed));
    assert!(back.pane.is_none());
    // Irrelevant actions keep the state reference.
    assert_noop(&back, set_pane_scale(PaneScale::Tabbed));
}

#[test]
fn ignores_unknown_tile_ids_and_malformed_deltas() {
    let none = StudySpaceState { focused_tile_id: Some("missing".to_owned()), ..base() };
    assert!(apply_action(&none, cycle_pane(1)).pane.is_none());
    let state = base();
    assert_noop(&state, cycle_pane(0));
    // A nonexistent mode cannot be built as a PaneScale; it is rejected here.
    assert!(serde_json::from_str::<StudySpaceAction>(r#"{"type":"setPaneScale","mode":"nope"}"#).is_err());
}

// FIX C — anchor cycle

#[test]
fn corners_cycle_clockwise_from_top_left_and_counterclockwise() {
    let mut state = apply_action(&base(), set_pane_scale(PaneScale::Quarter));
    assert_eq!(state.pane.as_ref().unwrap().anchor, PaneAnchor::TopLeft, "quarter starts at the top-left corner");
    for expected in [
        PaneAnchor::TopRight,
        PaneAnchor::BottomRight,
        PaneAnchor::BottomLeft,
        PaneAnchor::TopLeft,
    ] {
        state = apply_action(&state, move_pane(1));
        assert_eq!(state.pane.as_ref().unwrap().anchor, expected);
    }
    state = apply_action(&state, move_pane(-1));
    assert_eq!(state.pane.as_ref().unwrap().anchor, PaneAnchor::BottomLeft);
}

#[test]
fn edges_cycle_clockwise_from_left() {
    let mut state = apply_action(&base(), set_pane_scale(PaneScale::Half));
    assert_eq!(state.pane.as_ref().unwrap().anchor, PaneAnchor::Left, "half starts at the left edge");
    for expected in [PaneAnchor::Top, PaneAnchor::Right, PaneAnchor::Bottom, PaneAnchor::Left] {
        state = apply_action(&state, move_pane(1));
        assert_eq!(state.pane.as_ref().unwrap().anchor, expected);
    }
}

#[test]
fn keeps_a_compatible_anchor_when_scaling_and_ignores_moves_in_tabbed_full() {
    let mut state = apply_action(&base(), set_pane_scale(PaneScale::Quarter));
    state = apply_action(&state, move_pane(1));
    assert_eq!(state.pane.as_ref().unwrap().anchor, PaneAnchor::TopRight);
    state = apply_action(&state, set_pane_scale(PaneScale::Half));
    assert_eq!(scales(&state), PaneScale::Half);
    assert_eq!(state.pane.as_ref().unwrap().anchor, PaneAnchor::Left, "a corner is not a valid edge anchor");
    let full = apply_action(&state, set_pane_scale(PaneScale::Full));
    // Full and tabbed have no anchor to move.
    assert_noop(&full, move_pane(1));
    let tabbed = apply_action(&base(), set_pane_scale(PaneScale::Tabbed));
    assert_noop(&tabbed, move_pane(1));
}

// FIX C — non-destructiveness

#[test]
fn scaling_and_moving_never_lose_tabs_or_change_the_stored_layout() {
    let before = base();
    let mut state = before.clone();
    for _ in 0..12 {
        state = apply_action(&state, cycle_pane(1));
        state = apply_action(&state, move_pane(1));
    }
    assert_eq!(state.columns, before.columns, "columns are byte-for-byte unchanged");
    assert_eq!(state.tiles, before.tiles, "tile content is unchanged");
    assert_eq!(
        state.columns.iter().map(column_tile_ids).collect::<Vec<_>>(),
        vec![
            vec!["a".to_owned(), "b".to_owned(), "c".to_owned()],
            vec!["d".to_owned()],
        ],
    );
    assert_eq!(DEFAULT_GROUP_HEIGHT, 480.0);
    let restored = apply_action(&state, set_pane_scale(PaneScale::Tabbed));
    assert_eq!(restored.columns, before.columns, "returning to tabbed restores every column");
    assert_eq!(restored.tiles, before.tiles, "and every tile");
    assert_eq!(restored.focused_tile_id, before.focused_tile_id);
    assert!(restored.pane.is_none(), "and clears the view marker");
}

// FIX C — paneGeometry

#[test]
fn quarters_take_half_width_and_half_height_at_each_corner() {
    assert_eq!(
        pane_geometry(PaneScale::Quarter, PaneAnchor::TopLeft, workspace()),
        pane_rect(100.0, 50.0, 400.0, 300.0),
    );
    assert_eq!(
        pane_geometry(PaneScale::Quarter, PaneAnchor::TopRight, workspace()),
        pane_rect(500.0, 50.0, 400.0, 300.0),
    );
    assert_eq!(
        pane_geometry(PaneScale::Quarter, PaneAnchor::BottomRight, workspace()),
        pane_rect(500.0, 350.0, 400.0, 300.0),
    );
    assert_eq!(
        pane_geometry(PaneScale::Quarter, PaneAnchor::BottomLeft, workspace()),
        pane_rect(100.0, 350.0, 400.0, 300.0),
    );
}

#[test]
fn halves_take_half_width_at_left_right_and_half_height_at_top_bottom() {
    assert_eq!(
        pane_geometry(PaneScale::Half, PaneAnchor::Left, workspace()),
        pane_rect(100.0, 50.0, 400.0, 600.0),
    );
    assert_eq!(
        pane_geometry(PaneScale::Half, PaneAnchor::Right, workspace()),
        pane_rect(500.0, 50.0, 400.0, 600.0),
    );
    assert_eq!(
        pane_geometry(PaneScale::Half, PaneAnchor::Top, workspace()),
        pane_rect(100.0, 50.0, 800.0, 300.0),
    );
    assert_eq!(
        pane_geometry(PaneScale::Half, PaneAnchor::Bottom, workspace()),
        pane_rect(100.0, 350.0, 800.0, 300.0),
    );
}

#[test]
fn tabbed_and_full_keep_the_whole_rect_percentages_and_bad_input_stay_safe() {
    assert_eq!(pane_geometry(PaneScale::Tabbed, PaneAnchor::TopLeft, workspace()), workspace());
    assert_eq!(pane_geometry(PaneScale::Full, PaneAnchor::BottomRight, workspace()), workspace());
    assert_eq!(
        pane_geometry(PaneScale::Quarter, PaneAnchor::TopLeft, pane_rect(0.0, 0.0, 100.0, 100.0)),
        pane_rect(0.0, 0.0, 50.0, 50.0),
        "percentage units pass through",
    );
    assert_eq!(
        pane_geometry(PaneScale::Half, PaneAnchor::Right, pane_rect(0.0, 0.0, f64::NAN, 0.0)),
        pane_rect(0.0, 0.0, 0.0, 0.0),
    );
}
