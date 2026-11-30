//! T173 — the host side of `ui/study.slint`.
//!
//! The snapshot is pushed into the Slint globals synchronously before the
//! first frame; suggestion actions paint optimistically and either commit the
//! sidecar's library or roll back. No spinner or skeleton is ever shown.

use crate::{FileRowUi, LinkChipUi, MdRunUi, StudyActions, StudyState, SubjectTile, TopicRowUi};
use lh_client::SidecarClient;
use lh_core::Snapshot;
use lh_md::{Attachment, Block, Span};
use lh_study::{
    file_kind, is_markdown, link_label, material_of, subject, subject_files, topic_rows,
    Action, Library, Optimistic, StudyLink, TopicRow,
};
use serde_json::{json, Value};
use slint::{ComponentHandle, ModelRc, VecModel, Weak};
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use tokio::runtime::Handle;

#[derive(Clone)]
struct Bridge {
    client: SidecarClient,
    handle: Handle,
}

static BRIDGE: OnceLock<Mutex<Option<Bridge>>> = OnceLock::new();
static STATE: OnceLock<Mutex<UiState>> = OnceLock::new();

/// Called on the Tokio thread once the supervisor exists; callbacks from the
/// UI thread spawn their POSTs onto this handle.
pub fn install_client(client: SidecarClient, handle: Handle) {
    *BRIDGE.get_or_init(|| Mutex::new(None)).lock().unwrap() = Some(Bridge { client, handle });
}

/// Slint's `Image` is not `Send`, so the state keeps plain data and converts
/// to generated structs only on the UI thread inside `rebuild`.
#[derive(Clone, Default)]
struct RunData {
    kind: String,
    text: String,
    level: i32,
    bold: bool,
    italic: bool,
    code: bool,
    link: bool,
    src: String,
}

#[derive(Default)]
struct UiState {
    snapshot: Snapshot,
    library: Library,
    links: Vec<StudyLink>,
    attachments: Vec<Attachment>,
    selected_subject: Option<String>,
    selected_file: Option<String>,
    in_subject: bool,
    in_reader: bool,
    reader_title: String,
    md_runs: Vec<RunData>,
    reader_height: f32,
    expanded: HashSet<String>,
    ghosts_visible: bool,
    busy: bool,
    pending: Option<(Optimistic, Action)>,
    message: String,
}

fn state() -> &'static Mutex<UiState> {
    STATE.get_or_init(|| Mutex::new(UiState::default()))
}

/// Snapshot → models. Called before `run()` and again after the quiet refresh.
pub fn apply_snapshot(app: &crate::App, snapshot: &Snapshot) {
    let library = Library::from_json(snapshot.get("/api/study/library"));
    let links = lh_study::links_from_json(snapshot.get("/api/study/links"));
    let attachments = lh_study::attachments_from_json(snapshot.get("/api/note-attachments"))
        .into_iter()
        .map(|item| Attachment { name: item.name, url: item.url })
        .collect();
    let mut ui = state().lock().unwrap();
    ui.snapshot = snapshot.clone();
    ui.library = library;
    ui.links = links;
    ui.attachments = attachments;
    if ui.selected_subject.as_deref().is_some_and(|id| subject(&ui.library, id).is_none()) {
        ui.selected_subject = None;
        ui.in_subject = false;
        ui.in_reader = false;
    }
    rebuild(app, &ui);
}

/// Register every UI callback. `app.slint` only imports `StudyPage`, so the
/// shell itself needs no further wiring.
pub fn wire(app: &crate::App) {
    let actions = app.global::<StudyActions>();

    let weak = app.as_weak();
    actions.on_open_subject(move |id| {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        ui.selected_subject = Some(id.into());
        ui.selected_file = None;
        ui.in_subject = true;
        ui.in_reader = false;
        ui.message.clear();
        rebuild(&app, &ui);
    });

    let weak = app.as_weak();
    actions.on_open_file(move |id| {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        let Some(material) = material_of(&ui.library, &id).cloned() else { return };
        if !is_markdown(&material) {
            ui.message = "Only Markdown notes open in the reader in this lane.".into();
            rebuild(&app, &ui);
            return;
        }
        let text = cached_note_text(&ui.snapshot, &material);
        let (runs, height) = markdown_runs(&text, &ui.attachments);
        ui.selected_file = Some(id.into());
        ui.reader_title = material.file_name.clone();
        ui.md_runs = runs;
        ui.reader_height = height;
        ui.message.clear();
        ui.in_reader = true;
        rebuild(&app, &ui);
    });

    let weak = app.as_weak();
    actions.on_back(move || {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        if ui.in_reader {
            ui.in_reader = false;
        } else {
            ui.in_subject = false;
            ui.selected_subject = None;
            ui.selected_file = None;
        }
        rebuild(&app, &ui);
    });

    let weak = app.as_weak();
    actions.on_toggle_topic(move |id| {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        let id = id.to_string();
        if !ui.expanded.remove(&id) {
            ui.expanded.insert(id);
        }
        rebuild(&app, &ui);
    });

    let weak = app.as_weak();
    actions.on_toggle_ghosts(move || {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        ui.ghosts_visible = !ui.ghosts_visible;
        rebuild(&app, &ui);
    });

    let weak = app.as_weak();
    actions.on_accept_suggestion(move |id| {
        if let Some(app) = weak.upgrade() {
            perform(&app, Action::Accept { id: id.into() });
        }
    });
    let weak = app.as_weak();
    actions.on_dismiss_suggestion(move |id| {
        if let Some(app) = weak.upgrade() {
            perform(&app, Action::Dismiss { id: id.into() });
        }
    });
    let weak = app.as_weak();
    actions.on_accept_all(move || {
        if let Some(app) = weak.upgrade() {
            let subject_id = state().lock().unwrap().selected_subject.clone();
            perform(&app, Action::AcceptAll { subject_id });
        }
    });
    let weak = app.as_weak();
    actions.on_dismiss_all(move || {
        if let Some(app) = weak.upgrade() {
            let subject_id = state().lock().unwrap().selected_subject.clone();
            perform(&app, Action::DismissAll { subject_id });
        }
    });
}

fn cached_note_text(snapshot: &Snapshot, material: &lh_study::Material) -> String {
    (1..=material.page_count.max(1))
        .filter_map(|page| snapshot.get(&format!("/api/study/pages/{}/{}?format=text", material.id, page)))
        .filter_map(|value| value.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Flatten parsed blocks to the one-model-per-kind shape Slint renders. Inline
/// marks stay on the spans in lh-md; a paragraph is rendered as one styled
/// line here (code/link marks are reflected in the typeface and colour).
fn markdown_runs(text: &str, attachments: &[Attachment]) -> (Vec<RunData>, f32) {
    let mut runs = Vec::new();
    for block in lh_md::parse_with(text, attachments) {
        match block {
            Block::Heading { level, spans } => runs.push(run("heading", spans_text(&spans), level as i32)),
            Block::Paragraph { spans } => {
                let mut run = run("paragraph", spans_text(&spans), 0);
                apply_marks(&mut run, &spans);
                runs.push(run);
            }
            Block::Quote { spans } => runs.push(run("quote", format!("“ {} ”", spans_text(&spans)), 0)),
            Block::Code { text, .. } => runs.push(run("code", text, 0)),
            Block::Table { headers, rows } => {
                let mut lines = vec![headers.join(" | ")];
                lines.extend(rows.into_iter().map(|row| row.join(" | ")));
                runs.push(run("table", lines.join("\n"), 0));
            }
            Block::Image { src, alt } => {
                let mut run = run("image", alt, 0);
                run.src = src;
                runs.push(run);
            }
            Block::Audio { src, name } => {
                let mut run = run("audio", name, 0);
                run.src = src;
                runs.push(run);
            }
            Block::Rule => runs.push(run("rule", String::new(), 0)),
            Block::List { ordered, items } => flatten_items(&items, ordered, 0, &mut runs),
        }
    }
    let height = runs
        .iter()
        .map(|run| match run.kind.as_str() {
            "code" | "table" | "image" => 80.0,
            "audio" => 52.0,
            _ => 30.0,
        })
        .sum::<f32>()
        + 60.0;
    (runs, height)
}

fn flatten_items(items: &[lh_md::ListItem], ordered: bool, depth: i32, out: &mut Vec<RunData>) {
    for (index, item) in items.iter().enumerate() {
        let prefix: String = match item.checked {
            Some(true) => "☑ ".into(),
            Some(false) => "☐ ".into(),
            None if ordered && depth == 0 => format!("{}. ", index + 1),
            None => "• ".into(),
        };
        let kind = match item.checked {
            Some(true) => "task-done",
            Some(false) => "task-open",
            None => "list",
        };
        let mut item_run = run(kind, format!("{}{}{}", "  ".repeat(depth as usize), prefix, spans_text(&item.spans)), depth);
        apply_marks(&mut item_run, &item.spans);
        out.push(item_run);
        for child in &item.children {
            match child {
                Block::List { ordered, items } => flatten_items(items, *ordered, depth + 1, out),
                other => out.push(run("list", format!("{}  {}", "  ".repeat(depth as usize), other.plain_text()), depth + 1)),
            }
        }
    }
}

fn apply_marks(run: &mut RunData, spans: &[Span]) {
    if spans.is_empty() {
        return;
    }
    run.bold = spans.iter().all(|span| span.style.bold);
    run.italic = spans.iter().all(|span| span.style.italic);
    run.code = spans.iter().all(|span| span.style.code);
    run.link = spans.iter().any(|span| span.href.is_some());
}

fn spans_text(spans: &[Span]) -> String {
    spans.iter().map(|span| span.text.as_str()).collect()
}

fn run(kind: &str, text: String, level: i32) -> RunData {
    RunData { kind: kind.into(), text, level, bold: false, italic: false, code: false, link: false, src: String::new() }
}

fn to_ui_run(data: &RunData) -> MdRunUi {
    MdRunUi {
        kind: data.kind.clone().into(),
        text: data.text.clone().into(),
        level: data.level,
        bold: data.bold,
        italic: data.italic,
        code: data.code,
        link: data.link,
        src: if data.src.is_empty() {
            slint::Image::default()
        } else {
            slint::Image::load_from_path(Path::new(&data.src)).unwrap_or_default()
        },
    }
}

/// Only rows whose ancestors are expanded are handed to Slint; the disclosure
/// state lives here so the tree needs no set type in `.slint`.
fn visible_rows(rows: &[TopicRow], expanded: &HashSet<String>) -> Vec<TopicRowUi> {
    let by_id: std::collections::HashMap<&str, &TopicRow> = rows.iter().map(|row| (row.id.as_str(), row)).collect();
    rows.iter()
        .filter(|row| {
            let mut parent = row.parent_id.as_deref();
            let mut seen = HashSet::new();
            while let Some(id) = parent {
                if !seen.insert(id) || !expanded.contains(id) {
                    return false;
                }
                parent = by_id.get(id).and_then(|row| row.parent_id.as_deref());
            }
            true
        })
        .map(|row| TopicRowUi {
            id: row.id.clone().into(),
            name: row.name.clone().into(),
            depth: row.depth as i32,
            kind: if row.kind == lh_study::RowKind::Ghost { "ghost" } else { "topic" }.into(),
            reason: row.reason.clone().into(),
            link: row.link_chip.clone().into(),
            promoted: row.promoted_from.clone().into(),
            expanded: expanded.contains(&row.id),
            has_children: rows.iter().any(|other| other.parent_id.as_deref() == Some(row.id.as_str())),
        })
        .collect()
}

fn rebuild(app: &crate::App, ui: &UiState) {
    let global = app.global::<StudyState>();

    let tiles: Vec<SubjectTile> = ui
        .library
        .subjects
        .iter()
        .map(|item| {
            let files = subject_files(&ui.library, &item.id);
            let topics = ui.library.topics.iter().filter(|topic| topic.subject_id == item.id).count();
            let hue = (item.color.unwrap_or(210.0) as f32).rem_euclid(360.0);
            SubjectTile {
                id: item.id.clone().into(),
                name: item.name.clone().into(),
                meta: format!("{} file{}", files.len(), if files.len() == 1 { "" } else { "s" }).into(),
                topics: format!("{} topic{}", topics, if topics == 1 { "" } else { "s" }).into(),
                dot: slint::Color::from_hsva(hue, 0.55, 0.88, 1.0),
            }
        })
        .collect();
    global.set_subjects(ModelRc::new(VecModel::from(tiles)));

    let selected = ui.selected_subject.as_deref().unwrap_or("");
    let rows = if selected.is_empty() { Vec::new() } else { topic_rows(&ui.library, selected) };
    global.set_topic_rows(ModelRc::new(VecModel::from(visible_rows(&rows, &ui.expanded))));

    let file_rows: Vec<FileRowUi> = if selected.is_empty() {
        Vec::new()
    } else {
        subject_files(&ui.library, selected)
            .into_iter()
            .map(|file| {
                let meta = if let Some(phone) = &file.phone {
                    match phone.duration_sec {
                        Some(seconds) => format!("audio · {}s", seconds.round() as i64),
                        None => "audio".into(),
                    }
                } else {
                    format!("{} page{} · {} KB", file.page_count, if file.page_count == 1 { "" } else { "s" }, file.bytes / 1024)
                };
                FileRowUi {
                    id: file.id.clone().into(),
                    name: file.file_name.clone().into(),
                    kind: file_kind(file).into(),
                    meta: meta.into(),
                }
            })
            .collect()
    };
    global.set_files(ModelRc::new(VecModel::from(file_rows)));

    let mut chips: Vec<String> = ui
        .links
        .iter()
        .filter(|link| link.relation == "same")
        .filter_map(|link| link_label(&ui.library, &link.b).or_else(|| link_label(&ui.library, &link.a)))
        .collect();
    chips.sort();
    chips.dedup();
    global.set_link_chips(ModelRc::new(VecModel::from(
        chips.into_iter().map(|label| LinkChipUi { label: label.into() }).collect::<Vec<_>>(),
    )));

    let runs: Vec<MdRunUi> = ui.md_runs.iter().map(to_ui_run).collect();
    global.set_md_runs(ModelRc::new(VecModel::from(runs)));
    global.set_title(subject(&ui.library, selected).map(|s| s.name.clone()).unwrap_or_default().into());
    global.set_subject_meta(format!(
        "{} topic · {} file",
        ui.library.topics.iter().filter(|t| t.subject_id == selected).count(),
        subject_files(&ui.library, selected).len()
    ).into());
    global.set_file_meta(format!("{} file{}", file_count(ui, selected), if file_count(ui, selected) == 1 { "" } else { "s" }).into());
    global.set_reader_title(ui.reader_title.clone().into());
    let suggestions = ui
        .library
        .suggestions
        .iter()
        .filter(|suggestion| lh_study::material_of(&ui.library, &suggestion.material_id).is_some_and(|m| m.scope.subject_id == selected))
        .count();
    global.set_suggestions_label(if suggestions == 0 {
        String::new().into()
    } else {
        format!("{} suggestion{}", suggestions, if suggestions == 1 { "" } else { "s" }).into()
    });
    global.set_message(ui.message.clone().into());
    global.set_in_subject(ui.in_subject);
    global.set_in_reader(ui.in_reader);
    global.set_ghosts_visible(ui.ghosts_visible);
    global.set_busy(ui.busy);
    global.set_reader_height(ui.reader_height);
}

fn file_count(ui: &UiState, subject_id: &str) -> usize {
    subject_files(&ui.library, subject_id).len()
}

fn perform(app: &crate::App, action: Action) {
    let body = action_body(&action);
    let mut ui = state().lock().unwrap();
    match lh_study::optimistic(&ui.library, &action) {
        Ok(pending) => {
            ui.library = pending.proposed.clone();
            ui.pending = Some((pending, action));
            ui.busy = true;
            ui.message.clear();
            rebuild(app, &ui);
        }
        Err(error) => {
            ui.message = error;
            rebuild(app, &ui);
        }
    }
    drop(ui);
    post(body, app.as_weak());
}

fn action_body(action: &Action) -> Value {
    match action {
        Action::Accept { id } => json!({"action": "accept-suggestion", "id": id}),
        Action::Dismiss { id } => json!({"action": "dismiss-suggestion", "id": id}),
        Action::AcceptAll { subject_id } => json!({"action": "accept-all-suggestions", "subjectId": subject_id}),
        Action::DismissAll { subject_id } => json!({"action": "dismiss-all-suggestions", "subjectId": subject_id}),
    }
}

fn post(body: Value, weak: Weak<crate::App>) {
    let bridge = BRIDGE.get().and_then(|slot| slot.lock().unwrap().clone());
    let Some(bridge) = bridge else {
        rollback(weak, "The sidecar is not ready; the change was undone.");
        return;
    };
    bridge.handle.spawn(async move {
        let result = bridge.client.post_json::<Value, Value>("/api/study/library", &body).await;
        let _ = slint::invoke_from_event_loop(move || {
            if let Some(app) = weak.upgrade() {
                settle(&app, result);
            }
        });
    });
}

fn settle(app: &crate::App, result: Result<Value, lh_client::Error>) {
    let mut ui = state().lock().unwrap();
    ui.busy = false;
    match result {
        Ok(value) if value.get("error").is_none() => {
            if let Some(library) = value.get("library") {
                let next = Library::from_json(Some(library));
                ui.snapshot.set("/api/study/library", library.clone());
                ui.snapshot.stamp();
                let _ = ui.snapshot.write_atomic(&lh_core::data_dir());
                ui.library = next;
            }
            ui.pending = None;
            ui.message.clear();
        }
        Ok(value) => {
            ui.message = value.get("error").and_then(Value::as_str).unwrap_or("That change did not work.").into();
            rollback_in(&mut ui);
        }
        Err(error) => {
            ui.message = format!("That change did not work: {error}");
            rollback_in(&mut ui);
        }
    }
    rebuild(app, &ui);
}

fn rollback(weak: Weak<crate::App>, message: &str) {
    let message = message.to_string();
    let _ = slint::invoke_from_event_loop(move || {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        ui.message = message.into();
        ui.busy = false;
        rollback_in(&mut ui);
        rebuild(&app, &ui);
    });
}

fn rollback_in(ui: &mut UiState) {
    if let Some((pending, _)) = ui.pending.take() {
        ui.library = pending.rollback();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn note_pages_join_in_order_and_missing_pages_are_honest() {
        let mut snapshot = Snapshot::default();
        snapshot.set("/api/study/pages/mat/1?format=text", json!({"text": "# One"}));
        snapshot.set("/api/study/pages/mat/2?format=text", json!({"text": "Two"}));
        let material = lh_study::Material {
            id: "mat".into(),
            page_count: 3,
            ..lh_study::Material::default()
        };
        assert_eq!(cached_note_text(&snapshot, &material), "# One\nTwo");
        assert!(cached_note_text(&Snapshot::default(), &material).is_empty());
    }

    #[test]
    fn every_block_kind_maps_to_a_reader_run() {
        let markdown = concat!(
            "# H\n\nparagraph **bold**\n\n**all bold**\n\n- item\n- [x] done\n\n> quote\n\n",
            "```text\ncode\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n![pic](p.png)\n\n![sound](s.mp3)\n\n---\n"
        );
        let (runs, height) = markdown_runs(markdown, &[]);
        let kinds: Vec<_> = runs.iter().map(|run| run.kind.as_str()).collect();
        for expected in ["heading", "paragraph", "list", "task-done", "quote", "code", "table", "image", "audio", "rule"] {
            assert!(kinds.contains(&expected), "missing {expected}: {kinds:?}");
        }
        assert!(runs.iter().any(|run| run.bold && run.text == "all bold"));
        assert!(height > 0.0);
    }

    #[test]
    fn collapsed_parent_hides_its_whole_branch() {
        let rows = vec![
            TopicRow { id: "a".into(), name: "a".into(), depth: 0, parent_id: None, ..TopicRow::default() },
            TopicRow { id: "b".into(), name: "b".into(), depth: 1, parent_id: Some("a".into()), ..TopicRow::default() },
        ];
        assert_eq!(visible_rows(&rows, &HashSet::new()).len(), 1);
        let mut expanded = HashSet::new();
        expanded.insert("a".to_string());
        assert_eq!(visible_rows(&rows, &expanded).len(), 2);
    }
}
