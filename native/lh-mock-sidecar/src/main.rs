//! Test/dev sidecar: answers every `SNAPSHOT_PATHS` endpoint with the shared
//! fixtures from `lh-core::fixtures`, plus the T172 write routes and a streaming
//! `/api/echo`, over the same JSON-lines protocol as the real dispatcher.
//!
//! Keys are never logged: only masked status rows leave this process. The
//! in-memory settings/key state lets an optimistic write be acknowledged and
//! read back immediately, matching the web app's replace-whole section writes.
//!
//! Test hooks (env vars): `LH_MOCK_DELAY_MS` delays each response, and
//! `LH_MOCK_EXIT_AFTER=N` exits after N requests so client restart can be
//! exercised.

mod study_fixtures;

use base64::Engine;
use lh_core::fixtures;
use lh_core::protocol::{Request, Response};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::sync::Mutex;
use std::time::Duration;

struct State {
    settings: Mutex<Value>,
    keys: Mutex<Value>,
    chats: Mutex<Vec<Value>>,
    messages: Mutex<HashMap<String, Vec<Value>>>,
    turns: Mutex<HashMap<String, String>>,
}

impl State {
    fn new() -> Self {
        let settings = parse(fixtures::SETTINGS);
        let chats: Vec<Value> = parse(fixtures::CHATS)
            .get("chats")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut messages = HashMap::new();
        for (index, chat) in chats.iter().enumerate() {
            let id = chat.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            messages.insert(id.clone(), vec![
                json!({"id": format!("{id}-user"), "role": "user", "content": [{"type": "text", "text": "What should I revise today?"}]}),
                json!({"id": format!("{id}-assistant"), "role": "assistant", "content": [{"type": "text", "text": "Let's start with the topics you covered in your last session."}]}),
            ]);
            let _ = index;
        }
        Self {
            settings: Mutex::new(settings.get("settings").cloned().unwrap_or_else(|| json!({}))),
            keys: Mutex::new(parse(fixtures::KEYS)),
            chats: Mutex::new(chats),
            messages: Mutex::new(messages),
            turns: Mutex::new(HashMap::new()),
        }
    }
}

fn parse(text: &str) -> Value {
    serde_json::from_str(text).expect("fixture is valid JSON")
}

fn main() {
    let delay = std::env::var("LH_MOCK_DELAY_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .map(Duration::from_millis);
    let exit_after = std::env::var("LH_MOCK_EXIT_AFTER")
        .ok()
        .and_then(|value| value.parse::<usize>().ok());
    let mut handled = 0usize;
    let state = State::new();
    // T173: suggestion actions mutate the in-memory fixture for this process.
    let mut study_library = study_fixtures::library();

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(_) => break,
        };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(delay) = delay {
            std::thread::sleep(delay);
        }
        let request: Request = match serde_json::from_str(&line) {
            Ok(request) => request,
            Err(error) => {
                eprintln!("lh-mock-sidecar: bad request ({error})");
                continue;
            }
        };
        if write_response(&mut out, &request, &state, &mut study_library).is_err() {
            break; // parent closed the pipe
        }
        handled += 1;
        if exit_after.is_some_and(|limit| handled >= limit) {
            break;
        }
    }
}

fn write_response(out: &mut impl Write, request: &Request, state: &State, study_library: &mut Value) -> io::Result<()> {
    let (path, query) = match request.path.split_once('?') {
        Some((path, query)) => (path, query),
        None => (request.path.as_str(), ""),
    };
    let method = request.method.as_str();
    let body = match (method, path) {
        ("GET", "/api/health") => Some(json!({"status": "ok", "version": 1})),
        ("GET", "/api/settings") => {
            let mut envelope = parse(fixtures::SETTINGS);
            envelope["settings"] = state.settings.lock().unwrap().clone();
            Some(envelope)
        }
        ("GET", "/api/settings/prompts") => Some(parse(fixtures::SETTINGS_PROMPTS)),
        ("PUT", p) if p.starts_with("/api/settings/") => {
            let section = &p["/api/settings/".len()..];
            if section.is_empty() || section == "prompts" {
                None
            } else {
                let mut record = state.settings.lock().unwrap();
                record[section] = request.body.clone();
                Some(json!({"status": "Settings saved", "settings": record.clone()}))
            }
        }
        ("GET", "/api/today") => {
            let mut today = parse(fixtures::TODAY);
            if let Some(date) = query_value(query, "date") {
                if is_date(date) {
                    today["date"] = json!(date);
                }
            }
            Some(today)
        }
        ("POST", "/api/today/tasks") => Some(created_task(&request.body)),
        ("PATCH", p) if p.starts_with("/api/today/tasks/") => {
            let id = &p["/api/today/tasks/".len()..];
            Some(patched_task(id, &request.body))
        }
        ("DELETE", p) if p.starts_with("/api/today/tasks/") => {
            let id = &p["/api/today/tasks/".len()..];
            Some(json!({"status": "Task removed", "id": id, "synced": true}))
        }
        ("GET", "/api/today/widget-pictures") => Some(parse(fixtures::WIDGET_PICTURES)),
        ("GET", "/api/usage") => Some(parse(fixtures::USAGE)),
        ("GET", "/api/keys") => Some(state.keys.lock().unwrap().clone()),
        ("PUT", p) if p.starts_with("/api/keys/") => Some(saved_key(p, &request.body, state)),
        ("DELETE", p) if p.starts_with("/api/keys/") => Some(deleted_key(p, state)),
        ("GET", "/api/themes") => Some(parse(fixtures::THEMES)),
        ("GET", "/api/models") => Some(parse(fixtures::MODELS)),
        ("GET", "/api/subjects") => Some(json!({"status": "12 subjects", "version": 1, "subjects": []})),
        ("GET", "/api/workspace") => Some(parse(fixtures::WORKSPACE)),
        // T173: subjects list, subject page, links and note attachments.
        ("GET", "/api/study/library") => Some(study_library.clone()),
        ("GET", "/api/study/map") => Some(parse(fixtures::STUDY_MAP)),
        ("GET", "/api/study/links") => Some(study_fixtures::links()),
        ("GET", "/api/note-attachments") => Some(study_fixtures::attachments()),
        ("POST", "/api/study/library") => {
            let answer = study_fixtures::apply_library_action(study_library, &request.body);
            if answer.get("error").is_none() {
                if let Some(library) = answer.get("library") {
                    *study_library = library.clone();
                }
            }
            Some(answer)
        }
        // T177: note save/create and the PDF file stream.
        ("POST", "/api/study/note") => Some(study_fixtures::create_note(study_library, &request.body)),
        ("POST", path) if path.starts_with("/api/study/materials/") && path.ends_with("/text") => {
            let id = &path["/api/study/materials/".len()..path.len() - "/text".len()];
            Some(study_fixtures::save_note_text(study_library, id, &request.body))
        }
        ("POST", path) if path.starts_with("/api/study/materials/") && path.ends_with("/file") => {
            return write_bytes(out, request.id, include_bytes!("../../../tests/fixtures/sample-3page.pdf"));
        }
        ("GET", path) if path.starts_with("/api/study/pages/") => {
            let rest = path.trim_start_matches("/api/study/pages/");
            let mut parts = rest.split('/');
            let material = parts.next().unwrap_or_default();
            let page = parts.next().and_then(|raw| raw.split('?').next()).and_then(|raw| raw.parse().ok()).unwrap_or(0);
            study_fixtures::note_page(material, page)
        }
        // The client streams attachment bytes; the fixture is a real 1×1 PNG
        // so the native reader can decode an image sourced from an API URL.
        ("POST", "/api/study/note-image") => return write_bytes(out, request.id, &base64::engine::general_purpose::STANDARD
            .decode(study_fixtures::NOTE_IMAGE_BASE64).unwrap_or_default()),
        // T179: chat list, session records, turn admission and the SSE reattach
        // wire. The POST only acknowledges; all output arrives on the stream.
        ("GET", "/api/chats") => {
            let mut chats = state.chats.lock().unwrap().clone();
            let messages = state.messages.lock().unwrap();
            for chat in &mut chats {
                let id = chat.get("id").and_then(Value::as_str).unwrap_or("");
                chat["messages"] = json!(messages.get(id).cloned().unwrap_or_default());
            }
            drop(messages);
            let status = format!("{} session{}", chats.len(), if chats.len() == 1 { "" } else { "s" });
            Some(json!({"status": status, "chats": chats}))
        }
        ("POST", "/api/chats") => Some(create_chat(&request.body, state)),
        ("POST", "/api/chat") => Some(start_turn(&request.body, state)),
        ("POST", "/api/activity/abort") => Some(abort_turn(&request.body, state)),
        ("GET", path) if path.starts_with("/api/chats/") && path.ends_with("/stream") => {
            let id = &path["/api/chats/".len()..path.len() - "/stream".len()];
            return write_turn_stream(out, request.id, id, state);
        }
        ("PUT", path) if path.starts_with("/api/chats/") && path.ends_with("/placement") => {
            let id = &path["/api/chats/".len()..path.len() - "/placement".len()];
            Some(save_placement(id, &request.body, state))
        }
        ("GET", path) if path.starts_with("/api/chats/") => Some(chat_record(path.trim_start_matches("/api/chats/"), state)),
        ("POST", "/api/echo") => return write_stream(out, request),
        _ => None,
    };
    // Any successful write that returns a library becomes the new baseline.
    if let Some(ref body) = body {
        if body.get("error").is_none() && body.get("library").is_some() {
            *study_library = body["library"].clone();
        }
    }
    match body {
        Some(body) => write_json(out, request.id, 200, body),
        None => write_json(out, request.id, 404, json!({"error": "not_found"})),
    }
}

fn query_value<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query.split('&').find_map(|part| part.strip_prefix(&format!("{key}=")))
}

fn is_date(value: &str) -> bool {
    let parts: Vec<&str> = value.split('-').collect();
    parts.len() == 3
        && parts[0].len() == 4
        && parts[1].len() == 2
        && parts[2].len() == 2
        && parts.iter().all(|part| part.bytes().all(|byte| byte.is_ascii_digit()))
}

fn created_task(body: &Value) -> Value {
    let title = body.get("title").and_then(Value::as_str).unwrap_or("Untitled").trim().to_string();
    let date = body.get("date").and_then(Value::as_str).unwrap_or("2026-11-30");
    let mut acknowledgement = parse(fixtures::TASK_WRITE);
    acknowledgement["task"]["id"] = json!(format!("task_{:08x}", title.len() + date.len()));
    acknowledgement["task"]["title"] = json!(title);
    acknowledgement
}

fn patched_task(id: &str, body: &Value) -> Value {
    let mut acknowledgement = parse(fixtures::TASK_WRITE);
    acknowledgement["task"]["id"] = json!(id);
    if let Some(done) = body.get("done").and_then(Value::as_bool) {
        acknowledgement["task"]["done"] = json!(done);
    }
    if let Some(title) = body.get("title").and_then(Value::as_str) {
        acknowledgement["task"]["title"] = json!(title);
    }
    acknowledgement
}

fn saved_key(path: &str, body: &Value, state: &State) -> Value {
    let id = &path["/api/keys/".len()..];
    let length = body
        .get("value")
        .and_then(Value::as_str)
        .map(|value| value.trim().len())
        .unwrap_or(0);
    let mut keys = state.keys.lock().unwrap();
    let row = keys["keys"]
        .as_array_mut()
        .and_then(|rows| rows.iter_mut().find(|row| row.get("id").and_then(Value::as_str) == Some(id)));
    match row {
        Some(row) => {
            // Only the length crosses this boundary; the value is never stored
            // in a status row, response, or log line.
            row["present"] = json!(length > 0);
            row["masked"] = json!(lh_core::mask_key(id, &"•".repeat(length)));
            row["source"] = json!("file");
            json!({"status": row.clone()})
        }
        None => json!({"status": {"id": id, "present": false, "masked": null, "source": "none", "shadowedByEnv": false}}),
    }
}

fn deleted_key(path: &str, state: &State) -> Value {
    let id = &path["/api/keys/".len()..];
    let mut keys = state.keys.lock().unwrap();
    if let Some(row) = keys["keys"]
        .as_array_mut()
        .and_then(|rows| rows.iter_mut().find(|row| row.get("id").and_then(Value::as_str) == Some(id)))
    {
        row["present"] = json!(false);
        row["masked"] = Value::Null;
        row["source"] = json!("none");
        json!({"status": *row})
    } else {
        json!({"status": {"id": id, "present": false, "masked": null, "source": "none", "shadowedByEnv": false}})
    }
}

fn create_chat(body: &Value, state: &State) -> Value {
    let title = body.get("title").and_then(Value::as_str).unwrap_or("Untitled session");
    let id = format!("chat_{:06x}", state.chats.lock().unwrap().len() + 1);
    let workspace = body.get("workspace").and_then(Value::as_bool).unwrap_or(false);
    let mut chat = json!({
        "id": id, "title": title, "kind": "teach", "createdAt": "2026-11-30T12:00:00Z",
        "updatedAt": "2026-11-30T12:00:00Z", "messageCount": 0, "phase": "teach",
        "pendingQuestion": false, "pendingProblem": false, "busy": false, "compacting": false
    });
    if workspace {
        chat["workspace"] = json!(true);
    }
    if let Some(placement) = body.get("placement").filter(|placement| !placement.is_null()) {
        chat["placement"] = placement.clone();
    }
    state.chats.lock().unwrap().push(chat.clone());
    state.messages.lock().unwrap().insert(id.clone(), Vec::new());
    json!({"id": id, "title": title})
}

fn chat_record(id: &str, state: &State) -> Value {
    let mut record = state
        .chats
        .lock()
        .unwrap()
        .iter()
        .find(|chat| chat.get("id").and_then(Value::as_str) == Some(id))
        .cloned()
        .unwrap_or_else(|| json!({"id": id, "title": "Untitled session"}));
    let messages = state.messages.lock().unwrap().get(id).cloned().unwrap_or_default();
    record["messageCount"] = json!(messages.len());
    record["messages"] = json!(messages);
    record
}

fn start_turn(body: &Value, state: &State) -> Value {
    let Some(chat_id) = body.get("chatId").and_then(Value::as_str) else {
        return json!({"error": "Unknown chat"});
    };
    let text = body
        .get("input")
        .and_then(|input| input.get("text"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if text.is_empty() {
        return json!({"error": "text input requires non-empty text"});
    }
    if !state.chats.lock().unwrap().iter().any(|chat| chat.get("id").and_then(Value::as_str) == Some(chat_id)) {
        return json!({"error": "Unknown chat"});
    }
    let user_id = format!("{chat_id}-user-{}", state.messages.lock().unwrap().len());
    state.messages.lock().unwrap().entry(chat_id.to_string()).or_default().push(json!({
        "id": user_id,
        "role": "user",
        "content": [{"type": "text", "text": text}]
    }));
    let answer = format!("You asked about {text}. Here is a short, streamed answer for the native chat.");
    state.turns.lock().unwrap().insert(chat_id.to_string(), answer);
    json!({"ok": true})
}

fn abort_turn(body: &Value, state: &State) -> Value {
    let id = body.get("id").and_then(Value::as_str).unwrap_or("");
    match state.turns.lock().unwrap().remove(id) {
        Some(_) => json!({"ok": true}),
        None => json!({"ok": false, "reason": "not_running"}),
    }
}

fn save_placement(id: &str, body: &Value, state: &State) -> Value {
    let placement = body.get("placement").cloned().unwrap_or(Value::Null);
    if let Some(chat) = state.chats.lock().unwrap().iter_mut().find(|chat| chat.get("id").and_then(Value::as_str) == Some(id)) {
        if placement.is_null() {
            chat.as_object_mut().unwrap().remove("placement");
        } else {
            chat["placement"] = placement.clone();
        }
    }
    json!({"id": id, "placement": placement})
}

/// Emit the web's SSE turn wire over base64 chunk frames. Every update carries
/// the FULL partial message, so the native assembler replaces by slot.
fn write_turn_stream(out: &mut impl Write, id: u64, chat_id: &str, state: &State) -> io::Result<()> {
    let answer = state.turns.lock().unwrap().remove(chat_id);
    let Some(answer) = answer else {
        return write_bytes(out, id, b"data: {\"type\":\"turn-settled\"}\n\ndata: [DONE]\n\n");
    };
    let message_id = format!("{chat_id}-streamed");
    // One frame per token, with a small delay, so the native chat visibly
    // assembles the answer token by token instead of a back-to-back burst.
    write_sse_event(out, id, r#"{"type":"agent_start"}"#)?;
    let mut partial = String::new();
    for (index, token) in answer.split_whitespace().enumerate() {
        if index > 0 {
            partial.push(' ');
        }
        partial.push_str(token);
        let message = json!({"id": message_id, "role": "assistant", "content": [{"type": "text", "text": partial}]});
        let kind = if index == 0 { "message_start" } else { "message_update" };
        write_sse_event(out, id, &json!({"type": kind, "message": message}).to_string())?;
        // Persist only what has actually streamed. An aborted turn leaves a
        // partial record, never the complete answer.
        let mut messages = state.messages.lock().unwrap();
        if let Some(rows) = messages.get_mut(chat_id) {
            let content = json!([{"type": "text", "text": partial}]);
            if let Some(row) = rows.iter_mut().find(|row| row.get("id").and_then(Value::as_str) == Some(message_id.as_str())) {
                row["content"] = content;
            } else {
                rows.push(json!({"id": message_id, "role": "assistant", "content": content}));
            }
        }
        drop(messages);
        std::thread::sleep(Duration::from_millis(24));
    }
    let final_message = json!({"id": message_id, "role": "assistant", "content": [{"type": "text", "text": answer}]});
    write_sse_event(out, id, &json!({"type": "message_end", "message": final_message}).to_string())?;
    write_sse_event(out, id, &json!({"type": "agent_end", "messages": [json!({"id": message_id, "role": "assistant", "content": [{"type": "text", "text": answer}]})]}).to_string())?;
    write_sse_event(out, id, r#"{"type":"turn-settled"}"#)?;
    write_sse_event(out, id, "[DONE]")
}

/// Write one SSE frame as base64 chunk lines, flush it, then pause briefly.
fn write_sse_event(out: &mut impl Write, id: u64, event: &str) -> io::Result<()> {
    let frame = format!("data: {event}\n\n");
    write_bytes(out, id, frame.as_bytes())?;
    std::thread::sleep(Duration::from_millis(12));
    Ok(())
}

fn write_json(out: &mut impl Write, id: u64, status: u16, body: Value) -> io::Result<()> {
    write_line(
        out,
        &json!(Response {
            id,
            status,
            headers: [("content-type".to_string(), "application/json".to_string())].into_iter().collect(),
            body: body.to_string(),
        }),
    )
}

fn write_bytes(out: &mut impl Write, id: u64, bytes: &[u8]) -> io::Result<()> {
    for chunk in bytes.chunks(8) {
        let encoded = base64::engine::general_purpose::STANDARD.encode(chunk);
        write_line(out, &json!({"id": id, "chunk": encoded}))?;
    }
    write_line(out, &json!({"id": id, "end": true}))
}

fn write_stream(out: &mut impl Write, request: &Request) -> io::Result<()> {
    let text = match &request.body {
        Value::Object(map) => map.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
        other => other.to_string(),
    };
    for chunk in text.as_bytes().chunks(8) {
        let encoded = base64::engine::general_purpose::STANDARD.encode(chunk);
        write_line(out, &json!({"id": request.id, "chunk": encoded}))?;
    }
    write_line(out, &json!({"id": request.id, "end": true}))
}

fn write_line(out: &mut impl Write, value: &Value) -> io::Result<()> {
    let mut line = serde_json::to_string(value)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    line.push('\n');
    out.write_all(line.as_bytes())?;
    out.flush()
}
