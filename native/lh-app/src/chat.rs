//! T179 — the host side of `ui/chat.slint`.
//!
//! The session list paints from the snapshot before the first frame. A send
//! uses the web's two-wire flow (POST acknowledges, GET streams SSE); chunks
//! are assembled in `lh-chat` and repainted on the UI thread, token by token.
//! The client sends evidence (open tiles + context), never a guessed placement.

use crate::{App, ChatActions, ChatMessageUi, ChatRowUi, ChatRunUi, ChatSpanUi, ChatState, SubjectChipUi};
use lh_chat::{
    build_context_header, decode_record, decode_snapshot_transcripts, infer_workspace_subject,
    rank_library, sanitize_view_subjects, view_subjects_of, ChatSummary, ContextEntry,
    ScopeEvidence, SseDecoder, StreamAssembler, SubjectRef, TurnEvent,
};
use lh_core::Snapshot;
use lh_study::Library;
use serde_json::{json, Value};
use slint::{Color, ComponentHandle, Global, ModelRc, VecModel, Weak};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// One stream request from the UI thread to the Tokio thread. The reply
/// callbacks cross back with `invoke_from_event_loop`, so no Slint object ever
/// leaves the UI thread.
pub struct StreamRequest {
    pub method: &'static str,
    pub path: String,
    pub body: Value,
    pub on_chunk: Box<dyn FnMut(Vec<u8>) + Send>,
    pub on_end: Box<dyn FnOnce() + Send>,
}

#[derive(Clone)]
pub struct StreamHandle {
    sender: tokio::sync::mpsc::UnboundedSender<StreamRequest>,
}

impl StreamHandle {
    pub fn new(sender: tokio::sync::mpsc::UnboundedSender<StreamRequest>) -> Self {
        Self { sender }
    }
}

#[derive(Clone)]
pub struct Requests {
    pub sender: crate::view::RequestHandle,
    pub streams: StreamHandle,
}

struct Model {
    summaries: Vec<ChatSummary>,
    transcripts: HashMap<String, Vec<lh_chat::ChatMessage>>,
    current: Option<String>,
    messages: Vec<lh_chat::ChatMessage>,
    subjects: Vec<SubjectRef>,
    /// Open, non-chat tile subjects; sent as the web's `viewSubjects`.
    open_subject_ids: Vec<String>,
    /// The web's `buildContextHeader` of visible study-space entries.
    view_context: String,
    ranked: Vec<(String, f64)>,
    assembler: StreamAssembler,
    decoder: SseDecoder,
    streaming: bool,
    /// Mirrors `assembler.turn`; every stream callback captures it.
    turn: u64,
    switch_name: Option<String>,
    switch_until: f64,
    status: String,
}

impl Default for Model {
    fn default() -> Self {
        Self {
            summaries: Vec::new(), transcripts: HashMap::new(), current: None, messages: Vec::new(),
            subjects: Vec::new(), open_subject_ids: Vec::new(), view_context: String::new(),
            ranked: Vec::new(), assembler: StreamAssembler::default(), decoder: SseDecoder::default(),
            streaming: false, turn: 0, switch_name: None, switch_until: 0.0, status: String::new(),
        }
    }
}

static MODEL: OnceLock<Arc<Mutex<Model>>> = OnceLock::new();
static CTX: OnceLock<Requests> = OnceLock::new();
static APP: OnceLock<Weak<App>> = OnceLock::new();

fn model() -> &'static Arc<Mutex<Model>> {
    MODEL.get_or_init(|| Arc::new(Mutex::new(Model::default())))
}

fn app_handle() -> App {
    APP.get().and_then(Weak::upgrade).expect("app is alive while chat callbacks run")
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

macro_rules! chat_state {
    () => { ChatState::get(&app_handle()) };
}

/// Decode the workspace tiles into the web's two evidence fields.
fn workspace_evidence(snapshot: &Snapshot) -> (Vec<String>, String) {
    let Some(workspace) = snapshot.get("/api/workspace") else { return (Vec::new(), String::new()) };
    let mut ids = Vec::new();
    let mut entries = Vec::new();
    if let Some(tiles) = workspace.get("tiles").and_then(Value::as_array) {
        for tile in tiles {
            let kind = tile.get("kind").and_then(Value::as_str).unwrap_or("file").to_string();
            if kind == "chat" {
                continue; // a chat's own hint can never vote for its subject
            }
            if let Some(subject) = tile.get("subjectId").and_then(Value::as_str) {
                ids.push(subject.to_string());
            }
            let title = tile.get("title").and_then(Value::as_str).unwrap_or("").to_string();
            if title.is_empty() {
                continue;
            }
            let file_id = tile.get("fileId").and_then(Value::as_str).map(str::to_string);
            let page = tile.get("page").and_then(Value::as_u64).map(|page| page as u32);
            entries.push(ContextEntry { kind, title, file_id, page });
        }
    }
    (ids, build_context_header(&entries))
}

/// Paint the cached session list and the cached current record synchronously.
pub fn apply_snapshot(app: &App, snapshot: &Snapshot) {
    let _ = APP.set(app.as_weak());
    let summaries = ChatSummary::decode_list(snapshot.get("/api/chats"));
    let transcripts = decode_snapshot_transcripts(snapshot.get("/api/chats"));
    let library = Library::from_json(snapshot.get("/api/study/library"));
    let subjects: Vec<SubjectRef> = library
        .subjects
        .iter()
        .map(|subject| SubjectRef {
            id: subject.id.clone(),
            name: subject.name.clone(),
            hue: subject.color.unwrap_or_else(|| (subjects_hue(&subject.id)) as f64),
        })
        .collect();
    let (open_subject_ids, view_context) = workspace_evidence(snapshot);
    let ranked = rank_library(snapshot.get("/api/study/library"), "", 8);
    let mut guard = model().lock().unwrap();
    guard.summaries = summaries;
    guard.transcripts = transcripts;
    guard.open_subject_ids = open_subject_ids;
    guard.view_context = view_context;
    guard.ranked = ranked;
    if guard.subjects.is_empty() {
        guard.subjects = subjects;
    }
    let current = guard.current.clone().or_else(|| guard.summaries.first().map(|chat| chat.id.clone()));
    guard.current = current.clone();
    if let Some(id) = &current {
        if guard.messages.is_empty() || guard.assembler.finished {
            let cached = guard.transcripts.get(id).cloned().unwrap_or_else(|| decode_record(snapshot.get(&format!("/api/chats/{id}"))));
            guard.messages = cached.clone();
            guard.assembler = StreamAssembler::new(cached);
        }
    }
    drop(guard);
    paint();
    let _ = app;
}

fn subjects_hue(id: &str) -> u32 {
    let mut hash = 0_u32;
    for (index, character) in id.chars().enumerate() {
        hash = hash.wrapping_add((index as u32 + 1).wrapping_mul(character as u32));
    }
    (hash as f64 * 137.5 % 360.0) as u32
}

/// Cached record refreshes land in the shared snapshot and must repaint the
/// open chat without ever clearing it. A late record from an older turn is
/// ignored so it cannot corrupt a new one.
pub fn apply_record(app: &App, id: &str, value: &Value, expected_turn: Option<u64>) {
    let mut guard = model().lock().unwrap();
    if guard.current.as_deref() != Some(id) || guard.streaming || expected_turn.is_some_and(|turn| turn != guard.turn) {
        return;
    }
    let messages = decode_record(Some(value));
    guard.messages = messages.clone();
    guard.assembler.reconcile(messages);
    // The server is authoritative about placement: mirror a change into the
    // one-dot chip and announce it for 4 s as the web does.
    let placement = value.get("placement").and_then(|p| p.get("subjectId")).and_then(Value::as_str).map(str::to_string);
    if let Some(subject) = placement {
        if guard.summaries.iter().find(|chat| chat.id == id).and_then(|chat| chat.placement_subject_id.clone()) != Some(subject.clone()) {
            guard.switch_name = guard.subjects.iter().find(|s| s.id == subject).map(|s| s.name.clone()).or_else(|| Some(subject.clone()));
            guard.switch_until = now_ms() + 4000.0;
        }
        for chat in &mut guard.summaries {
            if chat.id == id {
                chat.placement_subject_id = Some(subject.clone());
            }
        }
    }
    drop(guard);
    let _ = app;
    paint();
}

pub fn wire(app: &App, requests: Requests) {
    let _ = APP.set(app.as_weak());
    let _ = CTX.set(requests.clone());

    let actions = ChatActions::get(app);
    actions.on_close(|| {
        chat_state!().set_open(false);
        chat_state!().set_open_picker(false);
    });

    actions.on_open_history(|| {
        chat_state!().set_open(true);
        paint();
    });

    actions.on_toggle_picker(|| {
        let app = app_handle();
        let state = ChatState::get(&app);
        state.set_open_picker(!state.get_open_picker());
    });

    actions.on_new_chat(move || {
        let ctx = CTX.get().unwrap().clone();
        let reply_ctx = ctx.clone();
        ctx.sender.send(
            "POST",
            "/api/chats",
            json!({"title": "New chat", "workspace": true}),
            Box::new(move |result| {
                let _ = slint::invoke_from_event_loop(move || match result {
                    Ok(value) => {
                        let Some(id) = value.get("id").and_then(Value::as_str).map(str::to_string) else { return };
                        let title = value.get("title").and_then(Value::as_str).unwrap_or("New chat").to_string();
                        {
                            let mut guard = model().lock().unwrap();
                            guard.summaries.push(ChatSummary {
                                id: id.clone(), title, placement_subject_id: None, message_count: 0, busy: false, workspace: true,
                            });
                            guard.current = Some(id.clone());
                            guard.messages.clear();
                            guard.assembler = StreamAssembler::default();
                            guard.turn = guard.assembler.turn;
                            guard.streaming = false; // never show Stop for a stream this chat isn't running
                            guard.status.clear();
                        }
                        chat_state!().set_open(true);
                        paint();
                        fetch_record(&reply_ctx, &id, None);
                    }
                    Err(error) => {
                        let mut guard = model().lock().unwrap();
                        guard.status = format!("Chat not created: {error}");
                        drop(guard);
                        paint();
                    }
                });
            }),
        );
    });

    let select = move |id: String, open: bool| {
        let ctx = CTX.get().unwrap().clone();
        {
            let mut guard = model().lock().unwrap();
            guard.current = Some(id.clone());
            guard.messages = guard.transcripts.get(&id).cloned().unwrap_or_default();
            guard.assembler = StreamAssembler::new(guard.messages.clone());
            guard.turn = guard.assembler.turn;
            guard.streaming = false;
            guard.decoder.reset();
            guard.status.clear();
        }
        if open {
            chat_state!().set_open(true);
        }
        paint();
        fetch_record(&ctx, &id, None);
    };
    let select_new = select.clone();
    actions.on_select_chat(move |id| select_new(id.to_string(), true));

    actions.on_choose_history(move |id| select(id.to_string(), true));

    actions.on_choose_subject(move |id| {
        let id = id.to_string();
        let ctx = CTX.get().unwrap().clone();
        let current_guard = model().lock().unwrap();
        let Some(chat_id) = current_guard.current.clone() else { return };
        let previous = current_guard.summaries.iter().find(|chat| chat.id == chat_id).and_then(|chat| chat.placement_subject_id.clone());
        drop(current_guard);
        let placement = if id.is_empty() { Value::Null } else { json!({"subjectId": id, "topicIds": [], "startMode": "scratch"}) };
        {
            let mut guard = model().lock().unwrap();
            for chat in &mut guard.summaries {
                if chat.id == chat_id {
                    chat.placement_subject_id = if id.is_empty() { None } else { Some(id.clone()) };
                }
            }
        }
        paint();
        ctx.sender.send("PUT", format!("/api/chats/{chat_id}/placement"), json!({"placement": placement}), Box::new(move |result| {
            let _ = slint::invoke_from_event_loop(move || {
                if let Err(error) = result {
                    let mut guard = model().lock().unwrap();
                    // Optimistic rollback, exactly like the web chip.
                    for chat in &mut guard.summaries {
                        if chat.id == chat_id {
                            chat.placement_subject_id = previous.clone();
                        }
                    }
                    guard.status = format!("Subject not saved: {error}");
                    drop(guard);
                    paint();
                }
            });
        }));
    });

    actions.on_send(move || {
        let draft = chat_state!().get_draft().to_string();
        let text = draft.trim().to_string();
        if text.is_empty() {
            return;
        }
        let ctx = CTX.get().unwrap().clone();
        let (chat_id, view_subjects, view_context, turn) = {
            let mut guard = model().lock().unwrap();
            // Defensive gate: a second Enter mid-stream must never reset the
            // assembler while turn 1's chunks are still arriving.
            if guard.streaming || guard.current.is_none() {
                return;
            }
            let Some(chat_id) = guard.current.clone() else { return };
            let view_subjects = view_subjects_of(&guard.open_subject_ids);
            let evidence = ScopeEvidence {
                open_subject_ids: view_subjects.clone(),
                query: text.clone(),
                current_subject_id: guard.summaries.iter().find(|chat| chat.id == chat_id).and_then(|chat| chat.placement_subject_id.clone()),
                subjects: guard.subjects.clone(),
                // The server has already ranked the library; omit a client guess.
                ranked: guard.ranked.clone(),
            };
            let _decision = infer_workspace_subject(&evidence);
            let view_context = guard.view_context.clone();
            guard.assembler.reset();
            guard.turn = guard.assembler.turn;
            let turn = guard.turn;
            guard.assembler.push_user(text.clone());
            guard.messages = guard.assembler.messages.clone();
            guard.decoder.reset();
            guard.streaming = true;
            guard.status = "Streaming".into();
            (chat_id, view_subjects, view_context, turn)
        };
        chat_state!().set_draft("".into());
        chat_state!().set_open_picker(false);
        paint();

        let body = json!({
            "chatId": chat_id,
            "input": {"type": "text", "text": text},
            "viewContext": view_context,
            "viewSubjects": sanitize_view_subjects(Some(&json!(view_subjects)))
        });
        let start_ctx = ctx.clone();
        ctx.sender.send("POST", "/api/chat", body, Box::new(move |result| {
            match result {
                Ok(_) => start_stream(&start_ctx, &chat_id, turn),
                Err(error) => {
                    let _ = slint::invoke_from_event_loop(move || {
                        let mut guard = model().lock().unwrap();
                        if guard.turn != turn {
                            return;
                        }
                        guard.streaming = false;
                        guard.status = format!("Send failed: {error}");
                        if guard.assembler.finished && !guard.messages.is_empty() {
                            guard.messages.pop();
                        }
                        drop(guard);
                        paint();
                    });
                }
            }
        }));
    });

    actions.on_stop(move || {
        let ctx = CTX.get().unwrap().clone();
        let chat_id = {
            let mut guard = model().lock().unwrap();
            guard.assembler.cancel();
            guard.messages = guard.assembler.messages.clone();
            guard.streaming = false;
            guard.status = "Stopped".into();
            guard.current.clone()
        };
        paint();
        if let Some(id) = chat_id {
            ctx.sender.send(
                "POST",
                "/api/activity/abort",
                json!({"kind": "turn", "id": id}),
                Box::new(|_| {}),
            );
        }
    });

    paint();
}

fn fetch_record(ctx: &Requests, id: &str, turn: Option<u64>) {
    let id = id.to_string();
    let ctx = ctx.clone();
    ctx.sender.send("GET", format!("/api/chats/{id}"), Value::Null, Box::new(move |result| {
        if let Ok(value) = result {
            let _ = slint::invoke_from_event_loop(move || apply_record(&app_handle(), &id, &value, turn));
        }
    }));
}

fn start_stream(ctx: &Requests, chat_id: &str, turn: u64) {
    let chat_id = chat_id.to_string();
    let path = format!("/api/chats/{chat_id}/stream");
    let weak = APP.get().unwrap().clone();
    let ctx_for_end = ctx.clone();
    let end_chat_id = chat_id.clone();
    let mut decoder = SseDecoder::default();
    let _ = ctx.streams.sender.send(
        StreamRequest {
            method: "GET",
            path,
            body: Value::Null,
            on_chunk: Box::new(move |chunk| {
                let events: Vec<String> = decoder.push(&chunk);
                if events.is_empty() {
                    return;
                }
                let weak = weak.clone();
                let expected = chat_id.clone();
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(_app) = weak.upgrade() else { return };
                    let mut guard = model().lock().unwrap();
                    if guard.current.as_deref() != Some(expected.as_str()) || guard.turn != turn {
                        return; // late chunks belong to a cancelled turn
                    }
                    for data in events {
                        let event = TurnEvent::parse(&data);
                        guard.assembler.apply(event);
                        if guard.assembler.finished {
                            break;
                        }
                    }
                    guard.messages = guard.assembler.messages.clone();
                    drop(guard);
                    paint();
                });
            }),
            on_end: Box::new(move || {
                let weak = APP.get().unwrap().clone();
                let id = end_chat_id.clone();
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(_app) = weak.upgrade() else { return };
                    let mut fetch = false;
                    {
                        let mut guard = model().lock().unwrap();
                        if guard.streaming && guard.turn == turn {
                            guard.assembler.apply(TurnEvent::Done);
                            guard.messages = guard.assembler.messages.clone();
                            guard.streaming = false;
                            guard.status.clear();
                            fetch = true;
                        }
                    }
                    paint();
                    if fetch {
                        fetch_record(&ctx_for_end, &id, Some(turn));
                    }
                });
            }),
        },
    );
}

fn markdown(messages: &[lh_chat::ChatMessage]) -> (Vec<ChatRunUi>, Vec<ChatSpanUi>) {
    let mut runs = Vec::new();
    let mut spans = Vec::new();
    for (message_index, message) in messages.iter().enumerate() {
        if message.role == "user" {
            continue;
        }
        for block in lh_md::parse(&message.text) {
            let index = runs.len() as i32;
            let (kind, text, level, inline): (&str, String, i32, Vec<lh_md::Span>) = match block {
                lh_md::Block::Code { text, .. } => ("code", text, 0, Vec::new()),
                lh_md::Block::Quote { spans: parts } => {
                    let text = parts.iter().map(|span| span.text.as_str()).collect::<String>();
                    ("quote", text, 0, parts)
                }
                lh_md::Block::Table { headers, rows } => {
                    let mut lines = vec![headers.join(" | ")];
                    lines.extend(rows.iter().map(|row| row.join(" | ")));
                    let text = lines.join("\n");
                    // Non-code runs are rendered from spans, so tables need
                    // visible text spans instead of silently disappearing.
                    ("table", text.clone(), 0, vec![lh_md::Span::plain(text)])
                }
                lh_md::Block::Rule => ("rule", "──────────".into(), 0, vec![lh_md::Span::plain("──────────")]),
                lh_md::Block::Image { alt, .. } | lh_md::Block::Audio { name: alt, .. } => {
                    let label = if alt.trim().is_empty() { "Image".into() } else { alt };
                    ("text", label.clone(), 0, vec![lh_md::Span::plain(label)])
                }
                lh_md::Block::Heading { spans: parts, level } => {
                    let text = parts.iter().map(|span| span.text.as_str()).collect::<String>();
                    ("heading", text, level as i32, parts)
                }
                lh_md::Block::Paragraph { spans: parts } => {
                    let text = parts.iter().map(|span| span.text.as_str()).collect::<String>();
                    ("text", text, 0, parts)
                }
                lh_md::Block::List { items, .. } => {
                    let parts: Vec<lh_md::Span> = items.iter().flat_map(|item| item.spans.iter().cloned()).collect();
                    let text = parts.iter().map(|span| span.text.as_str()).collect::<String>();
                    ("text", text, 0, parts)
                }
            };
            for span in &inline {
                spans.push(ChatSpanUi {
                    run: index,
                    text: span.text.clone().into(),
                    bold: span.style.bold,
                    italic: span.style.italic,
                    code: span.style.code,
                    href: span.href.clone().unwrap_or_default().into(),
                });
            }
            runs.push(ChatRunUi { message: message_index as i32, kind: kind.into(), text: text.into(), level });
        }
    }
    (runs, spans)
}

fn chip_color(hue: f64, known: bool) -> Color {
    if !known {
        return Color::from_argb_u8(0x88, 0x8f, 0x8f, 0x8f);
    }
    Color::from_hsva((hue % 360.0) as f32, 0.26, 0.58, 1.0)
}

fn paint() {
    let app = app_handle();
    let global = ChatState::get(&app);
    let guard = model().lock().unwrap();
    let messages: Vec<ChatMessageUi> = guard
        .messages
        .iter()
        .map(|message| ChatMessageUi {
            id: message.id.clone().into(),
            role: message.role.clone().into(),
            text: message.text.clone().into(),
            reasoning: message.reasoning.clone().into(),
            stopped: message.stopped,
            error: message.error.clone().into(),
        })
        .collect();
    let (runs, spans) = markdown(&guard.messages);
    let chats: Vec<ChatRowUi> = guard
        .summaries
        .iter()
        .map(|chat| ChatRowUi {
            id: chat.id.clone().into(),
            title: chat.title.clone().into(),
            meta: format!("{} message{}", chat.message_count, if chat.message_count == 1 { "" } else { "s" }).into(),
            subject: chat.placement_subject_id.clone().unwrap_or_default().into(),
        })
        .collect();
    let current_subject = guard
        .summaries
        .iter()
        .find(|chat| Some(&chat.id) == guard.current.as_ref())
        .and_then(|chat| chat.placement_subject_id.clone())
        .unwrap_or_default();
    let mut chips: Vec<SubjectChipUi> = vec![SubjectChipUi {
        id: "".into(), name: "All subjects (clear)".into(), selected: current_subject.is_empty(),
        color: chip_color(0.0, false),
    }];
    chips.extend(guard.subjects.iter().map(|subject| SubjectChipUi {
        id: subject.id.clone().into(),
        name: subject.name.clone().into(),
        selected: current_subject == subject.id,
        color: chip_color(subject.hue, true),
    }));
    let title = guard
        .summaries
        .iter()
        .find(|chat| Some(&chat.id) == guard.current.as_ref())
        .map(|chat| chat.title.clone())
        .unwrap_or_else(|| "New chat".into());
    let chip = chips.iter().find(|chip| chip.selected).cloned().unwrap_or_else(|| chips[0].clone());
    global.set_chip_name(chip.name.clone().into());
    global.set_chip_color(chip.color);
    let announcing = guard.switch_until > now_ms();
    let switch_name = if announcing { guard.switch_name.clone().unwrap_or_default() } else { String::new() };
    let placement_label = if announcing {
        format!("Switched to {switch_name} from your question")
    } else if guard.open_subject_ids.is_empty() {
        "Subject: inferred from your question".into()
    } else {
        format!("Subject: {} open tile(s)", guard.open_subject_ids.len())
    };
    global.set_chats(ModelRc::new(VecModel::from(chats)));
    global.set_messages(ModelRc::new(VecModel::from(messages)));
    global.set_runs(ModelRc::new(VecModel::from(runs)));
    global.set_spans(ModelRc::new(VecModel::from(spans)));
    global.set_subjects(ModelRc::new(VecModel::from(chips)));
    global.set_title(title.into());
    global.set_status(guard.status.clone().into());
    global.set_placement_label(placement_label.into());
    global.set_switch_name(switch_name.into());
    global.set_streaming(guard.streaming);
    drop(guard);

    // Clear the transient announcement after 4 s without spinning a timer.
    if announcing {
        slint::Timer::single_shot(Duration::from_millis(4000), || {
            {
                let mut guard = model().lock().unwrap();
                guard.switch_until = 0.0;
                guard.switch_name = None;
            }
            paint();
        });
    }
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_runs_follow_message_indices_and_keep_inline_marks() {
        let messages = vec![
            lh_chat::ChatMessage { id: "u".into(), role: "user".into(), text: "plain".into(), reasoning: String::new(), stopped: false, error: String::new() },
            lh_chat::ChatMessage { id: "a".into(), role: "assistant".into(), text: "**bold** and `code`".into(), reasoning: String::new(), stopped: false, error: String::new() },
        ];
        let (runs, spans) = markdown(&messages);
        assert!(runs.iter().all(|run| run.message == 1), "the user's plain text has no Markdown runs");
        assert!(spans.iter().any(|span| span.bold && span.text == "bold"));
        assert!(spans.iter().any(|span| span.code && span.text == "code"));
        assert!(spans.iter().all(|span| span.run >= 0));
    }

    #[test]
    fn markdown_blocks_are_visible_and_headings_keep_their_level() {
        let messages = vec![lh_chat::ChatMessage {
            id: "a".into(), role: "assistant".into(),
            text: "# Title\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n---\n\n![diagram](x.png)".into(),
            reasoning: String::new(), stopped: false, error: String::new(),
        }];
        let (runs, spans) = markdown(&messages);
        assert!(runs.iter().any(|run| run.kind == "heading" && run.level == 1));
        assert!(runs.iter().any(|run| run.kind == "table"));
        assert!(runs.iter().any(|run| run.kind == "rule"));
        assert!(spans.iter().any(|span| span.text.contains("A | B")), "table text renders from spans");
        assert!(spans.iter().any(|span| span.text == "diagram"), "image alt text renders");
    }
}
