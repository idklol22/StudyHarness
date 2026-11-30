//! T177 — host side of `ui/notes.slint`.
//!
//! The note text is plain data from the lh-core snapshot (or from the quiet
//! page fetch). Every edit runs through the pure `lh_md::editor` rules, repaints
//! the reader immediately, and autosaves 600 ms later through the same web
//! route. The guard refuses a save before load and a blank overwrite, exactly
//! like `src/core/study-space/note-save.ts`.

use crate::{NotesActions, NotesState, SlashItem};
use lh_md::{
    apply_slash, merge_block, note_save_decision, split_block, split_blocks, wrap_selection, InlineMark, LoadState,
    SaveDecision, SkipReason, SlashCommand,
};
use serde_json::{json, Value};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

struct NoteDoc {
    material_id: String,
    subject_id: String,
    title: String,
    text: String,
    /// Last text known to be on disk — the guard's baseline.
    saved: String,
    load: LoadState,
    explicit_clear: bool,
    edit_block: usize,
    /// Guards a debounced closure from an older edit.
    generation: u64,
}

static DOC: OnceLock<Mutex<Option<NoteDoc>>> = OnceLock::new();

fn doc() -> &'static Mutex<Option<NoteDoc>> {
    DOC.get_or_init(|| Mutex::new(None))
}

fn char_to_byte(text: &str, chars: usize) -> usize {
    text.char_indices().nth(chars).map(|(index, _)| index).unwrap_or(text.len())
}

fn byte_to_char(text: &str, bytes: usize) -> usize {
    text[..bytes.min(text.len())].chars().count()
}

fn block_at(text: &str, byte: usize) -> usize {
    let blocks = split_blocks(text);
    blocks
        .iter()
        .position(|block| byte >= block.start && byte < block.end)
        .unwrap_or_else(|| blocks.len().saturating_sub(1))
}

fn set_slash_items(app: &crate::App, query: &str) {
    let needle = query.trim().trim_start_matches('/');
    let items: Vec<SlashItem> = SlashCommand::ALL
        .into_iter()
        .filter(|command| needle.is_empty() || command.label().to_ascii_lowercase().starts_with(&needle.to_ascii_lowercase()))
        .map(|command| SlashItem { command: command.label().into(), label: command.label().into() })
        .collect();
    app.global::<NotesState>().set_slash_items(ModelRc::new(VecModel::from(items)));
}

/// Paint a new document from a snapshot/page fetch. `loaded` is false only
/// when a file was opened with no cached text and its fetch is still in flight.
pub fn open(app: &crate::App, material_id: &str, text: &str, loaded: bool) {
    let subject_id = crate::study::selected_subject_id().unwrap_or_default();
    let title = crate::study::selected_material().map(|m| m.file_name).unwrap_or_else(|| material_id.to_string());
    *doc().lock().unwrap() = Some(NoteDoc {
        material_id: material_id.to_string(),
        subject_id,
        title: title.clone(),
        text: text.to_string(),
        saved: text.to_string(),
        load: if loaded { LoadState::Ready } else { LoadState::Loading },
        explicit_clear: false,
        edit_block: 0,
        generation: 0,
    });
    let global = app.global::<NotesState>();
    global.set_title(title.into());
    global.set_draft(text.into());
    global.set_draft_length(text.chars().count() as i32);
    global.set_editing(false);
    global.set_status(String::new().into());
}

/// The quiet page fetch resolved: promote to Ready and keep the user's edits
/// if they typed while the fetch was in flight (the web does the same).
pub fn loaded(app: &crate::App, fetched: &str) {
    let mut guard = doc().lock().unwrap();
    let Some(current) = guard.as_mut() else { return };
    if current.load == LoadState::Ready {
        return;
    }
    if current.text.trim().is_empty() || current.text == current.saved {
        current.text = fetched.to_string();
        current.saved = fetched.to_string();
        app.global::<NotesState>().set_draft(fetched.into());
        app.global::<NotesState>().set_draft_length(fetched.chars().count() as i32);
    }
    current.load = LoadState::Ready;
}

fn set_editor_text(app: &crate::App, text: String, cursor: usize, select_to: Option<usize>) {
    let mut guard = doc().lock().unwrap();
    if let Some(current) = guard.as_mut() {
        current.text = text.clone();
    }
    drop(guard);
    let global = app.global::<NotesState>();
    global.set_draft(text.clone().into());
    global.set_draft_length(text.chars().count() as i32);
    let focus = byte_to_char(&text, cursor) as i32;
    let anchor = select_to.map(|at| byte_to_char(&text, at) as i32).unwrap_or(focus);
    global.set_selection_anchor(anchor);
    global.set_selection_focus(focus);
    global.set_has_selection(anchor != focus);
    crate::study::set_note_text(app, &text);
    // The caret is applied from the UI thread once the TextEdit has the new
    // text; the editor's public function lives in its own component tree.
    let weak = app.as_weak();
    let _ = slint::invoke_from_event_loop(move || {
        if let Some(app) = weak.upgrade() {
            let g = app.global::<NotesState>();
            g.set_selection_anchor(anchor);
            g.set_selection_focus(focus);
        }
    });
}

fn begin(app: &crate::App, block: usize) {
    let mut guard = doc().lock().unwrap();
    let Some(current) = guard.as_mut() else { return };
    current.edit_block = block;
    current.generation = current.generation.wrapping_add(1);
    let (title, text) = (current.title.clone(), current.text.clone());
    drop(guard);
    let global = app.global::<NotesState>();
    global.set_editing(true);
    global.set_title(title.into());
    global.set_draft(text.clone().into());
    global.set_draft_length(text.chars().count() as i32);
    global.set_status(String::new().into());
    global.set_edit_block(block as i32);
    global.set_selection_anchor(0);
    global.set_selection_focus(0);
    global.set_has_selection(false);
    global.set_slash_open(false);
    set_slash_items(app, "/");
}

fn schedule_save(app: &crate::App) {
    let mut guard = doc().lock().unwrap();
    let Some(current) = guard.as_mut() else { return };
    current.generation = current.generation.wrapping_add(1);
    let generation = current.generation;
    drop(guard);
    let weak = app.as_weak();
    slint::Timer::single_shot(Duration::from_millis(600), move || {
        if let Some(app) = weak.upgrade() {
            save(&app, generation);
        }
    });
}

/// Decide and POST one write. A refusal never leaves the UI.
fn save(app: &crate::App, generation: u64) {
    let snapshot = {
        let guard = doc().lock().unwrap();
        let Some(current) = guard.as_ref() else { return };
        if current.generation != generation {
            return;
        }
        (current.load, current.saved.clone(), current.text.clone(), current.explicit_clear, current.material_id.clone())
    };
    let (load, saved, next, explicit_clear, material_id) = snapshot;
    let decision = note_save_decision(load, &saved, &next, explicit_clear);
    let global = app.global::<NotesState>();
    match decision {
        SaveDecision::Skip(SkipReason::Loading) => {
            global.set_status("Waiting for the note text before saving.".into());
            return;
        }
        SaveDecision::Skip(SkipReason::EmptyOverwrite) => {
            global.set_status("Blank note was not saved — select all and delete to clear it.".into());
            return;
        }
        SaveDecision::Save { undo } => {
            global.set_status("Saving…".into());
            let weak = app.as_weak();
            crate::study::post(
                &format!("/api/study/materials/{material_id}/text"),
                json!({ "text": next }),
                move |result| {
                    let _ = slint::invoke_from_event_loop(move || {
                        let Some(app) = weak.upgrade() else { return };
                        let mut guard = doc().lock().unwrap();
                        let Some(current) = guard.as_mut() else { return };
                        let status = match result {
                            Ok(value) if value.get("error").is_none() => {
                                current.saved = current.text.clone();
                                current.explicit_clear = false;
                                if let Some(library) = value.get("library") {
                                    crate::study::update_snapshot(|snapshot| snapshot.set("/api/study/library", library.clone()));
                                }
                                if undo.is_some() { "Cleared".to_string() } else { "Saved".to_string() }
                            }
                            Ok(value) => {
                                let message = value.get("error").and_then(Value::as_str).unwrap_or("Save failed.").to_string();
                                current.text = current.saved.clone();
                                message
                            }
                            Err(_error) => {
                                current.text = current.saved.clone();
                                return; // keep the previous text on screen
                            }
                        };
                        drop(guard);
                        let text = doc().lock().unwrap().as_ref().map(|current| current.text.clone()).unwrap_or_default();
                        app.global::<NotesState>().set_draft(text.clone().into());
                        app.global::<NotesState>().set_draft_length(text.chars().count() as i32);
                        crate::study::set_note_text(&app, &text);
                        app.global::<NotesState>().set_status(status.into());
                    });
                },
            );
        }
    }
}

/// Register every notes callback. `app.slint` imports only the editor/dialog.
pub fn wire(app: &crate::App) {
    let actions = app.global::<NotesActions>();

    let weak = app.as_weak();
    actions.on_edit_block(move |block| {
        if let Some(app) = weak.upgrade() {
            begin(&app, block as usize);
        }
    });
    let weak = app.as_weak();
    actions.on_begin_edit(move || {
        if let Some(app) = weak.upgrade() {
            begin(&app, 0);
        }
    });
    let weak = app.as_weak();
    actions.on_leave_edit(move || {
        let Some(app) = weak.upgrade() else { return };
        let generation = doc().lock().unwrap().as_ref().map(|current| current.generation).unwrap_or(0);
        save(&app, generation);
        app.global::<NotesState>().set_editing(false);
        app.global::<NotesState>().set_slash_open(false);
    });
    let weak = app.as_weak();
    actions.on_draft_changed(move |text| {
        let Some(app) = weak.upgrade() else { return };
        let text = text.to_string();
        {
            let mut guard = doc().lock().unwrap();
            let Some(current) = guard.as_mut() else { return };
            current.text = text.clone();
        }
        app.global::<NotesState>().set_draft_length(text.chars().count() as i32);
        crate::study::set_note_text(&app, &text);
        schedule_save(&app);
    });
    actions.on_is_wrap_key(|key| InlineMark::from_key(&key).is_some());

    let weak = app.as_weak();
    actions.on_note_key(move |key, cursor, anchor, has_selection| {
        let Some(app) = weak.upgrade() else { return };
        let key = key.to_string();
        if key == "select-all" {
            let mut guard = doc().lock().unwrap();
            if let Some(current) = guard.as_mut() {
                current.explicit_clear = false;
            }
            return;
        }
        let snapshot = {
            let guard = doc().lock().unwrap();
            let Some(current) = guard.as_ref() else { return };
            (current.text.clone(), current.edit_block, current.load)
        };
        let (text, edit_block, load) = snapshot;
        let cursor_byte = char_to_byte(&text, cursor.max(0) as usize);
        let anchor_byte = char_to_byte(&text, anchor.max(0) as usize);
        let (start, end) = (cursor_byte.min(anchor_byte), cursor_byte.max(anchor_byte));

        if key == "Return" {
            let target = block_at(&text, cursor_byte);
            if let Some(result) = split_block(&split_blocks(&text), target, cursor_byte - split_blocks(&text)[target].start) {
                {
                    let mut guard = doc().lock().unwrap();
                    if let Some(current) = guard.as_mut() {
                        current.edit_block = target + 1;
                    }
                }
                set_editor_text(&app, result.text, result.cursor, None);
                schedule_save(&app);
            }
            return;
        }
        if key == "Backspace" {
            if has_selection && start == 0 && end == text.len() {
                // A deliberate select-all + delete: the web allows this to
                // write an empty note but keeps the old text as an undo.
                let mut guard = doc().lock().unwrap();
                if let Some(current) = guard.as_mut() {
                    current.explicit_clear = true;
                }
                drop(guard);
                set_editor_text(&app, String::new(), 0, None);
                schedule_save(&app);
                return;
            }
            if cursor == 0 && anchor == 0 && edit_block > 0 {
                if let Some(result) = merge_block(&split_blocks(&text), edit_block) {
                    {
                        let mut guard = doc().lock().unwrap();
                        if let Some(current) = guard.as_mut() {
                            current.edit_block = edit_block - 1;
                        }
                    }
                    set_editor_text(&app, result.text, result.cursor, None);
                    schedule_save(&app);
                }
            }
            return;
        }
        if let Some(mark) = InlineMark::from_key(&key) {
            if load != LoadState::Ready {
                app.global::<NotesState>().set_status("Waiting for the note text before saving.".into());
            }
            let wrapped = wrap_selection(&text, start, end, mark);
            set_editor_text(&app, wrapped.text, wrapped.end, Some(wrapped.start));
            schedule_save(&app);
        }
    });

    let weak = app.as_weak();
    actions.on_filter_slash(move |query| {
        if let Some(app) = weak.upgrade() {
            set_slash_items(&app, &query);
        }
    });
    let weak = app.as_weak();
    actions.on_run_slash(move |label| {
        let Some(app) = weak.upgrade() else { return };
        let command = SlashCommand::ALL.into_iter().find(|command| command.label() == label.as_str());
        let Some(command) = command else { return };
        let (text, edit_block) = {
            let guard = doc().lock().unwrap();
            let Some(current) = guard.as_ref() else { return };
            (current.text.clone(), current.edit_block)
        };
        if let Some(result) = apply_slash(&split_blocks(&text), edit_block, command) {
            set_editor_text(&app, result.text, result.cursor, None);
            app.global::<NotesState>().set_slash_open(false);
            schedule_save(&app);
        }
    });

    let weak = app.as_weak();
    actions.on_file_action(move |kind| {
        let Some(app) = weak.upgrade() else { return };
        let global = app.global::<NotesState>();
        match kind.as_str() {
            "new" => {
                global.set_dialog_mode("new".into());
                global.set_dialog_value("New note".into());
                global.set_dialog_message(String::new().into());
            }
            "rename" => {
                let title = doc().lock().unwrap().as_ref().map(|current| current.title.clone()).unwrap_or_default();
                global.set_dialog_mode("rename".into());
                global.set_dialog_value(title.into());
                global.set_dialog_message(String::new().into());
            }
            "delete" => {
                global.set_dialog_mode("delete".into());
                global.set_dialog_value(String::new().into());
                global.set_dialog_message(String::new().into());
            }
            _ => {}
        }
    });
    actions.on_dialog_cancel(|| {});
    let weak = app.as_weak();
    actions.on_dialog_confirm(move |value| {
        if let Some(app) = weak.upgrade() {
            file_action(&app, &value.to_string());
        }
    });
}

fn file_action(app: &crate::App, value: &str) {
    let global = app.global::<NotesState>();
    let mode = global.get_dialog_mode().to_string();
    let subject_id = doc()
        .lock()
        .unwrap()
        .as_ref()
        .map(|current| current.subject_id.clone())
        .filter(|id| !id.is_empty())
        .or_else(crate::study::selected_subject_id)
        .unwrap_or_default();
    let (path, body) = match mode.as_str() {
        "new" => {
            let name = sanitize_name(value);
            (
                "/api/study/note".to_string(),
                json!({
                    "action": "create", "subjectId": subject_id, "name": name,
                    "subject": subject_id,
                    "text": format!("# {name}\n"),
                }),
            )
        }
        "rename" => {
            let Some(material) = crate::study::selected_material() else { return };
            (
                "/api/study/library".to_string(),
                json!({"action": "set-meta", "id": material.id, "meta": {"title": sanitize_name(value)}}),
            )
        }
        "delete" => {
            let Some(material) = crate::study::selected_material() else { return };
            (
                "/api/study/library".to_string(),
                json!({"action": "remove-material", "id": material.id}),
            )
        }
        _ => return,
    };
    let weak = app.as_weak();
    crate::study::post(&path, body, move |result| {
        let _ = slint::invoke_from_event_loop(move || {
            let Some(app) = weak.upgrade() else { return };
            let global = app.global::<NotesState>();
            match result {
                Ok(value) if value.get("error").is_none() => {
                    if let Some(library) = value.get("library") {
                        crate::study::adopt_library(&app, &value);
                        let _ = library;
                    }
                    global.set_dialog_mode(String::new().into());
                    if mode == "new" {
                        if let Some(id) = value.get("material").and_then(|m| m.get("id")).and_then(Value::as_str) {
                            crate::study::open_material(&app, id);
                        }
                    } else if mode == "delete" {
                        crate::study::leave_reader(&app);
                    }
                }
                Ok(value) => {
                    global.set_dialog_message(
                        value.get("error").and_then(Value::as_str).unwrap_or("Could not change the note.").into(),
                    );
                }
                Err(error) => global.set_dialog_message(SharedString::from(format!("Could not change the note: {error}"))),
            }
        });
    });
}

/// The web's `sanitizeNoteName`: a safe, single-line name stem.
fn sanitize_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { ' ' } else { ch })
        .filter(|ch| !ch.is_control())
        .collect();
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let cleaned = if cleaned.is_empty() { "New note" } else { &cleaned };
    cleaned.chars().take(90).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn char_offsets_map_to_byte_offsets_across_multibyte_text() {
        let text = "αβ note";
        assert_eq!(char_to_byte(text, 0), 0);
        assert_eq!(char_to_byte(text, 2), 4);
        assert_eq!(byte_to_char(text, 4), 2);
        assert_eq!(char_to_byte(text, 99), text.len());
    }

    #[test]
    fn the_block_under_the_caret_is_the_one_that_gets_split() {
        let text = "first\n\nsecond third\n\nlast";
        let blocks = split_blocks(text);
        assert_eq!(blocks.len(), 3);
        assert_eq!(block_at(text, blocks[1].start + 1), 1);
        assert_eq!(block_at(text, blocks[2].end - 1), 2);
    }

    #[test]
    fn join_uses_one_blank_line_between_editor_blocks() {
        assert_eq!(split_blocks(&format!("one{}two", lh_md::BLOCK_SEPARATOR)).len(), 2);
    }

    #[test]
    fn guard_is_the_single_decision_point_for_writes() {
        assert_eq!(
            note_save_decision(LoadState::Loading, "old", "new", false),
            SaveDecision::Skip(SkipReason::Loading),
        );
        assert_eq!(
            note_save_decision(LoadState::Ready, "old", "", false),
            SaveDecision::Skip(SkipReason::EmptyOverwrite),
        );
    }

    #[test]
    fn sanitize_keeps_names_single_line_and_safe() {
        assert_eq!(sanitize_name("  A/B:C  "), "A B C");
        assert_eq!(sanitize_name(""), "New note");
        assert_eq!(sanitize_name(&"x".repeat(200)).len(), 90);
    }
}
