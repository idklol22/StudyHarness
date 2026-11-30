//! Pure keyboard/follow-up mapping for the Workspace study space, ported from
//! `shortcuts.ts`. `ShortcutId` is a string so it can carry both the legacy
//! registry ids and the study-space gallery ids.

use crate::grid::row_for_tile;
use serde::{Deserialize, Serialize};
use crate::keyboard::{
    action_for_binding, binding_for_action, event_binding, is_typing_safe_binding,
    normalize_binding, KeyEvent, Overrides,
};
use crate::kinds::TileRef;
use crate::layout::{
    column_fraction, column_tile_ids, column_fraction as fraction, group_for_tile, Quarter,
    StudySpaceAction, StudySpaceState, COLUMN_MIN_WIDTH, FILES_DEFAULT_WIDTH, SPLIT_MAX, SPLIT_MIN,
};
use crate::shortcut_map::workspace_shortcuts;

const KEYBOARD_STRIP_WIDTH: f64 = 1200.0;

pub const FOLLOW_UP_MAX_DEPTH: i64 = 3;
pub const FOLLOW_UP_TITLE_CHARS: usize = 28;

pub fn follow_up_title(selection: &str) -> String {
    let short = selection.split_whitespace().collect::<Vec<_>>().join(" ");
    let short = short.trim();
    if short.is_empty() {
        return "Follow-up".to_owned();
    }
    let truncated: String = short.chars().take(FOLLOW_UP_TITLE_CHARS).collect();
    let ellipsis = if short.chars().count() > FOLLOW_UP_TITLE_CHARS { "…" } else { "" };
    format!("Follow-up: {truncated}{ellipsis}")
}

fn parent_id_of(tile: &TileRef) -> Option<&str> {
    tile.state_str("parentTileId").filter(|id| !id.is_empty())
}

pub fn follow_up_depth(state: &StudySpaceState, id: &str) -> i64 {
    let mut seen = std::collections::BTreeSet::new();
    seen.insert(id.to_owned());
    let mut cursor = id.to_owned();
    let mut depth = 1;
    while depth < FOLLOW_UP_MAX_DEPTH {
        let Some(next) = state.tiles.get(&cursor).and_then(parent_id_of) else { break };
        if next == cursor || seen.contains(next) || !state.tiles.contains_key(next) {
            break;
        }
        seen.insert(next.to_owned());
        cursor = next.to_owned();
        depth += 1;
    }
    depth
}

fn clamp(value: f64, min: f64, max: f64) -> f64 {
    value.max(min).min(max)
}

fn column_for_tile(state: &StudySpaceState, id: &str) -> Option<(usize, String)> {
    for (index, column) in state.columns.iter().enumerate() {
        if column_tile_ids(column).iter().any(|tab| tab == id) {
            return Some((index, column.id.clone()));
        }
    }
    None
}

pub fn scroll_delta_for(state: &StudySpaceState, direction: i8, column_count: Option<usize>) -> i64 {
    let count = column_count
        .map(|count| count.max(1))
        .unwrap_or(state.columns.len());
    if count == 0 {
        return 0;
    }
    let at = state.focused_tile_id.as_ref().map_or(-1i64, |focused| {
        state.columns.iter().position(|column| column_tile_ids(column).contains(focused)).map_or(-1, |at| at as i64)
    });
    let base = if at < 0 {
        if direction == 1 { -1 } else { count as i64 }
    } else {
        at
    };
    clamp((base + direction as i64) as f64, 0.0, count as f64 - 1.0) as i64
}

fn stored_depth(tile: &TileRef) -> f64 {
    tile.state
        .as_ref()
        .and_then(|state| state.get("depth"))
        .and_then(|value| value.as_f64())
        .unwrap_or(1.0)
}

/// Where a new chat tile that follows `parentId` lands.
pub fn follow_up_open_action(
    state: &StudySpaceState,
    parent_id: &str,
    selection: &str,
    mut tile: TileRef,
) -> Option<StudySpaceAction> {
    let parent = state.tiles.get(parent_id)?;
    if tile.id == parent_id {
        return None;
    }
    let parent_home = state.columns.iter().find(|column| column_tile_ids(column).iter().any(|id| id == parent_id))?;
    let stored = stored_depth(parent);
    if stored.is_finite() && stored >= FOLLOW_UP_MAX_DEPTH as f64 {
        return None;
    }
    let mut depth = follow_up_depth(state, parent_id).max(if stored.is_finite() { stored as i64 } else { 1 });
    let mut seen = std::collections::BTreeSet::new();
    seen.insert(parent_id.to_owned());
    seen.insert(tile.id.clone());
    let mut cursor = Some(parent_id.to_owned());
    while let Some(current) = cursor {
        let Some(next) = state.tiles.get(&current).and_then(parent_id_of) else { break };
        if seen.contains(next) {
            break;
        }
        seen.insert(next.to_owned());
        depth += 1;
        cursor = Some(next.to_owned());
    }
    if depth >= FOLLOW_UP_MAX_DEPTH {
        return None;
    }
    let _short = selection.trim().chars().take(FOLLOW_UP_TITLE_CHARS).collect::<String>();
    let title = follow_up_title(selection);
    let mut inner = tile.state.clone().unwrap_or_default();
    inner.insert("parentTileId".to_owned(), serde_json::Value::String(parent_id.to_owned()));
    inner.insert("parentTitle".to_owned(), serde_json::Value::String(parent.title.clone()));
    inner.insert("selection".to_owned(), serde_json::Value::String(selection.to_owned()));
    inner.insert("depth".to_owned(), serde_json::Value::from(depth + 1));
    tile.title = title;
    tile.state = Some(inner);
    Some(StudySpaceAction::Open {
        tile,
        opts: Some(crate::layout::OpenOpts {
            column_id: Some(parent_home.id.clone()),
            new_column: Some(true),
            focus: Some(false),
        }),
    })
}

pub fn follow_up_focus_target(state: &StudySpaceState, parent_id: &str) -> Option<String> {
    let mut seen = std::collections::BTreeSet::new();
    seen.insert(parent_id.to_owned());
    let mut cursor = parent_id.to_owned();
    let mut depth = 1;
    while depth < FOLLOW_UP_MAX_DEPTH {
        let Some(next) = state.tiles.get(&cursor).and_then(parent_id_of) else { break };
        if seen.contains(next) || !state.tiles.contains_key(next) {
            break;
        }
        seen.insert(next.to_owned());
        cursor = next.to_owned();
        depth += 1;
    }
    state.tiles.get(&cursor).map(|_| cursor)
}

/// The predecessor of `id` is the previous WINDOW in reading order.
pub fn stack_below_previous_action(state: &StudySpaceState, id: &str) -> Option<StudySpaceAction> {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return None;
    }
    let home = group_for_tile(state, id)?;
    let groups: Vec<_> = state.columns.iter().flat_map(|column| column.groups.iter()).collect();
    let at = groups.iter().position(|group| group.id == home.1.id)?;
    let previous = if at > 0 { groups[at - 1] } else { return None };
    let onto = if previous.tab_ids.contains(&previous.active_tab_id) {
        previous.active_tab_id.clone()
    } else {
        previous.tab_ids.first().cloned()?
    };
    if onto.is_empty() {
        return None;
    }
    Some(StudySpaceAction::StackWindow { id: id.to_owned(), onto_id: onto, edge: Some(crate::layout::StackEdge::Bottom) })
}

fn reading_order_for_shortcuts(state: &StudySpaceState) -> Vec<String> {
    let mut out = Vec::new();
    for column in &state.columns {
        for id in column_tile_ids(column) {
            if !out.contains(&id) {
                out.push(id);
            }
        }
    }
    out
}

/// THE pure ws-* mapping: every id is a registry action name.
pub fn study_space_action_for_workspace(action: &str, state: &StudySpaceState) -> Option<StudySpaceAction> {
    use StudySpaceAction as A;
    let focused = state.focused_tile_id.as_deref();
    let column = focused.and_then(|id| column_for_tile(state, id));
    let _at = column.as_ref().map(|(at, _)| *at);
    match action {
        "ws-snap-left" | "ws-snap-right" => {
            let (at, column_id) = column?;
            let focused = focused?;
            let direction = if action == "ws-snap-left" { -1 } else { 1 };
            let neighbour = if at as i64 + direction >= 0 {
                state.columns.get((at as i64 + direction) as usize)
            } else {
                None
            };
            let target_id = if direction < 0 {
                neighbour.map(|column| column.id.clone()).unwrap_or(column_id)
            } else {
                column_id
            };
            Some(A::MoveTile {
                id: focused.to_owned(),
                to_column_id: target_id,
                index: None,
                new_column: Some(true),
                insert_before: None,
                width: Some(crate::layout::ColumnWidth::Half),
            })
        }
        "ws-maximize" => column.map(|(_, id)| A::ResizeColumn { column_id: id, width: crate::layout::ColumnWidth::Full }),
        "ws-restore" => column.map(|(_, id)| A::ResizeColumn { column_id: id, width: crate::layout::ColumnWidth::Third }),
        "ws-col-prev" => Some(A::MoveFocusedColumn { direction: -1 }),
        "ws-col-next" => Some(A::MoveFocusedColumn { direction: 1 }),
        "ws-scroll-prev" | "ws-scroll-next" => None,
        "ws-focus-1" | "ws-focus-2" | "ws-focus-3" | "ws-focus-4" | "ws-focus-5"
        | "ws-focus-6" | "ws-focus-7" | "ws-focus-8" | "ws-focus-9" => {
            let index = action.strip_prefix("ws-focus-")?.parse::<usize>().ok()? - 1;
            reading_order_for_shortcuts(state).get(index).map(|id| A::Focus { id: id.clone() })
        }
        "ws-close" => focused.map(|id| A::Close { id: id.to_owned() }),
        "ws-toggle-float" => fullscreen_action(state),
        "ws-row-move-up" => Some(A::MoveFocusedTileRow { direction: -1 }),
        "ws-row-move-down" => Some(A::MoveFocusedTileRow { direction: 1 }),
        "ws-grow-width" | "ws-shrink-width" | "ws-grow-height" | "ws-shrink-height" => {
            let (_, column) = column?;
            let definition = state.columns.iter().find(|candidate| candidate.id == column)?;
            let is_width = action == "ws-grow-width" || action == "ws-shrink-width";
            let delta = if action == "ws-grow-width" || action == "ws-grow-height" { 40.0 } else { -40.0 };
            if is_width {
                let measured = (KEYBOARD_STRIP_WIDTH + 12.0) * column_fraction(&definition.width) - 12.0;
                let start = definition.px_width.unwrap_or(COLUMN_MIN_WIDTH.max(measured));
                let width = start + delta;
                if !width.is_finite() {
                    return None;
                }
                Some(A::SetColumnPxWidth { column_id: column, width: COLUMN_MIN_WIDTH.max(width) })
            } else {
                if definition.groups.len() < 2 {
                    return None;
                }
                let split = clamp(definition.split + if action == "ws-grow-height" { 0.05 } else { -0.05 }, SPLIT_MIN, SPLIT_MAX);
                Some(A::SetSplit { column_id: column, split })
            }
        }
        "ws-reset-size" => Some(A::ResetSizes),
        "ws-prev-tab" | "ws-next-tab" => {
            let focused = focused?;
            let home = group_for_tile(state, focused)?;
            if home.1.tab_ids.len() < 2 {
                return None;
            }
            let at = home.1.tab_ids.iter().position(|tab| tab == focused)? as i64;
            let step = if action == "ws-next-tab" { 1i64 } else { -1 };
            let length = home.1.tab_ids.len() as i64;
            let other = home.1.tab_ids[((at + step + length) % length) as usize].clone();
            if other == focused {
                None
            } else {
                Some(A::SetActiveTab { group_id: home.1.id, tab_id: other })
            }
        }
        "ws-stack" => focused.and_then(|id| stack_below_previous_action(state, id)),
        "ws-split-tab" => focused.filter(|id| state.tiles.contains_key(*id)).map(|id| A::SplitTile { id: id.to_owned(), new_column: None }),
        "ws-move-up" => focused.filter(|id| state.tiles.contains_key(*id)).map(|id| A::MoveWindow { id: id.to_owned(), direction: -1 }),
        "ws-move-down" => focused.filter(|id| state.tiles.contains_key(*id)).map(|id| A::MoveWindow { id: id.to_owned(), direction: 1 }),
        "ws-focus-prev-window" => focused.filter(|id| state.tiles.contains_key(*id)).map(|id| A::FocusStackedWindow { id: id.to_owned(), direction: -1 }),
        "ws-focus-next-window" => focused.filter(|id| state.tiles.contains_key(*id)).map(|id| A::FocusStackedWindow { id: id.to_owned(), direction: 1 }),
        "ws-scale-up" | "ws-scale-down" | "ws-pane-move-left" | "ws-pane-move-right"
        | "ws-pane-move-up" | "ws-pane-move-down" => None,
        "ws-overview" => Some(A::SetOverview { open: !state.overview_open }),
        "ws-new-chat" | "ws-new-note" => None,
        _ => None,
    }
}

pub fn centered_float_rect(view: (f64, f64), size: (f64, f64)) -> (f64, f64, f64, f64) {
    (
        ((view.0 - size.0) / 2.0).max(0.0).round(),
        ((view.1 - size.1) / 2.0).max(0.0).round(),
        size.0,
        size.1,
    )
}

pub const SHORTCUT_GROUPS: [&str; 6] = ["Tabs", "Windows", "Tiling", "Workflows", "Files", "Chat & notes"];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutDiagramBox {
    pub x: i64,
    pub y: i64,
    pub w: i64,
    pub h: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShortcutDiagram {
    pub before: Vec<ShortcutDiagramBox>,
    pub after: Vec<ShortcutDiagramBox>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudySpaceShortcutDef {
    pub id: String,
    pub binding: String,
    pub label: String,
    pub description: String,
    pub group: String,
    pub diagram: ShortcutDiagram,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub legacy: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claim: Option<bool>,
}

fn box_(x: i64, y: i64, w: i64, h: i64) -> ShortcutDiagramBox {
    ShortcutDiagramBox { x, y, w, h }
}

fn one() -> Vec<ShortcutDiagramBox> { vec![box_(2, 2, 96, 96)] }
fn two_cols() -> Vec<ShortcutDiagramBox> { vec![box_(2, 2, 45, 96), box_(53, 2, 45, 96)] }
fn two_rows() -> Vec<ShortcutDiagramBox> { vec![box_(2, 2, 96, 45), box_(2, 53, 96, 45)] }
fn quarter(col: i64, row: i64) -> Vec<ShortcutDiagramBox> {
    vec![box_(if col == 1 { 52 } else { 2 }, if row == 1 { 52 } else { 2 }, 46, 46)]
}

fn gallery(
    id: &str, binding: &str, label: &str, description: &str, group: &str,
    legacy: bool, claim: bool, before: Vec<ShortcutDiagramBox>, after: Vec<ShortcutDiagramBox>,
) -> StudySpaceShortcutDef {
    StudySpaceShortcutDef {
        id: id.to_owned(),
        binding: binding.to_owned(),
        label: label.to_owned(),
        description: description.to_owned(),
        group: group.to_owned(),
        diagram: ShortcutDiagram { before, after },
        legacy: if legacy { Some(true) } else { None },
        claim: if claim { Some(true) } else { None },
    }
}

pub static STUDY_SPACE_SHORTCUTS: std::sync::OnceLock<Vec<StudySpaceShortcutDef>> = std::sync::OnceLock::new();

pub fn study_space_shortcuts() -> &'static [StudySpaceShortcutDef] {
    STUDY_SPACE_SHORTCUTS.get_or_init(|| {
        use crate::keyboard::all_keyboard_actions;
        let registry_binding = |id: &str| {
            all_keyboard_actions().iter().find(|action| action.id == id).map_or("", |action| action.binding).to_owned()
        };
        let tabs = one();
        let cols = two_cols();
        let rows = two_rows();
        let q00 = quarter(0, 0);
        let q10 = quarter(1, 0);
        let q01 = quarter(0, 1);
        vec![
            gallery("ws-merge-nearest", "alt+m", "Merge into nearest", "Merge the focused window/tab into the nearest one behind it.", "Tabs", false, true, cols.clone(), tabs.clone()),
            gallery("ws-prev-tab", &registry_binding("ws-prev-tab"), "Previous tab", "Cycle to the tab on the left.", "Tabs", true, false, vec![box_(2, 2, 50, 96), box_(52, 2, 46, 96)], vec![box_(2, 2, 50, 96), box_(52, 2, 46, 96)]),
            gallery("ws-next-tab", &registry_binding("ws-next-tab"), "Next tab", "Cycle to the tab on the right.", "Tabs", true, false, vec![box_(2, 2, 50, 96), box_(52, 2, 46, 96)], vec![box_(2, 2, 50, 96), box_(52, 2, 46, 96)]),
            gallery("ws-join-left", "mod+alt+shift+arrowleft", "Join tab left", "Move the focused tab into the window on its left.", "Tabs", false, true, cols.clone(), tabs.clone()),
            gallery("ws-join-right", "mod+alt+shift+arrowright", "Join tab right", "Move the focused tab into the window on its right.", "Tabs", false, true, cols.clone(), tabs.clone()),
            gallery("ws-split-out", "alt+shift+s", "Split tab out", "Pull the focused tab into a new column beside its window.", "Tabs", false, true, tabs.clone(), cols.clone()),
            gallery("ws-stack-above", &registry_binding("ws-maximize"), "Move up / swap window", "Swap with the window above; moves a quartered pane up instead.", "Windows", false, true, tabs.clone(), rows.clone()),
            gallery("ws-stack-below", &registry_binding("ws-restore"), "Move down / swap window", "Swap with the window below; moves a quartered pane down instead.", "Windows", false, true, tabs.clone(), rows.clone()),
            gallery("ws-gather", "mod+alt+g", "Gather all tabs", "Collect every tab on the strip into the focused window.", "Windows", false, true, cols.clone(), tabs.clone()),
            gallery("ws-spread", "mod+alt+shift+g", "Spread tabs out", "Give every tab of the focused window its own column.", "Windows", false, true, tabs.clone(), cols.clone()),
            gallery("ws-fullscreen", &registry_binding("ws-toggle-float"), "Fullscreen window", "Fill the Workspace with one window; Esc exits.", "Windows", false, true, cols.clone(), tabs.clone()),
            gallery("ws-close", &registry_binding("ws-close"), "Close window", "Close the focused tab.", "Windows", true, false, tabs.clone(), vec![]),
            gallery("ws-unstack-right", "alt+shift+arrowright", "Move stacked windows side by side", "Turn a vertical stack into side-by-side windows, keeping their tabs.", "Windows", false, true, rows.clone(), cols.clone()),
            gallery("ws-cycle-size", &registry_binding("ws-stack"), "Cycle size: current → half → full", "Resize the focused window: current size, half, fullscreen, then back.", "Windows", false, true, tabs.clone(), vec![box_(2, 2, 96, 96)]),
            gallery("ws-quarter-1", &registry_binding("ws-focus-1"), "Top-left quarter", "Move the window to the top-left quarter.", "Tiling", false, true, tabs.clone(), q00.clone()),
            gallery("ws-quarter-2", &registry_binding("ws-focus-2"), "Top-right quarter", "Move the window to the top-right quarter.", "Tiling", false, true, tabs.clone(), q10.clone()),
            gallery("ws-quarter-3", &registry_binding("ws-focus-3"), "Bottom-left quarter", "Move the window to the bottom-left quarter.", "Tiling", false, true, tabs.clone(), q01.clone()),
            gallery("ws-quarter-4", &registry_binding("ws-focus-4"), "Bottom-right quarter", "Move the window to the bottom-right quarter.", "Tiling", false, true, tabs.clone(), quarter(1, 1)),
            gallery("ws-restore-layout", "alt+shift+q", "Restore layout before quarter", "Put the layout back the way it was before quartering.", "Tiling", false, true, q00.clone(), tabs.clone()),
            gallery("ws-quarter-left", &registry_binding("ws-snap-left"), "Move left / swap window", "Swap with the window on the left; moves a quartered pane left instead.", "Tiling", false, true, q10.clone(), q00.clone()),
            gallery("ws-quarter-right", &registry_binding("ws-snap-right"), "Move right / swap window", "Swap with the window on the right; moves a quartered pane right instead.", "Tiling", false, true, q00.clone(), q10.clone()),
            gallery("ws-quarter-up", "mod+alt+shift+pageup", "Quarter up", "Move a quartered window up; the up arrow stacks instead.", "Tiling", false, true, q01.clone(), q00.clone()),
            gallery("ws-quarter-down", "mod+alt+shift+pagedown", "Quarter down", "Move a quartered window down; the down arrow stacks instead.", "Tiling", false, true, q00.clone(), q01.clone()),
            gallery("ws-width-prev", "mod+alt+bracketleft", "Narrower column", "Cycle the column width back: full → 2/3 → 1/2 → 1/3.", "Tiling", false, true, vec![box_(2, 2, 90, 96)], vec![box_(2, 2, 55, 96), box_(60, 2, 38, 96)]),
            gallery("ws-width-next", "mod+alt+bracketright", "Wider column", "Cycle the column width forward: 1/3 → 1/2 → 2/3 → full.", "Tiling", false, true, vec![box_(2, 2, 40, 96), box_(46, 2, 52, 96)], vec![box_(2, 2, 70, 96), box_(76, 2, 22, 96)]),
            gallery("ws-overview", &registry_binding("ws-overview"), "Overview", "Show every window as a zoomed-out card.", "Tiling", true, false, cols.clone(), vec![box_(2, 30, 28, 40), box_(36, 30, 28, 40), box_(70, 30, 28, 40)]),
            gallery("ws-scale-up", &registry_binding("ws-scale-up"), "Larger pane", "Step the focused pane: tabbed → 1/4 → 1/2 → full (wraps).", "Tiling", true, false, q00.clone(), tabs.clone()),
            gallery("ws-scale-down", &registry_binding("ws-scale-down"), "Smaller pane", "Step the focused pane back: full → 1/2 → 1/4 → tabbed (wraps).", "Tiling", true, false, tabs.clone(), q00.clone()),
            gallery("ws-pane-move-left", &registry_binding("ws-pane-move-left"), "Move pane left", "Cycle the pane's anchor left (quarter corners / half edges).", "Tiling", true, false, q10.clone(), q00.clone()),
            gallery("ws-pane-move-right", &registry_binding("ws-pane-move-right"), "Move pane right", "Cycle the pane's anchor right (quarter corners / half edges).", "Tiling", true, false, q00.clone(), q10.clone()),
            gallery("ws-pane-move-up", &registry_binding("ws-pane-move-up"), "Move pane up", "Cycle the pane's anchor upward (quarter corners / half edges).", "Tiling", true, false, q01.clone(), q00.clone()),
            gallery("ws-pane-move-down", &registry_binding("ws-pane-move-down"), "Move pane down", "Cycle the pane's anchor downward (quarter corners / half edges).", "Tiling", true, false, q00.clone(), q01.clone()),
            gallery("ws-gallery", "mod+/", "Shortcut gallery", "Open this searchable gallery of all shortcuts.", "Workflows", false, true, tabs.clone(), vec![box_(8, 8, 84, 84)]),
            gallery("ws-move-up", &registry_binding("ws-move-up"), "Grow pane upward", "Grow the focused pane one step toward the top (quarter → half → full).", "Workflows", true, false, rows.clone(), rows.clone()),
            gallery("ws-move-down", &registry_binding("ws-move-down"), "Grow pane downward", "Grow the focused pane one step toward the bottom (quarter → half → full).", "Workflows", true, false, rows.clone(), rows.clone()),
            gallery("ws-row-move-up", &registry_binding("ws-row-move-up"), "Move window to previous row", "Move the focused window into the row above.", "Workflows", true, false, rows.clone(), rows.clone()),
            gallery("ws-row-move-down", &registry_binding("ws-row-move-down"), "Move window to next row", "Move the focused window into the row below.", "Workflows", true, false, rows.clone(), rows.clone()),
            gallery("ws-focus-prev-window", &registry_binding("ws-focus-prev-window"), "Focus window above", "Focus the stacked window above.", "Workflows", true, false, rows.clone(), rows.clone()),
            gallery("ws-focus-next-window", &registry_binding("ws-focus-next-window"), "Focus window below", "Focus the stacked window below.", "Workflows", true, false, rows.clone(), rows.clone()),
            gallery("ws-toggle-files", "mod+alt+shift+e", "Toggle Files panel", "Hide or reveal the files rail.", "Files", false, true, vec![box_(2, 2, 25, 96), box_(31, 2, 67, 96)], tabs.clone()),
            gallery("ws-reset-files-width", "mod+alt+shift+0", "Reset Files width", "Restore the default files-rail width.", "Files", false, true, vec![box_(2, 2, 38, 96), box_(44, 2, 54, 96)], vec![box_(2, 2, 30, 96), box_(36, 2, 62, 96)]),
            gallery("ws-new-chat", &registry_binding("ws-new-chat"), "New chat tile", "Open a new chat beside the focused window.", "Chat & notes", true, false, tabs.clone(), cols.clone()),
            gallery("ws-new-note", &registry_binding("ws-new-note"), "New note tile", "Open a blank note in the Workspace.", "Chat & notes", true, false, tabs.clone(), cols.clone()),
        ]
    })
}

pub const STUDY_SPACE_KEYS_STORAGE: &str = "lh.studyspace.keys";

/// Overrides are plain JSON `{actionId: binding}` in the native port: the
/// browser `Storage` seam is replaced by explicit parse/format helpers.
pub fn parse_shortcut_overrides(raw: Option<&str>) -> Overrides {
    let Some(raw) = raw else { return Overrides::new() };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else { return Overrides::new() };
    let Some(object) = value.as_object() else { return Overrides::new() };
    object.iter().filter_map(|(key, value)| value.as_str().map(|binding| (key.clone(), binding.to_owned()))).collect()
}

pub fn format_shortcut_overrides(overrides: &Overrides) -> String {
    serde_json::to_string(overrides).unwrap_or_else(|_| "{}".to_owned())
}

/// Effective gallery-card binding with the two override namespaces kept apart:
/// `gallery` is `lh.studyspace.keys`; `app` is the app keymap. Web reads legacy
/// cards from the app keymap and only gallery overrides for the rest.
pub fn binding_for_shortcut_with_app(id: &str, gallery: &Overrides, app: &Overrides) -> String {
    let Some(definition) = study_space_shortcuts().iter().find(|candidate| candidate.id == id) else {
        return String::new();
    };
    if definition.legacy == Some(true) {
        let registry = binding_for_action(id, app);
        return if registry.is_empty() { definition.binding.clone() } else { registry };
    }
    gallery.get(id).cloned().unwrap_or_else(|| definition.binding.clone())
}

/// Default app-keymap variant (app overrides empty), for callers that only have
/// the gallery map. See `binding_for_shortcut_with_app` for the full seam.
pub fn binding_for_shortcut(id: &str, gallery: &Overrides) -> String {
    binding_for_shortcut_with_app(id, gallery, &Overrides::new())
}

pub fn study_space_shortcut_for_binding_with_app(binding: &str, gallery: &Overrides, app: &Overrides) -> Option<String> {
    let normalized = normalize_binding(binding);
    study_space_shortcuts()
        .iter()
        .find(|definition| normalize_binding(&binding_for_shortcut_with_app(&definition.id, gallery, app)) == normalized)
        .map(|definition| definition.id.clone())
}

pub fn study_space_shortcut_for_binding(binding: &str, gallery: &Overrides) -> Option<String> {
    study_space_shortcut_for_binding_with_app(binding, gallery, &Overrides::new())
}

pub fn shortcut_conflicts_with_app(binding: &str, ignore: Option<&str>, gallery: &Overrides, app: &Overrides) -> Vec<String> {
    let normalized = normalize_binding(binding);
    study_space_shortcuts()
        .iter()
        .filter(|definition| Some(definition.id.as_str()) != ignore
            && normalize_binding(&binding_for_shortcut_with_app(&definition.id, gallery, app)) == normalized)
        .map(|definition| definition.id.clone())
        .collect()
}

pub fn shortcut_conflicts(binding: &str, ignore: Option<&str>, gallery: &Overrides) -> Vec<String> {
    shortcut_conflicts_with_app(binding, ignore, gallery, &Overrides::new())
}

/// App-registry conflicts use the APP keymap (including user rebinds), never
/// the gallery overrides.
pub fn app_shortcut_conflicts_with_app(binding: &str, ignore: Option<&str>, app: &Overrides) -> Vec<String> {
    let normalized = normalize_binding(binding);
    crate::keyboard::all_keyboard_actions()
        .iter()
        .filter(|definition| !definition.display_only && Some(definition.id) != ignore
            && normalized == normalize_binding(&binding_for_action(definition.id, app)))
        .map(|definition| definition.id.to_owned())
        .collect()
}

pub fn app_shortcut_conflicts(binding: &str, ignore: Option<&str>) -> Vec<String> {
    app_shortcut_conflicts_with_app(binding, ignore, &Overrides::new())
}

pub const PANE_SCALE_KEY_ACTION_IDS: [&str; 6] = [
    "ws-scale-up", "ws-scale-down", "ws-pane-move-left", "ws-pane-move-right",
    "ws-pane-move-up", "ws-pane-move-down",
];

pub fn is_pane_scale_key_action(id: &str) -> bool {
    PANE_SCALE_KEY_ACTION_IDS.contains(&id)
}

pub fn pane_scale_delta_for_action(id: &str) -> i8 {
    if id == "ws-scale-up" { 1 } else { -1 }
}

pub fn pane_move_direction_for_action(id: &str) -> Option<crate::layout::PaneDirection> {
    match id.strip_prefix("ws-pane-move-")? {
        "left" => Some(crate::layout::PaneDirection::Left),
        "right" => Some(crate::layout::PaneDirection::Right),
        "up" => Some(crate::layout::PaneDirection::Up),
        "down" => Some(crate::layout::PaneDirection::Down),
        _ => None,
    }
}

pub fn pane_key_action_for(id: &str) -> Option<StudySpaceAction> {
    if !is_pane_scale_key_action(id) {
        return None;
    }
    if id.starts_with("ws-scale-") {
        Some(StudySpaceAction::CyclePaneScale { delta: pane_scale_delta_for_action(id) })
    } else {
        Some(StudySpaceAction::MovePane {
            direction: crate::layout::MovePaneDirection::Arrow(pane_move_direction_for_action(id)?),
        })
    }
}

/// Pane chords resolve through the app keymap (like web's `actionForBinding`),
/// not through `lh.studyspace.keys`.
pub fn pane_scale_action_for_event_with_app(event: &KeyEvent, typing: bool, app: &Overrides) -> Option<StudySpaceAction> {
    let binding = event_binding(event);
    let action = action_for_binding(&binding, app)?;
    if !is_pane_scale_key_action(&action) {
        return None;
    }
    if typing && !is_typing_safe_binding(&binding, Some(&action)) {
        return None;
    }
    pane_key_action_for(&action)
}

pub fn pane_scale_action_for_event(event: &KeyEvent, typing: bool) -> Option<StudySpaceAction> {
    pane_scale_action_for_event_with_app(event, typing, &Overrides::new())
}

/// Ctrl+Alt+Arrow: move a quartered/half pane; otherwise swap/move the window.
pub fn context_move_action(state: &StudySpaceState, event: &KeyEvent) -> Option<StudySpaceAction> {
    if !event.alt_key || !(event.ctrl_key || event.meta_key) || event.shift_key {
        return None;
    }
    let key = event.key.to_lowercase();
    let axis = match key.as_str() {
        "arrowleft" | "arrowup" => -1,
        "arrowright" | "arrowdown" => 1,
        _ => return None,
    };
    let id = state.focused_tile_id.as_ref()?;
    if !state.tiles.contains_key(id) {
        return None;
    }
    let scale = state.pane.as_ref().filter(|pane| &pane.tile_id == id).map(|pane| pane.scale);
    if matches!(scale, Some(crate::layout::PaneScale::Quarter) | Some(crate::layout::PaneScale::Half)) {
        return Some(StudySpaceAction::MovePane { direction: crate::layout::MovePaneDirection::Step(axis) });
    }
    if key == "arrowleft" || key == "arrowright" {
        return Some(StudySpaceAction::SwapWithNeighbour { id: id.clone(), direction: axis });
    }
    Some(StudySpaceAction::MoveWindow { id: id.clone(), direction: axis })
}

pub fn resize_pane_action_for_event(event: &KeyEvent) -> Option<StudySpaceAction> {
    if !event.shift_key || !(event.ctrl_key || event.meta_key) || event.alt_key {
        return None;
    }
    let key = event.key.to_lowercase();
    let direction = match key.as_str() {
        "arrowleft" => crate::layout::PaneDirection::Left,
        "arrowright" => crate::layout::PaneDirection::Right,
        "arrowup" => crate::layout::PaneDirection::Up,
        "arrowdown" => crate::layout::PaneDirection::Down,
        _ => return None,
    };
    Some(StudySpaceAction::ResizePane { direction })
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheatSheetRow {
    pub id: String,
    pub label: String,
    pub binding: String,
    pub source: String,
}

/// Workspace rows for the cheat sheet, de-duplicated by EFFECTIVE binding.
pub fn cheat_sheet_workspace_rows(gallery_overrides: &Overrides) -> Vec<CheatSheetRow> {
    cheat_sheet_workspace_rows_with_app(gallery_overrides, &Overrides::new())
}

/// Registry rows follow the app keymap; gallery rows follow the gallery map.
pub fn cheat_sheet_workspace_rows_with_app(gallery_overrides: &Overrides, app_overrides: &Overrides) -> Vec<CheatSheetRow> {
    let canonical_labels: std::collections::BTreeMap<&str, &str> = [
        ("ws-merge-nearest", "Merge into nearest"),
        ("ws-split-out", "Split tab out"),
        ("ws-prev-tab", "Previous tab"),
        ("ws-next-tab", "Next tab"),
        ("ws-move-left", "Move left / swap window"),
        ("ws-move-right", "Move right / swap window"),
        ("ws-move-up", "Move up"),
        ("ws-move-down", "Move down"),
        ("ws-unstack-right", "Move stacked windows side by side"),
        ("ws-restore-layout", "Restore layout before quarter"),
        ("ws-cycle-size", "Cycle size: current → half → full"),
        ("ws-quarter-1", "Top-left quarter"),
        ("ws-quarter-2", "Top-right quarter"),
        ("ws-quarter-3", "Bottom-left quarter"),
        ("ws-quarter-4", "Bottom-right quarter"),
        ("ws-grow-left", "Grow toward left"),
        ("ws-grow-right", "Grow toward right"),
        ("ws-grow-up", "Grow upward"),
        ("ws-grow-down", "Grow downward"),
        ("ws-fullscreen", "Fullscreen"),
        ("ws-overview", "Overview"),
        ("ws-new-chat", "New chat tile"),
        ("ws-new-note", "New note tile"),
        ("ws-close", "Close focused tile"),
    ].into_iter().collect();
    let mut rows = Vec::new();
    let mut index_by_binding: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
    for definition in workspace_shortcuts() {
        index_by_binding.insert(definition.binding.clone(), rows.len());
        rows.push(CheatSheetRow {
            id: definition.id.clone(),
            label: canonical_labels.get(definition.id.as_str()).map_or(definition.id.clone(), |label| (*label).to_owned()),
            binding: definition.binding.clone(),
            source: "gallery".to_owned(),
        });
    }
    for definition in crate::keyboard::all_keyboard_actions() {
        if definition.scope != "workspace" || definition.display_only {
            continue;
        }
        let binding = binding_for_action(definition.id, app_overrides);
        if binding.is_empty() || index_by_binding.contains_key(&binding) {
            continue;
        }
        index_by_binding.insert(binding.clone(), rows.len());
        rows.push(CheatSheetRow {
            id: definition.id.to_owned(),
            label: definition.label.to_owned(),
            binding,
            source: "registry".to_owned(),
        });
    }
    for definition in study_space_shortcuts() {
        if definition.legacy == Some(true) {
            continue;
        }
        let binding = binding_for_shortcut_with_app(&definition.id, gallery_overrides, app_overrides);
        if binding.is_empty() || index_by_binding.contains_key(&binding) {
            continue;
        }
        index_by_binding.insert(binding.clone(), rows.len());
        rows.push(CheatSheetRow {
            id: definition.id.clone(),
            label: definition.label.clone(),
            binding,
            source: "gallery".to_owned(),
        });
    }
    rows
}

pub fn paging_row_for_shortcut(state: &StudySpaceState) -> String {
    row_for_tile(state, state.focused_tile_id.as_deref().unwrap_or(""))
}

pub fn is_study_space_shortcut_id(id: &str) -> bool {
    study_space_shortcuts().iter().any(|definition| definition.id == id && definition.legacy != Some(true))
}

pub fn should_claim_study_space_shortcut(id: &str, state: &StudySpaceState) -> bool {
    let Some(definition) = study_space_shortcuts().iter().find(|candidate| candidate.id == id) else { return false };
    if definition.claim != Some(true) {
        return false;
    }
    if id == "ws-quarter-left" || id == "ws-quarter-right" {
        return state.focused_tile_id.is_some()
            && state.quarter.as_ref().is_some_and(|quarter| Some(&quarter.tile_id) == state.focused_tile_id.as_ref());
    }
    true
}

pub fn merge_nearest_action(state: &StudySpaceState) -> Option<StudySpaceAction> {
    let id = state.focused_tile_id.as_ref()?;
    if !state.tiles.contains_key(id) {
        return None;
    }
    let home = group_for_tile(state, id)?;
    let order: Vec<String> = reading_order_for_shortcuts(state)
        .into_iter()
        .filter(|candidate| candidate != id)
        .collect();
    let target_id = order.iter().find(|candidate| {
        group_for_tile(state, candidate).is_none_or(|(_, group)| group.id != home.1.id)
    })?;
    let target = group_for_tile(state, target_id)?;
    let ci = state.columns.iter().position(|column| column.id == home.0.id)?;
    let ti = state.columns.iter().position(|column| column.id == target.0.id)?;
    if ti != ci {
        Some(StudySpaceAction::JoinNeighbour { id: id.clone(), direction: if ti < ci { -1 } else { 1 } })
    } else {
        Some(StudySpaceAction::JoinTab { id: id.clone(), onto_id: target_id.clone() })
    }
}

fn docked_focused(state: &StudySpaceState) -> Option<String> {
    let id = state.focused_tile_id.as_ref()?;
    if id.is_empty() || !state.tiles.contains_key(id) {
        return None;
    }
    if state.floating.as_ref().is_some_and(|floating| floating.contains_key(id)) {
        return None;
    }
    Some(id.clone())
}

pub fn join_neighbour_action(state: &StudySpaceState, direction: i8) -> Option<StudySpaceAction> {
    docked_focused(state).map(|id| StudySpaceAction::JoinNeighbour { id, direction })
}

pub fn split_out_action(state: &StudySpaceState) -> Option<StudySpaceAction> {
    docked_focused(state).map(|id| StudySpaceAction::SplitOut { id })
}

pub fn stack_focused_action(state: &StudySpaceState, edge: crate::layout::StackEdge) -> Option<StudySpaceAction> {
    docked_focused(state).map(|id| StudySpaceAction::StackFocused { id, edge })
}

pub fn gather_action(state: &StudySpaceState) -> Option<StudySpaceAction> {
    docked_focused(state).map(|id| StudySpaceAction::GatherStrip { id })
}

pub fn spread_action(state: &StudySpaceState) -> Option<StudySpaceAction> {
    docked_focused(state).map(|id| StudySpaceAction::SpreadWindow { id })
}

pub fn quarter_action(state: &StudySpaceState, quadrant: Quarter) -> Option<StudySpaceAction> {
    docked_focused(state).map(|id| StudySpaceAction::SetQuarter { id, quadrant })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum QuarterMoveDirection {
    Step(i8),
    Up,
    Down,
}

pub fn quarter_move_action(state: &StudySpaceState, direction: QuarterMoveDirection) -> Option<StudySpaceAction> {
    let id = docked_focused(state)?;
    let quadrant = state.quarter.as_ref().filter(|quarter| quarter.tile_id == id).map_or(Quarter::Tl, |quarter| quarter.quadrant);
    let row = if quadrant.top() { 't' } else { 'b' };
    let side = if quadrant.left() { 'l' } else { 'r' };
    let next_side = match direction {
        QuarterMoveDirection::Step(-1) => 'l',
        QuarterMoveDirection::Step(1) => 'r',
        _ => side,
    };
    let next_row = match direction {
        QuarterMoveDirection::Up => 't',
        QuarterMoveDirection::Down => 'b',
        _ => row,
    };
    let quadrant = match (next_row, next_side) {
        ('t', 'l') => Quarter::Tl,
        ('t', 'r') => Quarter::Tr,
        ('b', 'l') => Quarter::Bl,
        _ => Quarter::Br,
    };
    Some(StudySpaceAction::SetQuarter { id, quadrant })
}

pub fn width_step_action(state: &StudySpaceState, direction: i8) -> Option<StudySpaceAction> {
    docked_focused(state).map(|id| StudySpaceAction::StepColumnWidth { id, direction })
}

pub fn fullscreen_action(state: &StudySpaceState) -> Option<StudySpaceAction> {
    if state.fullscreen_tile_id.is_some() {
        return Some(StudySpaceAction::SetFullscreen { id: None });
    }
    docked_focused(state).map(|id| StudySpaceAction::SetFullscreen { id: Some(id) })
}

/// The single resolution used by the gallery, the capture listener and tests.
pub fn study_space_shortcut_action(id: &str, state: &StudySpaceState) -> Option<StudySpaceAction> {
    let def = study_space_shortcuts().iter().find(|candidate| candidate.id == id);
    if def.is_some_and(|def| def.claim == Some(true)) && !should_claim_study_space_shortcut(id, state) {
        return None;
    }
    match id {
        "ws-merge-nearest" => merge_nearest_action(state),
        "ws-join-left" => join_neighbour_action(state, -1),
        "ws-join-right" => join_neighbour_action(state, 1),
        "ws-split-out" => split_out_action(state),
        "ws-stack-above" => {
            if state.quarter.as_ref().is_some_and(|quarter| Some(&quarter.tile_id) == state.focused_tile_id.as_ref()) {
                quarter_move_vertical(state, true)
            } else {
                stack_focused_action(state, crate::layout::StackEdge::Top)
            }
        }
        "ws-stack-below" => {
            if state.quarter.as_ref().is_some_and(|quarter| Some(&quarter.tile_id) == state.focused_tile_id.as_ref()) {
                quarter_move_vertical(state, false)
            } else {
                stack_focused_action(state, crate::layout::StackEdge::Bottom)
            }
        }
        "ws-gather" => gather_action(state),
        "ws-spread" => spread_action(state),
        "ws-quarter-1" => quarter_action(state, Quarter::Tl),
        "ws-quarter-2" => quarter_action(state, Quarter::Tr),
        "ws-quarter-3" => quarter_action(state, Quarter::Bl),
        "ws-quarter-4" => quarter_action(state, Quarter::Br),
        "ws-quarter-left" => quarter_move_action(state, QuarterMoveDirection::Step(-1)),
        "ws-quarter-right" => quarter_move_action(state, QuarterMoveDirection::Step(1)),
        "ws-quarter-up" => quarter_move_vertical(state, true),
        "ws-quarter-down" => quarter_move_vertical(state, false),
        "ws-width-prev" => width_step_action(state, -1),
        "ws-width-next" => width_step_action(state, 1),
        "ws-fullscreen" => fullscreen_action(state),
        "ws-toggle-files" => Some(StudySpaceAction::ToggleFilesCollapsed),
        "ws-reset-files-width" => Some(StudySpaceAction::SetFilesWidth { width: FILES_DEFAULT_WIDTH }),
        "ws-gallery" => None,
        _ => study_space_action_for_workspace(id, state),
    }
}

fn quarter_move_vertical(state: &StudySpaceState, up: bool) -> Option<StudySpaceAction> {
    let id = docked_focused(state)?;
    let quadrant = state.quarter.as_ref().filter(|quarter| quarter.tile_id == id).map_or(Quarter::Tl, |quarter| quarter.quadrant);
    let row = if up { 't' } else { 'b' };
    let side = if quadrant.left() { 'l' } else { 'r' };
    let quadrant = match (row, side) {
        ('t', 'l') => Quarter::Tl,
        ('t', 'r') => Quarter::Tr,
        ('b', 'l') => Quarter::Bl,
        _ => Quarter::Br,
    };
    Some(StudySpaceAction::SetQuarter { id, quadrant })
}

#[allow(dead_code)]
fn unused_fraction() -> f64 {
    fraction(&crate::layout::ColumnWidth::Full)
}
