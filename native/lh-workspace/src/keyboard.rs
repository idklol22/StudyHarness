//! The subset of `src/core/keyboard.ts` needed by the Workspace shortcuts:
//! the action registry, binding normalization, conflict detection and event
//! normalization. No DOM, no storage side effects.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type Overrides = BTreeMap<String, String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyActionDef {
    pub id: &'static str,
    pub label: &'static str,
    pub scope: &'static str,
    pub binding: &'static str,
    pub display_only: bool,
    pub typing_safe: bool,
}

const fn def(id: &'static str, label: &'static str, scope: &'static str, binding: &'static str) -> KeyActionDef {
    KeyActionDef { id, label, scope, binding, display_only: false, typing_safe: false }
}

const fn display(id: &'static str, label: &'static str, scope: &'static str, binding: &'static str) -> KeyActionDef {
    KeyActionDef { id, label, scope, binding, display_only: true, typing_safe: false }
}

const fn safe(id: &'static str, label: &'static str, scope: &'static str, binding: &'static str) -> KeyActionDef {
    KeyActionDef { id, label, scope, binding, display_only: false, typing_safe: true }
}

pub static KEYBOARD_ACTIONS: [KeyActionDef; 55] = [
    def("toggle-dictation", "Toggle dictation", "global", "mod+d"),
    def("open-settings", "Open settings", "global", "mod+,"),
    def("open-model-picker", "Model selector", "global", "mod+shift+k"),
    def("open-search-palette", "Search and ask", "global", "mod+k"),
    def("cycle-thinking", "Cycle thinking level", "global", "shift+tab"),
    def("toggle-sidebar", "Toggle sessions sidebar", "global", "mod+b"),
    def("go-today", "Go to Today", "global", "alt+1"),
    def("go-subjects", "Go to Subjects", "global", "alt+2"),
    def("sessions-search", "Search sessions", "global", "mod+shift+f"),
    def("jump-graph", "Graph view", "global", "mod+g"),
    def("new-session", "New session", "global", "mod+n"),
    def("rename-session", "Rename session", "chat", "f2"),
    def("toggle-user-thinking", "Toggle all your thinking", "chat", "mod+t"),
    def("toggle-question-thread", "Question · ask for a nudge (side thread)", "chat", "mod+j"),
    def("find", "Find", "global", "mod+f"),
    def("cheat-sheet", "Shortcut cheat sheet", "global", "?"),
    display("question-focus", "Question · focus thinking ↔ rows", "chat", "tab"),
    display("question-next-row", "Question · next row", "chat", "arrowdown"),
    display("question-prev-row", "Question · previous row", "chat", "arrowup"),
    display("question-pick-row", "Question · pick row", "chat", "space"),
    display("question-submit", "Question · submit", "chat", "enter"),
    def("ws-snap-left", "Snap window left", "workspace", "mod+alt+arrowleft"),
    def("ws-snap-right", "Snap window right", "workspace", "mod+alt+arrowright"),
    def("ws-maximize", "Maximize window", "workspace", "mod+alt+arrowup"),
    def("ws-restore", "Restore layout", "workspace", "mod+alt+arrowdown"),
    def("ws-col-prev", "Move to previous column", "workspace", "mod+alt+shift+arrowleft"),
    def("ws-col-next", "Move to next column", "workspace", "mod+alt+shift+arrowright"),
    safe("ws-scroll-prev", "Scroll row left", "workspace", "mod+alt+pageup"),
    safe("ws-scroll-next", "Scroll row right", "workspace", "mod+alt+pagedown"),
    def("ws-focus-1", "Focus window 1", "workspace", "mod+alt+1"),
    def("ws-focus-2", "Focus window 2", "workspace", "mod+alt+2"),
    def("ws-focus-3", "Focus window 3", "workspace", "mod+alt+3"),
    def("ws-focus-4", "Focus window 4", "workspace", "mod+alt+4"),
    def("ws-focus-5", "Focus window 5", "workspace", "mod+alt+5"),
    def("ws-focus-6", "Focus window 6", "workspace", "mod+alt+6"),
    def("ws-focus-7", "Focus window 7", "workspace", "mod+alt+7"),
    def("ws-focus-8", "Focus window 8", "workspace", "mod+alt+8"),
    def("ws-focus-9", "Focus window 9", "workspace", "mod+alt+9"),
    def("ws-close", "Close window", "workspace", "mod+alt+w"),
    def("ws-toggle-float", "Float / dock window", "workspace", "mod+alt+f"),
    def("ws-grow-width", "Grow window width", "workspace", "mod+alt+equal"),
    def("ws-shrink-width", "Shrink window width", "workspace", "mod+alt+minus"),
    def("ws-grow-height", "Grow window height", "workspace", "mod+alt+shift+equal"),
    def("ws-shrink-height", "Shrink window height", "workspace", "mod+alt+shift+minus"),
    def("ws-reset-size", "Reset window sizes", "workspace", "mod+alt+0"),
    def("ws-prev-tab", "Previous tab in stack", "workspace", "alt+bracketleft"),
    def("ws-next-tab", "Next tab in stack", "workspace", "alt+bracketright"),
    def("ws-overview", "Toggle window overview", "workspace", "mod+alt+o"),
    def("ws-stack", "Stack window below previous window", "workspace", "mod+alt+s"),
    def("ws-split-tab", "Split active tab into its own tile", "workspace", "mod+alt+shift+s"),
    safe("ws-move-up", "Move window up", "workspace", "mod+shift+arrowup"),
    safe("ws-move-down", "Move window down", "workspace", "mod+shift+arrowdown"),
    safe("ws-row-move-up", "Move window to previous row", "workspace", "mod+shift+pageup"),
    safe("ws-row-move-down", "Move window to next row", "workspace", "mod+shift+pagedown"),
    def("ws-focus-prev-window", "Focus window above", "workspace", "alt+shift+arrowup"),
];

/// Remaining registry rows (the array above is split only to keep the const
/// literal readable; together they are the exact `KEYBOARD_ACTIONS` table).
pub static KEYBOARD_ACTIONS_TAIL: [KeyActionDef; 6] = [
    def("ws-focus-next-window", "Focus window below", "workspace", "alt+shift+arrowdown"),
    safe("ws-scale-up", "Larger pane", "workspace", "alt+equal"),
    safe("ws-scale-down", "Smaller pane", "workspace", "alt+minus"),
    safe("ws-pane-move-left", "Move pane left", "workspace", "alt+arrowleft"),
    safe("ws-pane-move-right", "Move pane right", "workspace", "alt+arrowright"),
    safe("ws-pane-move-up", "Move pane up", "workspace", "alt+arrowup"),
];

pub static KEYBOARD_ACTIONS_LAST: [KeyActionDef; 3] = [
    safe("ws-pane-move-down", "Move pane down", "workspace", "alt+arrowdown"),
    def("ws-new-chat", "New chat tile", "workspace", "mod+alt+n"),
    def("ws-new-note", "New note tile", "workspace", "mod+shift+n"),
];

pub fn all_keyboard_actions() -> Vec<KeyActionDef> {
    KEYBOARD_ACTIONS.iter().copied()
        .chain(KEYBOARD_ACTIONS_TAIL.iter().copied())
        .chain(KEYBOARD_ACTIONS_LAST.iter().copied())
        .collect()
}

/// Printed-character aliases for the bracket keys, like `canonicalBinding`.
pub fn normalize_binding(binding: &str) -> String {
    let mut out = String::with_capacity(binding.len());
    let chars: Vec<char> = binding.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        let current = chars[index];
        if (current == '[' || current == ']') && (index == 0 || chars[index - 1] == '+') {
            out.push_str(if current == '[' { "bracketleft" } else { "bracketright" });
        } else {
            out.push(current);
        }
        index += 1;
    }
    if out == "mod+slash" { "mod+/".to_owned() } else { out }
}

pub fn binding_for_action(id: &str, overrides: &Overrides) -> String {
    if let Some(value) = overrides.get(id) {
        return value.clone();
    }
    all_keyboard_actions()
        .iter()
        .find(|action| action.id == id)
        .map_or_else(String::new, |action| action.binding.to_owned())
}

pub fn action_for_binding(binding: &str, overrides: &Overrides) -> Option<String> {
    let normalized = normalize_binding(binding);
    for action in all_keyboard_actions() {
        if action.display_only {
            continue;
        }
        if normalize_binding(&binding_for_action(action.id, overrides)) == normalized {
            return Some(action.id.to_owned());
        }
    }
    None
}

pub fn is_typing_safe_binding(binding: &str, action: Option<&str>) -> bool {
    if let Some(action) = action {
        if all_keyboard_actions()
            .iter()
            .any(|definition| definition.id == action && definition.typing_safe)
        {
            return true;
        }
    }
    binding.starts_with("mod+alt+")
}

pub fn key_action_conflicts(binding: &str, ignore: Option<&str>, overrides: &Overrides) -> Vec<String> {
    let normalized = normalize_binding(binding);
    all_keyboard_actions()
        .iter()
        .filter(|definition| {
            !definition.display_only && Some(definition.id) != ignore && definition.id != "cycle-thinking"
                && normalized == normalize_binding(&binding_for_action(definition.id, overrides))
        })
        .map(|definition| definition.id.to_owned())
        .collect()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyEvent {
    pub key: String,
    pub code: String,
    pub ctrl_key: bool,
    pub meta_key: bool,
    pub alt_key: bool,
    pub shift_key: bool,
}

/// Normalize a keyboard event to a canonical binding string.
pub fn event_binding(event: &KeyEvent) -> String {
    let modifier = event.meta_key || event.ctrl_key;
    if event.key.chars().count() == 1 && !modifier && !event.alt_key {
        return event.key.to_lowercase();
    }
    let mut mods: Vec<String> = Vec::new();
    if modifier { mods.push("mod".to_owned()); }
    if event.alt_key { mods.push("alt".to_owned()); }
    if event.shift_key { mods.push("shift".to_owned()); }
    mods.push(modified_key(event));
    mods.join("+")
}

fn modified_key(event: &KeyEvent) -> String {
    match event.code.as_str() {
        "Equal" | "NumpadAdd" => return "equal".to_owned(),
        "Minus" | "NumpadSubtract" => return "minus".to_owned(),
        "BracketLeft" => return "bracketleft".to_owned(),
        "BracketRight" => return "bracketright".to_owned(),
        _ => {}
    }
    let key = event.key.to_lowercase();
    if event.key.chars().count() != 1
        || event.key.chars().next().is_some_and(|character| character <= '\x7f')
        || !(event.meta_key || event.ctrl_key || event.alt_key)
    {
        return key;
    }
    if event.code == "Comma" {
        return ",".to_owned();
    }
    if event.alt_key {
        if let Some(digit) = event.code.strip_prefix("Digit").or_else(|| event.code.strip_prefix("Numpad")) {
            if digit.len() == 1 && digit.chars().all(|c| c.is_ascii_digit()) {
                return digit.to_owned();
            }
        }
    }
    if let Some(letter) = event.code.strip_prefix("Key") {
        if letter.len() == 1 && letter.chars().all(|c| c.is_ascii_uppercase()) {
            return letter.to_lowercase();
        }
    }
    key
}
