//! Test/dev sidecar: answers every `SNAPSHOT_PATHS` endpoint with
//! representative JSON, plus a streaming `/api/echo`, over the same JSON-lines
//! protocol as the real dispatcher. This lets the offline UI demonstrate the
//! snapshot-first behaviour without any 404 refresh failures.
//!
//! Test hooks (env vars): `LH_MOCK_DELAY_MS` delays each response, and
//! `LH_MOCK_EXIT_AFTER=N` exits after N requests so client restart can be
//! exercised.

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
        if write_response(&mut out, &request).is_err() {
            break; // parent closed the pipe
        }
        handled += 1;
        if exit_after.is_some_and(|limit| handled >= limit) {
            break;
        }
    }
}

fn write_response(out: &mut impl Write, request: &Request) -> io::Result<()> {
    let body = match request.path.as_str() {
        "/api/health" => Some(json!({"status": "ok", "version": 1})),
        "/api/settings" => Some(json!({
            "version": 1,
            "appearance": {"theme": "default", "style": "minimal", "reducedMotion": false}
        })),
        // Keep the captions honest: `status` is what the shell shows.
        "/api/today" => Some(json!({"status": "4 tasks due today", "version": 1, "tasks": []})),
        "/api/subjects" => Some(json!({"status": "12 subjects", "version": 1, "subjects": []})),
        "/api/workspace" => Some(json!({"status": "3 columns ready", "version": 1, "columns": []})),
        "/api/echo" => return write_stream(out, request),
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
