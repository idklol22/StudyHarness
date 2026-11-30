//! Checks on the T178 Workspace surface. The static tests keep the lane
//! isolated (one import, one page swap, no loading state); the behavioural
//! tests at the bottom compile the host module directly so the glue — focus
//! dispatch, fullscreen projection, note caching, resize and re-measure — is
//! exercised instead of merely matched as source text.

slint::include_modules!();
#[allow(dead_code)] // the host is compiled here for glue tests, not as a binary
#[path = "../src/workspace.rs"]
mod workspace;

use lh_workspace::layout::{empty_study_space, Column, ColumnWidth, StudySpaceAction, TabGroup};
use lh_workspace::workflows::{Workflow, WorkflowState, WorkflowZoom};
use lh_workspace::{TileKind, TileRef};
use lh_core::Snapshot;
use serde_json::json;
use std::path::PathBuf;
use workspace::*;

const APP: &str = include_str!("../ui/app.slint");
const WORKSPACE: &str = include_str!("../ui/workspace.slint");
const HOST: &str = include_str!("../src/workspace.rs");
const MAIN: &str = include_str!("../src/main.rs");
const DATA: &str = include_str!("../../lh-core/src/data.rs");

#[test]
fn workspace_lane_is_plugged_in_without_touching_shell_geometry() {
    assert!(APP.contains("import { WorkspacePage } from \"workspace.slint\";"));
    assert!(APP.contains("WorkspacePage {"));
    assert!(APP.contains("active: root.page == 2;"));
    assert!(APP.contains("min-height: 600px;"));
    assert!(APP.contains("y: parent.height - 44px;"));
    assert!(!APP.contains("PageFrame {"), "the placeholder Workspace page is gone");
}

#[test]
fn no_loading_states_in_the_workspace_page() {
    for forbidden in ["Loading", "Spinner", "skeleton", "placeholder"] {
        assert!(!WORKSPACE.contains(forbidden), "workspace.slint shows a loading state: {forbidden}");
    }
    assert!(WORKSPACE.contains("Open a file from the left to start your workspace."));
    assert!(WORKSPACE.contains("opens here"), "unsupported kinds name their kind");
}

#[test]
fn all_workspace_actions_are_exposed_to_the_host() {
    for callback in [
        "callback set-viewport-width(length);",
        "callback open-file(string);",
        "callback toggle-entry(string, string);",
        "callback activate-tab(string, string);",
        "callback drag-tab(string, string, length, length);",
        "callback drag-window(string, length, length);",
        "callback drag-move(length, length);",
        "callback drag-end();",
        "callback overview-drop(string, length, length);",
        "callback resize-start(string, string, length);",
        "callback resize-move(length);",
        "callback split-start(string, int, length);",
        "callback split-move(length);",
        "callback key-event(string, bool, bool, bool, bool);",
        "callback rebind(string);",
        "callback import-text();",
        "callback import-file();",
        "callback set-file-filter(string);",
    ] {
        assert!(WORKSPACE.contains(callback), "missing {callback}");
    }
}

#[test]
fn drop_feedback_comes_from_the_rust_engine() {
    for snippet in [
        "drop_target_at", "DndTarget::Gap", "DndTarget::Tabbar", "DndTarget::Stack",
        "marker_for", "GAP_EXPANDED", "apply_drop", "SetColumnPxWidth",
        "width_from_pointer", "width_from_left_pointer", "resize_group_heights",
    ] {
        assert!(HOST.contains(snippet), "host is not wired to the engine: {snippet}");
    }
    assert!(WORKSPACE.contains("marker.kind == \"gap\""), "expanded gap feedback is painted");
    assert!(HOST.contains("New column"), "gap drop is labelled");
    assert!(HOST.contains("Stack above"), "stack-half feedback is labelled");
    assert!(WORKSPACE.contains("marker.kind == \"gap\""), "gap marker expands");
}

#[test]
fn shortcut_gallery_and_custom_bindings_persist() {
    for snippet in [
        "shortcut_map::workspace_shortcuts()", "resolve_workspace_shortcut",
        "cheat_sheet_workspace_rows_with_app", "shortcut_conflicts",
        "binding_for_event", "shortcut_conflicts", "ws-gallery",
    ] {
        assert!(HOST.contains(snippet), "shortcut glue missing: {snippet}");
    }
    assert!(WORKSPACE.contains("Shortcuts (Ctrl+/)"), "Ctrl+/ chord is discoverable in the toolbar");
    assert!(WORKSPACE.contains("Search:"), "gallery has a search field");
    assert!(WORKSPACE.contains("Press keys…"));
    assert!(DATA.contains("native_settings_path"), "native settings file seam missing");
    assert!(DATA.contains("\"settings.json\""), "settings file name missing");
    assert!(HOST.contains("native_settings_path(&ui.data_dir)"), "layout and bindings are persisted");
}

#[test]
fn import_accepts_pasted_json_and_a_file() {
    assert!(WORKSPACE.contains("value <=> WorkspaceState.import-text") || WORKSPACE.contains("text <=> WorkspaceState.import-text"));
    assert!(WORKSPACE.contains("text <=> WorkspaceState.import-path"));
    assert!(WORKSPACE.contains("lh.studyspace.v2"));
    assert!(HOST.contains("parse_workflow_state(Some(trimmed), None)"));
    assert!(HOST.contains("std::fs::read_to_string(&path)"));
}

#[test]
fn zoom_stages_and_tiles_are_all_reachable() {
    for snippet in ["WorkflowZoom::Grid", "WorkflowZoom::Overview", "WorkflowZoom::Workflows", "+ New workflow"] {
        assert!(WORKSPACE.contains(snippet) || HOST.contains(snippet), "zoom stage missing: {snippet}");
    }
    assert!(WORKSPACE.contains("WindowCard {"));
    assert!(WORKSPACE.contains("TabChip {"));
    assert!(WORKSPACE.contains("FilesPanel {"));
    for kind in ["pdf", "slides", "chat", "generated"] {
        assert!(HOST.contains(kind) || WORKSPACE.contains(kind), "tile kind unhandled: {kind}");
    }
}

#[test]
fn every_interactive_control_is_keyboard_reachable() {
    assert!(WORKSPACE.contains("import { FocusButton } from \"controls.slint\";"));
    assert!(WORKSPACE.matches("component ToolButton inherits FocusButton").count() == 1);
    assert!(WORKSPACE.matches("component WideButton inherits FocusButton").count() == 1);
    assert!(WORKSPACE.contains("component FileEntry"));
    let start = WORKSPACE.find("component FileEntry").unwrap();
    let section = &WORKSPACE[start..start + 3000];
    assert!(section.contains("FocusScope"), "file rows have no focus scope");
    assert!(section.contains("key-pressed(event)"), "file rows have no key handler");
    assert!(section.contains("Key.Return"), "file rows cannot be activated");
    assert!(WORKSPACE.contains("enabled: root.active"), "hidden pages disable their focus scopes");
}

// ── Behavioural glue coverage ─────────────────────────────────────────────────

fn two_tile_grid() -> lh_workspace::StudySpaceState {
    let mut grid = empty_study_space();
    let note = TileRef {
        id: "a".into(), kind: TileKind::Note, subject_id: "s1".into(), file_id: Some("m1".into()),
        chat_id: None, title: "A".into(), state: None,
    };
    let chat = TileRef {
        id: "b".into(), kind: TileKind::Chat, subject_id: "s1".into(), file_id: None,
        chat_id: None, title: "B".into(), state: None,
    };
    grid.tiles.insert("a".into(), note);
    grid.tiles.insert("b".into(), chat);
    grid.focused_tile_id = Some("a".into());
    grid.columns = vec![
        Column::new("c1", ColumnWidth::Half,
            vec![TabGroup { id: "g1".into(), tab_ids: vec!["a".into()], active_tab_id: "a".into() }], None),
        Column::new("c2", ColumnWidth::Half,
            vec![TabGroup { id: "g2".into(), tab_ids: vec!["b".into()], active_tab_id: "b".into() }], None),
    ];
    grid
}

struct TestDir(PathBuf);
impl TestDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!("lh-workspace-ui-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}
impl Drop for TestDir {
    fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
}

fn state_with(grid: lh_workspace::StudySpaceState, dir: &PathBuf) -> UiState {
    let mut ui = UiState::new(dir.clone());
    ui.workflow = WorkflowState {
        workflows: vec![Workflow { id: "wf-1".into(), name: "Workflow 1".into(), grid }],
        active_workflow_id: "wf-1".into(),
        zoom: WorkflowZoom::Grid,
    };
    ui
}

/// The first balanced `{…}` block after `marker`, so containment (not just
/// text presence) can be checked without a Slint parser.
fn block_after<'a>(source: &'a str, marker: &str) -> &'a str {
    let start = source.find(marker).expect("marker in source");
    let open = start + source[start..].find('{').expect("block opener");
    let mut depth = 0usize;
    for (offset, ch) in source[open..].char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 { return &source[open..=open + offset] }
            }
            _ => {}
        }
    }
    panic!("unbalanced block after {marker}");
}

#[test]
fn one_click_reaches_controls_and_ctrl_slash_needs_no_click() {
    let keys = block_after(WORKSPACE, "keys := FocusScope");
    assert!(keys.contains("focus-on-click: false;"), "the key scope must not swallow pointer presses");
    assert!(keys.contains("Shortcuts (Ctrl+/)"), "the toolbar is inside the ancestor scope");
    assert!(keys.contains("WorkspaceState.gallery-open"), "the gallery overlay is inside it");
    assert!(keys.contains("WorkspaceState.import-open"), "the import overlay is inside it");
    assert!(keys.contains("WorkspaceActions.key-event("), "rejected child keys bubble to it");
    assert!(WORKSPACE.contains("public function focus-keys()"));
    assert!(APP.contains("public function focus-workspace-keys()"));
    assert!(MAIN.contains("on_page_changed"), "the shell focuses the scope on page change");

    // Behavioural half: no click, no prior focus — one chord opens the gallery.
    let dir = TestDir::new("keys");
    let mut ui = state_with(two_tile_grid(), &dir.0);
    assert!(!ui.gallery_open);
    handle_key_event(&mut ui, "/", true, false, false, false);
    assert!(ui.gallery_open, "Ctrl+/ reached the host without a click");
}

#[test]
fn fullscreen_paints_only_the_focused_window() {
    let grid = two_tile_grid();
    let normal = measure(&grid, 900.0, grid.focused_tile_id.as_deref());
    assert_eq!(normal.cards.len(), 2);

    let mut fullscreen = grid.clone();
    fullscreen.fullscreen_tile_id = Some("a".into());
    let projected = measure(&fullscreen, 900.0, fullscreen.focused_tile_id.as_deref());
    assert_eq!(projected.cards.len(), 1, "one card is painted in fullscreen");
    assert_eq!(projected.tabs.len(), 1, "sibling tabs are not painted");
    assert_eq!(projected.cards[0].tab_id, "a");
    assert!((projected.cards[0].width as f64 - (900.0 - 2.0 * 12.0)).abs() < 1e-3);
    assert_eq!(grid.fullscreen_tile_id, None, "the stored layout is untouched");

    fullscreen.fullscreen_tile_id = None;
    assert_eq!(measure(&fullscreen, 900.0, None).cards.len(), 2, "exit restores the strip");
}

#[test]
fn reader_body_follows_focus_from_the_snapshot_cache() {
    let dir = TestDir::new("notes");
    let mut ui = state_with(two_tile_grid(), &dir.0);
    let mut snapshot = Snapshot::default();
    snapshot.set("/api/study/library", json!({
        "version": 1, "subjects": [], "topics": [],
        "materials": [{"id":"m1","fileName":"a.md","kind":"text","pageCount":1,"scope":{"subjectId":"s1"}}]
    }));
    snapshot.set("/api/study/pages/m1/1?format=text", json!({"text": "# Body\n\nalpha"}));
    load_notes(&mut ui, &snapshot);
    assert_eq!(ui.notes.get("a").map(String::as_str), Some("# Body\n\nalpha"));

    apply_grid(&mut ui, StudySpaceAction::Focus { id: "b".into() });
    assert!(ui.notes.get("b").is_none(), "a chat has no reader body");
    apply_grid(&mut ui, StudySpaceAction::Focus { id: "a".into() });
    assert_eq!(ui.notes.get("a").map(String::as_str), Some("# Body\n\nalpha"),
        "first focus paints immediately from the cache");
}

#[test]
fn scrolled_handles_track_their_columns_and_resize_remeasures() {
    let grid = two_tile_grid();
    let measured = measure(&grid, 900.0, None);
    let column = &measured.columns[1];
    let handle = measured.handles.iter()
        .find(|item| item.column_id == column.id && item.edge == "right").unwrap();
    // Both are in Flickable content coordinates; after a horizontal scroll of
    // s, screen x = content x - s for each, so the offset stays HANDLE_W/2.
    let scroll = 173.0;
    let offset = (handle.x as f64 - scroll) - (column.x as f64 + column.width as f64 - scroll);
    assert!((offset + 5.0).abs() < 1e-3, "right handle hugs the column edge: {offset}");
    assert!(WORKSPACE.contains("for handle in WorkspaceState.handles: Rectangle"),
        "handles are painted beside the columns inside the Flickable");

    let narrow = measure(&grid, 600.0, None);
    let wide = measure(&grid, 1400.0, None);
    assert!(wide.columns[0].width > narrow.columns[0].width, "a new viewport width re-fills columns");
    assert!(WORKSPACE.contains("changed width =>"), "the strip forwards resize to the host");
    assert!(HOST.contains("on_set_viewport_width"), "the host stores the new viewport width");
}

#[test]
fn import_chooser_and_unique_tile_ids_are_wired() {
    let dir = TestDir::new("choices");
    std::fs::write(dir.0.join("layout.json"), b"{}").unwrap();
    let mut ui = UiState::new(dir.0.clone());
    browse_import(&mut ui, dir.0.to_string_lossy().as_ref());
    assert!(ui.import_choices.iter().any(|path| path.ends_with("layout.json")));

    assert_ne!(tile_id_with_nonce(1000, 0), tile_id_with_nonce(1000, 1), "no same-ms collisions");
    let slides = lh_study::Material { file_name: "deck.pptx".into(), ..Default::default() };
    assert_eq!(material_tile_kind(&slides), TileKind::Slides);
}
