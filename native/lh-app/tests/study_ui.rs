//! Static checks on the T173 Slint surface: the study lane owns its own
//! file, plugs into the shell with one import, never shows a loading state,
//! and keeps its panels reachable at both the design and minimum widths.

const STUDY: &str = include_str!("../ui/study.slint");
const APP: &str = include_str!("../ui/app.slint");
const HOST: &str = include_str!("../src/study.rs");
const MODEL: &str = include_str!("../../lh-core/src/model.rs");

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
    assert!(STUDY.contains("opacity: 0.6;"), "Edit must look disabled");
    assert!(STUDY.contains("accessible-label: \"Edit (disabled)"), "disabled control stays discoverable");
    assert!(STUDY.contains("if hover-area.has-hover || fs.has-focus"), "keyboard focus shows the tooltip too");
    assert!(STUDY.contains("x: root.width - 160px;"), "tooltip is positioned inside the window");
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
        "callback open-link(string);",
        "callback focus-row(int);",
    ] {
        assert!(STUDY.contains(callback), "missing {callback}");
    }
    assert!(STUDY.contains("\"ghost\""));
    assert!(STUDY.contains("promoted from "));
    assert!(STUDY.contains("root.entry.link != \"\" :"));
    assert!(STUDY.contains("Flickable"));
}

#[test]
fn ghost_rows_act_on_the_bare_suggestion_id_and_hide_until_hover() {
    assert!(STUDY.contains("suggestion-id: string,"));
    assert!(STUDY.contains("StudyActions.accept-suggestion(root.entry.suggestion-id);"));
    assert!(STUDY.contains("StudyActions.dismiss-suggestion(root.entry.suggestion-id);"));
    assert_eq!(STUDY.matches("opacity: ta.has-hover || fs.has-focus").count(), 2, "both ghost buttons are hover/focus-only");
    assert!(STUDY.contains("root.entry.summary != \"\""), "the suggested summary is shown");
    assert!(STUDY.contains("root.entry.ideas"), "suggested ideas are shown");
    assert!(STUDY.contains("in-out property <bool> ghosts-visible: true;"), "ghosts start visible");
    assert!(HOST.contains("ghosts_visible || row.kind != RowKind::Ghost"), "the pill filters ghost rows");
}

#[test]
fn panels_wrap_and_stack_at_narrow_widths() {
    assert!(STUDY.contains("if root.width >= 900px : HorizontalLayout"), "panels stack below 900px");
    assert!(STUDY.contains("if root.width < 900px : VerticalLayout"));
    assert!(STUDY.contains("min-width: 300px;"), "the topic column can shrink");
    assert!(STUDY.contains("preferred-width: 380px;"), "and has a design-width preference");
    assert!(STUDY.contains("flex-wrap: wrap;"), "the action row wraps instead of clipping");
    // The grid computes its rows from the viewport width, not count / 4.
    assert!(!STUDY.contains("/ 4.0"), "hard-coded four-column height returned");
    assert!(STUDY.contains("Math.floor((root.width - 60px) / 274px)"));
    for width in [640.0_f32, 1440.0] {
        let columns = ((width - 60.0) / 274.0).floor().max(1.0);
        let rows = (12.0 / columns).ceil();
        assert!(columns >= 1.0 && rows >= 1.0, "geometry at {width}px");
        assert!(columns * 274.0 <= width + 60.0, "columns fit at {width}px");
    }
}

#[test]
fn reader_scrolls_from_layout_and_resets_on_file_change() {
    assert!(STUDY.contains("content-height: Math.max(root.height - 66px, reader-content.preferred-height + 40px);"), "height comes from layout, not a flat run estimate");
    assert!(STUDY.contains("content-y: StudyState.reader-viewport-y;"));
    assert!(STUDY.contains("animate content-y {"));
    assert!(STUDY.contains("duration: ThemeTokens.base;"), "scrolling uses the theme motion token");
    assert_eq!(HOST.matches("set_reader_viewport_y(0.0)").count(), 4, "viewport resets on subject, file, back and link navigation");
    assert!(STUDY.contains("for span in StudyState.inline-spans"), "inline marks are separate styled runs");
    assert!(STUDY.contains("StudyActions.open-link(span.href)"), "link runs are clickable");
    assert!(STUDY.contains("background: ThemeTokens.ring;"), "link runs are underlined");
}

#[test]
fn every_interactive_row_is_keyboard_reachable() {
    for snippet in [
        "component SubjectCard", "component FileLine", "component TopicLine", "component GhostRow",
    ] {
        let start = STUDY.find(snippet).unwrap();
        let section = &STUDY[start..start + 4000];
        assert!(section.contains("FocusScope"), "{snippet} has no focus scope");
        assert!(section.contains("key-pressed(event)"), "{snippet} has no key handler");
        assert!(section.contains("Key.Return") || section.contains("Key.Delete"), "{snippet} cannot be activated by keyboard");
    }
    assert!(STUDY.contains("Key.UpArrow") && STUDY.contains("Key.DownArrow"), "the tree has arrow navigation");
    assert!(STUDY.contains("enabled: root.page-active"), "hidden pages disable their focus scopes");
}

#[test]
fn snapshots_carry_no_fixture_specific_note_pages() {
    assert!(!MODEL.contains("mat_md_guide"), "fixture pages must be fetched per material instead");
    assert!(!HOST.contains("mat_md_guide"), "the host no longer hardcodes the fixture note");
}
