//! Static checks on the T179 chat lane: it owns its own Slint file and crate,
//! plugs into the shell with imports, and never shows a loading state.

const APP: &str = include_str!("../ui/app.slint");
const CHAT: &str = include_str!("../ui/chat.slint");
const HOST: &str = include_str!("../src/chat.rs");
const CLIENT: &str = include_str!("../../lh-client/src/lib.rs");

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
        "callback choose-subject(string);",
    ] {
        assert!(CHAT.contains(callback), "missing {callback}");
    }
    assert!(CHAT.contains("export component ChatTile"), "the Workspace tile is exported for lane NG");
    assert!(CHAT.contains("ChatActions.new-chat();"), "the tile starts a chat");
    assert!(HOST.contains("All subjects"), "the chip list includes the clear/infer entry");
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
    assert!(HOST.contains("POST"), "stop generation uses the abort route");
    assert!(HOST.contains("/api/activity/abort"));
    assert!(CLIENT.contains("stream_method"), "the client can GET an SSE stream, not only POST");
}
