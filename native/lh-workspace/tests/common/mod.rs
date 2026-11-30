//! Shared helpers for the one-for-one ports of `tests/study-space-*.test.ts`.
#![allow(dead_code)]

use lh_workspace::geometry::Rect;
use lh_workspace::grid::GridRow;
use lh_workspace::kinds::{TileKind, TileRef};
use lh_workspace::layout::{
    apply, Column, ColumnWidth, PaneDirection, PaneScale, StudySpaceAction, StudySpaceState, TabGroup,
    FILES_DEFAULT_WIDTH,
};
use std::collections::BTreeMap;

pub fn tile(id: &str) -> TileRef {
    TileRef {
        id: id.to_owned(),
        kind: TileKind::Pdf,
        subject_id: "s1".to_owned(),
        file_id: None,
        chat_id: None,
        title: format!("Tile {id}"),
        state: None,
    }
}

pub fn note(id: &str) -> TileRef {
    TileRef { kind: TileKind::Note, title: id.to_owned(), ..tile(id) }
}

pub fn group(id: &str, tab_ids: &[&str]) -> TabGroup {
    let ids: Vec<String> = tab_ids.iter().map(|id| (*id).to_owned()).collect();
    TabGroup { id: id.to_owned(), active_tab_id: ids.first().cloned().unwrap_or_default(), tab_ids: ids }
}

pub fn column(id: &str, tab_ids: &[&str]) -> Column {
    let groups = if tab_ids.is_empty() { vec![] } else { vec![group(&format!("g-{id}"), tab_ids)] };
    Column::new(id, ColumnWidth::Full, groups, None)
}

pub fn column_width(id: &str, tab_ids: &[&str], width: ColumnWidth, split: f64) -> Column {
    Column { width, split, ..column(id, tab_ids) }
}

pub fn state_of(columns: Vec<Column>, tiles: Vec<TileRef>, focused: Option<&str>) -> StudySpaceState {
    StudySpaceState {
        columns,
        rows: Some(vec![GridRow::new("row-1")]),
        tiles: tiles.into_iter().map(|tile| (tile.id.clone(), tile)).collect(),
        focused_tile_id: focused.map(str::to_owned),
        files_width: FILES_DEFAULT_WIDTH,
        ..lh_workspace::layout::empty_study_space()
    }
}

pub fn tiles_map(tiles: Vec<TileRef>) -> BTreeMap<String, TileRef> {
    tiles.into_iter().map(|tile| (tile.id.clone(), tile)).collect()
}

pub fn apply_action(state: &StudySpaceState, action: StudySpaceAction) -> StudySpaceState {
    apply(state, action)
}

pub fn action_value(action: &StudySpaceAction) -> serde_json::Value {
    serde_json::to_value(action).expect("action serializes")
}

pub fn assert_noop(state: &StudySpaceState, action: StudySpaceAction) {
    let result = lh_workspace::layout::study_space_reducer(state, action);
    assert!(matches!(result, std::borrow::Cow::Borrowed(_)), "action was not a no-op");
}

pub fn assert_approx(left: f64, right: f64) {
    assert!((left - right).abs() < 1e-9, "expected {left} ≈ {right}");
}

pub fn approx_vec(left: &[f64], right: &[f64]) {
    assert_eq!(left.len(), right.len());
    for (index, (a, b)) in left.iter().zip(right).enumerate() {
        assert!((a - b).abs() < 1e-9, "index {index}: {a} ≠ {b}");
    }
}

pub fn rect(left: f64, top: f64, right: f64, bottom: f64) -> Rect {
    Rect::new(left, top, right, bottom)
}

pub fn json(raw: &str) -> serde_json::Value {
    serde_json::from_str(raw).expect("valid JSON")
}

pub fn open(tile: TileRef) -> StudySpaceAction {
    StudySpaceAction::Open { tile, opts: None }
}

pub fn close(id: &str) -> StudySpaceAction {
    StudySpaceAction::Close { id: id.to_owned() }
}

pub fn focus(id: &str) -> StudySpaceAction {
    StudySpaceAction::Focus { id: id.to_owned() }
}

pub fn join_tab(id: &str, onto_id: &str) -> StudySpaceAction {
    StudySpaceAction::JoinTab { id: id.to_owned(), onto_id: onto_id.to_owned() }
}

pub fn split_tab(id: &str) -> StudySpaceAction {
    StudySpaceAction::SplitTab { id: id.to_owned() }
}

pub fn cycle_pane(delta: i8) -> StudySpaceAction {
    StudySpaceAction::CyclePaneScale { delta }
}

pub fn set_quarter(id: &str, quadrant: lh_workspace::layout::Quarter) -> StudySpaceAction {
    StudySpaceAction::SetQuarter { id: id.to_owned(), quadrant }
}

pub fn resize_pane(direction: PaneDirection) -> StudySpaceAction {
    StudySpaceAction::ResizePane { direction }
}

pub fn set_pane_scale(scale: PaneScale) -> StudySpaceAction {
    StudySpaceAction::SetPaneScale { mode: scale, anchor: None }
}
