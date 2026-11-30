//! Test/dev sidecar: answers every `SNAPSHOT_PATHS` endpoint with
//! representative JSON, plus a streaming `/api/echo`, over the same JSON-lines
//! protocol as the real dispatcher. This lets the offline UI demonstrate the
//! snapshot-first behaviour without any 404 refresh failures.
//!
//! Test hooks (env vars): `LH_MOCK_DELAY_MS` delays each response, and
//! `LH_MOCK_EXIT_AFTER=N` exits after N requests so client restart can be
//! exercised.

mod fixtures;

use base64::Engine;
use lh_core::protocol::{Request, Response};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::time::Duration;

fn main() {
    let delay = std::env::var("LH_MOCK_DELAY_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .map(Duration::from_millis);
    let exit_after = std::env::var("LH_MOCK_EXIT_AFTER")
        .ok()
        .and_then(|value| value.parse::<usize>().ok());
    let mut handled = 0usize;
    // T173: suggestion actions mutate the in-memory fixture for this process.
    let mut study_library = fixtures::library();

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
                eprintln!("lh-mock-sidecar: bad request ({error}): {line}");
                continue;
            }
        };
        if write_response(&mut out, &request, &mut study_library).is_err() {
            break; // parent closed the pipe
        }
        handled += 1;
        if exit_after.is_some_and(|limit| handled >= limit) {
            break;
        }
    }
}

fn write_response(out: &mut impl Write, request: &Request, study_library: &mut Value) -> io::Result<()> {
    let body = match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/api/health") => Some(json!({"status": "ok", "version": 1})),
        ("GET", "/api/settings") => Some(json!({
            "version": 1,
            "appearance": {"theme": "default", "style": "minimal", "reducedMotion": false}
        })),
        // Keep the captions honest: `status` is what the shell shows.
        ("GET", "/api/today") => Some(json!({"status": "4 tasks due today", "version": 1, "tasks": []})),
        ("GET", "/api/subjects") => Some(json!({"status": "12 subjects", "version": 1, "subjects": []})),
        ("GET", "/api/workspace") => Some(json!({"status": "3 columns ready", "version": 1, "columns": []})),
        // T173: subjects list, subject page, links and note attachments.
        ("GET", "/api/study/library") => Some(study_library.clone()),
        ("GET", "/api/study/links") => Some(fixtures::links()),
        ("GET", "/api/note-attachments") => Some(fixtures::attachments()),
        ("POST", "/api/study/library") => {
            let answer = fixtures::apply_library_action(study_library, &request.body);
            if answer.get("error").is_none() {
                if let Some(library) = answer.get("library") {
                    *study_library = library.clone();
                }
            }
            Some(answer)
        }
        ("GET", path) if path.starts_with("/api/study/pages/") => {
            let rest = path.trim_start_matches("/api/study/pages/");
            let mut parts = rest.split('/');
            let material = parts.next().unwrap_or_default();
            let page = parts.next().and_then(|raw| raw.split('?').next()).and_then(|raw| raw.parse().ok()).unwrap_or(0);
            fixtures::note_page(material, page)
        }
        // The client streams attachment bytes; the fixture is a real 1×1 PNG
        // so the native reader can decode an image sourced from an API URL.
        ("POST", "/api/study/note-image") => return write_bytes(out, request.id, &base64::engine::general_purpose::STANDARD
            .decode(fixtures::NOTE_IMAGE_BASE64).unwrap_or_default()),
        ("POST", "/api/echo") => return write_stream(out, request),
        _ => None,
    };
    match body {
        Some(body) => write_json(out, request.id, 200, body),
        None => write_json(out, request.id, 404, json!({"error": "not_found"})),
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
