//! The canonical Workspace shortcut map, ported from `shortcut-map.ts`.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WorkspaceIntent {
    Merge,
    Split,
    PrevTab,
    NextTab,
    Move,
    Unstack,
    ScaleUp,
    CycleSize,
    Quarter,
    Restore,
    Fullscreen,
    Overview,
    NewChat,
    NewNote,
    Close,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutContext {
    pub scale: String,
    pub focused: bool,
    pub typing: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutDef {
    pub id: String,
    pub binding: String,
    pub intent: WorkspaceIntent,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arg: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typing_safe: Option<bool>,
}

fn shortcut(id: &str, binding: &str, intent: WorkspaceIntent, arg: Option<&str>, typing_safe: bool) -> ShortcutDef {
    ShortcutDef {
        id: id.to_owned(),
        binding: binding.to_owned(),
        intent,
        arg: arg.map(str::to_owned),
        typing_safe: if typing_safe { Some(true) } else { None },
    }
}

pub static WORKSPACE_SHORTCUTS: std::sync::OnceLock<Vec<ShortcutDef>> = std::sync::OnceLock::new();

pub fn workspace_shortcuts() -> &'static [ShortcutDef] {
    WORKSPACE_SHORTCUTS.get_or_init(|| {
        vec![
            shortcut("ws-merge-nearest", "alt+m", WorkspaceIntent::Merge, None, false),
            shortcut("ws-split-out", "alt+shift+s", WorkspaceIntent::Split, None, false),
            shortcut("ws-prev-tab", "alt+bracketleft", WorkspaceIntent::PrevTab, None, false),
            shortcut("ws-next-tab", "alt+bracketright", WorkspaceIntent::NextTab, None, false),
            shortcut("ws-move-left", "mod+alt+arrowleft", WorkspaceIntent::Move, Some("left"), false),
            shortcut("ws-move-right", "mod+alt+arrowright", WorkspaceIntent::Move, Some("right"), false),
            shortcut("ws-move-up", "mod+alt+arrowup", WorkspaceIntent::Move, Some("up"), false),
            shortcut("ws-move-down", "mod+alt+arrowdown", WorkspaceIntent::Move, Some("down"), false),
            shortcut("ws-unstack-right", "alt+shift+arrowright", WorkspaceIntent::Unstack, None, false),
            shortcut("ws-restore-layout", "alt+shift+q", WorkspaceIntent::Restore, None, false),
            shortcut("ws-cycle-size", "mod+alt+s", WorkspaceIntent::CycleSize, None, false),
            shortcut("ws-quarter-1", "mod+alt+1", WorkspaceIntent::Quarter, Some("top-left"), false),
            shortcut("ws-quarter-2", "mod+alt+2", WorkspaceIntent::Quarter, Some("top-right"), false),
            shortcut("ws-quarter-3", "mod+alt+3", WorkspaceIntent::Quarter, Some("bottom-left"), false),
            shortcut("ws-quarter-4", "mod+alt+4", WorkspaceIntent::Quarter, Some("bottom-right"), false),
            shortcut("ws-grow-left", "mod+shift+arrowleft", WorkspaceIntent::ScaleUp, Some("left"), true),
            shortcut("ws-grow-right", "mod+shift+arrowright", WorkspaceIntent::ScaleUp, Some("right"), true),
            shortcut("ws-grow-up", "mod+shift+arrowup", WorkspaceIntent::ScaleUp, Some("up"), true),
            shortcut("ws-grow-down", "mod+shift+arrowdown", WorkspaceIntent::ScaleUp, Some("down"), true),
            shortcut("ws-fullscreen", "mod+alt+f", WorkspaceIntent::Fullscreen, None, false),
            shortcut("ws-overview", "mod+alt+o", WorkspaceIntent::Overview, None, false),
            shortcut("ws-new-chat", "mod+alt+n", WorkspaceIntent::NewChat, None, false),
            shortcut("ws-new-note", "mod+shift+n", WorkspaceIntent::NewNote, None, false),
            shortcut("ws-close", "mod+alt+w", WorkspaceIntent::Close, None, false),
        ]
    })
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutFacts {
    pub focused_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nearest_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quarter: Option<crate::layout::Quarter>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stacked: Option<bool>,
}

/// Resolve a keyboard binding to the ONE action it performs in this context.
pub fn resolve_workspace_shortcut(
    binding: &str,
    context: &ShortcutContext,
    facts: &ShortcutFacts,
) -> crate::layout::StudySpaceAction {
    use crate::layout::StudySpaceAction as A;
    use WorkspaceIntent::*;
    let Some(definition) = workspace_shortcuts().iter().find(|entry| entry.binding == binding) else {
        return A::NoOp;
    };
    if context.typing && definition.typing_safe != Some(true) {
        return A::NoOp;
    }
    let Some(id) = facts.focused_id.as_ref().filter(|id| !id.is_empty()) else {
        return match definition.intent {
            Restore | Overview => match definition.intent {
                Restore => A::RestoreQuarter,
                Overview => A::SetOverview { open: true },
                _ => A::NoOp,
            },
            _ => A::NoOp,
        };
    };
    match definition.intent {
        Merge => facts.nearest_id.as_ref().filter(|nearest| *nearest != id).map_or(A::NoOp, |nearest| A::JoinTab {
            id: id.clone(), onto_id: nearest.clone(),
        }),
        Split => A::SplitOut { id: id.clone() },
        PrevTab => A::MoveFocus { direction: -1 },
        NextTab => A::MoveFocus { direction: 1 },
        Move => {
            if let Some(quarter) = &facts.quarter {
                let side = definition.arg.as_deref().unwrap_or("");
                let row = if quarter.top() { 't' } else { 'b' };
                let column = if quarter.left() { 'l' } else { 'r' };
                let next_column = if side == "left" { 'l' } else if side == "right" { 'r' } else { column };
                let next_row = if side == "up" { 't' } else if side == "down" { 'b' } else { row };
                let quadrant = match (next_row, next_column) {
                    ('t', 'l') => crate::layout::Quarter::Tl,
                    ('t', 'r') => crate::layout::Quarter::Tr,
                    ('b', 'l') => crate::layout::Quarter::Bl,
                    _ => crate::layout::Quarter::Br,
                };
                return A::SetQuarter { id: id.clone(), quadrant };
            }
            match definition.arg.as_deref() {
                Some("left") | Some("right") => {
                    let direction = if definition.arg.as_deref() == Some("left") { -1 } else { 1 };
                    if facts.stacked.unwrap_or(false) {
                        A::UnstackToSide { id: id.clone(), direction: Some(direction) }
                    } else {
                        A::SwapWithNeighbour { id: id.clone(), direction }
                    }
                }
                Some("up") => A::MoveWindow { id: id.clone(), direction: -1 },
                _ => A::MoveWindow { id: id.clone(), direction: 1 },
            }
        }
        Unstack => A::UnstackToSide { id: id.clone(), direction: Some(1) },
        ScaleUp => match definition.arg.as_deref() {
            Some("left") => A::ResizePane { direction: crate::layout::PaneDirection::Left },
            Some("right") => A::ResizePane { direction: crate::layout::PaneDirection::Right },
            Some("up") => A::ResizePane { direction: crate::layout::PaneDirection::Up },
            Some("down") => A::ResizePane { direction: crate::layout::PaneDirection::Down },
            _ => A::NoOp,
        },
        Quarter => {
            let quadrant = match definition.arg.as_deref() {
                Some("top-left") => crate::layout::Quarter::Tl,
                Some("top-right") => crate::layout::Quarter::Tr,
                Some("bottom-left") => crate::layout::Quarter::Bl,
                Some("bottom-right") => crate::layout::Quarter::Br,
                _ => return A::NoOp,
            };
            A::SetQuarter { id: id.clone(), quadrant }
        }
        Restore => A::RestoreQuarter,
        CycleSize => A::CycleWindowSize { id: id.clone() },
        Fullscreen => A::SetFullscreen { id: Some(id.clone()) },
        Overview => A::SetOverview { open: true },
        NewChat | NewNote => A::NoOp,
        Close => A::Close { id: id.clone() },
    }
}

/// One binding must never resolve to two different intents.
pub fn duplicate_bindings() -> Vec<(String, Vec<String>)> {
    let mut by_binding: std::collections::BTreeMap<&str, Vec<String>> = std::collections::BTreeMap::new();
    for definition in workspace_shortcuts() {
        by_binding.entry(&definition.binding).or_default().push(definition.id.clone());
    }
    by_binding
        .into_iter()
        .filter(|(_, ids)| ids.len() > 1)
        .map(|(binding, ids)| (binding.to_owned(), ids))
        .collect()
}
