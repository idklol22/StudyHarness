//! Static checks on the T173 Slint surface: the study lane owns its own
//! file, plugs into the shell with one import, and never shows a loading state.

const STUDY: &str = include_str!("../ui/study.slint");
const APP: &str = include_str!("../ui/app.slint");

#[test]
fn study_lane_is_plugged_in_without_touching_shell_geometry() {
    assert!(APP.contains("import { StudyPage } from \"study.slint\";"));
    assert!(APP.contains("StudyPage {"));
    assert!(APP.contains("active: root.page == 1;"));
    assert!(APP.contains("min-height: 600px;"));
    assert!(APP.contains("y: parent.height - 44px;"));
}

#[test]
fn reader_has_a_disabled_edit_button_with_a_tooltip() {
    assert!(STUDY.contains("component EditButton"));
    assert!(STUDY.contains("Editing comes in a later lane"));
    assert!(STUDY.contains("hover-area.has-hover"));
}

#[test]
fn no_loading_states_in_the_study_pages() {
    for forbidden in ["Loading", "Spinner", "skeleton", "placeholder"] {
        assert!(!STUDY.contains(forbidden), "study.slint shows a loading state: {forbidden}");
    }
}

#[test]
fn subject_page_wires_ghosts_links_and_the_reader() {
    for callback in [
        "callback open-subject(string);",
        "callback open-file(string);",
        "callback toggle-topic(string);",
        "callback accept-suggestion(string);",
        "callback dismiss-suggestion(string);",
        "callback accept-all();",
        "callback dismiss-all();",
        "callback toggle-ghosts();",
    ] {
        assert!(STUDY.contains(callback), "missing {callback}");
    }
    assert!(STUDY.contains("\"ghost\""));
    assert!(STUDY.contains("promoted from "));
    assert!(STUDY.contains("root.entry.link != \"\" :"));
    assert!(STUDY.contains("Flickable"));
}
