//! One-for-one port of `tests/study-space-overview.test.ts` (21 cases).
//!
//! The two `describe("source-text guards")` cases at the end of the web file
//! read `.css`/`.tsx` files and assert their text. They are not logic tests and
//! have no counterpart in the pure Rust port; see the final report.
mod common;

use common::{apply_action, group, state_of, tile};
use lh_workspace::layout::{column_tile_ids, Column, ColumnWidth, StudySpaceAction, StudySpaceState};
use lh_workspace::overview::{
    overview_boxes, overview_drop_action, overview_scale, overview_target, OverviewColumnBox,
    OverviewDrop, OverviewTabBox,
};
use std::collections::BTreeSet;

/// Mirrors the TS `col` helper: a `g-{id}` group with the first tab active.
fn col(id: &str, tile_ids: &[&str], width: ColumnWidth) -> Column {
    let groups = if tile_ids.is_empty() {
        vec![]
    } else {
        vec![group(&format!("g-{id}"), tile_ids)]
    };
    Column::new(id, width, groups, None)
}

fn state(columns: Vec<Column>, tiles: &[&str]) -> StudySpaceState {
    state_of(columns, tiles.iter().map(|id| tile(id)).collect(), None)
}

fn tab_box(tile_id: &str, x: f64, y: f64, w: f64, h: f64) -> OverviewTabBox {
    OverviewTabBox { tile_id: tile_id.to_owned(), x, y, w, h }
}

fn b(
    column_id: &str,
    x: f64,
    w: f64,
    tiles: &[(&str, f64, f64, f64, f64)],
    group_id: Option<&str>,
) -> OverviewColumnBox {
    let entries: Vec<OverviewTabBox> = tiles
        .iter()
        .map(|(id, x, y, w, h)| tab_box(id, *x, *y, *w, *h))
        .collect();
    let default_group = format!("g-{column_id}");
    OverviewColumnBox {
        column_id: column_id.to_owned(),
        row_id: None,
        y: None,
        group_id: group_id.unwrap_or(&default_group).to_owned(),
        x,
        w,
        tabs: entries.clone(),
        tiles: entries,
    }
}

fn every_tile_once(s: &StudySpaceState) -> bool {
    let owned: Vec<String> = s.columns.iter().flat_map(column_tile_ids).collect();
    owned.len() == s.tiles.len() && owned.iter().collect::<BTreeSet<_>>().len() == owned.len()
}

// ── overviewScale ───────────────────────────────────────────────────────────

#[test]
fn fits_content_into_the_viewport_and_rounds_to_three_decimals() {
    assert_eq!(overview_scale(400.0, 200.0), 0.5);
    assert_eq!(overview_scale(1000.0, 333.0), 0.333);
    assert_eq!(overview_scale(800.0, 800.0), 1.0);
    assert_eq!(overview_scale(300.0, 900.0), 1.0, "never enlarges past 1");
}

#[test]
fn clamps_at_both_ends() {
    assert_eq!(overview_scale(4000.0, 200.0), 0.25);
    assert_eq!(overview_scale(10.0, 4000.0), 1.0);
}

#[test]
fn returns_1_for_zero_negative_and_non_finite_inputs() {
    for a in [0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_eq!(overview_scale(a, 500.0), 1.0, "content {a}");
    }
    for b in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(overview_scale(500.0, b), 1.0, "viewport {b}");
    }
}

// ── overviewTarget ──────────────────────────────────────────────────────────

fn boxes() -> Vec<OverviewColumnBox> {
    vec![
        b("col-1", 0.0, 200.0, &[("a", 8.0, 22.0, 80.0, 48.0), ("b", 92.0, 22.0, 80.0, 48.0)], None),
        b("col-2", 212.0, 200.0, &[("c", 8.0, 22.0, 120.0, 48.0)], None),
    ]
}

fn tile_drop(column_id: &str, tile_id: &str, edge: &str) -> OverviewDrop {
    OverviewDrop::Tile {
        column_id: column_id.to_owned(),
        group_id: format!("g-{column_id}"),
        tile_id: tile_id.to_owned(),
        edge: edge.to_owned(),
        row_id: None,
    }
}

fn edge_drop(index: usize) -> OverviewDrop {
    OverviewDrop::ColumnEdge { index, row_id: None, column_id: None, edge: None }
}

fn empty_drop() -> OverviewDrop {
    OverviewDrop::Empty { row_id: None }
}

#[test]
fn returns_tile_before_after_from_the_horizontal_half_of_a_tab() {
    let bs = boxes();
    assert_eq!(
        overview_target((20.0, 40.0), &bs, 12.0, &[]),
        tile_drop("col-1", "a", "before")
    );
    assert_eq!(overview_target((70.0, 40.0), &bs, 12.0, &[]), tile_drop("col-1", "a", "after"));
    assert_eq!(overview_target((150.0, 40.0), &bs, 12.0, &[]), tile_drop("col-1", "b", "after"));
}

#[test]
fn column_edges_win_over_a_tab_at_the_boundary() {
    let bs = boxes();
    // x=8 is inside col-1's left edge zone AND inside tab a.
    assert_eq!(overview_target((8.0, 40.0), &bs, 12.0, &[]), edge_drop(0));
    // x=205 is within 12px of col-2's left edge (212).
    assert_eq!(overview_target((205.0, 40.0), &bs, 12.0, &[]), edge_drop(1));
    assert_eq!(
        overview_target((60.0, 50.0), &bs, 12.0, &[]),
        tile_drop("col-1", "a", "after"),
        "away from an edge the tab wins"
    );
}

#[test]
fn detects_each_columns_left_edge_within_outside_16px() {
    let bs = boxes();
    // gapPx=16 widens the zone to the documented 16px maximum.
    assert_eq!(overview_target((16.0, 300.0), &bs, 16.0, &[]), edge_drop(0));
    assert_eq!(overview_target((17.0, 300.0), &bs, 16.0, &[]), empty_drop());
    assert_eq!(overview_target((228.0, 300.0), &bs, 16.0, &[]), edge_drop(1));
    assert_eq!(overview_target((229.0, 300.0), &bs, 16.0, &[]), empty_drop());
}

#[test]
fn has_a_virtual_right_edge_after_the_last_column() {
    let bs = boxes();
    assert_eq!(overview_target((412.0, 100.0), &bs, 12.0, &[]), edge_drop(2));
    assert_eq!(overview_target((428.0, 100.0), &bs, 12.0, &[]), empty_drop());
}

#[test]
fn widens_the_edge_zone_with_a_smaller_gap_and_clamps_it_to_16() {
    let bs = boxes();
    assert_eq!(overview_target((9.0, 300.0), &bs, 9.0, &[]), edge_drop(0));
    assert_eq!(overview_target((9.0, 300.0), &bs, 100.0, &[]), edge_drop(0), "capped at 16");
    assert_eq!(overview_target((15.0, 300.0), &bs, 9.0, &[]), empty_drop(), "9px zone does not reach 15px");
}

#[test]
fn returns_empty_for_empty_space_and_non_finite_points() {
    let bs = boxes();
    assert_eq!(overview_target((100.0, 300.0), &bs, 12.0, &[]), empty_drop());
    assert_eq!(overview_target((500.0, 500.0), &bs, 12.0, &[]), empty_drop());
    assert_eq!(overview_target((f64::NAN, 10.0), &bs, 12.0, &[]), empty_drop());
    assert_eq!(overview_target((10.0, f64::INFINITY), &bs, 12.0, &[]), empty_drop());
    assert_eq!(overview_target((10.0, 10.0), &[], 12.0, &[]), empty_drop());
}

#[test]
fn has_an_outside_middle_70_band_that_falls_through_to_empty() {
    let bs = boxes();
    assert_eq!(overview_target((14.0, 300.0), &bs, 12.0, &[]), empty_drop(), "below the tiles");
}

// ── overviewBoxes ───────────────────────────────────────────────────────────

#[test]
fn lays_out_0_1_and_2_columns_deterministically_without_overlap() {
    assert!(overview_boxes(&state(vec![], &[]), 400.0, 400.0, 12.0, None).is_empty());

    let one = overview_boxes(&state(vec![col("col-1", &["a"], ColumnWidth::Full)], &["a"]), 400.0, 400.0, 12.0, None);
    let one_tab = vec![tab_box("a", 8.0, 22.0, 120.0, 48.0)];
    assert_eq!(
        one,
        vec![OverviewColumnBox {
            column_id: "col-1".to_owned(),
            row_id: None,
            y: None,
            group_id: "g-col-1".to_owned(),
            x: 0.0,
            w: 400.0,
            tabs: one_tab.clone(),
            tiles: one_tab,
        }]
    );
    assert_eq!(one[0].w, 400.0);

    let two = overview_boxes(
        &state(
            vec![
                col("col-1", &["a", "b"], ColumnWidth::Half),
                col("col-2", &["c"], ColumnWidth::Full),
            ],
            &["a", "b", "c"],
        ),
        400.0,
        400.0,
        12.0,
        None,
    );
    assert_eq!(
        two.iter().map(|b| (b.column_id.as_str(), b.x, b.w)).collect::<Vec<_>>(),
        [("col-1", 0.0, 200.0), ("col-2", 212.0, 400.0)]
    );
    assert_eq!(two[0].x + two[0].w, 200.0, "col-1 ends before col-2 starts");
    assert!(two[1].x >= two[0].x + two[0].w, "no overlap");
    assert_eq!(
        two[0].tiles.iter().map(|t| t.x).collect::<Vec<_>>(),
        [8.0, 92.0],
        "tabs share one horizontal row"
    );
    assert_eq!(two[0].tiles.iter().map(|t| t.y).collect::<Vec<_>>(), [22.0, 22.0]);
    assert_eq!(
        overview_boxes(&state(vec![col("col-1", &["a"], ColumnWidth::Full)], &["a"]), 400.0, 400.0, 12.0, None),
        one,
        "deterministic"
    );
}

#[test]
fn fits_three_tabs_in_one_card_and_scrolls_the_rest_horizontally() {
    let ids: Vec<String> = (0..8).map(|i| format!("t{i}")).collect();
    let id_refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    let bs = overview_boxes(
        &state(vec![col("col-1", &id_refs, ColumnWidth::Full)], &id_refs),
        400.0,
        800.0,
        12.0,
        None,
    );
    assert_eq!(bs.len(), 1, "one card per group");
    assert_eq!(
        bs[0].tabs.iter().map(|t| t.tile_id.as_str()).collect::<Vec<_>>(),
        ids.iter().map(String::as_str).collect::<Vec<_>>()
    );
    assert!(bs[0].tabs.iter().all(|t| t.h >= 14.0), "each tab is tappable");
    assert!(bs[0].tabs.iter().enumerate().all(|(i, t)| {
        i == 0 || t.x >= bs[0].tabs[i - 1].x + bs[0].tabs[i - 1].w + 4.0
    }));
    assert!(bs[0].tabs.iter().all(|t| t.y == 22.0), "one horizontal row, not vertical stacking");
    // Three 120px tabs at 4px gaps fit inside the 400px card.
    let third = &bs[0].tabs[2];
    assert!(third.x + third.w <= 400.0, "the first three tabs fit on-screen");
    let last = &bs[0].tabs[7];
    assert!(last.x + last.w > 400.0, "further tabs overflow into the scroll row");
}

#[test]
fn renders_no_card_for_a_column_with_zero_groups() {
    let bs = overview_boxes(&state(vec![col("col-1", &[], ColumnWidth::Full)], &[]), 400.0, 400.0, 12.0, None);
    assert!(bs.is_empty());
}

#[test]
fn uses_the_width_floor_for_narrow_columns() {
    let bs = overview_boxes(
        &state(vec![col("col-1", &["a"], ColumnWidth::Third)], &["a"]),
        200.0,
        400.0,
        12.0,
        None,
    );
    assert_eq!(bs[0].w, 120.0);
}

// ── overviewDropAction and the reducer ──────────────────────────────────────

#[test]
fn a_tile_drop_onto_another_tile_joins_its_group() {
    let s0 = state(
        vec![
            col("col-1", &["a", "b"], ColumnWidth::Full),
            col("col-2", &["c"], ColumnWidth::Full),
        ],
        &["a", "b", "c"],
    );
    let drop = tile_drop("col-2", "c", "before");
    let action = overview_drop_action(&s0, "a", &drop);
    assert_eq!(action, StudySpaceAction::JoinTab { id: "a".to_owned(), onto_id: "c".to_owned() });
    let s1 = apply_action(&s0, action);
    assert_eq!(
        s1.columns.iter().map(|c| column_tile_ids(c)).collect::<Vec<_>>(),
        [vec!["b"], vec!["c", "a"]]
    );
    assert!(every_tile_once(&s1));
    assert_eq!(
        s0.columns.iter().map(|c| column_tile_ids(c)).collect::<Vec<_>>(),
        [vec!["a", "b"], vec!["c"]],
        "input untouched"
    );
}

#[test]
fn a_column_edge_drop_moves_a_column_or_inserts_a_new_one_for_a_tile() {
    let s0 = state(
        vec![
            col("col-1", &["a"], ColumnWidth::Full),
            col("col-2", &["b"], ColumnWidth::Full),
        ],
        &["a", "b"],
    );
    let move_column = overview_drop_action(&s0, "col-2", &edge_drop(0));
    assert_eq!(
        move_column,
        StudySpaceAction::MoveColumn { column_id: "col-2".to_owned(), to_index: 0 }
    );
    let s1 = apply_action(&s0, move_column);
    assert_eq!(s1.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["col-2", "col-1"]);
    assert!(every_tile_once(&s1));

    let insert = overview_drop_action(&s0, "a", &edge_drop(1));
    assert_eq!(
        insert,
        StudySpaceAction::MoveTile {
            id: "a".to_owned(),
            to_column_id: "col-2".to_owned(),
            index: None,
            new_column: Some(true),
            insert_before: Some(false),
            width: None,
        }
    );
    let s2 = apply_action(&s0, insert);
    // The emptied source column is pruned, so only the target and the new
    // column remain.
    assert_eq!(s2.columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["col-2", "col-3"]);
    assert_eq!(column_tile_ids(&s2.columns[1]), ["a"]);
    assert!(every_tile_once(&s2));
}

#[test]
fn an_empty_drop_only_focuses_and_keeps_every_tile_in_place() {
    let s0 = state(
        vec![
            col("col-1", &["a"], ColumnWidth::Full),
            col("col-2", &["b"], ColumnWidth::Full),
        ],
        &["a", "b"],
    );
    let action = overview_drop_action(&s0, "a", &empty_drop());
    assert_eq!(action, StudySpaceAction::Focus { id: "a".to_owned() });
    let s1 = apply_action(&s0, action);
    assert_eq!(s1.focused_tile_id.as_deref(), Some("a"));
    assert_eq!(s1.columns, s0.columns);
    assert!(every_tile_once(&s1));
}

#[test]
fn the_overview_drop_reducer_action_delegates_to_overview_drop_action() {
    let s0 = state(
        vec![
            col("col-1", &["a"], ColumnWidth::Full),
            col("col-2", &["b"], ColumnWidth::Full),
        ],
        &["a", "b"],
    );
    let drop = tile_drop("col-2", "b", "after");
    let via_action = apply_action(
        &s0,
        StudySpaceAction::OverviewDrop { id: "a".to_owned(), drop: drop.clone() },
    );
    let via_helper = apply_action(&s0, overview_drop_action(&s0, "a", &drop));
    assert_eq!(via_action, via_helper);
    // joinTab prunes the emptied source column (02-T141), so only the
    // destination survives with both tabs in its group.
    assert_eq!(
        via_action.columns.iter().map(|c| column_tile_ids(c)).collect::<Vec<_>>(),
        [vec!["b", "a"]],
        "empty source column is pruned"
    );
    assert!(every_tile_once(&via_action));
}

#[test]
fn never_duplicates_a_tile_id_after_any_drop() {
    let s0 = state(
        vec![
            col("col-1", &["a", "b"], ColumnWidth::Full),
            col("col-2", &["c"], ColumnWidth::Full),
        ],
        &["a", "b", "c"],
    );
    let drops = vec![
        overview_drop_action(&s0, "b", &tile_drop("col-2", "c", "after")),
        overview_drop_action(&s0, "c", &edge_drop(0)),
        overview_drop_action(&s0, "a", &empty_drop()),
    ];
    for action in drops {
        assert!(every_tile_once(&apply_action(&s0, action)));
    }
}
