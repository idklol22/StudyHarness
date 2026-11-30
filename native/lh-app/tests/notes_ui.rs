//! Static checks for the T177 notes editor and PDF viewer surfaces: the new
//! UI stays in its own files, the shell gets only plug-in lines, and neither
//! surface paints a loading state.

const NOTES: &str = include_str!("../ui/notes.slint");
const PDF: &str = include_str!("../ui/pdf.slint");
const APP: &str = include_str!("../ui/app.slint");
const STUDY: &str = include_str!("../ui/study.slint");
const MAIN: &str = include_str!("../src/main.rs");
const HOST: &str = include_str!("../src/notes.rs");
const PDF_HOST: &str = include_str!("../src/pdf_view.rs");
const EDITOR: &str = include_str!("../../lh-md/src/editor.rs");

#[test]
fn editor_and_viewer_live_in_their_own_slint_files() {
    assert!(NOTES.contains("export component NotesEditor"));
    assert!(NOTES.contains("export component NoteDialog"));
    assert!(NOTES.contains("export component NoteFileTools"));
    assert!(NOTES.contains("TextEdit {"), "raw Markdown is edited in a TextEdit");
    assert!(PDF.contains("export component PdfViewer"));
    assert!(PDF.contains("Text { text: \"PDF engine missing\" }") || PDF.contains("\"PDF engine missing\""));
}

#[test]
fn the_shell_only_gets_import_and_overlay_lines() {
    assert!(APP.contains("import { NotesEditor, NoteDialog, NotesState } from \"notes.slint\";"));
    assert!(APP.contains("import { PdfViewer, PdfState } from \"pdf.slint\";"));
    assert!(APP.contains("NotesEditor { active: root.page == 1 && NotesState.editing; }"));
    assert!(APP.contains("PdfViewer { active: root.page == 1 && PdfState.open; }"));
    assert!(MAIN.contains("mod notes;") && MAIN.contains("mod pdf_view;"));
    assert!(MAIN.contains("notes::wire(&app);") && MAIN.contains("pdf_view::wire(&app);"));
}

#[test]
fn blocks_are_clickable_and_the_file_tools_are_mounted_once() {
    assert!(STUDY.contains("import { NotesActions, NoteFileTools } from \"notes.slint\";"));
    assert!(STUDY.contains("NotesActions.edit-block(run.block);"));
    assert_eq!(STUDY.matches("NoteFileTools { page-active: root.page-active; }").count(), 1);
    assert!(STUDY.contains("source: string,") && STUDY.contains("block: int,"), "runs carry their raw Markdown");
}

#[test]
fn slash_menu_covers_all_eight_commands() {
    for label in ["Heading", "List", "Task", "Quote", "Code", "Table", "Divider", "Image"] {
        assert!(EDITOR.contains(label), "missing slash command {label}");
    }
    assert!(NOTES.contains("callback run-slash(string);"));
}

#[test]
fn autosave_uses_the_web_route_and_the_safety_guard() {
    assert!(HOST.contains("/api/study/materials/{material_id}/text"), "the web reader's save route");
    assert!(HOST.contains("note_save_decision("));
    assert!(HOST.contains("Duration::from_millis(600)"), "600 ms debounce like the web");
    assert!(HOST.contains("\"action\": \"create\""), "creating a note is an explicit file action, not autosave");
    assert!(HOST.contains("Blank note was not saved"), "empty-overwrite is refused with the web's message");
}

#[test]
fn no_loading_states_anywhere_in_the_new_surfaces() {
    for forbidden in ["Loading…", "Loading...", "skeleton", "Spinner"] {
        assert!(!NOTES.contains(forbidden), "notes.slint shows {forbidden}");
        assert!(!PDF.contains(forbidden), "pdf.slint shows {forbidden}");
    }
    assert!(PDF.contains("Page \" + root.page.number"), "an unrendered page is a labelled tile");
}

#[test]
fn pdf_rendering_is_off_thread_and_bounded() {
    assert!(PDF_HOST.contains("std::thread::Builder::new()"));
    assert!(PDF_HOST.contains("PageCache::<(u32, u32, Vec<u8>)>::new(PAGE_CACHE_CAPACITY)"));
    assert!(PDF_HOST.contains("invoke_from_event_loop"));
    assert!(PDF_HOST.contains("SharedPixelBuffer::<Rgba8Pixel>::clone_from_slice"), "slint images are built on the UI thread");
}
