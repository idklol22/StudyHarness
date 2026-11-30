//! One-for-one ports of the 23 pure cases in `tests/study-space-workflows.test.ts`.
//!
//! Two intentional port differences:
//! * Identity no-ops (`assert.equal(reduce(s, a), s)`) become value equality:
//!   the native reducer returns an owned `WorkflowState`, but every no-op
//!   branch still returns an equal value.
//! * `writeWorkflowState` has no native counterpart (the Rust API is
//!   storage-free): that case checks the v2 key constants and a
//!   serialize/parse round-trip instead of a `Storage` object.

mod common;

use common::{column, json, tile, tiles_map};
use lh_workspace::grid::GridRow;
use lh_workspace::kinds::TileRef;
use lh_workspace::layout::{
    column_tile_ids, empty_study_space, serialize_study_space, OpenOpts, StudySpaceAction,
    StudySpaceState, STUDY_SPACE_STORAGE_KEY,
};
use lh_workspace::overview::OverviewDrop;
use lh_workspace::workflows::{
    active_workflow, next_workflow_id, parse_workflow_state, read_workflow_state,
    serialize_workflow_state, workflow_reducer, workflow_state_from_v1, Workflow, WorkflowAction,
    WorkflowState, WorkflowZoom, WORKFLOW_NAME_MAX, WORKFLOW_STORAGE_KEY,
};
use std::collections::BTreeMap;
use std::ptr;

/// Mirrors the web `gridWith(tabIds, tiles)` helper.
fn grid_with(tab_ids: &[&str], tiles: Vec<TileRef>) -> StudySpaceState {
    let columns = if tab_ids.is_empty() { vec![] } else { vec![column("col-1", tab_ids)] };
    StudySpaceState {
        columns,
        tiles: tiles_map(tiles),
        focused_tile_id: tab_ids.first().map(|id| (*id).to_owned()),
        ..empty_study_space()
    }
}

fn wf(id: &str, name: &str, grid: StudySpaceState) -> Workflow {
    Workflow { id: id.to_owned(), name: name.to_owned(), grid }
}

fn root(workflows: Vec<Workflow>) -> WorkflowState {
    WorkflowState {
        active_workflow_id: workflows[0].id.clone(),
        workflows,
        zoom: WorkflowZoom::Grid,
    }
}

fn reduce(state: &WorkflowState, action: WorkflowAction) -> WorkflowState {
    workflow_reducer(state, action)
}

fn base() -> WorkflowState {
    root(vec![
        wf("wf-1", "Alpha", grid_with(&["a"], vec![tile("a")])),
        wf("wf-2", "Beta", grid_with(&["b"], vec![tile("b")])),
    ])
}

fn two_workflows() -> WorkflowState {
    let mut with_state = tile("a");
    with_state.state = Some(BTreeMap::from([
        ("draft".to_owned(), serde_json::json!("hello")),
        ("page".to_owned(), serde_json::json!(3)),
    ]));
    root(vec![
        wf("wf-1", "A", grid_with(&["a"], vec![with_state])),
        wf("wf-2", "B", grid_with(&["b"], vec![tile("b")])),
    ])
}

// 02-T148 — v1 → v2 migration

#[test]
fn migrates_a_valid_v1_grid_into_a_single_first_workflow() {
    let v1 = grid_with(&["a"], vec![tile("a")]);
    let migrated = workflow_state_from_v1(Some(&serialize_study_space(&v1)));
    assert_eq!(
        migrated.workflows.iter().map(|w| (w.id.as_str(), w.name.as_str())).collect::<Vec<_>>(),
        vec![("wf-1", "Workflow 1")],
    );
    assert_eq!(migrated.active_workflow_id, "wf-1");
    assert_eq!(migrated.zoom, WorkflowZoom::Grid);
    assert_eq!(column_tile_ids(&migrated.workflows[0].grid.columns[0]), vec!["a"]);
}

#[test]
fn turns_a_v1_overview_open_record_into_zoom_overview() {
    let mut v1 = grid_with(&["a"], vec![tile("a")]);
    v1.overview_open = true;
    let migrated = workflow_state_from_v1(Some(&serialize_study_space(&v1)));
    assert_eq!(migrated.zoom, WorkflowZoom::Overview);
    // The grid's own flag stays in the v1 record; v2 owns the zoom stage.
    assert!(migrated.workflows[0].grid.overview_open);
}

#[test]
fn v2_wins_over_v1_and_a_corrupt_v2_falls_back_to_the_v1_key() {
    let v1 = grid_with(&["v1-tile"], vec![tile("v1-tile")]);
    let v1_bytes = serialize_study_space(&v1);
    let v2 = root(vec![wf("wf-1", "Mine", grid_with(&["v2-tile"], vec![tile("v2-tile")]))]);
    let v2_bytes = serialize_workflow_state(&v2);

    assert_eq!(read_workflow_state(Some(&v2_bytes), Some(&v1_bytes)).workflows[0].name, "Mine");

    let fallback = read_workflow_state(Some("{not json"), Some(&v1_bytes));
    assert_eq!(fallback.workflows.len(), 1);
    assert_eq!(fallback.workflows[0].grid.tiles["v1-tile"].title, "Tile v1-tile");
    assert_eq!(v1_bytes, serialize_study_space(&v1), "v1 bytes untouched");
}

#[test]
fn missing_v1_and_v2_yields_one_empty_workflow() {
    let state = parse_workflow_state(None, None);
    assert_eq!(state.workflows.len(), 1);
    assert_eq!(state.workflows[0].id, "wf-1");
    assert_eq!(state.workflows[0].name, "Workflow 1");
    assert!(state.workflows[0].grid.tiles.is_empty());
    assert_eq!(state.zoom, WorkflowZoom::Grid);
}

#[test]
fn repairs_duplicate_ids_and_invalid_names_on_parse() {
    let raw = format!(
        r#"{{"workflows":[{{"id":"wf-1","name":"  ","grid":{{}}}},{{"id":"wf-1","name":"{}","grid":{{}}}}],"activeWorkflowId":"wf-1","zoom":"bogus"}}"#,
        "x".repeat(100),
    );
    let parsed = parse_workflow_state(Some(&raw), None);
    assert_ne!(parsed.workflows[0].id, parsed.workflows[1].id, "ids deduped");
    assert_eq!(parsed.workflows[0].name, "Workflow 1", "empty name gets fallback");
    assert_eq!(parsed.workflows[1].name.len(), WORKFLOW_NAME_MAX, "long name capped");
    assert_eq!(parsed.zoom, WorkflowZoom::Grid);
    assert!(parsed.workflows.iter().all(|w| w.id.starts_with("wf-")));
}

#[test]
fn serialize_parse_round_trips_every_workflows_v1_grid_exactly() {
    let a = grid_with(&["a", "b"], vec![tile("a"), tile("b")]);
    let mut b = grid_with(&["c"], vec![tile("c")]);
    b.overview_open = false;
    let state = WorkflowState {
        active_workflow_id: "wf-2".to_owned(),
        zoom: WorkflowZoom::Overview,
        ..root(vec![wf("wf-1", "A", a), wf("wf-2", "B", b)])
    };
    let round = parse_workflow_state(Some(&serialize_workflow_state(&state)), None);
    assert_eq!(round.active_workflow_id, "wf-2");
    assert_eq!(round.zoom, WorkflowZoom::Overview);
    assert_eq!(
        round.workflows.iter().map(|w| (w.id.as_str(), w.name.as_str())).collect::<Vec<_>>(),
        vec![("wf-1", "A"), ("wf-2", "B")],
    );
    for (actual, expected) in round.workflows.iter().zip(state.workflows.iter()) {
        // Structural comparison: serde_json key order may differ from JS output.
        assert_eq!(
            json(&serialize_study_space(&actual.grid)),
            json(&serialize_study_space(&expected.grid)),
        );
    }
    // The persisted grid bytes are the v1 shape, not a new format.
    let bytes = json(&serialize_workflow_state(&state));
    assert!(bytes["workflows"][0]["grid"]["columns"].is_array());
    assert!(bytes["workflows"][0]["grid"]["tiles"].is_object());
}

#[test]
fn write_workflow_state_persists_under_the_v2_key_only() {
    // Native has no `writeWorkflowState`/Storage seam; verify the v2 bytes and key.
    let state = root(vec![wf("wf-1", "Only", empty_study_space())]);
    assert_eq!(WORKFLOW_STORAGE_KEY, "lh.studyspace.v2");
    assert_ne!(WORKFLOW_STORAGE_KEY, STUDY_SPACE_STORAGE_KEY);
    let bytes = serialize_workflow_state(&state);
    let restored = parse_workflow_state(Some(&bytes), None);
    assert_eq!(restored.workflows[0].name, "Only");
}

// 02-T148 — root reducer: lifecycle actions

#[test]
fn create_workflow_appends_wf_n_trims_the_name_and_activates_the_new_workflow() {
    let next = reduce(&base(), WorkflowAction::CreateWorkflow { name: Some("  Gamma  ".to_owned()) });
    assert_eq!(next.workflows.len(), 3);
    assert_eq!((next.workflows[2].id.as_str(), next.workflows[2].name.as_str()), ("wf-3", "Gamma"));
    assert_eq!(next.active_workflow_id, "wf-3");
    assert!(next.workflows[2].grid.tiles.is_empty());

    let fallback = reduce(&base(), WorkflowAction::CreateWorkflow { name: Some("   ".to_owned()) });
    assert_eq!(fallback.workflows[2].name, "Workflow 3");
}

#[test]
fn rename_workflow_trims_caps_at_60_and_ignores_empty_names() {
    let state = base();
    let renamed = reduce(
        &state,
        WorkflowAction::RenameWorkflow { id: "wf-1".to_owned(), name: "  Renamed  ".to_owned() },
    );
    assert_eq!(renamed.workflows[0].name, "Renamed");
    assert_eq!(
        reduce(&state, WorkflowAction::RenameWorkflow { id: "wf-1".to_owned(), name: "   ".to_owned() }),
        state,
    );
    let long = reduce(
        &state,
        WorkflowAction::RenameWorkflow { id: "wf-1".to_owned(), name: "x".repeat(100) },
    );
    assert_eq!(long.workflows[0].name.len(), WORKFLOW_NAME_MAX);
    assert_eq!(
        reduce(&state, WorkflowAction::RenameWorkflow { id: "missing".to_owned(), name: "x".to_owned() }),
        state,
    );
}

#[test]
fn duplicate_workflow_deep_clones_the_grid_names_the_copy_and_activates_it() {
    let mut with_draft = base();
    let mut tracked = tile("a");
    tracked.state = Some(BTreeMap::from([("draft".to_owned(), serde_json::json!("keep"))]));
    with_draft.workflows[0].grid.tiles.insert("a".to_owned(), tracked);

    let next = reduce(&with_draft, WorkflowAction::DuplicateWorkflow { id: "wf-1".to_owned() });
    assert_eq!(next.workflows.len(), 3);
    assert_eq!((next.workflows[1].id.as_str(), next.workflows[1].name.as_str()), ("wf-3", "Copy of Alpha"));
    assert_eq!(next.active_workflow_id, "wf-3");
    assert!(!ptr::eq(&next.workflows[1].grid, &with_draft.workflows[0].grid), "grid is a new object");
    let copied_tile = &next.workflows[1].grid.tiles["a"];
    assert!(!ptr::eq(copied_tile, &with_draft.workflows[0].grid.tiles["a"]));
    assert_eq!(copied_tile.state_str("draft"), Some("keep"));
    assert_eq!(reduce(&base(), WorkflowAction::DuplicateWorkflow { id: "missing".to_owned() }), base());
}

#[test]
fn a_duplicate_is_independent_edits_and_closes_do_not_touch_the_source() {
    let copy = reduce(&base(), WorkflowAction::DuplicateWorkflow { id: "wf-1".to_owned() });
    let copy_id = copy.active_workflow_id.clone();
    let edited = reduce(
        &copy,
        WorkflowAction::Grid { action: StudySpaceAction::Close { id: "a".to_owned() } },
    );
    let source = edited.workflows.iter().find(|w| w.id == "wf-1").unwrap();
    let edited_copy = edited.workflows.iter().find(|w| w.id == copy_id).unwrap();
    assert_eq!(source.grid.tiles.get("a").map(|t| t.id.as_str()), Some("a"), "source still has the tile");
    assert!(edited_copy.grid.tiles.get("a").is_none(), "copy lost the tile");

    // The web test opens into the ACTIVE workflow (the copy) and asserts it landed there.
    let source_only = reduce(
        &copy,
        WorkflowAction::Grid {
            action: StudySpaceAction::Open {
                tile: tile("new"),
                opts: Some(OpenOpts { column_id: None, new_column: None, focus: Some(true) }),
            },
        },
    );
    assert!(source_only
        .workflows
        .iter()
        .find(|w| w.id == copy_id)
        .unwrap()
        .grid
        .tiles
        .get("new")
        .is_some());
}

#[test]
fn delete_workflow_activates_the_previous_neighbour_or_first_last_is_a_noop() {
    let three = WorkflowState {
        active_workflow_id: "wf-3".to_owned(),
        ..root(vec![
            wf("wf-1", "A", empty_study_space()),
            wf("wf-2", "B", empty_study_space()),
            wf("wf-3", "C", empty_study_space()),
        ])
    };
    let deleted = reduce(&three, WorkflowAction::DeleteWorkflow { id: "wf-3".to_owned() });
    assert_eq!(deleted.workflows.iter().map(|w| w.id.as_str()).collect::<Vec<_>>(), vec!["wf-1", "wf-2"]);
    assert_eq!(deleted.active_workflow_id, "wf-2", "previous neighbour wins");

    let first = reduce(&three, WorkflowAction::DeleteWorkflow { id: "wf-1".to_owned() });
    assert_eq!(first.active_workflow_id, "wf-3", "deleting a non-active workflow keeps the active one");
    let delete_first_active = reduce(
        &WorkflowState { active_workflow_id: "wf-1".to_owned(), ..three.clone() },
        WorkflowAction::DeleteWorkflow { id: "wf-1".to_owned() },
    );
    assert_eq!(delete_first_active.active_workflow_id, "wf-2", "deleting the first active falls back to the first survivor");

    let one = root(vec![wf("wf-1", "Only", empty_study_space())]);
    assert_eq!(
        reduce(&one, WorkflowAction::DeleteWorkflow { id: "wf-1".to_owned() }),
        one,
        "last workflow cannot be deleted",
    );
}

#[test]
fn next_workflow_id_is_collision_free_against_arbitrary_ids() {
    assert_eq!(
        next_workflow_id(&[wf("wf-1", "", empty_study_space()), wf("wf-2", "", empty_study_space())]),
        "wf-3",
    );
    assert_eq!(next_workflow_id(&[wf("wf-9", "", empty_study_space())]), "wf-10");
    assert!(!next_workflow_id(&[
        wf("wf-3", "", empty_study_space()),
        wf("wf-3-x", "", empty_study_space()),
    ])
    .starts_with("wf-3"));
}

// 02-T148 — root reducer: zoom and selection

#[test]
fn zoom_out_walks_grid_overview_workflows_and_zoom_in_reverses() {
    let mut state = root(vec![wf("wf-1", "A", empty_study_space())]);
    assert_eq!(state.zoom, WorkflowZoom::Grid);
    state = reduce(&state, WorkflowAction::ZoomOut);
    assert_eq!(state.zoom, WorkflowZoom::Overview);
    state = reduce(&state, WorkflowAction::ZoomOut);
    assert_eq!(state.zoom, WorkflowZoom::Workflows);
    state = reduce(&state, WorkflowAction::ZoomOut);
    assert_eq!(state.zoom, WorkflowZoom::Workflows, "stays at workflows");
    state = reduce(&state, WorkflowAction::ZoomIn);
    assert_eq!(state.zoom, WorkflowZoom::Overview);
    state = reduce(&state, WorkflowAction::ZoomIn);
    assert_eq!(state.zoom, WorkflowZoom::Grid);
    state = reduce(&state, WorkflowAction::ZoomIn);
    assert_eq!(state.zoom, WorkflowZoom::Grid, "stays at grid");
}

#[test]
fn set_zoom_is_a_direct_assignment() {
    let state = root(vec![wf("wf-1", "A", empty_study_space())]);
    assert_eq!(
        reduce(&state, WorkflowAction::SetZoom { zoom: WorkflowZoom::Workflows }).zoom,
        WorkflowZoom::Workflows,
    );
    let grid_state = reduce(&state, WorkflowAction::SetZoom { zoom: WorkflowZoom::Workflows });
    assert_eq!(
        reduce(&grid_state, WorkflowAction::SetZoom { zoom: WorkflowZoom::Workflows }),
        grid_state,
        "same zoom is a no-op",
    );
}

#[test]
fn select_workflow_and_switch_workflow_wrap_modulo_and_reset_to_grid() {
    let state = WorkflowState {
        active_workflow_id: "wf-1".to_owned(),
        zoom: WorkflowZoom::Workflows,
        ..root(vec![
            wf("wf-1", "A", empty_study_space()),
            wf("wf-2", "B", empty_study_space()),
            wf("wf-3", "C", empty_study_space()),
        ])
    };
    let prev = reduce(&state, WorkflowAction::SwitchWorkflow { direction: -1 });
    assert_eq!(prev.active_workflow_id, "wf-3", "wraps to the last workflow");
    assert_eq!(prev.zoom, WorkflowZoom::Grid);
    let next = reduce(
        &WorkflowState { active_workflow_id: "wf-3".to_owned(), ..state.clone() },
        WorkflowAction::SwitchWorkflow { direction: 1 },
    );
    assert_eq!(next.active_workflow_id, "wf-1", "wraps to the first workflow");

    assert_eq!(
        reduce(&state, WorkflowAction::SelectWorkflow { id: "wf-2".to_owned() }).active_workflow_id,
        "wf-2",
    );
    assert_eq!(
        reduce(&state, WorkflowAction::SelectWorkflow { id: "missing".to_owned() }),
        state,
        "unknown id is a no-op",
    );
}

// 02-T148 — grid wrapper

#[test]
fn applies_a_wrapped_action_to_the_active_grid_only() {
    let state = root(vec![
        wf("wf-1", "A", grid_with(&["a"], vec![tile("a")])),
        wf("wf-2", "B", grid_with(&["b"], vec![tile("b")])),
    ]);
    let next = reduce(
        &state,
        WorkflowAction::Grid { action: StudySpaceAction::Close { id: "a".to_owned() } },
    );
    assert!(next.workflows[0].grid.tiles.get("a").is_none());
    assert_eq!(next.workflows[1].grid.tiles["b"].id, "b", "other workflow untouched");
    assert_eq!(state.workflows[0].grid.tiles["a"].id, "a", "input unchanged");
}

#[test]
fn intercepts_grid_set_overview_and_maps_it_to_root_zoom() {
    let state = root(vec![wf("wf-1", "A", empty_study_space())]);
    let opened = reduce(
        &state,
        WorkflowAction::Grid { action: StudySpaceAction::SetOverview { open: true } },
    );
    assert_eq!(opened.zoom, WorkflowZoom::Overview);
    assert!(!opened.workflows[0].grid.overview_open, "grid.overviewOpen is never the UI source");
    let closed = reduce(
        &opened,
        WorkflowAction::Grid { action: StudySpaceAction::SetOverview { open: false } },
    );
    assert_eq!(closed.zoom, WorkflowZoom::Grid);
}

#[test]
fn routes_a_v1_overview_drop_to_the_current_workflows_grid() {
    let grid = grid_with(&["a", "b"], vec![tile("a"), tile("b")]);
    let state = root(vec![wf("wf-1", "A", grid)]);
    let next = reduce(
        &state,
        WorkflowAction::Grid {
            action: StudySpaceAction::OverviewDrop {
                id: "a".to_owned(),
                drop: OverviewDrop::Empty { row_id: None },
            },
        },
    );
    assert_eq!(next.workflows[0].grid.focused_tile_id.as_deref(), Some("a"));
}

// 02-T148 — moveTileToWorkflow

#[test]
fn moves_a_tile_across_workflows_with_its_tile_ref_state_intact() {
    let next = reduce(
        &two_workflows(),
        WorkflowAction::MoveTileToWorkflow {
            tile_id: "a".to_owned(),
            from_workflow_id: "wf-1".to_owned(),
            to_workflow_id: "wf-2".to_owned(),
            row_id: None,
            column_id: None,
        },
    );
    let source = &next.workflows[0];
    let target = &next.workflows[1];
    assert!(source.grid.tiles.get("a").is_none(), "source closed the tile");
    assert_eq!(target.grid.tiles["a"].state_str("draft"), Some("hello"));
    assert_eq!(target.grid.tiles["a"].page(), Some(3));
    assert_eq!(column_tile_ids(&target.grid.columns[0]), vec!["b", "a"], "tile opened into the target grid");
}

#[test]
fn moves_a_tile_into_a_target_row_when_row_id_is_supplied() {
    let mut state = two_workflows();
    state.workflows[1].grid.rows = Some(vec![GridRow::new("row-1"), GridRow::scratch("row-2")]);
    let next = reduce(
        &state,
        WorkflowAction::MoveTileToWorkflow {
            tile_id: "a".to_owned(),
            from_workflow_id: "wf-1".to_owned(),
            to_workflow_id: "wf-2".to_owned(),
            row_id: Some("row-2".to_owned()),
            column_id: None,
        },
    );
    let target = &next.workflows[1].grid;
    let home = target
        .columns
        .iter()
        .find(|column| column_tile_ids(column).iter().any(|id| id == "a"))
        .unwrap();
    assert_eq!(home.row_id.as_deref(), Some("row-2"));
    assert_eq!(target.tiles["a"].state_str("draft"), Some("hello"));
}

#[test]
fn re_dropping_onto_a_workflow_that_owns_the_tile_focuses_and_switches_to_it() {
    let state = root(vec![
        wf("wf-1", "A", grid_with(&["a"], vec![tile("a")])),
        wf("wf-2", "B", grid_with(&["a", "b"], vec![tile("a"), tile("b")])),
    ]);
    let next = reduce(
        &state,
        WorkflowAction::MoveTileToWorkflow {
            tile_id: "a".to_owned(),
            from_workflow_id: "wf-1".to_owned(),
            to_workflow_id: "wf-2".to_owned(),
            row_id: None,
            column_id: None,
        },
    );
    assert_eq!(next.active_workflow_id, "wf-2");
    assert_eq!(next.zoom, WorkflowZoom::Grid);
    assert_eq!(active_workflow(&next).grid.focused_tile_id.as_deref(), Some("a"));
}

#[test]
fn no_ops_for_equal_ids_missing_sides_unknown_tiles_and_unknown_workflows() {
    let state = two_workflows();
    for action in [
        WorkflowAction::MoveTileToWorkflow {
            tile_id: "a".to_owned(),
            from_workflow_id: "wf-1".to_owned(),
            to_workflow_id: "wf-1".to_owned(),
            row_id: None,
            column_id: None,
        },
        WorkflowAction::MoveTileToWorkflow {
            tile_id: "a".to_owned(),
            from_workflow_id: "wf-1".to_owned(),
            to_workflow_id: "missing".to_owned(),
            row_id: None,
            column_id: None,
        },
        WorkflowAction::MoveTileToWorkflow {
            tile_id: "missing".to_owned(),
            from_workflow_id: "wf-1".to_owned(),
            to_workflow_id: "wf-2".to_owned(),
            row_id: None,
            column_id: None,
        },
    ] {
        assert_eq!(reduce(&state, action), state);
    }
}
