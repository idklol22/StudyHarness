//! T179 — the host side of `ui/chat.slint`.
//!
//! The session list paints from the snapshot before the first frame. A send
//! uses the web's two-wire flow (POST acknowledges, GET streams SSE); chunks
//! are assembled in `lh-chat` and repainted on the UI thread, token by token.

use crate::{App, ChatActions, ChatMessageUi, ChatRowUi, ChatRunUi, ChatSpanUi, ChatState, SubjectChipUi};
use lh_chat::{
    decode_record, infer_workspace_subject, sanitize_view_subjects, should_switch_subject,
    ChatSummary, ScopeEvidence, SseDecoder, StreamAssembler, SubjectRef, TurnEvent,
};
use lh_core::Snapshot;
use lh_study::Library;
use serde_json::{json, Value};
use slint::{ComponentHandle, Global, ModelRc, VecModel, Weak};
use std::sync::{Arc, Mutex, OnceLock};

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
    current: Option<String>,
    messages: Vec<lh_chat::ChatMessage>,
    subjects: Vec<SubjectRef>,
    assembler: StreamAssembler,
    decoder: SseDecoder,
    streaming: bool,
    status: String,
}

impl Default for Model {
    fn default() -> Self {
        Self {
            summaries: Vec::new(), current: None, messages: Vec::new(), subjects: Vec::new(),
            assembler: StreamAssembler::default(), decoder: SseDecoder::default(),
            streaming: false, status: String::new(),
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

macro_rules! chat_state {
    () => { ChatState::get(&app_handle()) };
}

/// Paint the cached session list and the cached current record synchronously.
pub fn apply_snapshot(app: &App, snapshot: &Snapshot) {
    let _ = APP.set(app.as_weak());
    let summaries = ChatSummary::decode_list(snapshot.get("/api/chats"));
    let library = Library::from_json(snapshot.get("/api/study/library"));
    let subjects: Vec<SubjectRef> = library
        .subjects
        .iter()
        .map(|subject| SubjectRef { id: subject.id.clone(), name: subject.name.clone() })
        .collect();
    // Keep the open session when a fresh snapshot arrives; pick the first
    // cached one only for the very first frame.
    let mut guard = model().lock().unwrap();
    guard.summaries = summaries;
    if guard.subjects.is_empty() {
        guard.subjects = subjects;
    }
    let current = guard.current.clone().or_else(|| guard.summaries.first().map(|chat| chat.id.clone()));
    guard.current = current.clone();
    if let Some(id) = &current {
        if guard.messages.is_empty() || guard.assembler.finished {
            let cached = snapshot.get(&format!("/api/chats/{id}"));
            guard.messages = decode_record(cached);
            guard.assembler = StreamAssembler::new(guard.messages.clone());
        }
    }
    drop(guard);
    paint();
}

/// Cached record refreshes land in the shared snapshot and must repaint the
/// open chat without ever clearing it.
pub fn apply_record(app: &App, id: &str, value: &Value) {
    let mut guard = model().lock().unwrap();
    if guard.current.as_deref() != Some(id) || guard.streaming {
        return;
    }
    guard.messages = decode_record(Some(value));
    let messages = guard.messages.clone();
    guard.assembler.reconcile(messages);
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
                            guard.status.clear();
                        }
                        chat_state!().set_open(true);
                        paint();
                        fetch_record(&reply_ctx, &id);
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

    actions.on_select_chat(move |id| {
        let id = id.to_string();
        let ctx = CTX.get().unwrap().clone();
        {
            let mut guard = model().lock().unwrap();
            guard.current = Some(id.clone());
            guard.messages.clear();
            guard.assembler = StreamAssembler::default();
            guard.status.clear();
        }
        chat_state!().set_open(true);
        paint();
        fetch_record(&ctx, &id);
    });

    actions.on_choose_history(move |id| {
        let id = id.to_string();
        let mut guard = model().lock().unwrap();
        guard.current = Some(id);
        drop(guard);
        paint();
    });

    actions.on_choose_subject(move |id| {
        let id = id.to_string();
        let ctx = CTX.get().unwrap().clone();
        let current_guard = model().lock().unwrap();
        let Some(chat_id) = current_guard.current.clone() else { return };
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
        let path = format!("/api/chats/{chat_id}/placement");
        ctx.sender.send("PUT", path, json!({"placement": placement}), Box::new(move |result| {
            let _ = slint::invoke_from_event_loop(move || {
                if let Err(error) = result {
                    let mut guard = model().lock().unwrap();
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
        chat_state!().set_draft("".into());
        let ctx = CTX.get().unwrap().clone();
        let guard = model().lock().unwrap();
        let Some(chat_id) = guard.current.clone() else { return };
        let subjects = guard.subjects.clone();
        let inference = ScopeEvidence {
            open_subject_ids: Vec::new(), query: text.clone(), current_subject_id: guard
                .summaries
                .iter()
                .find(|chat| chat.id == chat_id)
                .and_then(|chat| chat.placement_subject_id.clone()),
            subjects, ranked: Vec::new(),
        };
        let decision = infer_workspace_subject(&inference);
        let is_workspace = guard.summaries.iter().find(|chat| chat.id == chat_id).is_some_and(|chat| chat.workspace);
        let view_subjects: Vec<Value> = decision.subject_id.iter().map(|id| json!(id)).collect();
        drop(guard);
        // Workspace inference is authoritative on the server. We mirror the
        // decision for the chip label and carry the open subject ids so the
        // server sees the same evidence; no mid-turn change is ever guessed.
        if is_workspace && should_switch_subject(inference.current_subject_id.as_deref(), &decision) {
            let ctx2 = ctx.clone();
            let chat_id2 = chat_id.clone();
            let subject = decision.subject_id.clone().unwrap_or_default();
            ctx.sender.send(
                "PUT",
                format!("/api/chats/{chat_id}/placement"),
                json!({"placement": {"subjectId": subject, "topicIds": [], "startMode": "scratch"}}),
                Box::new(move |result| {
                    let _ = result;
                    fetch_record(&ctx2, &chat_id2);
                }),
            );
        }
        {
            let mut guard = model().lock().unwrap();
            guard.assembler.reset();
            guard.assembler.push_user(text.clone());
            guard.messages = guard.assembler.messages.clone();
            guard.decoder.reset();
            guard.streaming = true;
            guard.status = "Streaming".into();
        }
        paint();

        let body = json!({
            "chatId": chat_id,
            "input": {"type": "text", "text": text},
            "viewSubjects": sanitize_view_subjects(Some(&json!(view_subjects)))
        });
        let start_ctx = ctx.clone();
        ctx.sender.send("POST", "/api/chat", body, Box::new(move |result| {
            match result {
                Ok(_) => start_stream(&start_ctx, &chat_id),
                Err(error) => {
                    let _ = slint::invoke_from_event_loop(move || {
                        let mut guard = model().lock().unwrap();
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

fn fetch_record(ctx: &Requests, id: &str) {
    let id = id.to_string();
    let ctx = ctx.clone();
    ctx.sender.send("GET", format!("/api/chats/{id}"), Value::Null, Box::new(move |result| {
        if let Ok(value) = result {
            let _ = slint::invoke_from_event_loop(move || apply_record(&app_handle(), &id, &value));
        }
    }));
}

fn start_stream(ctx: &Requests, chat_id: &str) {
    let chat_id = chat_id.to_string();
    let path = format!("/api/chats/{chat_id}/stream");
    let weak = APP.get().unwrap().clone();
    let ui_chat = chat_id.clone();
    let ctx_for_end = ctx.clone();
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
                let expected = ui_chat.clone();
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(_app) = weak.upgrade() else { return };
                    let mut guard = model().lock().unwrap();
                    if guard.current.as_deref() != Some(expected.as_str()) {
                        return;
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
                let id = chat_id.clone();
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(_app) = weak.upgrade() else { return };
                    {
                        let mut guard = model().lock().unwrap();
                        if guard.streaming {
                            guard.assembler.apply(TurnEvent::Done);
                            guard.messages = guard.assembler.messages.clone();
                            guard.streaming = false;
                            guard.status.clear();
                        }
                    }
                    paint();
                    fetch_record(&ctx_for_end, &id);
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
            let (kind, text, inline): (&str, String, Vec<lh_md::Span>) = match block {
                lh_md::Block::Code { text, .. } => ("code", text, Vec::new()),
                lh_md::Block::Quote { spans: parts } => {
                    let text = parts.iter().map(|span| span.text.as_str()).collect::<String>();
                    ("quote", text, parts)
                }
                lh_md::Block::Table { headers, rows } => {
                    let mut lines = vec![headers.join(" | ")];
                    lines.extend(rows.iter().map(|row| row.join(" | ")));
                    ("table", lines.join("\n"), Vec::new())
                }
                lh_md::Block::Rule => ("rule", String::new(), Vec::new()),
                lh_md::Block::Image { alt, .. } | lh_md::Block::Audio { name: alt, .. } => ("text", alt, Vec::new()),
                lh_md::Block::Heading { spans: parts, .. } | lh_md::Block::Paragraph { spans: parts } => {
                    let text = parts.iter().map(|span| span.text.as_str()).collect::<String>();
                    ("text", text, parts)
                }
                lh_md::Block::List { items, .. } => {
                    let parts: Vec<lh_md::Span> = items.iter().flat_map(|item| item.spans.iter().cloned()).collect();
                    let text = parts.iter().map(|span| span.text.as_str()).collect::<String>();
                    ("text", text, parts)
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
            runs.push(ChatRunUi { message: message_index as i32, kind: kind.into(), text: text.into(), level: 0 });
        }
    }
    (runs, spans)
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
    let mut chips: Vec<SubjectChipUi> = vec![SubjectChipUi { id: "".into(), name: "All subjects".into(), selected: current_subject.is_empty() }];
    chips.extend(guard.subjects.iter().map(|subject| SubjectChipUi {
        id: subject.id.clone().into(),
        name: subject.name.clone().into(),
        selected: current_subject == subject.id,
    }));
    let title = guard
        .summaries
        .iter()
        .find(|chat| Some(&chat.id) == guard.current.as_ref())
        .map(|chat| chat.title.clone())
        .unwrap_or_else(|| "New chat".into());
    let placement_label = guard
        .subjects
        .iter()
        .find(|subject| subject.id == current_subject)
        .map(|subject| format!("Subject: {}", subject.name))
        .unwrap_or_else(|| "Subject: inferred from your question".into());
    global.set_chats(ModelRc::new(VecModel::from(chats)));
    global.set_messages(ModelRc::new(VecModel::from(messages)));
    global.set_runs(ModelRc::new(VecModel::from(runs)));
    global.set_spans(ModelRc::new(VecModel::from(spans)));
    global.set_subjects(ModelRc::new(VecModel::from(chips)));
    global.set_title(title.into());
    global.set_status(guard.status.clone().into());
    global.set_placement_label(placement_label.into());
    global.set_streaming(guard.streaming);
    drop(guard);
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_runs_follow_message_indices_and_keep_inline_marks() {
        let messages = vec![
            lh_chat::ChatMessage { id: "u".into(), role: "user".into(), text: "plain".into(), stopped: false, error: String::new() },
            lh_chat::ChatMessage { id: "a".into(), role: "assistant".into(), text: "**bold** and `code`".into(), stopped: false, error: String::new() },
        ];
        let (runs, spans) = markdown(&messages);
        assert!(runs.iter().all(|run| run.message == 1), "the user's plain text has no Markdown runs");
        assert!(spans.iter().any(|span| span.bold && span.text == "bold"));
        assert!(spans.iter().any(|span| span.code && span.text == "code"));
        assert!(spans.iter().all(|span| span.run >= 0));
    }
}

