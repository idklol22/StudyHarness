//! The JSON-lines-over-stdio sidecar wire format (see `../PROTOCOL.md`).
//!
//! One object per line, UTF-8, `\n` terminated. Requests go to the child's
//! stdin; responses/chunks come back on its stdout. `id` multiplexes
//! concurrent requests on a single pair of pipes.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// Request sent by the app to the sidecar.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Request {
    /// Monotonically increasing multiplexing key, unique per connection.
    pub id: u64,
    /// Upper-case HTTP method (`GET`, `POST`, …).
    pub method: String,
    /// Path relative to the backend root, e.g. `/api/health`.
    pub path: String,
    /// String-to-string headers; empty when absent on the wire.
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// JSON body. `null` when absent on the wire.
    #[serde(default)]
    pub body: Value,
}

impl Request {
    pub fn new(id: u64, method: impl Into<String>, path: impl Into<String>, body: Value) -> Self {
        Self { id, method: method.into(), path: path.into(), headers: BTreeMap::new(), body }
    }

    pub fn with_header(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.insert(key.into(), value.into());
        self
    }
}

/// Terminal response for a request. `body` is the raw UTF-8 response body;
/// `get_json` parses it as JSON.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Response {
    pub id: u64,
    pub status: u16,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

/// Anything the child may write on stdout. Untagged: the presence of
/// `status`/`body`, `chunk`, or `end` picks the variant.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(untagged)]
pub enum Message {
    Response(Response),
    /// Base64 of the raw bytes of one stream chunk.
    Chunk { id: u64, chunk: String },
    /// Last line of a stream. `end` must be true.
    End { id: u64, end: bool },
}

/// Serialize a request as one newline-terminated JSON line.
pub fn request_line(request: &Request) -> Result<String, serde_json::Error> {
    let mut line = serde_json::to_string(request)?;
    line.push('\n');
    Ok(line)
}

/// Deserialize one stdout line.
pub fn decode_line(line: &str) -> Result<Message, serde_json::Error> {
    serde_json::from_str(line)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn request_encoding_is_stable() {
        let request = Request::new(7, "POST", "/api/echo", json!({"text": "hi"}))
            .with_header("x-test", "1");
        assert_eq!(
            request_line(&request).unwrap(),
            "{\"id\":7,\"method\":\"POST\",\"path\":\"/api/echo\",\"headers\":{\"x-test\":\"1\"},\"body\":{\"text\":\"hi\"}}\n"
        );
    }

    #[test]
    fn missing_headers_and_body_default() {
        let request: Request = serde_json::from_str(r#"{"id":2,"method":"GET","path":"/api/health"}"#).unwrap();
        assert!(request.headers.is_empty());
        assert_eq!(request.body, Value::Null);
    }

    #[test]
    fn response_decoding() {
        let message = decode_line(r#"{"id":3,"status":200,"headers":{"content-type":"application/json"},"body":"{\"ok\":true}"}"#).unwrap();
        assert_eq!(
            message,
            Message::Response(Response {
                id: 3,
                status: 200,
                headers: BTreeMap::from([("content-type".to_string(), "application/json".to_string())]),
                body: "{\"ok\":true}".to_string(),
            })
        );
    }

    #[test]
    fn stream_frame_decoding() {
        assert_eq!(decode_line(r#"{"id":4,"chunk":"aGk="}"#).unwrap(), Message::Chunk { id: 4, chunk: "aGk=".into() });
        assert_eq!(decode_line(r#"{"id":4,"end":true}"#).unwrap(), Message::End { id: 4, end: true });
    }
}
