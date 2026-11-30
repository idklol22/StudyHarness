//! Pure chat model for the native app (T179).
//!
//! The web chat's wire is a POST that only acknowledges, followed by an SSE
//! stream of *full partial messages*. This crate turns the raw bytes from
//! `lh-client::stream` into assistant messages, owns the stop/cancel rules and
//! ports the Workspace subject inference so the native tile behaves like the
//! web one. No IO, no Slint and no Tokio live here.

use serde_json::Value;

/// One row of `GET /api/chats` (`ChatListItem` in `src/core/contracts/chat.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatSummary {
    pub id: String,
    pub title: String,
    pub placement_subject_id: Option<String>,
    pub message_count: usize,
    pub busy: bool,
    /// A Workspace chat infers its subject from each text turn.
    pub workspace: bool,
}

impl ChatSummary {
    /// Decode `{chats:[…]}`. Unknown fields are ignored; a row without an id
    /// is not a chat and is skipped rather than shown as an empty entry.
    pub fn decode_list(value: Option<&Value>) -> Vec<Self> {
        let Some(rows) = value.and_then(|value| value.get("chats")).and_then(Value::as_array) else {
            return Vec::new();
        };
        rows.iter()
            .filter_map(|row| {
                let id = row.get("id")?.as_str()?.to_string();
                let title = row.get("title").and_then(Value::as_str).unwrap_or("Untitled session");
                let title = if title.trim().is_empty() { "Untitled session" } else { title }.to_string();
                let placement_subject_id = row
                    .get("placement")
                    .and_then(|placement| placement.get("subjectId"))
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let message_count = row.get("messageCount").and_then(Value::as_u64).unwrap_or(0) as usize;
                let busy = row.get("busy").and_then(Value::as_bool).unwrap_or(false);
                let workspace = row.get("workspace").and_then(Value::as_bool).unwrap_or(false);
                Some(Self { id, title, placement_subject_id, message_count, busy, workspace })
            })
            .collect()
    }
}

/// Flatten one native agent message's content to the text the web view shows.
/// User text is plain; assistant text parts are rendered as Markdown by the
/// host. Tool calls/results are not prose and contribute no message text.
pub fn message_text(message: &Value) -> String {
    if let Some(text) = message.get("text").and_then(Value::as_str) {
        return text.to_string();
    }
    let Some(content) = message.get("content") else { return String::new() };
    if let Some(text) = content.as_str() {
        return text.to_string();
    }
    let Some(parts) = content.as_array() else { return String::new() };
    parts
        .iter()
        .filter(|part| {
            part.get("type").and_then(Value::as_str) == Some("text")
                || part.get("type").and_then(Value::as_str) == Some("thinking")
        })
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The view of one message Slint paints.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatMessage {
    pub id: String,
    pub role: String,
    pub text: String,
    /// The turn was stopped before it settled (the partial answer is kept).
    pub stopped: bool,
    pub error: String,
}

impl ChatMessage {
    pub fn from_value(value: &Value, fallback_id: &str) -> Self {
        let id = value
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .unwrap_or(fallback_id)
            .to_string();
        let role = value.get("role").and_then(Value::as_str).unwrap_or("assistant").to_string();
        Self {
            id,
            role,
            text: message_text(value),
            stopped: false,
            error: value
                .get("errorMessage")
                .and_then(Value::as_str)
                .filter(|_| value.get("stopReason").and_then(Value::as_str) == Some("error"))
                .unwrap_or("")
                .to_string(),
        }
    }
}

/// Decode the record returned by `GET /api/chats/:id`.
pub fn decode_record(value: Option<&Value>) -> Vec<ChatMessage> {
    let Some(messages) = value.and_then(|value| value.get("messages")).and_then(Value::as_array) else {
        return Vec::new();
    };
    messages
        .iter()
        .enumerate()
        .map(|(index, message)| ChatMessage::from_value(message, &format!("record-{index}")))
        .collect()
}

/// Incremental SSE decoder. Chunks may end anywhere — inside a data line, a
/// UTF-8 sequence or between the two newlines of an event. `push` returns the
/// complete `data:` payloads found so far, including the `[DONE]` sentinel.
#[derive(Debug, Default)]
pub struct SseDecoder {
    buffer: Vec<u8>,
}

impl SseDecoder {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        // Normalise CRLF while keeping a trailing `\r` for the next chunk.
        for byte in bytes {
            if *byte == b'\r' {
                continue;
            }
            self.buffer.push(*byte);
        }
        let mut events = Vec::new();
        while let Some(position) = find_event_end(&self.buffer) {
            let block: Vec<u8> = self.buffer.drain(..position + 2).collect();
            let text = String::from_utf8_lossy(&block[..block.len() - 2]);
            let data: Vec<&str> = text
                .split('\n')
                .filter_map(|line| line.strip_prefix("data:"))
                .map(str::trim_start)
                .collect();
            if !data.is_empty() {
                events.push(data.join("\n"));
            }
        }
        events
    }

    pub fn reset(&mut self) {
        self.buffer.clear();
    }
}

/// A frame ends at two consecutive `\n`s (after CRLF normalisation).
fn find_event_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(2).position(|window| window == b"\n\n")
}

/// The wire events the native view acts on. Everything else is deliberately
/// kept as `Other` so a new provider event cannot break the stream.
#[derive(Debug, Clone, PartialEq)]
pub enum TurnEvent {
    AgentStart,
    MessageStart(Value),
    MessageUpdate(Value),
    MessageEnd(Value),
    AgentEnd(Vec<Value>),
    TurnSettled,
    Error(String),
    Done,
    Other(String),
}

impl TurnEvent {
    pub fn parse(data: &str) -> Self {
        if data == "[DONE]" {
            return Self::Done;
        }
        let Ok(value) = serde_json::from_str::<Value>(data) else {
            return Self::Other(data.to_string());
        };
        let kind = value.get("type").and_then(Value::as_str).unwrap_or_default();
        match kind {
            "agent_start" => Self::AgentStart,
            "message_start" => Self::MessageStart(value),
            "message_update" => Self::MessageUpdate(value),
            "message_end" => Self::MessageEnd(value),
            "agent_end" => Self::AgentEnd(
                value
                    .get("messages")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            ),
            "turn-settled" => Self::TurnSettled,
            "error" => Self::Error(
                value
                    .get("errorText")
                    .and_then(Value::as_str)
                    .unwrap_or("The turn failed.")
                    .to_string(),
            ),
            _ => Self::Other(kind.to_string()),
        }
    }
}

/// Assembles a stream into the message list. A `message_update` carries the
/// FULL partial message, so an update replaces the slot rather than appending
/// a delta — the same contract `components/session-core.ts` uses.
#[derive(Debug, Default)]
pub struct StreamAssembler {
    pub messages: Vec<ChatMessage>,
    pub streaming_id: Option<String>,
    /// The id of the last streaming message, kept after cancel/finish so the
    /// partial can still be marked stopped.
    last_streaming_id: Option<String>,
    pub finished: bool,
    pub cancelled: bool,
    pub error: String,
    next_local: usize,
}

impl StreamAssembler {
    pub fn new(messages: Vec<ChatMessage>) -> Self {
        Self { messages, ..Self::default() }
    }

    /// Apply one wire event. Returns true when the visible list changed.
    pub fn apply(&mut self, event: TurnEvent) -> bool {
        if self.cancelled || self.finished {
            return false;
        }
        match event {
            TurnEvent::AgentStart => false,
            TurnEvent::MessageStart(message) | TurnEvent::MessageUpdate(message) => {
                self.upsert(&message, true);
                true
            }
            TurnEvent::MessageEnd(message) => {
                self.upsert(&message, false);
                self.streaming_id = None;
                true
            }
            TurnEvent::AgentEnd(messages) => {
                for message in &messages {
                    self.upsert(message, false);
                }
                self.streaming_id = None;
                !messages.is_empty()
            }
            TurnEvent::TurnSettled | TurnEvent::Done => {
                self.streaming_id = None;
                self.finished = true;
                true
            }
            TurnEvent::Error(text) => {
                self.error = text;
                if let Some(id) = self.streaming_id.clone() {
                    if let Some(message) = self.messages.iter_mut().find(|message| message.id == id) {
                        message.error = self.error.clone();
                    }
                }
                true
            }
            TurnEvent::Other(_) => false,
        }
    }

    fn upsert(&mut self, value: &Value, streaming: bool) {
        self.next_local += 1;
        let fallback = self.streaming_id.clone().unwrap_or_else(|| format!("local-{}", self.next_local));
        let incoming = ChatMessage::from_value(value, &fallback);
        if streaming {
            self.streaming_id = Some(incoming.id.clone());
            self.last_streaming_id = self.streaming_id.clone();
        }
        match self.messages.iter().position(|message| message.id == incoming.id) {
            Some(index) => self.messages[index] = incoming,
            None => self.messages.push(incoming),
        }
    }

    /// Stop generation: keep the partial answer, mark it stopped and ignore
    /// every later event for this turn (a late replay must not resurrect it).
    pub fn cancel(&mut self) {
        if self.cancelled || self.finished {
            return;
        }
        self.cancelled = true;
        self.finished = true;
        self.streaming_id = None;
        if let Some(id) = self.last_streaming_id.clone() {
            if let Some(message) = self.messages.iter_mut().find(|message| message.id == id) {
                message.stopped = true;
            }
        }
    }

    /// Reconcile with the saved record after the stream settles. An aborted
    /// turn keeps its local partial if the server has not persisted one yet.
    pub fn reconcile(&mut self, messages: Vec<ChatMessage>) {
        if messages.is_empty() {
            return;
        }
        self.last_streaming_id = None;
        self.messages = messages;
    }

    /// Begin a new turn on the same assembler.
    pub fn reset(&mut self) {
        self.streaming_id = None;
        self.last_streaming_id = None;
        self.finished = false;
        self.cancelled = false;
        self.error.clear();
    }

    /// Add the learner's optimistic message before the POST is acknowledged.
    pub fn push_user(&mut self, text: String) {
        self.next_local += 1;
        self.messages.push(ChatMessage {
            id: format!("local-{}", self.next_local),
            role: "user".into(),
            text,
            stopped: false,
            error: String::new(),
        });
    }
}

// ── Workspace subject inference (port of src/core/study-space/subject-scope.ts) ──

/// Server-side ceiling and hygiene for the untrusted `viewSubjects` field.
pub const MAX_VIEW_SUBJECTS: usize = 24;

pub fn sanitize_view_subjects(raw: Option<&Value>) -> Vec<String> {
    let Some(rows) = raw.and_then(Value::as_array) else { return Vec::new() };
    let mut out = Vec::new();
    for value in rows {
        let Some(id) = value.as_str() else { continue };
        let id = id.trim();
        if id.is_empty() || out.iter().any(|seen| seen == id) {
            continue;
        }
        out.push(id.to_string());
        if out.len() >= MAX_VIEW_SUBJECTS {
            break;
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubjectRef {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ScopeEvidence {
    pub open_subject_ids: Vec<String>,
    pub query: String,
    pub current_subject_id: Option<String>,
    pub subjects: Vec<SubjectRef>,
    pub ranked: Vec<(String, f64)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceSubjectDecision {
    pub subject_id: Option<String>,
    pub reason: &'static str,
}

fn is_alphanumeric(character: char) -> bool {
    character.is_ascii_alphanumeric()
}

/// Whole-alias match: non-alphanumeric (or the edge) on both sides.
fn mentions_alias(query: &str, alias: &str) -> bool {
    if alias.is_empty() {
        return false;
    }
    let bytes = query.as_bytes();
    let alias_bytes = alias.as_bytes();
    let mut start = 0;
    while start + alias_bytes.len() <= bytes.len() {
        let Some(position) = query[start..].find(alias) else { return false };
        let at = start + position;
        let before = at == 0 || !is_alphanumeric(bytes[at - 1] as char);
        let after = at + alias.len() == query.len() || !is_alphanumeric(bytes[at + alias.len()] as char);
        if before && after {
            return true;
        }
        start = at + 1;
    }
    false
}

fn aliases_of(name: &str) -> Vec<String> {
    let lower = name.trim().to_lowercase();
    let mut out: Vec<String> = Vec::new();
    if !lower.is_empty() {
        out.push(lower.clone());
    }
    for token in lower.split(|character: char| !is_alphanumeric(character)) {
        if token.len() >= 2 && !out.iter().any(|alias| alias == token) {
            out.push(token.to_string());
        }
    }
    out
}

/// Precedence is the web's: explicit name/alias, open-tile majority, lexical
/// hit past `max(3, 1.5 × current best)`, sticky current, sole-subject fallback.
pub fn infer_workspace_subject(evidence: &ScopeEvidence) -> WorkspaceSubjectDecision {
    let by_id: Vec<&SubjectRef> = evidence.subjects.iter().collect();
    let current = evidence.current_subject_id.as_ref().filter(|id| by_id.iter().any(|subject| &subject.id == *id));
    let query = evidence.query.to_lowercase();

    for subject in &by_id {
        if aliases_of(&subject.name).iter().any(|alias| mentions_alias(&query, alias)) {
            return WorkspaceSubjectDecision { subject_id: Some(subject.id.clone()), reason: "query-name" };
        }
    }

    let mut counts: Vec<(&str, usize)> = Vec::new();
    for id in &evidence.open_subject_ids {
        if let Some(row) = counts.iter_mut().find(|row| row.0 == id) {
            row.1 += 1;
        } else {
            counts.push((id, 1));
        }
    }
    if !counts.is_empty() {
        let max = counts.iter().map(|row| row.1).max().unwrap_or(0);
        let leaders: Vec<&str> = counts.iter().filter(|row| row.1 == max).map(|row| row.0).collect();
        let tile_hit = if leaders.len() == 1 {
            Some(leaders[0])
        } else {
            current
                .as_ref()
                .and_then(|id| leaders.iter().find(|leader| **leader == id.as_str()).copied())
                .or_else(|| leaders.first().copied())
        };
        if let Some(hit) = tile_hit {
            if current.map(String::as_str) != Some(hit) {
                return WorkspaceSubjectDecision { subject_id: Some(hit.to_string()), reason: "open-tiles" };
            }
        }
    }

    if let Some((top_id, top_score)) = evidence.ranked.first() {
        let mut current_best = 0.0_f64;
        if let Some(current) = &current {
            for (id, score) in &evidence.ranked {
                if id == *current {
                    current_best = current_best.max(*score);
                }
            }
        }
        let threshold = 3.0_f64.max(1.5 * current_best);
        if Some(top_id) != current && top_score.is_finite() && *top_score >= threshold {
            return WorkspaceSubjectDecision { subject_id: Some(top_id.clone()), reason: "query-lexical" };
        }
    }

    if let Some(current) = current {
        return WorkspaceSubjectDecision { subject_id: Some(current.clone()), reason: "sticky" };
    }
    if counts.is_empty() && evidence.ranked.is_empty() && by_id.len() == 1 {
        return WorkspaceSubjectDecision { subject_id: Some(by_id[0].id.clone()), reason: "fallback" };
    }
    WorkspaceSubjectDecision { subject_id: None, reason: "none" }
}

/// A switch is an actual placement change; "no evidence" never clears one.
pub fn should_switch_subject(from: Option<&str>, decision: &WorkspaceSubjectDecision) -> bool {
    decision.subject_id.as_deref().is_some_and(|id| Some(id) != from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn message(id: &str, role: &str, text: &str) -> Value {
        json!({"id": id, "role": role, "content": [{"type": "text", "text": text}]})
    }

    #[test]
    fn decoder_reassembles_chunks_split_anywhere() {
        let mut decoder = SseDecoder::default();
        let first = decoder.push(b"data: {\"type\":\"agent_start\"}\n\ndata: {\"type\":\"mess");
        assert_eq!(first, vec!["{\"type\":\"agent_start\"}"]);
        let second = decoder.push(b"age_update\",\"message\":{\"id\":\"a\",\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"Hi\"}]}}\r\n\r\n");
        assert_eq!(second.len(), 1);
        assert!(second[0].contains("\"text\":\"Hi\""));
        assert_eq!(decoder.push(b"data: [DONE]\n\n"), vec!["[DONE]"]);
        assert!(decoder.push(b"data: ").is_empty(), "a partial frame stays buffered");
    }

    #[test]
    fn stream_updates_replace_the_assistant_slot_until_settled() {
        let mut stream = StreamAssembler::default();
        stream.push_user("Teach me cells".into());
        assert_eq!(stream.messages.len(), 1);
        for text in ["Ce", "Cell", "Cells are"] {
            stream.apply(TurnEvent::MessageUpdate(message("a1", "assistant", text)));
        }
        let assistant = stream.messages.last().unwrap();
        assert_eq!(assistant.text, "Cells are", "full snapshots replace, never concatenate");
        assert_eq!(stream.messages.len(), 2, "one assistant slot per message id");
        stream.apply(TurnEvent::MessageUpdate(message("a1", "assistant", "Cells are the unit of life.")));
        stream.apply(TurnEvent::AgentEnd(vec![message("a1", "assistant", "Cells are the unit of life.")]));
        stream.apply(TurnEvent::Done);
        assert!(stream.finished);
        assert_eq!(stream.messages.last().unwrap().text, "Cells are the unit of life.");
    }

    #[test]
    fn stop_keeps_the_partial_and_ignores_late_replays() {
        let mut stream = StreamAssembler::default();
        stream.apply(TurnEvent::MessageUpdate(message("a1", "assistant", "Half an answer")));
        assert_eq!(stream.streaming_id.as_deref(), Some("a1"));
        stream.cancel();
        assert!(stream.cancelled && stream.finished);
        assert!(stream.messages[0].stopped, "the partial answer is kept and marked stopped");
        assert!(!stream.apply(TurnEvent::MessageUpdate(message("a1", "assistant", "Late replay"))));
        assert_eq!(stream.messages[0].text, "Half an answer");
        stream.reset();
        stream.apply(TurnEvent::MessageUpdate(message("a2", "assistant", "Next turn")));
        assert_eq!(stream.messages.last().unwrap().text, "Next turn", "a new turn can stream again");
    }

    #[test]
    fn record_and_error_events_decode_honestly() {
        let record = json!({"messages": [
            message("u", "user", "plain $text"),
            {"id": "a", "role": "assistant", "content": [{"type": "text", "text": "**bold**"}], "stopReason": "error", "errorMessage": "provider failed"}
        ]});
        let messages = decode_record(Some(&record));
        assert_eq!(messages[0].text, "plain $text");
        assert_eq!(messages[1].text, "**bold**");
        assert_eq!(messages[1].error, "provider failed");
        assert!(matches!(TurnEvent::parse("[DONE]"), TurnEvent::Done));
        assert!(matches!(TurnEvent::parse("{\"type\":\"turn-settled\"}"), TurnEvent::TurnSettled));
    }

    #[test]
    fn summary_decodes_the_web_list_shape() {
        let summaries = ChatSummary::decode_list(Some(&json!({"chats": [
            {"id": "a", "title": "First", "placement": {"subjectId": "s1"}, "messageCount": 3, "busy": true},
            {"id": "b", "title": "  ", "busy": false},
            {"title": "No id"}
        ]})));
        assert_eq!(summaries.len(), 2);
        assert_eq!(summaries[0].placement_subject_id.as_deref(), Some("s1"));
        assert!(summaries[0].busy);
        assert_eq!(summaries[1].title, "Untitled session");
        assert!(!summaries[0].workspace);
    }

    #[test]
    fn subject_inference_follows_the_web_precedence() {
        let subjects = vec![
            SubjectRef { id: "bio".into(), name: "Biology".into() },
            SubjectRef { id: "hist".into(), name: "History".into() },
        ];
        // An explicit name wins over an open-tile majority.
        let decision = infer_workspace_subject(&ScopeEvidence {
            open_subject_ids: vec!["hist".into(), "hist".into()],
            query: "Tell me about biology".into(),
            current_subject_id: Some("hist".into()),
            subjects: subjects.clone(),
            ranked: vec![("hist".into(), 10.0)],
        });
        assert_eq!(decision, WorkspaceSubjectDecision { subject_id: Some("bio".into()), reason: "query-name" });
        // Whole-alias matching: "history" must not match inside "prehistory".
        let decision = infer_workspace_subject(&ScopeEvidence {
            open_subject_ids: vec![],
            query: "prehistory".into(),
            current_subject_id: None,
            subjects: subjects.clone(),
            ranked: vec![],
        });
        assert_eq!(decision.reason, "none");
        // A lexical hit must beat the floor and 1.5x the current best.
        let decision = infer_workspace_subject(&ScopeEvidence {
            open_subject_ids: vec![],
            query: "mitochondria".into(),
            current_subject_id: Some("hist".into()),
            subjects: subjects.clone(),
            ranked: vec![("bio".into(), 10.0), ("hist".into(), 6.0)],
        });
        assert_eq!(decision.reason, "query-lexical");
        assert!(should_switch_subject(Some("hist"), &decision));
        // No evidence keeps the placement; a sole subject is the fallback.
        let sticky = infer_workspace_subject(&ScopeEvidence {
            open_subject_ids: vec![], query: String::new(), current_subject_id: Some("bio".into()),
            subjects: subjects.clone(), ranked: vec![],
        });
        assert_eq!(sticky.reason, "sticky");
        assert!(!should_switch_subject(Some("bio"), &sticky));
        assert_eq!(infer_workspace_subject(&ScopeEvidence {
            open_subject_ids: vec![], query: String::new(), current_subject_id: None,
            subjects: vec![subjects[0].clone()], ranked: vec![],
        }).reason, "fallback");
        assert_eq!(sanitize_view_subjects(Some(&json!(["s1", " s1 ", 2, "s2"]))), vec!["s1", "s2"]);
    }
}
