//! One-for-one port of `tests/study-space-tabs.test.ts`.
mod common;

use common::{action_value, apply_action, column, state_of, tile};
use lh_workspace::geometry::{
    drop_target_from_point, new_column_placement, ColumnBox, DropTarget, Point, Rect, TabBox, TileBox,
};
use lh_workspace::kinds::{TileKind, TileRef};
use lh_workspace::layout::{
    all_groups, assert_layout_invariant, column_tile_ids, group_by_id, parse_study_space,
    reading_order, serialize_study_space, stack_insert_index, Column, ColumnWidth,
    StudySpaceAction, StudySpaceState, TabGroup,
};
use lh_workspace::shortcuts::study_space_action_for_workspace;
use serde_json::json as j;
use std::collections::BTreeSet;

/// A state with one column holding the given groups.
fn state_of_groups(groups: &[(&str, &[&str], Option<&str>)], extras: &[&str]) -> StudySpaceState {
    let mut tiles: Vec<TileRef> = Vec::new();
    for (_, tabs, _) in groups {
        for id in *tabs {
            tiles.push(tile(id));
        }
    }
    for id in extras {
        tiles.push(tile(id));
    }
    let tab_groups: Vec<TabGroup> = groups
        .iter()
        .map(|(id, tabs, active)| TabGroup {
            id: (*id).to_owned(),
            tab_ids: tabs.iter().map(|tab| (*tab).to_owned()).collect(),
            active_tab_id: active
                .map(str::to_owned)
                .or_else(|| tabs.first().map(|tab| (*tab).to_owned()))
                .unwrap_or_default(),
        })
        .collect();
    state_of(
        vec![Column::new("col-1", ColumnWidth::Full, tab_groups, None)],
        tiles,
        None,
    )
}

fn ids(state: &StudySpaceState) -> Vec<String> {
    state.columns.iter().map(|column| column.id.clone()).collect()
}

fn tile_ids(state: &StudySpaceState) -> Vec<Vec<String>> {
    state.columns.iter().map(column_tile_ids).collect()
}

// ── mixed-kind groups ────────────────────────────────────────────────────

#[test]
fn holds_pdf_note_slides_and_chat_tabs_in_one_group() {
    let mut s = state_of_groups(&[("g-1", &["pdf", "note", "slides", "chat"], None)], &[]);
    s.tiles.insert("note".to_owned(), TileRef { kind: TileKind::Note, ..tile("note") });
    s.tiles.insert("slides".to_owned(), TileRef { kind: TileKind::Slides, ..tile("slides") });
    s.tiles.insert("chat".to_owned(), TileRef { kind: TileKind::Chat, ..tile("chat") });
    assert_eq!(column_tile_ids(&s.columns[0]), vec!["pdf", "note", "slides", "chat"]);
    assert!(assert_layout_invariant(&s).is_empty());
    assert_eq!(reading_order(&s).len(), 4);
}

// ── open joins the focused group and activates ───────────────────────────

#[test]
fn appends_a_new_file_to_the_focused_tabs_group() {
    let mut s = state_of_groups(&[("g-1", &["a", "b"], None)], &[]);
    s.focused_tile_id = Some("b".to_owned());
    let next = apply_action(&s, common::open(tile("c")));
    assert_eq!(column_tile_ids(&next.columns[0]), vec!["a", "b", "c"]);
    assert_eq!(group_by_id(&next, "g-1").unwrap().active_tab_id, "c");
    assert_eq!(next.active_group_id.as_deref(), Some("g-1"));
    assert_eq!(next.focused_tile_id.as_deref(), Some("c"));
    assert!(assert_layout_invariant(&next).is_empty());
}

#[test]
fn falls_back_to_active_group_id_then_the_last_group() {
    let mut s = state_of_groups(
        &[("g-1", &["a"], None), ("g-2", &["b"], None)],
        &[],
    );
    s.active_group_id = Some("g-1".to_owned());
    let next = apply_action(&s, common::open(tile("c")));
    assert_eq!(group_by_id(&next, "g-1").unwrap().tab_ids.len(), 2);
    assert_eq!(next.active_group_id.as_deref(), Some("g-1"));
}

// ── chats always get their own column ────────────────────────────────────

#[test]
fn a_new_chat_opens_in_a_fresh_column_without_opts_new_column() {
    let mut s = state_of_groups(&[("g-1", &["a"], None)], &[]);
    s.focused_tile_id = Some("a".to_owned());
    let next = apply_action(&s, common::open(TileRef { kind: TileKind::Chat, ..tile("chat") }));
    assert_eq!(next.columns.len(), 2);
    assert_eq!(column_tile_ids(&next.columns[0]), vec!["a"]);
    assert_eq!(column_tile_ids(&next.columns[1]), vec!["chat"]);
    assert!(assert_layout_invariant(&next).is_empty());
}

#[test]
fn an_existing_chat_id_focuses_and_activates_its_tab() {
    let s = state_of_groups(
        &[("g-1", &["chat", "a"], None), ("g-2", &["b"], None)],
        &[],
    );
    let next = apply_action(&s, common::open(TileRef { kind: TileKind::Chat, ..tile("chat") }));
    assert_eq!(next.columns.len(), 1);
    assert_eq!(next.focused_tile_id.as_deref(), Some("chat"));
    assert_eq!(group_by_id(&next, "g-1").unwrap().active_tab_id, "chat");
}

// ── joinTab / reorderTab / splitTab are atomic ───────────────────────────

#[test]
fn join_tab_removes_the_id_from_every_old_place_before_appending() {
    let s = state_of_groups(&[("g-1", &["a"], None), ("g-2", &["b", "c"], None)], &[]);
    let next = apply_action(
        &s,
        StudySpaceAction::JoinTab {
            id: "a".to_owned(),
            onto_id: "c".to_owned(),
        },
    );
    assert_eq!(column_tile_ids(&next.columns[0]), vec!["b", "c", "a"]);
    assert_eq!(all_groups(&next).len(), 1);
    assert!(assert_layout_invariant(&next).is_empty());
}

#[test]
fn reorder_tab_moves_to_another_group_at_an_explicit_index_without_duplicates() {
    let s = state_of_groups(&[("g-1", &["a", "b"], None), ("g-2", &["c"], None)], &[]);
    let next = apply_action(
        &s,
        StudySpaceAction::ReorderTab {
            id: "a".to_owned(),
            to_group_id: "g-2".to_owned(),
            index: 0,
        },
    );
    assert_eq!(column_tile_ids(&next.columns[0]), vec!["b", "a", "c"]);
    assert!(assert_layout_invariant(&next).is_empty());
}

#[test]
fn split_tab_removes_the_tab_into_a_new_column_immediately_right() {
    let s = state_of(
        vec![column("col-1", &["a", "b"]), column("col-2", &["c"])],
        vec![tile("a"), tile("b"), tile("c")],
        None,
    );
    let next = apply_action(
        &s,
        StudySpaceAction::SplitTab {
            id: "a".to_owned(),
        },
    );
    assert_eq!(ids(&next), vec!["col-1", "col-3", "col-2"]);
    assert_eq!(tile_ids(&next), vec![vec!["b"], vec!["a"], vec!["c"]]);
    assert!(assert_layout_invariant(&next).is_empty());
}

// ── close activates the nearest neighbour ───────────────────────────────

#[test]
fn picks_the_previous_tab_then_the_next_and_removes_only_the_empty_group() {
    let s = state_of_groups(
        &[
            ("g-1", &["a", "b", "c"], Some("b")),
            ("g-2", &["d"], None),
        ],
        &[],
    );
    let next = apply_action(&s, common::close("b"));
    assert_eq!(group_by_id(&next, "g-1").unwrap().active_tab_id, "a");
    assert_eq!(next.focused_tile_id.as_deref(), Some("a"));
    assert_eq!(all_groups(&next).len(), 2);
    assert!(assert_layout_invariant(&next).is_empty());
    let last = apply_action(&next, common::close("d"));
    assert_eq!(last.columns.len(), 1);
    assert_eq!(last.columns[0].groups.len(), 1);
}

#[test]
fn closing_the_last_tile_leaves_one_permitted_empty_root_column() {
    let s = state_of_groups(&[("g-1", &["a"], None)], &[]);
    let next = apply_action(&s, common::close("a"));
    assert_eq!(next.columns.len(), 1);
    assert!(next.columns[0].groups.is_empty());
    assert!(assert_layout_invariant(&next).is_empty());
}

// ── assertLayoutInvariant survives a 200-action random sequence ─────────

#[test]
fn never_reports_an_error_and_never_duplicates_a_tile() {
    let mut seed: u64 = 0x142;
    let mut random = || {
        seed = seed.wrapping_mul(1103515245).wrapping_add(12345) & 0x7fffffff;
        seed as f64 / 0x80000000u64 as f64
    };
    let mut s = state_of_groups(&[("g-1", &["t0", "t1", "t2"], None)], &[]);
    for step in 0..200 {
        let ids: Vec<String> = s.tiles.keys().cloned().collect();
        let groups = all_groups(&s);
        let group = &groups[(random() * groups.len() as f64) as usize];
        let pick = |value: f64| ids[(value * ids.len() as f64) as usize].clone();
        let options = vec![
            StudySpaceAction::Open {
                tile: tile(&format!("n{step}")),
                opts: None,
            },
            StudySpaceAction::Close {
                id: pick(random()),
            },
            StudySpaceAction::Focus {
                id: pick(random()),
            },
            StudySpaceAction::JoinTab {
                id: pick(random()),
                onto_id: pick(random()),
            },
            StudySpaceAction::ReorderTab {
                id: pick(random()),
                to_group_id: group.id.clone(),
                index: (random() * 4.0) as i64,
            },
            StudySpaceAction::SplitTab {
                id: pick(random()),
            },
            StudySpaceAction::SetActiveTab {
                group_id: group.id.clone(),
                tab_id: group.tab_ids[(random() * group.tab_ids.len() as f64) as usize].clone(),
            },
            StudySpaceAction::MoveTile {
                id: pick(random()),
                to_column_id: "col-1".to_owned(),
                index: None,
                new_column: Some(random() > 0.5),
                insert_before: None,
                width: None,
            },
        ];
        let action = options[(random() * options.len() as f64) as usize].clone();
        s = apply_action(&s, action.clone());
        assert!(
            assert_layout_invariant(&s).is_empty(),
            "step {step}: {action:?}"
        );
        let mut seen = BTreeSet::new();
        for column in &s.columns {
            for id in column_tile_ids(column) {
                assert!(seen.insert(id.clone()), "step {step}: duplicate tile {id}");
            }
        }
    }
}

// ── legacy parse and round-trip ──────────────────────────────────────────

#[test]
fn migrates_legacy_tile_ids_to_groups_preserving_split() {
    let raw = j!({
        "columns": [
            { "id": "col-1", "width": "full", "tileIds": ["a"], "split": 0.5 },
            { "id": "col-2", "width": "half", "tileIds": ["b", "c"], "split": 0.35 },
        ],
        "tiles": {
            "a": { "id": "a", "kind": "pdf", "subjectId": "s1", "title": "Tile a" },
            "b": { "id": "b", "kind": "pdf", "subjectId": "s1", "title": "Tile b" },
            "c": { "id": "c", "kind": "pdf", "subjectId": "s1", "title": "Tile c" },
        },
        "focusedTileId": "a",
        "filesWidth": 280,
        "filesCollapsed": false,
        "overviewOpen": false,
    })
    .to_string();
    let s = parse_study_space(Some(&raw));
    assert_eq!(tile_ids(&s), vec![vec!["a"], vec!["b", "c"]]);
    assert_eq!(s.columns[1].groups.len(), 2, "two legacy tiles become two one-tile groups");
    let split = s.columns[1].split;
    assert!((split - 0.35).abs() < 1e-9);
    assert!(assert_layout_invariant(&s).is_empty());
}

#[test]
fn serialize_parse_round_trips_groups_active_group_id_and_px_width_without_tile_ids() {
    let mut s = state_of_groups(&[("g-1", &["a", "b"], Some("b"))], &[]);
    s.active_group_id = Some("g-1".to_owned());
    s.columns[0].px_width = Some(600.0);
    let serialized = serialize_study_space(&s);
    assert!(!serialized.contains("tileIds"));
    assert!(serialized.contains("activeGroupId"));
    assert!(serialized.contains("pxWidth"));
    let parsed = parse_study_space(Some(&serialized));
    let expected = StudySpaceState {
        columns: s
            .columns
            .iter()
            .map(|column| Column {
                row_id: Some("row-1".to_owned()),
                ..column.clone()
            })
            .collect(),
        ..s
    };
    assert_eq!(parsed, expected);
}

// ── ws-prev-tab / ws-next-tab cycle three tabs ───────────────────────────

#[test]
fn wraps_in_both_directions_via_set_active_tab() {
    let mut s = state_of_groups(&[("g-1", &["a", "b", "c"], Some("a"))], &[]);
    s.focused_tile_id = Some("a".to_owned());
    let next = study_space_action_for_workspace("ws-next-tab", &s).expect("next-tab action");
    assert_eq!(
        action_value(&next),
        j!({ "type": "setActiveTab", "group_id": "g-1", "tab_id": "b" })
    );
    let prev = study_space_action_for_workspace("ws-prev-tab", &s).expect("prev-tab action");
    assert_eq!(
        action_value(&prev),
        j!({ "type": "setActiveTab", "group_id": "g-1", "tab_id": "c" })
    );
    let b = StudySpaceState {
        focused_tile_id: Some("b".to_owned()),
        ..s.clone()
    };
    let next_b = study_space_action_for_workspace("ws-next-tab", &b).expect("next-tab action");
    assert_eq!(
        action_value(&next_b),
        j!({ "type": "setActiveTab", "group_id": "g-1", "tab_id": "c" })
    );
    let c = StudySpaceState {
        focused_tile_id: Some("c".to_owned()),
        ..s
    };
    let next_c = study_space_action_for_workspace("ws-next-tab", &c).expect("next-tab action");
    assert_eq!(
        action_value(&next_c),
        j!({ "type": "setActiveTab", "group_id": "g-1", "tab_id": "a" })
    );
}

// ── newColumnPlacement ───────────────────────────────────────────────────

#[test]
fn returns_an_on_screen_index_and_a_scroll_left_that_fully_reveals_the_new_column() {
    let columns = ["a", "b", "c"]
        .iter()
        .map(|id| {
            let mut c = column(&format!("col-{id}"), &[id]);
            c.px_width = Some(400.0);
            c
        })
        .collect();
    let s = state_of(columns, vec![tile("a"), tile("b"), tile("c")], None);
    let view = (0.0, 800.0, Some(12.0));
    let (index, scroll_left) = new_column_placement(&s, view, None);
    assert!(index >= 0 && index <= 3);
    assert!(scroll_left >= 0.0);
    // The new column's left edge is derived from the same widths used here.
    let widths: [f64; 3] = [400.0, 400.0, 400.0];
    let mut new_left = 0.0;
    for width in widths.iter().take(index as usize) {
        new_left += width + 12.0;
    }
    let all_widths = [400.0, 400.0, 400.0, widths[0].max(240.0)];
    let new_width = all_widths.get(index as usize).copied().unwrap_or(400.0);
    assert!(new_left >= scroll_left - 0.01, "new column starts at or after the viewport left edge");
    assert!(
        new_left + new_width <= scroll_left + view.1 + 0.01,
        "new column ends at or before the viewport right edge"
    );
}

#[test]
fn ignores_an_off_screen_requested_anchor() {
    let columns = ["a", "b", "c", "d"]
        .iter()
        .map(|id| {
            let mut c = column(&format!("col-{id}"), &[id]);
            c.px_width = Some(400.0);
            c
        })
        .collect();
    let s = state_of(columns, vec![tile("a"), tile("b"), tile("c"), tile("d")], None);
    let view = (0.0, 800.0, Some(12.0));
    let with_anchor = new_column_placement(&s, view, Some("col-d"));
    let without_anchor = new_column_placement(&s, view, None);
    assert_eq!(with_anchor, without_anchor, "an off-screen anchor falls back to the visible-centre rule");
    assert!(with_anchor.0 <= 2, "index must be among visible columns");
}

// ── review fixes ─────────────────────────────────────────────────────────

#[test]
fn stack_insert_index_shifts_the_slot_for_a_source_ahead_of_the_target() {
    let s = state_of_groups(&[("g-1", &["a", "b", "c"], Some("a"))], &[]);
    // Dragging `a` before `c`: after removing `a`, `c` sits at index 1.
    assert_eq!(stack_insert_index(&s, "a", "c", true), 1);
    // Dragging `c` before `a` keeps the pre-removal slot 0.
    assert_eq!(stack_insert_index(&s, "c", "a", true), 0);
}

#[test]
fn a_point_on_a_tab_strip_resolves_to_a_tab_target_not_a_new_column() {
    let column = ColumnBox {
        id: "col-1".to_owned(),
        rect: Rect::new(0.0, 0.0, 400.0, 400.0),
        row_id: None,
    };
    let tab = TabBox {
        id: "b".to_owned(),
        rect: Rect::new(0.0, 0.0, 120.0, 28.0),
    };
    let tile = TileBox {
        id: "a".to_owned(),
        rect: Rect::new(0.0, 0.0, 400.0, 400.0),
        tabs: Some(vec![tab]),
        row_id: None,
    };
    let target = drop_target_from_point(
        &Point { x: 60.0, y: 14.0 },
        &[column.clone()],
        &[tile.clone()],
    );
    match target {
        Some(DropTarget::Tab { tab_id, before, .. }) => {
            assert_eq!(tab_id, "b");
            assert!(!before);
        }
        other => panic!("expected a tab target, got {other:?}"),
    }
    assert!(matches!(
        drop_target_from_point(&Point { x: 200.0, y: 200.0 }, &[column], &[tile]),
        Some(DropTarget::Stack { .. })
    ));
}

// The TS case `the study-space CSS is balanced and keeps the glass-off
// overview rules` reads `study-space.module.css` from disk with readFileSync
// and asserts on its source text. It is not a pure layout test and is
// intentionally not ported: the Rust crate has no CSS to inspect.
