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

/// The roles the web view projects. Anything else (e.g. `system`) is ignored
/// rather than shown as an empty "Assistant" bubble.
pub fn is_renderable_role(role: &str) -> bool {
    matches!(role, "user" | "assistant" | "toolResult" | "custom")
}

pub fn message_role(message: &Value) -> String {
    message.get("role").and_then(Value::as_str).unwrap_or("assistant").to_string()
}

/// Flatten one native agent message's content to the text the web view shows.
/// User text is plain; assistant text parts are rendered as Markdown by the
/// host. `thinking` blocks are reasoning, not prose, and are surfaced through
/// `reasoning_text` instead.
pub fn message_text(message: &Value) -> String {
    if let Some(text) = message.get("text").and_then(Value::as_str) {
        return text.to_string();
    }
    let role = message_role(message);
    if role == "toolResult" {
        return message
            .get("details")
            .or_else(|| message.get("output"))
            .and_then(|value| value.get("text").and_then(Value::as_str).or_else(|| value.as_str()))
            .unwrap_or_else(|| message.get("errorText").and_then(Value::as_str).unwrap_or("Tool result"))
            .to_string();
    }
    let Some(content) = message.get("content") else { return String::new() };
    if let Some(text) = content.as_str() {
        return text.to_string();
    }
    let Some(parts) = content.as_array() else { return String::new() };
    parts
        .iter()
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Reasoning lives in `block.thinking`, not `block.text` (`src/core/view.ts`).
pub fn reasoning_text(message: &Value) -> String {
    let Some(parts) = message.get("content").and_then(Value::as_array) else { return String::new() };
    parts
        .iter()
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("thinking"))
        .filter_map(|part| part.get("thinking").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The view of one message Slint paints.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatMessage {
    pub id: String,
    pub role: String,
    pub text: String,
    /// Collapsible reasoning, read from `block.thinking`.
    pub reasoning: String,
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
        let role = message_role(value);
        Self {
            id,
            role,
            text: message_text(value),
            reasoning: reasoning_text(value),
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
        .filter(|(_, message)| is_renderable_role(&message_role(message)))
        .map(|(index, message)| ChatMessage::from_value(message, &format!("record-{index}")))
        .collect()
}

/// `GET /api/chats` rows may carry their cached transcripts. The first frame
/// paints from those records without waiting for a per-session GET.
pub fn decode_snapshot_transcripts(value: Option<&Value>) -> std::collections::HashMap<String, Vec<ChatMessage>> {
    let Some(rows) = value.and_then(|value| value.get("chats")).and_then(Value::as_array) else {
        return std::collections::HashMap::new();
    };
    rows.iter()
        .filter_map(|row| {
            let id = row.get("id")?.as_str()?.to_string();
            let messages = row.get("messages").and_then(Value::as_array)?;
            Some((id, messages.iter().enumerate().filter(|(_, m)| is_renderable_role(&message_role(m)))
                .map(|(index, m)| ChatMessage::from_value(m, &format!("record-{index}"))).collect()))
        })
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
    /// Incremented on each new turn; stream callbacks carry it so late chunks
    /// from a cancelled turn cannot corrupt a newer one.
    pub turn: u64,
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
        let role = message_role(value);
        if !is_renderable_role(&role) {
            return;
        }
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
        let partial = if self.cancelled {
            self.last_streaming_id.as_ref().and_then(|id| {
                self.messages.iter().find(|message| message.id == *id && message.stopped).cloned()
            })
        } else {
            None
        };
        self.last_streaming_id = None;
        self.messages = messages;
        if let Some(partial) = partial {
            match self.messages.iter().position(|message| message.id == partial.id) {
                Some(index) => self.messages[index] = partial,
                None => self.messages.push(partial),
            }
        }
    }

    /// Begin a new turn on the same assembler.
    pub fn reset(&mut self) {
        self.streaming_id = None;
        self.last_streaming_id = None;
        self.finished = false;
        self.cancelled = false;
        self.error.clear();
        self.turn = self.turn.wrapping_add(1);
    }

    /// Add the learner's optimistic message before the POST is acknowledged.
    pub fn push_user(&mut self, text: String) {
        self.next_local += 1;
        self.messages.push(ChatMessage {
            id: format!("local-{}", self.next_local),
            role: "user".into(),
            text,
            reasoning: String::new(),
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

/// One line of the web's `buildContextHeader` (`context-header.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextEntry {
    pub kind: String,
    pub title: String,
    pub file_id: Option<String>,
    pub page: Option<u32>,
}

pub const CONTEXT_HEADER_MAX_LINES: usize = 12;
pub const CONTEXT_HEADER_MAX_CHARS: usize = 1200;
const TITLE_MAX_CHARS: usize = 57;

fn clean_title(raw: &str) -> String {
    let cleaned: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>();
    let trimmed = cleaned.trim();
    if trimmed.chars().count() <= TITLE_MAX_CHARS {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(TITLE_MAX_CHARS).collect();
    format!("{prefix}…")
}

/// Port of `buildContextHeader`: at most 12 lines and 1200 characters; an
/// entry that would overflow is dropped, never partially emitted.
pub fn build_context_header(entries: &[ContextEntry]) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let mut chars = 0usize;
    for entry in entries {
        if lines.len() >= CONTEXT_HEADER_MAX_LINES {
            break;
        }
        let title = clean_title(&entry.title);
        if title.is_empty() {
            continue;
        }
        let page = entry.page.filter(|page| *page > 0).map(|page| format!(" p. {page}")).unwrap_or_default();
        let line = match entry.kind.as_str() {
            "chat" => format!("- Chat: {title}"),
            "slides" => format!("- {title} (slides){page}"),
            _ => format!("- {title}{page}"),
        };
        let key = match &entry.file_id {
            Some(file_id) => format!("file:{file_id}:{}", entry.page.map(|p| p.to_string()).unwrap_or_default()),
            None => format!("tile:{}:{}", entry.kind, line),
        };
        if seen.iter().any(|value| value == &key) {
            continue;
        }
        let cost = line.chars().count() + 1;
        if chars + cost > CONTEXT_HEADER_MAX_CHARS {
            continue;
        }
        seen.push(key);
        chars += cost;
        lines.push(line);
    }
    lines.join("\n")
}

/// `viewSubjectsOf(tiles)`: open, non-chat subjects in first-seen order, at
/// most `MAX_VIEW_SUBJECTS` ids (`chat-tile.tsx:77-103`).
pub fn view_subjects_of(open_subject_ids: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for id in open_subject_ids {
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

/// A small lexical rank over the library's subject/topic/idea names, standing
/// in for the web's `rankSections(readLibraryIndex(), query, 8)`.
pub fn rank_library(value: Option<&Value>, query: &str, limit: usize) -> Vec<(String, f64)> {
    let Some(subjects) = value.and_then(|value| value.get("subjects")).and_then(Value::as_array) else {
        return Vec::new();
    };
    let tokens: Vec<String> = query
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|token| token.len() >= 3)
        .map(str::to_string)
        .collect();
    let mut scored: Vec<(String, f64)> = subjects
        .iter()
        .filter_map(|subject| {
            let id = subject.get("id")?.as_str()?.to_string();
            let mut text = subject.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase();
            for topic in subject.get("topics").and_then(Value::as_array).into_iter().flatten() {
                text.push(' ');
                text.push_str(topic.get("name").and_then(Value::as_str).unwrap_or(""));
                for idea in topic.get("ideas").and_then(Value::as_array).into_iter().flatten() {
                    text.push(' ');
                    text.push_str(idea.get("name").and_then(Value::as_str).unwrap_or(""));
                }
            }
            let haystack = text.to_lowercase();
            let score = tokens.iter().filter(|token| haystack.contains(token.as_str())).count() as f64;
            Some((id, score))
        })
        .filter(|(_, score)| *score > 0.0)
        .collect();
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.0.cmp(&b.0)));
    scored.truncate(limit);
    scored
}

#[derive(Debug, Clone, PartialEq)]
pub struct SubjectRef {
    pub id: String,
    pub name: String,
    /// The subject's own colour or the library's golden-angle fallback.
    pub hue: f64,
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
    fn evidence_helpers_follow_the_web_context_contract() {
        let header = build_context_header(&[
            ContextEntry { kind: "file".into(), title: "Chapter 13".into(), file_id: Some("f1".into()), page: Some(8) },
            ContextEntry { kind: "file".into(), title: "Duplicate".into(), file_id: Some("f1".into()), page: Some(8) },
            ContextEntry { kind: "chat".into(), title: "Cell structure".into(), file_id: None, page: None },
        ]);
        assert_eq!(header, "- Chapter 13 p. 8\n- Chat: Cell structure");
        assert_eq!(view_subjects_of(&["s1".into(), " s1 ".into(), "s2".into(), "".into()]), vec!["s1", "s2"]);
        let library = json!({"subjects": [
            {"id": "bio", "name": "Biology", "topics": [{"name": "Cells", "ideas": [{"name": "Mitochondria"}]}]},
            {"id": "hist", "name": "History", "topics": []}
        ]});
        assert_eq!(rank_library(Some(&library), "cells mitochondria", 8).first().map(|row| row.0.as_str()), Some("bio"));
        let transcripts = decode_snapshot_transcripts(Some(&json!({"chats": [
            {"id": "c1", "messages": [message("u", "user", "hi"), message("s", "system", "ignored")]}
        ]})));
        assert_eq!(transcripts["c1"].len(), 1, "non-renderable roles never become empty bubbles");
        assert_eq!(reasoning_text(&json!({"content": [{"type": "thinking", "thinking": "hmm"}, {"type": "text", "text": "answer"}]})), "hmm");
    }

    #[test]
    fn reconcile_keeps_a_stopped_partial_and_turns_are_tagged() {
        let mut stream = StreamAssembler::default();
        stream.apply(TurnEvent::MessageUpdate(message("a1", "assistant", "Half an answer")));
        stream.cancel();
        stream.reconcile(vec![lh_chat_message("a1", "assistant", "Full persisted answer")]);
        assert_eq!(stream.messages[0].text, "Half an answer", "the stopped badge and partial survive reconciliation");
        assert!(stream.messages[0].stopped);
        let before = stream.turn;
        stream.reset();
        assert_eq!(stream.turn, before + 1);
        let mut system = StreamAssembler::default();
        system.apply(TurnEvent::MessageUpdate(message("s", "system", "invisible")));
        assert!(system.messages.is_empty(), "system events are not rendered");
    }

    fn lh_chat_message(id: &str, role: &str, text: &str) -> ChatMessage {
        ChatMessage { id: id.into(), role: role.into(), text: text.into(), reasoning: String::new(), stopped: false, error: String::new() }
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
            SubjectRef { id: "bio".into(), name: "Biology".into(), hue: 150.0 },
            SubjectRef { id: "hist".into(), name: "History".into(), hue: 35.0 },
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
