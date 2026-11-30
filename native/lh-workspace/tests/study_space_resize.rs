//! One-for-one port of `tests/study-space-resize.test.ts`.
mod common;

use common::{action_value, apply_action, assert_approx, assert_noop, column, column_width, state_of, tile};
use lh_workspace::keyboard::all_keyboard_actions;
use lh_workspace::layout::{
    empty_study_space, parse_study_space, serialize_study_space, Column, ColumnWidth,
    StudySpaceAction, StudySpaceState,
};
use lh_workspace::shortcuts::study_space_action_for_workspace;
use serde_json::json as j;

fn column_px(id: &str, tab_ids: &[&str], width: ColumnWidth, split: f64, px_width: Option<f64>) -> Column {
    Column {
        px_width,
        ..column_width(id, tab_ids, width, split)
    }
}

fn px_width(state: &StudySpaceState, column_index: usize) -> Option<f64> {
    state.columns[column_index].px_width
}

fn state_with_px(state: &StudySpaceState, px_width: f64) -> StudySpaceState {
    StudySpaceState {
        columns: state
            .columns
            .iter()
            .map(|column| Column {
                px_width: Some(px_width),
                ..column.clone()
            })
            .collect(),
        ..state.clone()
    }
}

// ── clampColumnWidth ─────────────────────────────────────────────────────

#[test]
fn clamps_239_up_to_the_240px_floor() {
    // A docked column is used so the exact width survives pruneGrid; the
    // reducer applies the same `clampColumnWidth` rule as the TS helper.
    let s = state_of(vec![column("col-1", &["a"])], vec![tile("a")], None);
    let set = |width: f64| {
        apply_action(
            &s,
            StudySpaceAction::SetColumnPxWidth {
                column_id: "col-1".to_owned(),
                width,
            },
        )
    };
    assert_approx(px_width(&set(239.0), 0).unwrap(), 240.0);
    assert_approx(px_width(&set(240.0), 0).unwrap(), 240.0);
    assert_approx(px_width(&set(300.0), 0).unwrap(), 300.0);
}

#[test]
fn leaves_large_finite_widths_stable() {
    let s = state_of(vec![column("col-1", &["a"])], vec![tile("a")], None);
    let set = |width: f64| {
        apply_action(
            &s,
            StudySpaceAction::SetColumnPxWidth {
                column_id: "col-1".to_owned(),
                width,
            },
        )
    };
    assert_approx(px_width(&set(10000.0), 0).unwrap(), 10000.0);
    assert_approx(px_width(&set(9007199254740991.0), 0).unwrap(), 9007199254740991.0);
}

#[test]
fn ignores_non_finite_input() {
    let s = state_of(vec![column("col-1", &[])], vec![], None);
    for width in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_noop(
            &s,
            StudySpaceAction::SetColumnPxWidth {
                column_id: "col-1".to_owned(),
                width,
            },
        );
    }
    // The TS cases `"300"` and `null` cannot be expressed by the typed Rust
    // action; only numeric (finite or non-finite) widths exist here.
}

// ── setColumnPxWidth ─────────────────────────────────────────────────────

#[test]
fn sets_an_exact_width_on_a_zero_tile_column_without_changing_preset_or_split() {
    let s0 = state_of(vec![column("col-1", &[])], vec![], None);
    let s1 = apply_action(
        &s0,
        StudySpaceAction::SetColumnPxWidth {
            column_id: "col-1".to_owned(),
            width: 500.0,
        },
    );
    assert_ne!(s1, s0);
    assert_eq!(px_width(&s1, 0), Some(500.0));
    assert_eq!(s1.columns[0].width, ColumnWidth::Full);
    assert_approx(s1.columns[0].split, 0.5);
    assert_eq!(px_width(&s0, 0), None, "input is untouched");
}

#[test]
fn works_on_one_tile_and_n_tile_columns_and_leaves_split_alone() {
    let one = state_of(vec![column("col-1", &["a"])], vec![tile("a")], None);
    let s1 = apply_action(
        &one,
        StudySpaceAction::SetColumnPxWidth {
            column_id: "col-1".to_owned(),
            width: 640.0,
        },
    );
    assert_approx(px_width(&s1, 0).unwrap(), 640.0);
    assert_eq!(s1.columns[0].width, ColumnWidth::Full);
    assert_approx(s1.columns[0].split, 0.5);

    let two = state_of(
        vec![column_width("col-1", &["a", "b"], ColumnWidth::Third, 0.35)],
        vec![tile("a"), tile("b")],
        None,
    );
    let s2 = apply_action(
        &two,
        StudySpaceAction::SetColumnPxWidth {
            column_id: "col-1".to_owned(),
            width: 700.0,
        },
    );
    assert_approx(px_width(&s2, 0).unwrap(), 700.0);
    assert_approx(s2.columns[0].split, 0.35);
}

#[test]
fn clamps_below_the_floor_and_ignores_invalid_widths() {
    let s = state_of(vec![column("col-1", &[])], vec![], None);
    let clamped = apply_action(
        &s,
        StudySpaceAction::SetColumnPxWidth {
            column_id: "col-1".to_owned(),
            width: 100.0,
        },
    );
    assert_approx(px_width(&clamped, 0).unwrap(), 240.0);
    let populated = state_of(vec![column("col-1", &["a"])], vec![tile("a")], None);
    let actually_clamped = apply_action(
        &populated,
        StudySpaceAction::SetColumnPxWidth {
            column_id: "col-1".to_owned(),
            width: 100.0,
        },
    );
    assert_approx(px_width(&actually_clamped, 0).unwrap(), 240.0);
    assert_noop(
        &s,
        StudySpaceAction::SetColumnPxWidth {
            column_id: "col-1".to_owned(),
            width: f64::NAN,
        },
    );
}

#[test]
fn returns_the_same_state_reference_for_unknown_columns_and_unchanged_widths() {
    let s = state_of(vec![column_px("col-1", &[], ColumnWidth::Full, 0.5, Some(500.0))], vec![], None);
    assert_noop(
        &s,
        StudySpaceAction::SetColumnPxWidth {
            column_id: "missing".to_owned(),
            width: 600.0,
        },
    );
    assert_noop(
        &s,
        StudySpaceAction::SetColumnPxWidth {
            column_id: "col-1".to_owned(),
            width: 500.0,
        },
    );
}

// ── keyboard sizing ──────────────────────────────────────────────────────

#[test]
fn maps_grow_shrink_width_to_exact_px_widths_for_a_docked_column() {
    let s = state_of(
        vec![column_width("col-1", &["a"], ColumnWidth::Half, 0.5)],
        vec![tile("a")],
        Some("a"),
    );
    let grow = study_space_action_for_workspace("ws-grow-width", &s).expect("grow-width action");
    // Rust action fields serialize in snake_case (serde has no
    // `rename_all_fields` on the tagged action enum).
    assert_eq!(
        action_value(&grow),
        j!({ "type": "setColumnPxWidth", "column_id": "col-1", "width": 634.0 })
    );
    let with_px = state_with_px(&s, 500.0);
    let shrink = study_space_action_for_workspace("ws-shrink-width", &with_px).expect("shrink-width action");
    assert_eq!(
        action_value(&shrink),
        j!({ "type": "setColumnPxWidth", "column_id": "col-1", "width": 460.0 })
    );
}

#[test]
fn keeps_the_cheat_sheet_action_ids() {
    let ids: Vec<&str> = all_keyboard_actions()
        .iter()
        .filter(|definition| definition.scope == "workspace")
        .map(|definition| definition.id)
        .collect();
    for id in ["ws-grow-width", "ws-shrink-width", "ws-grow-height", "ws-shrink-height"] {
        assert!(ids.contains(&id), "{id} is registered");
    }
}

// ── resetSizes ───────────────────────────────────────────────────────────

#[test]
fn clears_px_width_and_restores_split_05() {
    let s = state_of(
        vec![column_px(
            "col-1",
            &["a", "b"],
            ColumnWidth::Third,
            0.3,
            Some(600.0),
        )],
        vec![tile("a"), tile("b")],
        None,
    );
    let next = apply_action(&s, StudySpaceAction::ResetSizes);
    assert_eq!(px_width(&next, 0), None);
    assert_eq!(next.columns[0].width, ColumnWidth::Full);
    assert_approx(next.columns[0].split, 0.5);
    assert_noop(&next, StudySpaceAction::ResetSizes);
}

// ── serialize / parse round-trip ─────────────────────────────────────────

#[test]
fn writes_px_width_only_when_defined_and_round_trips_stably() {
    let s = state_of(
        vec![
            column_px("col-1", &["a"], ColumnWidth::Half, 0.5, Some(640.0)),
            column("col-2", &["b"]),
        ],
        vec![tile("a"), tile("b")],
        None,
    );
    let raw = serialize_study_space(&s);
    let value = common::json(&raw);
    assert_eq!(value["columns"][0]["pxWidth"].as_f64(), Some(640.0));
    assert!(!value["columns"][1].as_object().unwrap().contains_key("pxWidth"));
    assert_eq!(serialize_study_space(&parse_study_space(Some(&raw))), raw, "round-trip is stable");
}

#[test]
fn drops_invalid_px_width_and_keeps_the_preset() {
    let raw = j!({
        "columns": [{
            "id": "col-1",
            "width": "half",
            "groups": [{ "id": "g-col-1", "tabIds": ["a"], "activeTabId": "a" }],
            "split": 0.5,
            "pxWidth": 200,
        }],
        "tiles": {
            "a": { "id": "a", "kind": "pdf", "subjectId": "s1", "title": "A" },
        },
    })
    .to_string();
    let parsed = parse_study_space(Some(&raw));
    assert_eq!(px_width(&parsed, 0), None);
    assert_eq!(parsed.columns[0].width, ColumnWidth::Half);
    let huge = parse_study_space(Some(&raw.replace("200", "10000")));
    assert_eq!(px_width(&huge, 0), Some(10000.0));
}

#[test]
fn starts_with_one_empty_half_width_column() {
    let s = empty_study_space();
    assert_eq!(s.columns.len(), 1);
    assert_eq!(s.columns[0].width, ColumnWidth::Half);
}
