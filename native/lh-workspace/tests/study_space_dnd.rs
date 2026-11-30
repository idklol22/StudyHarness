//! One-for-one port of `tests/study-space-dnd.test.ts` (39 cases).
//!
//! Only the pure drop hit-testing and drop application rules are ported. The
//! web module-identity assertion (`applyDropFromIndex === applyDrop`) has no
//! Rust counterpart: `apply_drop` is defined once and re-exported from the
//! crate root, so the shared gap constants are checked directly instead.
mod common;

use common::{assert_noop, group, rect, state_of, tile};
use lh_workspace::dnd::{
    apply_drop, drop_target_at, DndColumn, DndGeometry, DndGroup, DndTab, DndTarget, DragSource,
    GAP_EXPANDED, GAP_ZONE,
};
use lh_workspace::geometry::{Point, Rect};
use lh_workspace::kinds::TileKind;
use lh_workspace::layout::{
    assert_layout_invariant, column_tile_ids, study_space_reducer, Column, ColumnWidth, StackEdge,
    StudySpaceAction, StudySpaceState, TabGroup,
};

/// The TS `rect(left, top, width, height)` helper, expressed in our
/// left/top/right/bottom `Rect`.
fn wh(left: f64, top: f64, width: f64, height: f64) -> Rect {
    rect(left, top, left + width, top + height)
}

fn no_marker() -> Rect {
    wh(0.0, 0.0, 0.0, 0.0)
}

/// Two 400px columns at x=0 and x=412 (boundaries at 0, 406, 812).
fn geometry() -> DndGeometry {
    DndGeometry {
        strip: wh(0.0, 0.0, 1200.0, 800.0),
        columns: vec![
            DndColumn {
                id: "col-1".to_owned(),
                index: 0,
                rect: wh(0.0, 0.0, 400.0, 800.0),
                groups: vec![DndGroup {
                    id: "g-1".to_owned(),
                    rect: wh(0.0, 0.0, 400.0, 800.0),
                    tab_bar: wh(0.0, 0.0, 400.0, 30.0),
                    tabs: vec![
                        DndTab { id: "a".to_owned(), rect: wh(0.0, 0.0, 100.0, 30.0) },
                        DndTab { id: "b".to_owned(), rect: wh(100.0, 0.0, 100.0, 30.0) },
                    ],
                }],
            },
            DndColumn {
                id: "col-2".to_owned(),
                index: 1,
                rect: wh(412.0, 0.0, 400.0, 800.0),
                groups: vec![DndGroup {
                    id: "g-2".to_owned(),
                    rect: wh(412.0, 0.0, 400.0, 800.0),
                    tab_bar: wh(412.0, 0.0, 400.0, 30.0),
                    tabs: vec![DndTab { id: "c".to_owned(), rect: wh(412.0, 0.0, 100.0, 30.0) }],
                }],
            },
        ],
        rows: None,
    }
}

fn from_elsewhere() -> DragSource {
    DragSource::Tab { tab_id: "z".to_owned(), from_group_id: "g-other".to_owned() }
}

fn tab_source(id: &str, from_group_id: &str) -> DragSource {
    DragSource::Tab { tab_id: id.to_owned(), from_group_id: from_group_id.to_owned() }
}

fn window_source(group_id: &str) -> DragSource {
    DragSource::Window { group_id: group_id.to_owned() }
}

fn col(
    id: &str,
    groups: Vec<TabGroup>,
    width: ColumnWidth,
    px_width: Option<f64>,
) -> Column {
    Column {
        id: id.to_owned(),
        width,
        groups,
        split: 0.5,
        heights: None,
        px_width,
        row_id: None,
    }
}

fn state(columns: Vec<Column>, tiles: &[&str], focused: Option<&str>) -> StudySpaceState {
    let tiles = tiles.iter().map(|id| tile(id)).collect();
    state_of(columns, tiles, focused)
}

fn base() -> StudySpaceState {
    state(
        vec![
            col("col-1", vec![group("g-1", &["a", "b"])], ColumnWidth::Full, None),
            col("col-2", vec![group("g-2", &["c"])], ColumnWidth::Full, None),
        ],
        &["a", "b", "c"],
        Some("a"),
    )
}

fn tabbar(group_id: &str, index: i64) -> DndTarget {
    DndTarget::Tabbar { group_id: group_id.to_owned(), index, marker: no_marker(), row_id: None }
}

fn center(group_id: &str) -> DndTarget {
    DndTarget::Center { group_id: group_id.to_owned(), marker: no_marker(), row_id: None }
}

fn stack(column_id: &str, group_id: &str, edge: StackEdge) -> DndTarget {
    DndTarget::Stack {
        column_id: column_id.to_owned(),
        group_id: group_id.to_owned(),
        edge,
        marker: no_marker(),
        row_id: None,
    }
}

fn gap(column_index: i64) -> DndTarget {
    DndTarget::Gap { column_index, marker: no_marker(), row_id: None }
}

#[test]
fn exposes_the_shared_gap_constants_and_exports_apply_drop_from_the_index() {
    // The barrel identity assertion is a web-module concern; both constants
    // and the standalone `apply_drop` exist in the Rust crate directly.
    assert_eq!(GAP_ZONE, 40.0);
    assert_eq!(GAP_EXPANDED, 120.0);
    let before = base();
    let after = apply_drop(&before, &tab_source("c", "g-2"), &center("g-1"));
    assert_ne!(after, before);
}

// ── dropTargetAt — tab bar zone ─────────────────────────────────────────────

#[test]
fn computes_the_insertion_slot_from_tab_mid_points() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 30.0, y: 15.0 }, &from_elsewhere()),
        DndTarget::Tabbar { group_id: "g-1".to_owned(), index: 0, marker: wh(0.0, 0.0, 2.0, 30.0), row_id: None }
    );
    assert_eq!(
        drop_target_at(&geo, &Point { x: 120.0, y: 15.0 }, &from_elsewhere()),
        DndTarget::Tabbar { group_id: "g-1".to_owned(), index: 1, marker: wh(100.0, 0.0, 2.0, 30.0), row_id: None }
    );
    assert_eq!(
        drop_target_at(&geo, &Point { x: 380.0, y: 15.0 }, &from_elsewhere()),
        DndTarget::Tabbar { group_id: "g-1".to_owned(), index: 2, marker: wh(200.0, 0.0, 2.0, 30.0), row_id: None }
    );
}

#[test]
fn the_tab_bar_marker_is_2px_wide_and_spans_the_full_bar_height() {
    let geo = geometry();
    let target = drop_target_at(&geo, &Point { x: 60.0, y: 29.0 }, &from_elsewhere());
    assert!(matches!(target, DndTarget::Tabbar { .. }));
    if let DndTarget::Tabbar { marker, .. } = target {
        assert_eq!(marker.width, 2.0);
        assert_eq!(marker.top, 0.0);
        assert_eq!(marker.bottom, 30.0);
        assert_eq!(marker.height, 30.0);
    }
}

#[test]
fn a_tab_bar_wins_over_an_overlapping_gap_hot_zone() {
    let geo = geometry();
    let target = drop_target_at(&geo, &Point { x: 380.0, y: 15.0 }, &from_elsewhere());
    assert!(matches!(target, DndTarget::Tabbar { .. }));
}

#[test]
fn chat_onto_pdf_and_pdf_onto_chat_are_both_ordinary_tab_bar_drops() {
    let geo = geometry();
    let chat = tab_source("chat1", "g-2");
    assert_eq!(
        drop_target_at(&geo, &Point { x: 30.0, y: 15.0 }, &chat),
        DndTarget::Tabbar { group_id: "g-1".to_owned(), index: 0, marker: wh(0.0, 0.0, 2.0, 30.0), row_id: None }
    );
    let pdf = tab_source("pdf1", "g-1");
    assert_eq!(
        drop_target_at(&geo, &Point { x: 430.0, y: 15.0 }, &pdf),
        DndTarget::Tabbar { group_id: "g-2".to_owned(), index: 0, marker: wh(412.0, 0.0, 2.0, 30.0), row_id: None }
    );
}

// ── dropTargetAt — gap zone ─────────────────────────────────────────────────

#[test]
fn detects_the_gap_before_the_first_column_edge_case() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 10.0, y: 400.0 }, &from_elsewhere()),
        DndTarget::Gap {
            column_index: 0,
            marker: wh(0.0 - GAP_EXPANDED / 2.0, 0.0, GAP_EXPANDED, 800.0),
            row_id: None,
        }
    );
}

#[test]
fn detects_the_gap_between_two_columns() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 406.0, y: 400.0 }, &from_elsewhere()),
        DndTarget::Gap {
            column_index: 1,
            marker: wh(406.0 - GAP_EXPANDED / 2.0, 0.0, GAP_EXPANDED, 800.0),
            row_id: None,
        }
    );
}

#[test]
fn detects_the_gap_after_the_last_column_edge_case() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 820.0, y: 400.0 }, &from_elsewhere()),
        DndTarget::Gap {
            column_index: 2,
            marker: wh(812.0 - GAP_EXPANDED / 2.0, 0.0, GAP_EXPANDED, 800.0),
            row_id: None,
        }
    );
}

#[test]
fn the_gap_marker_is_gap_expanded_wide_centred_on_the_boundary_strip_high() {
    let geo = geometry();
    let target = drop_target_at(&geo, &Point { x: 406.0 + GAP_ZONE, y: 700.0 }, &from_elsewhere());
    assert!(matches!(target, DndTarget::Gap { .. }));
    if let DndTarget::Gap { marker, .. } = target {
        assert_eq!(marker.width, GAP_EXPANDED);
        assert_eq!(marker.left + marker.width / 2.0, 406.0);
        assert_eq!(marker.top, 0.0);
        assert_eq!(marker.bottom, 800.0);
        assert_eq!(marker.height, 800.0);
    }
}

#[test]
fn outside_gap_zone_the_boundary_is_not_a_gap() {
    let geo = geometry();
    for x in [406.0 - GAP_ZONE - 1.0, 406.0 + GAP_ZONE + 1.0] {
        assert!(!matches!(
            drop_target_at(&geo, &Point { x, y: 400.0 }, &from_elsewhere()),
            DndTarget::Gap { .. }
        ));
    }
}

// ── dropTargetAt — group body zones ─────────────────────────────────────────

#[test]
fn top_third_is_a_stack_with_the_top_half_of_the_group_as_marker() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 200.0, y: 100.0 }, &from_elsewhere()),
        DndTarget::Stack {
            column_id: "col-1".to_owned(),
            group_id: "g-1".to_owned(),
            edge: StackEdge::Top,
            marker: rect(0.0, 0.0, 400.0, 400.0),
            row_id: None,
        }
    );
}

#[test]
fn bottom_third_is_a_stack_with_the_bottom_half_of_the_group_as_marker() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 200.0, y: 700.0 }, &from_elsewhere()),
        DndTarget::Stack {
            column_id: "col-1".to_owned(),
            group_id: "g-1".to_owned(),
            edge: StackEdge::Bottom,
            marker: rect(0.0, 400.0, 400.0, 800.0),
            row_id: None,
        }
    );
}

#[test]
fn middle_third_is_a_centre_with_the_whole_group_as_marker() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 200.0, y: 400.0 }, &from_elsewhere()),
        DndTarget::Center { group_id: "g-1".to_owned(), marker: wh(0.0, 0.0, 400.0, 800.0), row_id: None }
    );
}

#[test]
fn a_point_outside_every_measured_rect_is_none() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 600.0, y: 850.0 }, &from_elsewhere()),
        DndTarget::None
    );
}

// ── dropTargetAt — no-op exclusions ─────────────────────────────────────────

#[test]
fn a_window_onto_its_own_tab_bar_is_none() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 30.0, y: 15.0 }, &window_source("g-1")),
        DndTarget::None
    );
}

#[test]
fn a_window_onto_its_own_centre_is_none() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 200.0, y: 400.0 }, &window_source("g-1")),
        DndTarget::None
    );
}

#[test]
fn a_window_onto_another_groups_centre_is_a_valid_target() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 600.0, y: 400.0 }, &window_source("g-1")),
        DndTarget::Center { group_id: "g-2".to_owned(), marker: wh(412.0, 0.0, 400.0, 800.0), row_id: None }
    );
}

#[test]
fn a_window_onto_its_own_body_edge_may_still_stack() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 200.0, y: 100.0 }, &window_source("g-1")),
        DndTarget::Stack {
            column_id: "col-1".to_owned(),
            group_id: "g-1".to_owned(),
            edge: StackEdge::Top,
            marker: rect(0.0, 0.0, 400.0, 400.0),
            row_id: None,
        }
    );
}

#[test]
fn a_tab_onto_its_own_group_at_its_own_index_is_none() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 30.0, y: 15.0 }, &tab_source("a", "g-1")),
        DndTarget::None
    );
}

#[test]
fn a_tab_onto_its_own_group_at_a_different_index_is_allowed() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 380.0, y: 15.0 }, &tab_source("a", "g-1")),
        DndTarget::Tabbar { group_id: "g-1".to_owned(), index: 2, marker: wh(200.0, 0.0, 2.0, 30.0), row_id: None }
    );
}

#[test]
fn a_tab_dropped_on_the_slot_immediately_after_itself_is_none() {
    let geo = geometry();
    assert_eq!(
        drop_target_at(&geo, &Point { x: 120.0, y: 15.0 }, &tab_source("a", "g-1")),
        DndTarget::None
    );
}

// ── applyDrop — every action kind ───────────────────────────────────────────

#[test]
fn tab_tabbar_joins_the_group_at_the_requested_index() {
    let before = base();
    let after = apply_drop(&before, &tab_source("c", "g-2"), &tabbar("g-1", 1));
    assert_eq!(
        after.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["col-1"],
        "empty source column removed"
    );
    assert_eq!(column_tile_ids(&after.columns[0]), ["a", "c", "b"]);
    assert_eq!(after.columns[0].groups[0].active_tab_id, "c");
    assert_eq!(after.focused_tile_id.as_deref(), Some("c"));
    assert_eq!(after.active_group_id.as_deref(), Some("g-1"));
    assert_eq!(
        before.columns.iter().map(|c| column_tile_ids(c)).collect::<Vec<_>>(),
        [vec!["a", "b"], vec!["c"]],
        "input untouched"
    );
    assert_ne!(after, before);
}

#[test]
fn a_forward_same_group_tab_move_lands_at_the_pre_lift_marker_slot() {
    let before = || {
        state(
            vec![col("col-1", vec![group("g-1", &["a", "b", "c", "d"])], ColumnWidth::Full, None)],
            &["a", "b", "c", "d"],
            None,
        )
    };
    let drop = |index| apply_drop(&before(), &tab_source("a", "g-1"), &tabbar("g-1", index));
    assert_eq!(column_tile_ids(&drop(2).columns[0]), ["b", "a", "c", "d"], "marker between b and c");
    assert_eq!(column_tile_ids(&drop(3).columns[0]), ["b", "c", "a", "d"], "marker between c and d");
    assert_eq!(column_tile_ids(&drop(4).columns[0]), ["b", "c", "d", "a"], "marker after d");
    assert_eq!(column_tile_ids(&drop(0).columns[0]), ["a", "b", "c", "d"], "slot before a is a no-op");
}

#[test]
fn a_self_drop_that_empties_the_source_group_does_not_duplicate_the_tab() {
    let before = || {
        state(
            vec![
                col("col-1", vec![group("g-1", &["a"])], ColumnWidth::Full, None),
                col("col-2", vec![group("g-2", &["c"])], ColumnWidth::Full, None),
            ],
            &["a", "c"],
            None,
        )
    };
    let onto_center = apply_drop(&before(), &tab_source("a", "g-1"), &center("g-1"));
    assert_eq!(column_tile_ids(&onto_center.columns[0]), ["a"], "the tab appears exactly once");
    assert!(assert_layout_invariant(&onto_center).is_empty());
    let onto_tabbar = apply_drop(&before(), &tab_source("a", "g-1"), &tabbar("g-1", 1));
    assert_eq!(column_tile_ids(&onto_tabbar.columns[0]), ["a"]);
    assert!(assert_layout_invariant(&onto_tabbar).is_empty());
}

#[test]
fn window_center_merges_every_tab_and_focuses_its_active_tab() {
    let before = state(
        vec![
            col("col-1", vec![group("g-1", &["a"])], ColumnWidth::Full, None),
            col("col-2", vec![group("g-2", &["c", "d"])], ColumnWidth::Full, None),
        ],
        &["a", "c", "d"],
        Some("a"),
    );
    let before = {
        let mut s = before;
        s.columns[1].groups[0].active_tab_id = "d".to_owned();
        s
    };
    let after = apply_drop(&before, &window_source("g-2"), &center("g-1"));
    assert_eq!(after.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["col-1"]);
    assert_eq!(column_tile_ids(&after.columns[0]), ["a", "c", "d"]);
    assert_eq!(after.columns[0].groups[0].active_tab_id, "d");
    assert_eq!(after.focused_tile_id.as_deref(), Some("d"), "the dropped window's active tab takes focus");
    assert_eq!(after.active_group_id.as_deref(), Some("g-1"));
}

#[test]
fn window_tabbar_inserts_all_its_tabs_at_the_index() {
    let mut before = state(
        vec![
            col("col-1", vec![group("g-1", &["a", "b"])], ColumnWidth::Full, None),
            col("col-2", vec![group("g-2", &["c", "d"])], ColumnWidth::Full, None),
        ],
        &["a", "b", "c", "d"],
        None,
    );
    before.columns[1].groups[0].active_tab_id = "d".to_owned();
    let after = apply_drop(&before, &window_source("g-2"), &tabbar("g-1", 0));
    assert_eq!(column_tile_ids(&after.columns[0]), ["c", "d", "a", "b"]);
    assert_eq!(after.focused_tile_id.as_deref(), Some("d"));
}

#[test]
fn gap_creates_a_half_width_column_before_an_existing_one() {
    let after = apply_drop(&base(), &tab_source("b", "g-1"), &gap(0));
    assert_eq!(
        after.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["col-3", "col-1", "col-2"]
    );
    assert_eq!(after.columns[0].width, ColumnWidth::Half, "new columns are half width");
    assert_eq!(column_tile_ids(&after.columns[0]), ["b"]);
    assert_eq!(after.focused_tile_id.as_deref(), Some("b"));
    assert_eq!(after.active_group_id.as_deref(), Some(after.columns[0].groups[0].id.as_str()));
}

#[test]
fn gap_creates_a_half_width_column_between_columns() {
    let after = apply_drop(&base(), &tab_source("b", "g-1"), &gap(1));
    assert_eq!(
        after.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["col-1", "col-3", "col-2"]
    );
    assert_eq!(after.columns[1].width, ColumnWidth::Half);
}

#[test]
fn gap_creates_a_half_width_column_after_the_last_column_edge_case() {
    let after = apply_drop(&base(), &tab_source("b", "g-1"), &gap(2));
    assert_eq!(
        after.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["col-1", "col-2", "col-3"]
    );
    assert_eq!(after.columns[2].width, ColumnWidth::Half);
}

#[test]
fn a_window_dropped_on_a_gap_merges_all_its_tabs_in_the_new_column() {
    let mut before = state(
        vec![
            col("col-1", vec![group("g-1", &["a"])], ColumnWidth::Full, None),
            col("col-2", vec![group("g-2", &["c", "d"])], ColumnWidth::Full, None),
        ],
        &["a", "c", "d"],
        None,
    );
    before.columns[1].groups[0].active_tab_id = "d".to_owned();
    let after = apply_drop(&before, &window_source("g-2"), &gap(1));
    assert_eq!(
        after.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["col-1", "col-3"]
    );
    assert_eq!(column_tile_ids(&after.columns[1]), ["c", "d"]);
    assert_eq!(
        after.columns[1].groups[0].active_tab_id, "d",
        "the dropped window's active tab is active in the new group, not the first tab"
    );
    assert_eq!(after.focused_tile_id.as_deref(), Some("d"));
}

#[test]
fn stack_top_puts_a_new_group_above_the_target_group() {
    let after = apply_drop(&base(), &tab_source("b", "g-1"), &stack("col-2", "g-2", StackEdge::Top));
    assert_eq!(column_tile_ids(&after.columns[1]), ["b", "c"]);
    assert_eq!(
        after.columns[1].groups.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
        ["g-3", "g-2"]
    );
    assert_eq!(after.focused_tile_id.as_deref(), Some("b"));
    assert_eq!(after.active_group_id.as_deref(), Some("g-3"));
}

#[test]
fn stack_bottom_puts_a_new_group_below_the_target_group() {
    let after = apply_drop(&base(), &tab_source("b", "g-1"), &stack("col-2", "g-2", StackEdge::Bottom));
    assert_eq!(column_tile_ids(&after.columns[1]), ["c", "b"]);
    assert_eq!(
        after.columns[1].groups.iter().map(|g| g.id.as_str()).collect::<Vec<_>>(),
        ["g-2", "g-3"]
    );
    assert_eq!(after.focused_tile_id.as_deref(), Some("b"));
}

#[test]
fn a_window_dropped_on_a_stack_makes_one_new_group_with_all_its_tabs() {
    let mut before = state(
        vec![
            col("col-1", vec![group("g-1", &["a", "b"])], ColumnWidth::Full, None),
            col("col-2", vec![group("g-2", &["c"])], ColumnWidth::Full, None),
        ],
        &["a", "b", "c"],
        None,
    );
    before.columns[0].groups[0].active_tab_id = "b".to_owned();
    let after = apply_drop(&before, &window_source("g-1"), &stack("col-2", "g-2", StackEdge::Bottom));
    assert_eq!(after.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["col-2"]);
    assert_eq!(column_tile_ids(&after.columns[0]), ["c", "a", "b"]);
    assert_eq!(
        after.columns[0].groups[1].active_tab_id, "b",
        "the dropped window's active tab is active in the new group, not the first tab"
    );
    assert_eq!(after.focused_tile_id.as_deref(), Some("b"));
}

#[test]
fn center_appends_as_the_last_tab_and_focuses_it() {
    let after = apply_drop(&base(), &tab_source("b", "g-1"), &center("g-2"));
    assert_eq!(column_tile_ids(&after.columns[0]), ["a"]);
    assert_eq!(column_tile_ids(&after.columns[1]), ["c", "b"]);
    assert_eq!(after.focused_tile_id.as_deref(), Some("b"));
}

#[test]
fn chat_onto_pdf_and_pdf_onto_chat_both_succeed() {
    let mixed = || {
        let tiles = vec![
            tile("pdf1"),
            lh_workspace::kinds::TileRef { kind: TileKind::Chat, ..tile("chat1") },
        ];
        state_of(
            vec![
                col("col-1", vec![group("g-1", &["pdf1"])], ColumnWidth::Full, None),
                col("col-2", vec![group("g-2", &["chat1"])], ColumnWidth::Full, None),
            ],
            tiles,
            None,
        )
    };
    let onto_pdf = apply_drop(&mixed(), &tab_source("chat1", "g-2"), &center("g-1"));
    assert_eq!(column_tile_ids(&onto_pdf.columns[0]), ["pdf1", "chat1"]);
    assert_eq!(onto_pdf.focused_tile_id.as_deref(), Some("chat1"));
    let onto_chat = apply_drop(&mixed(), &tab_source("pdf1", "g-1"), &center("g-2"));
    assert_eq!(column_tile_ids(&onto_chat.columns[0]), ["chat1", "pdf1"]);
    assert_eq!(onto_chat.focused_tile_id.as_deref(), Some("pdf1"));
}

#[test]
fn none_leaves_the_very_same_state_object_alone() {
    let before = base();
    assert_noop(
        &before,
        StudySpaceAction::Drop { source: tab_source("b", "g-1"), target: DndTarget::None },
    );
}

#[test]
fn a_window_onto_its_own_group_is_a_no_op() {
    let before = base();
    assert_noop(
        &before,
        StudySpaceAction::Drop { source: window_source("g-2"), target: center("g-2") },
    );
    assert_noop(
        &before,
        StudySpaceAction::Drop { source: window_source("g-2"), target: tabbar("g-2", 0) },
    );
}

#[test]
fn an_empty_source_group_and_its_now_empty_column_are_removed_with_fill_applied() {
    let before = state(
        vec![
            col("col-1", vec![group("g-1", &["a"])], ColumnWidth::Half, Some(300.0)),
            col("col-2", vec![group("g-2", &["c"])], ColumnWidth::Full, None),
        ],
        &["a", "c"],
        None,
    );
    let after = apply_drop(&before, &tab_source("a", "g-1"), &center("g-2"));
    assert_eq!(after.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["col-2"]);
    assert_eq!(column_tile_ids(&after.columns[0]), ["c", "a"]);
    assert_eq!(
        after.columns[0].px_width,
        Some(lh_workspace::layout::COLUMN_MIN_WIDTH + 300.0),
        "the empty column's pixels move to its neighbour"
    );
    assert_eq!(after.focused_tile_id.as_deref(), Some("a"));
}

#[test]
fn the_reducer_handles_the_drop_action_directly_too() {
    let before = base();
    let source = tab_source("b", "g-1");
    let target = center("g-2");
    assert_eq!(
        study_space_reducer(&before, StudySpaceAction::Drop { source: source.clone(), target: target.clone() })
            .into_owned(),
        apply_drop(&before, &source, &target)
    );
    assert_noop(
        &before,
        StudySpaceAction::Drop { source, target: DndTarget::None },
    );
}
