//! Regressions for the review of the T174 Workspace port: byte-compatible
//! serialization, insertion-order repair, corrupt quarter snapshots, separate
//! shortcut override namespaces, set-semantic float ids, negative insertion
//! indices and UTF-16 workflow-name truncation.

mod common;

use common::{apply_action, group, state_of, tile};
use lh_workspace::dnd::{DndTarget, DragSource};
use lh_workspace::geometry::Rect;
use lh_workspace::grid::float_tab_ids;
use lh_workspace::keyboard::{KeyEvent, Overrides};
use lh_workspace::layout::{
    column_tile_ids, empty_study_space, floating_tab_ids, parse_study_space,
    serialize_study_space, Column, ColumnWidth, FloatingTile, StudySpaceAction,
};
use lh_workspace::shortcuts::{
    app_shortcut_conflicts, app_shortcut_conflicts_with_app, binding_for_shortcut,
    binding_for_shortcut_with_app, pane_scale_action_for_event, pane_scale_action_for_event_with_app,
    shortcut_conflicts_with_app,
};
use lh_workspace::workflows::{normalize_workflow_name, WORKFLOW_NAME_MAX};
use serde_json::json as j;

#[test]
fn persisted_numbers_and_key_order_are_byte_identical_to_web_json() {
    let default_raw = serialize_study_space(&empty_study_space());
    assert_eq!(
        default_raw,
        r#"{"columns":[{"id":"col-1","width":"full","groups":[],"split":0.5,"rowId":"row-1"}],"rows":[{"id":"row-1","scratch":true}],"tiles":{},"focusedTileId":null,"filesWidth":280,"filesCollapsed":false,"overviewOpen":false}"#
    );
    assert!(!default_raw.contains("280.0"));

    let raw = r#"{
        "columns": [{
            "id": "col-1", "width": "full",
            "groups": [
                {"id": "g-1", "tabIds": ["a", "b"], "activeTabId": "a"},
                {"id": "g-2", "tabIds": ["c"], "activeTabId": "c"}
            ],
            "split": 0.5, "heights": [280, 280], "pxWidth": 640, "rowId": "row-1"
        }],
        "rows": [{"id": "row-1"}],
        "tiles": {
            "a": {"id": "a", "kind": "pdf", "subjectId": "s1", "title": "A"},
            "b": {"id": "b", "kind": "pdf", "subjectId": "s1", "title": "B"},
            "c": {"id": "c", "kind": "pdf", "subjectId": "s1", "title": "C"}
        },
        "focusedTileId": "a"
    }"#;
    let mut state = parse_study_space(Some(raw));
    // Web omits a falsy activeGroupId; a Rust Some("") must be omitted too.
    state.active_group_id = Some(String::new());
    // Web `{ ...state }` keeps insertion order; so must the Rust tile state bag.
    state.tiles.get_mut("a").unwrap().state = Some(
        [("zeta".to_owned(), j!(1)), ("alpha".to_owned(), j!(2))].into_iter().collect(),
    );

    let first = serialize_study_space(&state);
    assert!(first.contains("\"heights\":[280,280]"), "{first}");
    assert!(first.contains("\"pxWidth\":640"), "{first}");
    assert!(first.contains("\"filesWidth\":280"), "{first}");
    assert!(!first.contains("280.0") && !first.contains("640.0"), "{first}");
    assert!(!first.contains("activeGroupId"), "{first}");
    assert!(first.find("\"zeta\"").unwrap() < first.find("\"alpha\"").unwrap(), "{first}");
    let parsed_first: serde_json::Value = serde_json::from_str(&first).unwrap();
    let tile_keys: Vec<&str> = parsed_first["tiles"].as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(tile_keys, vec!["a", "b", "c"], "tiles stay sorted by id");
    assert_eq!(serialize_study_space(&parse_study_space(Some(&first))), first, "raw round-trip");

    // Web writes `heights` whenever it is an array, including an empty one.
    state.columns[0].heights = Some(vec![]);
    assert!(serialize_study_space(&state).contains("\"heights\":[]"));
}

#[test]
fn import_preserves_non_alphabetical_orphan_tile_order() {
    let raw = j!({
        "columns": [{
            "id": "col-1", "width": "full",
            "groups": [{"id": "g-1", "tabIds": ["a"], "activeTabId": "a"}],
            "split": 0.5
        }],
        "tiles": {
            "zeta": {"id": "zeta", "kind": "pdf", "subjectId": "s1", "title": "Zeta"},
            "beta": {"id": "beta", "kind": "pdf", "subjectId": "s1", "title": "Beta"},
            "alpha": {"id": "alpha", "kind": "pdf", "subjectId": "s1", "title": "Alpha"},
            "a": {"id": "a", "kind": "pdf", "subjectId": "s1", "title": "A"}
        },
        "focusedTileId": "a"
    });
    let state = parse_study_space(Some(&raw.to_string()));
    assert_eq!(column_tile_ids(&state.columns[0]), vec!["a", "zeta", "beta", "alpha"]);
}

#[test]
fn corrupt_quarter_snapshot_rows_keep_the_live_rows() {
    let snapshot_columns = j!([{
        "id": "col-9", "width": "full",
        "groups": [{"id": "g-9", "tabIds": ["a"], "activeTabId": "a"}],
        "split": 0.5
    }]);
    let live_rows = vec![
        lh_workspace::grid::GridRow::new("row-1"),
        lh_workspace::grid::GridRow::new("row-2"),
    ];
    for corrupt in [j!(null), j!({}), j!("row-2"), j!(42)] {
        let root = j!({
            "columns": [{
                "id": "col-1", "width": "full",
                "groups": [{"id": "g-1", "tabIds": ["a"], "activeTabId": "a"}],
                "split": 0.5
            }],
            "rows": [{"id": "row-1"}, {"id": "row-2"}],
            "tiles": {"a": {"id": "a", "kind": "pdf", "subjectId": "s1", "title": "A"}},
            "focusedTileId": "a",
            "quarterSnapshot": {
                "columns": snapshot_columns,
                "rows": corrupt,
                "focusedTileId": "a"
            }
        });
        let state = parse_study_space(Some(&root.to_string()));
        let snapshot = state.quarter_snapshot.expect("snapshot repaired");
        assert_eq!(snapshot.rows, Some(live_rows.clone()), "rows: {corrupt} must not collapse the snapshot");
    }
}

fn overrides(entries: &[(&str, &str)]) -> Overrides {
    entries.iter().map(|(id, binding)| ((*id).to_owned(), (*binding).to_owned())).collect()
}

#[test]
fn app_keymap_overrides_are_separate_from_gallery_overrides() {
    let gallery = overrides(&[("ws-scale-up", "mod+alt+z")]);
    let app = overrides(&[("ws-scale-up", "mod+shift+u"), ("ws-close", "mod+shift+c")]);

    // Legacy gallery cards and app conflicts read the app keymap, not
    // lh.studyspace.keys.
    assert_eq!(binding_for_shortcut_with_app("ws-scale-up", &gallery, &app), "mod+shift+u");
    assert_eq!(binding_for_shortcut("ws-scale-up", &gallery), "alt+equal");
    assert!(shortcut_conflicts_with_app("mod+shift+u", None, &gallery, &app)
        .contains(&"ws-scale-up".to_owned()));
    assert!(app_shortcut_conflicts_with_app("mod+shift+c", None, &app)
        .contains(&"ws-close".to_owned()));
    assert!(app_shortcut_conflicts("mod+shift+c", None).is_empty());

    // A re-chorded pane action resolves through the app keymap as well.
    let event = KeyEvent {
        key: "u".to_owned(),
        code: "KeyU".to_owned(),
        ctrl_key: true,
        meta_key: false,
        alt_key: false,
        shift_key: true,
    };
    assert_eq!(
        pane_scale_action_for_event_with_app(&event, false, &app),
        Some(StudySpaceAction::CyclePaneScale { delta: 1 })
    );
    assert_eq!(pane_scale_action_for_event(&event, false), None);
}

fn floating(entry_tab_ids: Option<Vec<String>>) -> FloatingTile {
    FloatingTile {
        x: 0.0,
        y: 0.0,
        width: 300.0,
        height: 240.0,
        z: 1.0,
        origin_column_id: None,
        index: None,
        active_tab_id: None,
        group_id: None,
        tab_ids: entry_tab_ids,
    }
}

#[test]
fn float_tab_ids_removes_repeats_at_any_distance() {
    let entry = floating(Some(vec![
        "a".to_owned(),
        "b".to_owned(),
        "a".to_owned(),
        "c".to_owned(),
        "b".to_owned(),
        "".to_owned(),
    ]));
    assert_eq!(float_tab_ids("f", Some(&entry)), vec!["a", "b", "c"]);
    assert_eq!(floating_tab_ids("f", &entry), vec!["a", "b", "c"]);
    assert_eq!(float_tab_ids("f", None), vec!["f"]);
}

#[test]
fn negative_insertion_indices_clamp_to_zero_for_stack_reorder_and_drop() {
    // Stack / move a tile into a group at index -1: first slot, not the end.
    let state = state_of(
        vec![
            Column::new("col-1", ColumnWidth::Full, vec![group("g-1", &["a"])], None),
            Column::new("col-2", ColumnWidth::Full, vec![group("g-2", &["b"]), group("g-3", &["c"])], None),
        ],
        vec![tile("a"), tile("b"), tile("c")],
        Some("a"),
    );
    let moved = apply_action(&state, StudySpaceAction::MoveTile {
        id: "a".to_owned(),
        to_column_id: "col-2".to_owned(),
        index: Some(-1),
        new_column: None,
        insert_before: None,
        width: None,
    });
    assert_eq!(
        column_tile_ids(moved.columns.iter().find(|column| column.id == "col-2").unwrap()),
        vec!["a", "b", "c"]
    );

    // Reorder a tab at index -1: first slot, not the end.
    let stacked = state_of(
        vec![Column::new("col-1", ColumnWidth::Full, vec![group("g-1", &["a", "b", "c"])], None)],
        vec![tile("a"), tile("b"), tile("c")],
        Some("a"),
    );
    let reordered = apply_action(&stacked, StudySpaceAction::ReorderTab {
        id: "c".to_owned(),
        to_group_id: "g-1".to_owned(),
        index: -1,
    });
    assert_eq!(reordered.columns[0].groups[0].tab_ids, vec!["c", "a", "b"]);

    // A tab-bar drop at index -1: first slot, not the end.
    let dropped_state = state_of(
        vec![Column::new(
            "col-1",
            ColumnWidth::Full,
            vec![group("g-1", &["a", "b"]), group("g-2", &["c"])],
            None,
        )],
        vec![tile("a"), tile("b"), tile("c")],
        Some("c"),
    );
    let dropped = apply_action(&dropped_state, StudySpaceAction::Drop {
        source: DragSource::Tab { tab_id: "c".to_owned(), from_group_id: "g-2".to_owned() },
        target: DndTarget::Tabbar {
            group_id: "g-1".to_owned(),
            index: -1,
            marker: Rect::new(0.0, 0.0, 0.0, 0.0),
            row_id: None,
        },
    });
    assert_eq!(dropped.columns[0].groups[0].tab_ids, vec!["c", "a", "b"]);
}

#[test]
fn workflow_names_are_sliced_by_utf16_code_units() {
    let max = WORKFLOW_NAME_MAX;
    assert_eq!(max, 60);
    let plain = "x".repeat(max);
    assert_eq!(normalize_workflow_name(Some(&plain), ""), plain);

    // 58 ASCII units + a 2-unit emoji = exactly 60: kept.
    let at_boundary = format!("{}😀", "x".repeat(max - 2));
    assert_eq!(normalize_workflow_name(Some(&at_boundary), ""), at_boundary);

    // 59 ASCII units + a 2-unit emoji = 61: the emoji is dropped whole.
    let over_boundary = format!("{}😀", "x".repeat(max - 1));
    assert_eq!(normalize_workflow_name(Some(&over_boundary), ""), "x".repeat(max - 1));
    assert_eq!(normalize_workflow_name(Some(&format!("{plain}😀")), ""), plain);
}
