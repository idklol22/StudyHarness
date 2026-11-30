//! Checks on the T179 chat lane. Pure model behaviour (streaming, stop,
//! inference, evidence helpers) is unit-tested in lh-chat; these protect the
//! UI glue and the no-loading-state rule.

const APP: &str = include_str!("../ui/app.slint");
const CHAT: &str = include_str!("../ui/chat.slint");
const HOST: &str = include_str!("../src/chat.rs");
const CLIENT: &str = include_str!("../../lh-client/src/lib.rs");
const CORE: &str = include_str!("../../lh-chat/src/lib.rs");
const FIXTURES: &str = include_str!("../../lh-core/src/fixtures.rs");

#[test]
fn chat_plugs_into_the_shell_without_changing_the_rail() {
    assert!(APP.contains("import { ChatPage, ChatTile, ChatState, ChatActions } from \"chat.slint\";"));
    assert!(APP.contains("ChatPage { active: ChatState.open; }"));
    assert!(APP.contains("ChatTile {"));
    assert!(APP.contains("label: \"Settings\";"), "the four rail items stay");
    for label in ["Today", "Subjects", "Workspace", "Settings"] {
        assert!(APP.contains(&format!("label: \"{label}\";")), "rail item {label} moved");
    }
}

#[test]
fn chat_actions_cover_history_new_chat_send_stop_and_subject_chips() {
    for callback in [
        "callback new-chat();",
        "callback select-chat(string);",
        "callback send();",
        "callback stop();",
        "callback close();",
        "callback open-history();",
        "callback toggle-picker();",
        "callback choose-subject(string);",
        "callback choose-history(string);",
    ] {
        assert!(CHAT.contains(callback), "missing {callback}");
    }
    assert!(CHAT.contains("export component ChatTile"), "the Workspace tile is exported for lane NG");
    assert!(CHAT.contains("ChatActions.open-history();"), "the tile opens the session picker");
    assert!(HOST.contains("All subjects (clear)"), "the chip list includes the clear/infer entry");
    for name in ["Sessions", "New chat", "Stop", "Send"] {
        assert!(CHAT.contains(name), "missing chat control {name}");
    }
    assert!(CHAT.contains("FocusButton"), "every chat control is keyboard reachable");
    assert!(CHAT.contains("FocusScope"), "the chat rows are focusable");
}

#[test]
fn no_loading_states_in_the_chat_view() {
    for forbidden in ["Loading", "Spinner", "skeleton", "placeholder"] {
        assert!(!CHAT.contains(forbidden), "chat.slint shows a loading state: {forbidden}");
    }
}

#[test]
fn the_host_uses_the_web_turn_wire_and_the_sidecar_stream() {
    assert!(HOST.contains("\"/api/chat\""), "turn admission uses the web route");
    assert!(HOST.contains("/stream"), "replies come from the SSE stream");
    assert!(HOST.contains("/api/chats\""), "history list comes from the web route");
    assert!(HOST.contains("\"workspace\": true"), "the Add chat tile creates an inferring Workspace chat");
    assert!(HOST.contains("SseDecoder"), "chunks are decoded incrementally");
    assert!(HOST.contains("StreamAssembler"), "full partial messages are assembled by the pure crate");
    assert!(HOST.contains("lh_md::parse"), "Markdown comes from lh-md");
    assert!(HOST.contains("/api/activity/abort"));
    assert!(CLIENT.contains("stream_method"), "the client can GET an SSE stream, not only POST");
}

#[test]
 fn cached_transcripts_and_history_are_reachable() {
    assert!(CORE.contains("decode_snapshot_transcripts"), "session records live in the snapshot");
    assert!(FIXTURES.contains("\"messages\": ["), "the session fixture carries a cached transcript");
    assert!(HOST.contains("guard.transcripts.get(&id)"), "the first frame paints from the cached transcript");
    assert!(CHAT.contains("ChatActions.choose-history(root.entry.id)"), "history rows open a cached session");
    assert!(CHAT.contains("ChatActions.open-history()"), "the Workspace tile exposes history");
}

#[test]
fn evidence_and_placement_follow_the_web() {
    assert!(HOST.contains("view_subjects_of(&guard.open_subject_ids)"), "open tiles are sent as viewSubjects");
    assert!(HOST.contains("\"viewContext\": view_context"), "the context header is sent");
    assert!(!HOST.contains("should_switch_subject(inference"), "the client never pre-PUTs a guessed placement");
    assert!(HOST.contains("if let Err(error) = result"), "a failed placement PUT rolls back");
    assert!(CORE.contains("build_context_header"));
    assert!(CORE.contains("pub fn rank_library"), "lexical evidence is real");
    assert!(CHAT.contains("SubjectScopeChip"), "one colour-dotted chip with a popover");
    assert!(CHAT.contains("Switched"), "the chip announces server-side switches");
}

#[test]
fn streaming_is_gated_and_markdown_is_visible() {
    assert!(CHAT.contains("enabled: !ChatState.streaming"), "Enter is gated while streaming");
    assert!(CHAT.contains("if !ChatState.streaming { ChatActions.send(); }"));
    assert!(HOST.contains("if guard.streaming || guard.current.is_none()"), "Rust rejects a second send");
    assert!(HOST.contains("guard.turn != turn"), "late chunks are tagged with a turn id");
    assert!(HOST.contains("guard.streaming = false"), "chat switches clear streaming");
    assert!(CORE.contains("pub turn: u64"));
    assert!(CORE.contains("message.stopped"), "reconcile preserves the stopped partial");
    assert!(CORE.contains("block.thinking"), "reasoning is read from thinking blocks");
    assert!(HOST.contains("\"heading\", text, level as i32"), "heading levels are kept");
    assert!(HOST.contains("Span::plain(\"──────────\")"), "rules render visibly");
    assert!(CHAT.contains("heading-size(run.level)"), "headings use distinct styles");
    assert!(CHAT.contains("root.message.reasoning"), "reasoning is collapsible");
    assert!(CHAT.contains("toolResult"), "tool results render as cards");
}

#[test]
fn chat_layout_uses_the_right_pane_width() {
    assert!(CHAT.contains("width: pane.width - 36px"), "the message column must not include the sidebar");
    assert!(APP.contains("width: 228px;"), "the Workspace tile has an explicit width");
}
