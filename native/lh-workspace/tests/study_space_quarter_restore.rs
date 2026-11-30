//! One-for-one port of `tests/study-space-quarter-restore.test.ts`.
mod common;

use common::{apply_action, assert_noop, column_width, state_of, tile};
use lh_workspace::kinds::TileRef;
use lh_workspace::layout::{
    column_tile_ids, parse_study_space, serialize_study_space, ColumnWidth, Quarter, QuarterMarker,
    StudySpaceAction, StudySpaceState,
};
use serde_json::json as j;

fn base() -> StudySpaceState {
    let tiles: Vec<TileRef> = ["a", "b", "c", "d"]
        .iter()
        .map(|id| TileRef {
            title: (*id).to_owned(),
            ..tile(id)
        })
        .collect();
    state_of(
        vec![
            column_width("col-1", &["a"], ColumnWidth::Third, 0.5),
            column_width("col-2", &["b"], ColumnWidth::Third, 0.5),
            column_width("col-3", &["c", "d"], ColumnWidth::Third, 0.5),
        ],
        tiles,
        Some("c"),
    )
}

fn tile_ids(state: &StudySpaceState) -> Vec<Vec<String>> {
    state.columns.iter().map(column_tile_ids).collect()
}

// ── FIX C — quarter restore ──────────────────────────────────────────────

#[test]
fn saves_the_original_layout_once_and_restores_every_column_and_tab() {
    let before = base();
    let quartered = apply_action(
        &before,
        common::set_quarter("c", Quarter::Tl),
    );
    let snapshot = quartered.quarter_snapshot.as_ref().expect("a snapshot");
    let captured: Vec<Vec<String>> = snapshot.columns.iter().map(column_tile_ids).collect();
    assert_eq!(captured, tile_ids(&before), "the untouched layout is captured before rearranging");

    let moved = apply_action(&quartered, common::set_quarter("c", Quarter::Br));
    assert_eq!(
        moved.quarter_snapshot,
        quartered.quarter_snapshot,
        "moving between corners does not overwrite the snapshot"
    );
    assert_ne!(moved.columns, before.columns, "quarter mode still rearranges the live view");

    let restored = apply_action(&moved, StudySpaceAction::RestoreQuarter);
    assert_eq!(restored.columns, before.columns, "restore puts every column back");
    assert_eq!(tile_ids(&restored), vec![vec!["a"], vec!["b"], vec!["c", "d"]], "no tab or tile content is lost");
    assert!(restored.quarter.is_none());
    assert!(restored.quarter_snapshot.is_none());
    assert_eq!(restored.focused_tile_id.as_deref(), Some("c"));
}

#[test]
fn is_a_no_op_without_a_snapshot_and_keeps_other_actions_contracts() {
    let before = base();
    assert_noop(&before, StudySpaceAction::RestoreQuarter);
    let focused = apply_action(&before, common::focus("a"));
    assert_eq!(focused.quarter_snapshot, None, "unrelated actions never add a snapshot");
    assert_eq!(focused.columns, before.columns);
}

#[test]
fn serializes_the_marker_and_snapshot_so_reload_can_still_restore() {
    let quartered = apply_action(&base(), common::set_quarter("c", Quarter::Bl));
    let serialized = serialize_study_space(&quartered);
    let parsed_json = common::json(&serialized);
    assert_eq!(parsed_json["quarter"], j!({ "tileId": "c", "quadrant": "bl" }));
    assert!(
        parsed_json["quarterSnapshot"]["columns"].is_array(),
        "the snapshot survives the save"
    );

    let loaded = parse_study_space(Some(&serialized));
    assert_eq!(
        loaded.quarter,
        Some(QuarterMarker {
            tile_id: "c".to_owned(),
            quadrant: Quarter::Bl,
        })
    );
    let snapshot = loaded.quarter_snapshot.as_ref().expect("a snapshot");
    let captured: Vec<Vec<String>> = snapshot.columns.iter().map(column_tile_ids).collect();
    assert_eq!(captured, vec![vec!["a"], vec!["b"], vec!["c", "d"]]);
    let restored = apply_action(&loaded, StudySpaceAction::RestoreQuarter);
    assert_eq!(tile_ids(&restored), vec![vec!["a"], vec!["b"], vec!["c", "d"]]);
}

#[test]
fn drops_corrupt_markers_instead_of_throwing() {
    let mut raw = common::json(&serialize_study_space(&base()));
    raw["quarter"] = j!({ "tileId": "missing", "quadrant": "tl" });
    raw["quarterSnapshot"] = j!({ "columns": "not-an-array" });
    let parsed = parse_study_space(Some(&raw.to_string()));
    assert_eq!(parsed.quarter, None);
    assert_eq!(parsed.quarter_snapshot, None);
}
