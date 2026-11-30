//! Static checks on the T178 Workspace surface. The page stays in its own
//! .slint file, plugs into the shell with one import and one page swap, never
//! shows a loading state, and keeps every control keyboard reachable.

const APP: &str = include_str!("../ui/app.slint");
const WORKSPACE: &str = include_str!("../ui/workspace.slint");
const HOST: &str = include_str!("../src/workspace.rs");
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
