//! T173 — the host side of `ui/study.slint`.
//!
//! The snapshot is pushed into the Slint globals synchronously before the
//! first frame; suggestion actions paint optimistically and either commit the
//! sidecar's library or roll back. One shared snapshot owner serves the quiet
//! refresh, the note-page fetches and the POST reconciliation, so a late
//! refresh can no longer overwrite an accepted change. No spinner or skeleton
//! is ever shown.

use crate::{FileRowUi, LinkChipUi, MdRunUi, SpanUi, StudyActions, StudyState, SubjectTile, TopicRowUi};
use futures::StreamExt;
use lh_client::SidecarClient;
use lh_core::Snapshot;
use lh_md as md_editor;
use lh_md::{Attachment, Block, MediaInfo};
use lh_study::{
    file_kind, is_markdown, link_label, material_of, subject, subject_files, topic_of, topic_rows,
    Action, Library, Optimistic, RowKind, StudyLink, TopicRow,
};
use serde_json::{json, Value};
use slint::{ComponentHandle, ModelRc, VecModel, Weak};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use tokio::runtime::Handle;

#[derive(Clone)]
struct Bridge {
    client: SidecarClient,
    handle: Handle,
}

static BRIDGE: OnceLock<Mutex<Option<Bridge>>> = OnceLock::new();
static STATE: OnceLock<Mutex<UiState>> = OnceLock::new();
/// The single owner of the snapshot. The startup read, every quiet refresh,
/// note-page fetches and POST reconciliation all go through these helpers.
static SNAPSHOT: OnceLock<Mutex<Snapshot>> = OnceLock::new();
thread_local! {
    /// Decoded reader images (Slint `Image` is not `Send`, so this stays on
    /// the UI thread rather than in the shared `UiState`).
    static IMAGE_CACHE: RefCell<HashMap<String, slint::Image>> = RefCell::new(HashMap::new());
}
#[cfg(test)]
static TEST_POSTS: Mutex<Vec<Value>> = Mutex::new(Vec::new());
#[cfg(test)]
static TEST_SERIAL: Mutex<()> = Mutex::new(());

/// Called on the Tokio thread once the supervisor exists; callbacks from the
/// UI thread spawn their POSTs onto this handle.
pub fn install_client(client: SidecarClient, handle: Handle) {
    *BRIDGE.get_or_init(|| Mutex::new(None)).lock().unwrap() = Some(Bridge { client, handle });
}

fn snapshot_lock() -> &'static Mutex<Snapshot> {
    SNAPSHOT.get_or_init(|| Mutex::new(Snapshot::default()))
}

/// Seed the one snapshot owner from the synchronous cold-start read.
pub fn install_snapshot(snapshot: Snapshot) {
    *snapshot_lock().lock().unwrap() = snapshot;
}

pub fn update_snapshot(update: impl FnOnce(&mut Snapshot)) {
    update(&mut snapshot_lock().lock().unwrap());
}

pub fn snapshot() -> Snapshot {
    snapshot_lock().lock().unwrap().clone()
}

/// Stamp and atomically write the shared snapshot (the only writer).
pub fn commit_snapshot() {
    let mut snapshot = snapshot_lock().lock().unwrap();
    snapshot.stamp();
    if let Err(error) = snapshot.write_atomic(&lh_core::data_dir()) {
        eprintln!("lh-app: cannot write snapshot: {error}");
    }
}

/// A refresh must never overwrite a library change that is still optimistic:
/// the POST reconciliation owns that path.
pub fn refresh_snapshot(path: &str, value: &Value) {
    if path == "/api/study/library" && state().lock().unwrap().pending.is_some() {
        return;
    }
    update_snapshot(|snapshot| snapshot.set(path, value.clone()));
}

#[derive(Clone, Default)]
struct SpanData {
    text: String,
    bold: bool,
    italic: bool,
    code: bool,
    href: String,
}

/// Plain data only: Slint's `Image` is not `Send`, so decoded images live in
/// `IMAGE_CACHE` and conversions happen on the UI thread inside `rebuild`.
#[derive(Clone, Default)]
struct RunData {
    kind: String,
    text: String,
    level: i32,
    spans: Vec<SpanData>,
    src: String,
    /// The exact raw Markdown of the owning block (T177 click-to-edit).
    source: String,
    /// Index of that block in `md_editor::split_blocks` order.
    block: usize,
}

struct UiState {
    library: Library,
    links: Vec<StudyLink>,
    attachments: Vec<Attachment>,
    selected_subject: Option<String>,
    selected_file: Option<String>,
    in_subject: bool,
    in_reader: bool,
    reader_title: String,
    md_runs: Vec<RunData>,
    expanded: HashSet<String>,
    /// The web starts with ghosts visible; the pill toggles them.
    ghosts_visible: bool,
    busy: bool,
    pending: Option<(Optimistic, Action)>,
    message: String,
    focused_row: i32,
    visible_row_ids: Vec<String>,
}

impl Default for UiState {
    fn default() -> Self {
        Self {
            library: Library::default(),
            links: Vec::new(),
            attachments: Vec::new(),
            selected_subject: None,
            selected_file: None,
            in_subject: false,
            in_reader: false,
            reader_title: String::new(),
            md_runs: Vec::new(),
            expanded: HashSet::new(),
            // The web starts with ghosts visible; the pill toggles them.
            ghosts_visible: true,
            busy: false,
            pending: None,
            message: String::new(),
            focused_row: 0,
            visible_row_ids: Vec::new(),
        }
    }
}

fn state() -> &'static Mutex<UiState> {
    STATE.get_or_init(|| Mutex::new(UiState::default()))
}

#[cfg(test)]
fn reset_state() {
    *state().lock().unwrap() = UiState::default();
    *snapshot_lock().lock().unwrap() = Snapshot::default();
    TEST_POSTS.lock().unwrap().clear();
}

/// Snapshot → models. Called before `run()` and again after the quiet refresh.
/// An in-flight action keeps its optimistic library and its pending pair.
pub fn apply_snapshot(app: &crate::App) {
    let snapshot = snapshot();
    apply_snapshot_inner(Some(app), &snapshot);
}

fn apply_snapshot_inner(app: Option<&crate::App>, snapshot: &Snapshot) {
    let library = Library::from_json(snapshot.get("/api/study/library"));
    let links = lh_study::links_from_json(snapshot.get("/api/study/links"));
    let attachments = lh_study::attachments_from_json(snapshot.get("/api/note-attachments"))
        .into_iter()
        .map(|item| Attachment { name: item.name, url: item.url })
        .collect();
    let mut ui = state().lock().unwrap();
    // Never revert an optimistic paint while the POST is outstanding.
    if ui.pending.is_none() {
        ui.library = library;
    }
    ui.links = links;
    ui.attachments = attachments;
    if ui.selected_subject.as_deref().is_some_and(|id| subject(&ui.library, id).is_none()) {
        ui.selected_subject = None;
        ui.in_subject = false;
        ui.in_reader = false;
    }
    if let Some(app) = app {
        rebuild(app, &mut ui);
    }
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
        app.global::<StudyState>().set_reader_viewport_y(0.0);
        rebuild(&app, &mut ui);
    });

    let weak = app.as_weak();
    actions.on_open_file(move |id| {
        if let Some(app) = weak.upgrade() {
            open_material(&app, &id);
        }
    });

    let weak = app.as_weak();
    actions.on_back(move || {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        if ui.in_reader {
            ui.in_reader = false;
            app.global::<StudyState>().set_reader_viewport_y(0.0);
        } else {
            ui.in_subject = false;
            ui.selected_subject = None;
            ui.selected_file = None;
        }
        rebuild(&app, &mut ui);
    });

    let weak = app.as_weak();
    actions.on_toggle_topic(move |id| {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        let id = id.to_string();
        if !ui.expanded.remove(&id) {
            ui.expanded.insert(id);
        }
        rebuild(&app, &mut ui);
    });

    let weak = app.as_weak();
    actions.on_toggle_ghosts(move || {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        ui.ghosts_visible = !ui.ghosts_visible;
        rebuild(&app, &mut ui);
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

    let weak = app.as_weak();
    actions.on_open_link(move |target| {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        let Some((kind, id)) = target.split_once(':') else { return };
        let subject_id = if kind == "topic" {
            topic_of(&ui.library, id).map(|topic| topic.subject_id.clone())
        } else {
            ui.library.subjects.iter().find(|subject| subject.ideas.iter().any(|idea| idea.id == id))
                .or_else(|| ui.library.subjects.iter().find(|subject| {
                    ui.library.topics.iter().filter(|topic| topic.subject_id == subject.id)
                        .any(|topic| topic.ideas.iter().any(|idea| idea.id == id))
                }))
                .map(|subject| subject.id.clone())
        };
        let Some(subject_id) = subject_id else { return };
        ui.selected_subject = Some(subject_id);
        ui.selected_file = None;
        ui.in_subject = true;
        ui.in_reader = false;
        app.global::<StudyState>().set_reader_viewport_y(0.0);
        rebuild(&app, &mut ui);
    });

    let weak = app.as_weak();
    actions.on_focus_row(move |index| {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        let count = ui.visible_row_ids.len() as i32;
        ui.focused_row = if count == 0 { 0 } else { index.clamp(0, count - 1) };
        app.global::<StudyState>().set_focused_row(ui.focused_row);
    });
    let weak = app.as_weak();
    actions.on_toggle_focused_row(move || {
        let Some(app) = weak.upgrade() else { return };
        let ui = state().lock().unwrap();
        let id = ui.visible_row_ids.get(ui.focused_row as usize).cloned().unwrap_or_default();
        drop(ui);
        perform(&app, Action::Accept { id });
    });
}

/// Open a file from the subject list: Markdown in the reader, PDF in the
/// viewer, anything else leaves the previous surface untouched with a short
/// honest message. Never a loading state.
pub fn open_material(app: &crate::App, id: &str) {
    let mut ui = state().lock().unwrap();
    let Some(material) = material_of(&ui.library, id).cloned() else { return };
    if file_kind(&material) == "pdf" {
        ui.in_reader = false;
        ui.in_subject = true;
        ui.message.clear();
        rebuild(app, &mut ui);
        drop(ui);
        crate::pdf_view::open(app, &material);
        return;
    }
    if !is_markdown(&material) {
        ui.message = "This file opens in the web app.".into();
        rebuild(app, &mut ui);
        return;
    }
    let snapshot = snapshot();
    let text = cached_note_text(&snapshot, &material);
    let cached = note_page_paths(&material).iter().any(|path| snapshot.get(path).is_some());
    ui.md_runs = note_runs(&text, &ui.attachments, &ui.library);
    ui.selected_file = Some(id.to_string());
    ui.reader_title = material.file_name.clone();
    ui.message.clear();
    ui.in_reader = true;
    app.global::<StudyState>().set_reader_viewport_y(0.0);
    rebuild(app, &mut ui);
    drop(ui);
    crate::notes::open(app, &material.id, &text, cached);
    fetch_note_pages(app, &material);
    fetch_missing_images(app);
}

fn page_path(material_id: &str, page: usize) -> String {
    format!("/api/study/pages/{material_id}/{page}?format=text")
}

fn note_page_paths(material: &lh_study::Material) -> Vec<String> {
    (1..=material.page_count.max(1)).map(|page| page_path(&material.id, page)).collect()
}

fn cached_note_text(snapshot: &Snapshot, material: &lh_study::Material) -> String {
    note_page_paths(material)
        .iter()
        .filter_map(|path| snapshot.get(path))
        .filter_map(|value| value.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Store fetched pages in the shared snapshot before re-rendering the reader.
fn store_note_pages(paths: &[String], values: &[(String, Value)]) {
    update_snapshot(|snapshot| {
        for path in paths {
            if let Some((_, value)) = values.iter().find(|(fetched, _)| fetched == path) {
                snapshot.set(path, value.clone());
            }
        }
    });
}

fn fetch_note_pages(app: &crate::App, material: &lh_study::Material) {
    let Some(bridge) = BRIDGE.get().and_then(|slot| slot.lock().unwrap().clone()) else { return };
    let paths = note_page_paths(material);
    let material = material.clone();
    let weak = app.as_weak();
    bridge.handle.spawn(async move {
        let mut values = Vec::new();
        for path in &paths {
            match bridge.client.get_json::<Value>(path).await {
                Ok(value) => values.push((path.clone(), value)),
                Err(error) => eprintln!("lh-app: note page {path} failed: {error}"),
            }
        }
        let _ = slint::invoke_from_event_loop(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut ui = state().lock().unwrap();
            if ui.selected_file.as_deref() != Some(material.id.as_str()) || ui.pending.is_some() {
                return;
            }
            store_note_pages(&paths, &values);
            let text = cached_note_text(&snapshot(), &material);
            ui.md_runs = note_runs(&text, &ui.attachments, &ui.library);
            rebuild(&app, &mut ui);
            drop(ui);
            crate::notes::loaded(&app, &text);
            fetch_missing_images(&app);
        });
    });
}

/// Each Markdown `Span` becomes its own styled run, so mixed marks and link
/// destinations survive into the reader instead of being flattened to text.
fn markdown_runs(text: &str, attachments: &[Attachment], library: &Library) -> (Vec<RunData>, f32) {
    let media_of = |sha: &str| {
        library.materials.iter().find(|material| material.sha256.eq_ignore_ascii_case(sha)).map(|material| MediaInfo {
            name: material.file_name.clone(),
            mime: material.phone.as_ref().map(|phone| phone.mime.clone()).unwrap_or_default(),
        })
    };
    let mut runs = Vec::new();
    for block in lh_md::parse_with_media(text, attachments, &media_of) {
        match block {
            Block::Heading { level, spans } => runs.push(spanned_run("heading", &spans, level as i32)),
            Block::Paragraph { spans } => runs.push(spanned_run("paragraph", &spans, 0)),
            Block::Quote { spans } => {
                let mut run = spanned_run("quote", &spans, 0);
                run.text = format!("“ {} ”", run.text);
                runs.push(run);
            }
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
    // The Slint reader derives its real height from the laid-out content;
    // this remains a sane minimum for the first frame.
    let height = runs.iter().map(|run| if run.kind == "heading" { 28.0 } else { 24.0 }).sum::<f32>() + 60.0;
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
        let mut spans = vec![SpanData { text: format!("{}{}", "  ".repeat(depth as usize), prefix), ..SpanData::default() }];
        spans.extend(item.spans.iter().map(span_data));
        out.push(RunData { kind: kind.into(), text: spans_text(&item.spans), level: depth, spans, src: String::new(), source: String::new(), block: 0 });
        for child in &item.children {
            match child {
                Block::List { ordered, items } => flatten_items(items, *ordered, depth + 1, out),
                other => out.push(run("list", other.plain_text(), depth + 1)),
            }
        }
    }
}

fn span_data(span: &lh_md::Span) -> SpanData {
    SpanData {
        text: span.text.clone(),
        bold: span.style.bold,
        italic: span.style.italic,
        code: span.style.code,
        href: span.href.clone().unwrap_or_default(),
    }
}

fn spanned_run(kind: &str, spans: &[lh_md::Span], level: i32) -> RunData {
    RunData {
        kind: kind.into(),
        text: spans_text(spans),
        level,
        spans: spans.iter().map(span_data).collect(),
        src: String::new(),
        source: String::new(),
        block: 0,
    }
}

fn spans_text(spans: &[lh_md::Span]) -> String {
    spans.iter().map(|span| span.text.as_str()).collect()
}

fn run(kind: &str, text: String, level: i32) -> RunData {
    RunData { kind: kind.into(), text, level, spans: Vec::new(), src: String::new(), source: String::new(), block: 0 }
}

/// Parse the document block by block so every rendered run knows the raw
/// Markdown it came from. Clicking a run then edits that whole block.
fn note_runs(text: &str, attachments: &[Attachment], library: &Library) -> Vec<RunData> {
    let mut out = Vec::new();
    for (block, source) in md_editor::split_blocks(text).into_iter().enumerate() {
        let (mut runs, _) = markdown_runs(&source.text, attachments, library);
        for item in &mut runs {
            item.source = source.text.clone();
            item.block = block;
        }
        out.extend(runs);
    }
    out
}

fn decode_image(bytes: &[u8]) -> slint::Image {
    slint::Image::load_from_data(bytes, None).unwrap_or_default()
}

fn to_ui_run(data: &RunData) -> MdRunUi {
    let src = if data.src.is_empty() {
        slint::Image::default()
    } else {
        IMAGE_CACHE.with(|cache| cache.borrow().get(&data.src).cloned().unwrap_or_default())
    };
    MdRunUi {
        kind: data.kind.clone().into(),
        text: data.text.clone().into(),
        level: data.level,
        bold: data.spans.iter().any(|span| span.bold),
        italic: data.spans.iter().any(|span| span.italic),
        code: data.spans.iter().any(|span| span.code),
        link: data.spans.iter().any(|span| !span.href.is_empty()),
        src,
        source: data.source.clone().into(),
        block: data.block as i32,
    }
}

/// Slint structs cannot hold models, so inline spans are a flat model joined
/// to their run by index. Each span keeps its own style and destination.
fn to_ui_spans(runs: &[RunData]) -> Vec<SpanUi> {
    runs.iter().enumerate().flat_map(|(index, run)| {
        run.spans.iter().map(move |span| SpanUi {
            run: index as i32,
            text: span.text.clone().into(),
            bold: span.bold,
            italic: span.italic,
            code: span.code,
            href: span.href.clone().into(),
        })
    }).collect()
}

fn fetch_missing_images(app: &crate::App) {
    let ui = state().lock().unwrap();
    let sources: Vec<String> = ui.md_runs.iter().filter(|run| run.kind == "image" && !run.src.is_empty())
        .map(|run| run.src.clone()).collect();
    let missing: Vec<String> = IMAGE_CACHE.with(|cache| {
        let cache = cache.borrow();
        sources.into_iter().filter(|src| !cache.contains_key(src)).collect()
    });
    drop(ui);
    for src in missing {
        let Some(bridge) = BRIDGE.get().and_then(|slot| slot.lock().unwrap().clone()) else { return };
        let weak = app.as_weak();
        let url = src.clone();
        bridge.handle.spawn(async move {
            let bytes: Vec<u8> = bridge.client.stream("/api/study/note-image", json!({ "url": url.clone() }))
                .collect::<Vec<_>>().await.into_iter().flat_map(|chunk| chunk.to_vec()).collect();
            // Decode on the UI thread: `slint::Image` is not `Send`.
            let _ = slint::invoke_from_event_loop(move || {
                let Some(app) = weak.upgrade() else { return };
                let image = decode_image(&bytes);
                IMAGE_CACHE.with(|cache| { cache.borrow_mut().insert(url, image); });
                let mut ui = state().lock().unwrap();
                rebuild(&app, &mut ui);
            });
        });
    }
}

/// Only rows whose ancestors are expanded are handed to Slint, and ghosts are
/// filtered when the pill is collapsed (the web hides them the same way).
/// `has_children` is computed from the visible rows so hidden ghosts never
/// leave a disclosure arrow on a parent.
fn visible_rows(rows: &[TopicRow], expanded: &HashSet<String>, ghosts_visible: bool) -> Vec<TopicRowUi> {
    let by_id: std::collections::HashMap<&str, &TopicRow> = rows.iter().map(|row| (row.id.as_str(), row)).collect();
    let visible: Vec<&TopicRow> = rows.iter()
        .filter(|row| ghosts_visible || row.kind != RowKind::Ghost)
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
        .collect();
    visible.iter().enumerate().map(|(index, row)| TopicRowUi {
        id: row.id.clone().into(),
        suggestion_id: row.suggestion_id.clone().unwrap_or_default().into(),
        name: row.name.clone().into(),
        depth: row.depth as i32,
        kind: if row.kind == RowKind::Ghost { "ghost" } else { "topic" }.into(),
        reason: row.reason.clone().into(),
        summary: row.summary.clone().into(),
        ideas: row.ideas.join(", ").into(),
        link: row.link_chip.clone().into(),
        promoted: row.promoted_from.clone().into(),
        expanded: expanded.contains(&row.id),
        has_children: visible.iter().any(|other| other.parent_id.as_deref() == Some(row.id.as_str())),
        index: index as i32,
    }).collect()
}

/// Chips come from the accepted library (so a link created by accepting a
/// suggestion shows immediately) and only for topics of the selected subject
/// (so a link from another subject never leaks onto this page). Each chip
/// carries its endpoint for navigation.
fn chips_for_selected(library: &Library, selected_subject: &str) -> Vec<LinkChipUi> {
    let subject_topics: HashSet<&str> = library.topics.iter()
        .filter(|topic| topic.subject_id == selected_subject)
        .map(|topic| topic.id.as_str())
        .collect();
    let mut chips: Vec<LinkChipUi> = library.links.iter()
        .filter(|link| link.relation == "same")
        .filter_map(|link| {
            let a_here = link.a.kind == "topic" && subject_topics.contains(link.a.id.as_str());
            let b_here = link.b.kind == "topic" && subject_topics.contains(link.b.id.as_str());
            if !a_here && !b_here {
                return None;
            }
            let target = if a_here { &link.b } else { &link.a };
            link_label(library, target).map(|label| LinkChipUi { label: label.into(), target: target.key().into() })
        })
        .collect();
    chips.sort_by(|a, b| a.label.cmp(&b.label));
    chips.dedup_by(|a, b| a.label == b.label && a.target == b.target);
    chips
}

fn rebuild(app: &crate::App, ui: &mut UiState) {
    let global = app.global::<StudyState>();
    // Snapshot of the currently visible rows for keyboard navigation.
    ui.visible_row_ids = Vec::new();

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
    let topic_ui = visible_rows(&rows, &ui.expanded, ui.ghosts_visible);
    ui.visible_row_ids = topic_ui.iter().map(|row| row.id.to_string()).collect();
    global.set_topic_rows(ModelRc::new(VecModel::from(topic_ui.clone())));
    // `focused-row` indexes the rows the user can actually see.
    let global_for_focus = app.global::<StudyState>();
    if ui.focused_row >= topic_ui.len() as i32 {
        global_for_focus.set_focused_row(0);
    }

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

    global.set_link_chips(ModelRc::new(VecModel::from(chips_for_selected(&ui.library, selected))));

    let runs: Vec<MdRunUi> = ui.md_runs.iter().map(to_ui_run).collect();
    global.set_md_runs(ModelRc::new(VecModel::from(runs)));
    global.set_inline_spans(ModelRc::new(VecModel::from(to_ui_spans(&ui.md_runs))));
    global.set_title(subject(&ui.library, selected).map(|s| s.name.clone()).unwrap_or_default().into());
    global.set_subject_meta(format!(
        "{} topic · {} file",
        ui.library.topics.iter().filter(|t| t.subject_id == selected).count(),
        subject_files(&ui.library, selected).len()
    ).into());
    let files = subject_files(&ui.library, selected).len();
    global.set_file_meta(format!("{} file{}", files, if files == 1 { "" } else { "s" }).into());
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
    global.set_focused_row(ui.focused_row);
}

fn perform(app: &crate::App, action: Action) {
    dispatch(action, Some(app));
}

/// Apply the optimistic pair and POST it. Returns `false` (issuing no
/// request) for a stale id — tests drive this with `app = None`.
fn dispatch(action: Action, app: Option<&crate::App>) -> bool {
    let body = action_body(&action);
    let mut ui = state().lock().unwrap();
    match lh_study::optimistic(&ui.library, &action) {
        Ok(pending) => {
            ui.library = pending.proposed.clone();
            ui.pending = Some((pending, action));
            ui.busy = true;
            ui.message.clear();
            if let Some(app) = app {
                rebuild(app, &mut ui);
            }
            drop(ui);
            post_library(body, app.map(|app| app.as_weak()));
            true
        }
        Err(error) => {
            ui.message = error;
            if let Some(app) = app {
                rebuild(app, &mut ui);
            }
            false
        }
    }
}

fn action_body(action: &Action) -> Value {
    match action {
        Action::Accept { id } => json!({"action": "accept-suggestion", "id": id}),
        Action::Dismiss { id } => json!({"action": "dismiss-suggestion", "id": id}),
        Action::AcceptAll { subject_id } => json!({"action": "accept-all-suggestions", "subjectId": subject_id}),
        Action::DismissAll { subject_id } => json!({"action": "dismiss-all-suggestions", "subjectId": subject_id}),
    }
}

fn post_library(body: Value, weak: Option<Weak<crate::App>>) {
    #[cfg(test)]
    TEST_POSTS.lock().unwrap().push(body.clone());
    let Some(bridge) = BRIDGE.get().and_then(|slot| slot.lock().unwrap().clone()) else {
        if let Some(weak) = weak {
            rollback(weak, "The sidecar is not ready; the change was undone.");
        }
        return;
    };
    bridge.handle.spawn(async move {
        let result = bridge.client.post_json::<Value, Value>("/api/study/library", &body).await;
        let _ = slint::invoke_from_event_loop(move || {
            if let Some(app) = weak.and_then(|weak| weak.upgrade()) {
                settle(Some(&app), result);
            }
        });
    });
}

fn settle(app: Option<&crate::App>, result: Result<Value, lh_client::Error>) {
    let mut ui = state().lock().unwrap();
    ui.busy = false;
    match result {
        Ok(value) if value.get("error").is_none() => {
            let Some(library) = value.get("library") else {
                // A 200 without a library is not a commit: roll back rather
                // than leaving unconfirmed optimistic state on screen.
                ui.message = "The sidecar did not return a library; the change was undone.".into();
                rollback_in(&mut ui);
                if let Some(app) = app {
                    rebuild(app, &mut ui);
                }
                return;
            };
            let next = Library::from_json(Some(library));
            // The POST owns the library path in the shared snapshot.
            update_snapshot(|snapshot| snapshot.set("/api/study/library", library.clone()));
            #[cfg(not(test))]
            commit_snapshot();
            ui.library = next;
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
    if let Some(app) = app {
        rebuild(app, &mut ui);
    }
}

fn rollback(weak: Weak<crate::App>, message: &str) {
    let message = message.to_string();
    let _ = slint::invoke_from_event_loop(move || {
        let Some(app) = weak.upgrade() else { return };
        let mut ui = state().lock().unwrap();
        ui.message = message.into();
        ui.busy = false;
        rollback_in(&mut ui);
        rebuild(&app, &mut ui);
    });
}

fn rollback_in(ui: &mut UiState) {
    if let Some((pending, _)) = ui.pending.take() {
        ui.library = pending.rollback();
    }
}

// ── T177 plug-in hooks ────────────────────────────────────────────────────────
// Deliberately small: the notes/PDF hosts own their state and call these to
// repaint the shared reader and library from one owner.

pub fn selected_subject_id() -> Option<String> {
    state().lock().unwrap().selected_subject.clone()
}

pub fn selected_material() -> Option<lh_study::Material> {
    let ui = state().lock().unwrap();
    ui.selected_file.as_ref().and_then(|id| material_of(&ui.library, id).cloned())
}

/// Re-render the Markdown reader after an editor keystroke. The text is a
/// plain snapshot value: no HTTP, no loading state.
pub fn set_note_text(app: &crate::App, text: &str) {
    let mut ui = state().lock().unwrap();
    ui.md_runs = note_runs(text, &ui.attachments, &ui.library);
    rebuild(app, &mut ui);
}

pub fn leave_reader(app: &crate::App) {
    let mut ui = state().lock().unwrap();
    ui.in_reader = false;
    ui.in_subject = true;
    ui.selected_file = None;
    app.global::<crate::StudyState>().set_reader_viewport_y(0.0);
    rebuild(app, &mut ui);
}

/// A library write from the notes file actions: adopt the server's answer as
/// the new baseline, exactly like the suggestion POSTs do.
pub fn adopt_library(app: &crate::App, value: &Value) {
    let Some(library) = value.get("library") else {
        let mut ui = state().lock().unwrap();
        ui.busy = false;
        ui.message = "The sidecar did not return a library; nothing changed.".into();
        rebuild(app, &mut ui);
        return;
    };
    update_snapshot(|snapshot| snapshot.set("/api/study/library", library.clone()));
    #[cfg(not(test))]
    commit_snapshot();
    let mut ui = state().lock().unwrap();
    ui.library = Library::from_json(Some(library));
    ui.pending = None;
    ui.busy = false;
    ui.message.clear();
    if ui.selected_subject.as_deref().is_some_and(|id| subject(&ui.library, id).is_none()) {
        ui.selected_subject = None;
        ui.in_subject = false;
        ui.in_reader = false;
    }
    if ui.selected_file.as_deref().is_some_and(|id| material_of(&ui.library, id).is_none()) {
        ui.selected_file = None;
        ui.in_reader = false;
    }
    rebuild(app, &mut ui);
}

/// The one POST path shared with the T172/T172 write flows: UI callbacks never
/// touch the Tokio runtime directly.
pub fn post(path: &str, body: Value, reply: impl FnOnce(Result<Value, lh_client::Error>) + Send + 'static) {
    let path = path.to_string();
    #[cfg(test)]
    TEST_POSTS.lock().unwrap().push(json!({"path": path, "body": body}));
    let Some(bridge) = BRIDGE.get().and_then(|slot| slot.lock().unwrap().clone()) else {
        reply(Err(lh_client::Error::Restarted));
        return;
    };
    bridge.handle.spawn(async move {
        let result = bridge.client.post_json::<Value, Value>(&path, &body).await;
        reply(result);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use lh_study::Endpoint;

    fn test_library() -> Value {
        json!({
            "version": 1,
            "subjects": [{"id": "s1", "name": "Biology", "createdAt": "", "context": ""}],
            "topics": [
                {"id": "t1", "subjectId": "s1", "name": "Cells", "parentId": null, "order": 0, "createdAt": "", "context": ""},
                {"id": "t2", "subjectId": "s1", "name": "Membranes", "parentId": "t1", "order": 1, "createdAt": "", "context": ""}
            ],
            "materials": [{"id": "m1", "sha256": "abc", "fileName": "notes.md", "pageCount": 2, "bytes": 10, "scope": {"subjectId": "s1"}, "addedAt": "", "kind": "text"}],
            "suggestions": [{"id": "sug1", "materialId": "m1", "createdAt": "2026-01-01T00:00:00Z", "topics": [
                {"name": "Osmosis", "parentTopicId": "t2", "pages": {"from": 1, "to": 2}, "summary": "Water", "ideas": [], "linkTo": {"kind": "topic", "id": "t2"}}
            ]}],
            "links": [{"id": "l1", "a": {"kind": "topic", "id": "t1"}, "b": {"kind": "topic", "id": "t2"}, "relation": "same"}],
            "ideaRedirects": {}
        })
    }

    fn seeded() {
        reset_state();
        update_snapshot(|snapshot| snapshot.set("/api/study/library", test_library()));
        apply_snapshot_inner(None, &snapshot());
        let mut ui = state().lock().unwrap();
        ui.selected_subject = Some("s1".into());
        ui.expanded.insert("t1".into());
        ui.expanded.insert("t2".into());
    }

    #[test]
    fn note_pages_join_in_order_and_missing_pages_are_honest() {
        let _guard = TEST_SERIAL.lock().unwrap();
        reset_state();
        let mut snapshot = Snapshot::default();
        snapshot.set("/api/study/pages/mat/1?format=text", json!({"text": "# One"}));
        snapshot.set("/api/study/pages/mat/2?format=text", json!({"text": "Two"}));
        let material = lh_study::Material { id: "mat".into(), page_count: 3, ..lh_study::Material::default() };
        assert_eq!(cached_note_text(&snapshot, &material), "# One\nTwo");
        assert_eq!(note_page_paths(&material).len(), 3);
        assert!(cached_note_text(&Snapshot::default(), &material).is_empty());
    }

    #[test]
    fn fetching_note_pages_stores_them_in_the_shared_snapshot() {
        let _guard = TEST_SERIAL.lock().unwrap();
        reset_state();
        let material = lh_study::Material { id: "other_note".into(), page_count: 2, ..lh_study::Material::default() };
        let paths = note_page_paths(&material);
        let values = vec![
            (paths[0].clone(), json!({"text": "# A new note"})),
            (paths[1].clone(), json!({"text": "with a second page"})),
        ];
        store_note_pages(&paths, &values);
        let snapshot = snapshot();
        assert_eq!(cached_note_text(&snapshot, &material), "# A new note\nwith a second page");
        assert!(!paths.iter().any(|path| path.contains("fixture_note")), "no fixture-specific page path");
    }

    #[test]
    fn every_block_kind_maps_to_a_reader_run_and_spans_keep_their_marks() {
        let _guard = TEST_SERIAL.lock().unwrap();
        let markdown = concat!(
            "# H\n\nplain **bold** and [a link](https://example.com/x) and `code`\n\n",
            "- item\n- [x] done\n\n> quote\n\n```text\ncode\n```\n\n",
            "| a | b |\n|---|---|\n| 1 | 2 |\n\n![pic](p.png)\n\n![sound](s.mp3)\n\n---\n"
        );
        let library = Library::from_json(Some(&test_library()));
        let (runs, height) = markdown_runs(markdown, &[], &library);
        let kinds: Vec<_> = runs.iter().map(|run| run.kind.as_str()).collect();
        for expected in ["heading", "paragraph", "list", "task-done", "quote", "code", "table", "image", "audio", "rule"] {
            assert!(kinds.contains(&expected), "missing {expected}: {kinds:?}");
        }
        let paragraph = runs.iter().find(|run| run.kind == "paragraph").unwrap();
        let bold = paragraph.spans.iter().find(|span| span.bold).unwrap();
        assert_eq!(bold.text, "bold");
        let link = paragraph.spans.iter().find(|span| !span.href.is_empty()).unwrap();
        assert_eq!(link.href, "https://example.com/x");
        assert!(paragraph.spans.iter().any(|span| !span.bold && !span.code && span.href.is_empty()), "plain text stays its own span");
        assert!(height > 0.0);
    }

    #[test]
    fn ghost_actions_use_the_bare_suggestion_id_from_the_row() {
        let _guard = TEST_SERIAL.lock().unwrap();
        seeded();
        let rows = topic_rows(&state().lock().unwrap().library, "s1");
        let ghost = rows.iter().find(|row| row.kind == RowKind::Ghost).unwrap();
        assert_eq!(ghost.id, "sug1:0");
        let ui_rows = visible_rows(&rows, &state().lock().unwrap().expanded, true);
        let passed_to_callback = &ui_rows.iter().find(|row| row.kind.as_str() == "ghost").unwrap().suggestion_id;
        assert_eq!(passed_to_callback.as_str(), "sug1");
        assert!(dispatch(Action::Accept { id: passed_to_callback.to_string() }, None));
        let posts = TEST_POSTS.lock().unwrap();
        assert_eq!(posts.last().unwrap()["id"], "sug1", "the composite row id never reaches the POST");
        assert_eq!(posts.last().unwrap()["action"], "accept-suggestion");
    }

    #[test]
    fn pill_hides_ghosts_and_parents_ignore_hidden_children() {
        let _guard = TEST_SERIAL.lock().unwrap();
        seeded();
        let rows = topic_rows(&state().lock().unwrap().library, "s1");
        let expanded = state().lock().unwrap().expanded.clone();
        let shown = visible_rows(&rows, &expanded, true);
        assert!(shown.iter().any(|row| row.kind.as_str() == "ghost"));
        let hidden = visible_rows(&rows, &expanded, false);
        assert!(!hidden.iter().any(|row| row.kind.as_str() == "ghost"));
        let parent = hidden.iter().find(|row| row.id == "t2").unwrap();
        assert!(!parent.has_children, "a hidden ghost does not leave a disclosure arrow");
        assert!(UiState::default().ghosts_visible, "ghosts start visible like the web");
    }

    #[test]
    fn image_bytes_from_the_sidecar_decode_into_a_slint_image() {
        use base64::Engine;
        let png = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==").unwrap();
        let image = decode_image(&png);
        assert_eq!(image.size().width, 1, "an API-sourced attachment is decoded, not treated as a file path");
        assert_eq!(image.size().height, 1);
    }

    #[test]
    fn chips_come_from_the_selected_library_and_carry_a_target() {
        let _guard = TEST_SERIAL.lock().unwrap();
        let mut library = Library::from_json(Some(&test_library()));
        library.links.push(StudyLink {
            id: "l2".into(),
            a: Endpoint::topic("t2"),
            b: Endpoint::topic("far_away"),
            relation: "same".into(),
        });
        library.subjects.push(lh_study::Subject { id: "s_other".into(), name: "Other".into(), ..lh_study::Subject::default() });
        library.topics.push(lh_study::Topic { id: "far_away".into(), subject_id: "s_other".into(), name: "Far".into(), ..lh_study::Topic::default() });
        let chips = chips_for_selected(&library, "s1");
        assert!(chips.iter().any(|chip| chip.target.as_str() == "topic:t2"), "a link inside the subject produces a chip");
        assert!(chips.iter().any(|chip| chip.target.as_str() == "topic:far_away"), "a cross-subject link produces a chip");
        assert!(chips.iter().all(|chip| !chip.label.is_empty()), "unresolved targets get no chip");
        library.links.push(StudyLink { id: "l3".into(), a: Endpoint::topic("far_away"), b: Endpoint::topic("t_other"), relation: "same".into() });
        assert!(chips_for_selected(&library, "s1").iter().all(|chip| chip.target.as_str() != "topic:t_other"), "unrelated links never leak onto this page");
    }

    #[test]
    fn stale_and_failed_actions_issue_no_post_and_keep_the_error() {
        let _guard = TEST_SERIAL.lock().unwrap();
        seeded();
        let before = TEST_POSTS.lock().unwrap().len();
        assert!(!dispatch(Action::Accept { id: "stale".into() }, None));
        assert_eq!(TEST_POSTS.lock().unwrap().len(), before, "no needless request for a stale id");
        assert_eq!(state().lock().unwrap().message, "That suggestion is gone.");
        assert!(state().lock().unwrap().pending.is_none());
    }

    #[test]
    fn settle_rolls_back_when_no_library_is_returned() {
        let _guard = TEST_SERIAL.lock().unwrap();
        seeded();
        let before = state().lock().unwrap().library.clone();
        assert!(dispatch(Action::Dismiss { id: "sug1".into() }, None));
        assert_ne!(state().lock().unwrap().library, before);
        // Mirror the bridge result without starting a UI thread.
        settle(None, Ok(json!({"version": 1})));
        assert_eq!(state().lock().unwrap().library, before, "a 200 without a library is not a commit");
        assert!(!state().lock().unwrap().message.is_empty());
    }

    #[test]
    fn refresh_and_snapshot_never_clobber_a_pending_action() {
        let _guard = TEST_SERIAL.lock().unwrap();
        seeded();
        let before = state().lock().unwrap().library.clone();
        assert!(dispatch(Action::Dismiss { id: "sug1".into() }, None));
        let optimistic = state().lock().unwrap().library.clone();
        refresh_snapshot("/api/study/library", &json!({"version": 99, "subjects": []}));
        assert!(snapshot().get("/api/study/library").unwrap()["version"] == 1, "the refresh skipped the library while pending");
        apply_snapshot_inner(None, &snapshot());
        assert_eq!(state().lock().unwrap().library, optimistic, "the optimistic paint survives the quiet refresh");
        settle(None, Ok(json!({"version": 1, "library": test_library()})));
        assert_eq!(state().lock().unwrap().library, before);
        assert!(state().lock().unwrap().pending.is_none());
    }
}

