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
use std::io::{self, BufRead, Write};
use std::sync::Mutex;
use std::time::Duration;

struct State {
    settings: Mutex<Value>,
    keys: Mutex<Value>,
}

impl State {
    fn new() -> Self {
        let settings = parse(fixtures::SETTINGS);
        Self {
            settings: Mutex::new(settings.get("settings").cloned().unwrap_or_else(|| json!({}))),
            keys: Mutex::new(parse(fixtures::KEYS)),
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
        ("GET", "/api/workspace") => Some(json!({"status": "3 columns ready", "version": 1, "columns": []})),
        // T173: subjects list, subject page, links and note attachments.
        ("GET", "/api/study/library") => Some(study_library.clone()),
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
