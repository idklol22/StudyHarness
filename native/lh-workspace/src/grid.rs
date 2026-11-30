//! Pure row/grid rules for the 2D study-space strip, ported from `grid.ts`.

use crate::fill::absorb_empty_columns;
use crate::layout::{column_tile_ids, Column, FloatingTile, StudySpaceAction, StudySpaceState, TabGroup};
use crate::overview::OverviewDrop;
use serde::{Deserialize, Serialize};

/// One horizontal strip in the grid. `scratch` marks an empty, user-added row.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GridRow {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scratch: Option<bool>,
}

impl GridRow {
    pub fn new(id: &str) -> Self {
        Self { id: id.to_owned(), scratch: None }
    }
    pub fn scratch(id: &str) -> Self {
        Self { id: id.to_owned(), scratch: Some(true) }
    }
}

/// The base row used whenever `rows` / `column.rowId` are absent (legacy v1).
pub const BASE_ROW_ID: &str = "row-1";
/// Rendered height of one grid row.
pub const GRID_ROW_MIN_HEIGHT: f64 = 280.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GridKey {
    pub axis: GridAxis,
    pub direction: i8,
    pub move_tile: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GridAxis {
    Column,
    Row,
}

/// The tab ids carried by a float: a float may hold a whole tab group.
/// Repeats are removed with set semantics (`[...new Set(ids)]`), not just
/// adjacent ones (`Vec::dedup` only removes consecutive duplicates).
pub fn float_tab_ids(id: &str, entry: Option<&FloatingTile>) -> Vec<String> {
    let raw = entry.and_then(|entry| entry.tab_ids.as_ref());
    let mut seen = std::collections::BTreeSet::new();
    let ids: Vec<String> = raw
        .map(|raw| {
            raw.iter()
                .filter(|candidate| !candidate.is_empty())
                .filter(|candidate| seen.insert((*candidate).clone()))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    if ids.is_empty() {
        vec![id.to_owned()]
    } else {
        ids
    }
}

/// The effective row of a column: an absent id means the base row.
pub fn row_id_of_column(column: Option<&Column>) -> String {
    column
        .and_then(|column| column.row_id.as_ref())
        .cloned()
        .unwrap_or_else(|| BASE_ROW_ID.to_owned())
}

/// Normalized rows. Legacy/partial states have exactly one base row.
pub fn rows_of(state: &StudySpaceState) -> Vec<GridRow> {
    if let Some(rows) = &state.rows {
        if !rows.is_empty() {
            let mut seen = std::collections::BTreeSet::new();
            let mut result = Vec::new();
            for row in rows {
                if row.id.is_empty() || !seen.insert(row.id.clone()) {
                    continue;
                }
                result.push(if row.scratch == Some(true) {
                    GridRow::scratch(&row.id)
                } else {
                    GridRow::new(&row.id)
                });
            }
            if !result.is_empty() {
                return result;
            }
        }
    }
    vec![GridRow::new(BASE_ROW_ID)]
}

/// Every column belonging to `rowId`, in strip order.
pub fn columns_in_row(state: &StudySpaceState, row_id: &str) -> Vec<Column> {
    state
        .columns
        .iter()
        .filter(|column| row_id_of_column(Some(column)) == row_id)
        .cloned()
        .collect()
}

/// Which column of ONE ROW a paging chord targets from the current focus.
pub fn row_paging_index(state: &StudySpaceState, row_id: &str, direction: i8) -> i64 {
    let columns = columns_in_row(state, row_id);
    if columns.is_empty() {
        return -1;
    }
    let at = state.focused_tile_id.as_ref().map_or(-1i64, |focused| {
        columns
            .iter()
            .position(|column| column_tile_ids(column).contains(focused))
            .map_or(-1, |at| at as i64)
    });
    let base = if at < 0 {
        if direction == 1 { -1 } else { columns.len() as i64 }
    } else {
        at
    };
    (base + direction as i64).clamp(0, columns.len() as i64 - 1)
}

/// Row of the tile, or of the float's origin column; base row when unknown.
pub fn row_for_tile(state: &StudySpaceState, id: &str) -> String {
    if id.is_empty() {
        return BASE_ROW_ID.to_owned();
    }
    for column in &state.columns {
        for group in &column.groups {
            if group.tab_ids.iter().any(|tab| tab == id) {
                return row_id_of_column(Some(column));
            }
        }
    }
    if let Some(floating) = &state.floating {
        for (key, entry) in floating {
            if float_tab_ids(key, Some(entry)).iter().any(|tab| tab == id) {
                if let Some(origin) = &entry.origin_column_id {
                    return row_id_of_column(state.columns.iter().find(|column| &column.id == origin));
                }
            }
        }
    }
    BASE_ROW_ID.to_owned()
}

/// Rows → columns → groups → floats (z order); each tile appears once.
pub fn grid_reading_order(state: &StudySpaceState) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for row in rows_of(state) {
        for column in columns_in_row(state, &row.id) {
            for id in column_tile_ids(&column) {
                if !out.contains(&id) {
                    out.push(id);
                }
            }
        }
    }
    if let Some(floating) = &state.floating {
        let mut entries: Vec<_> = floating.iter().collect();
        entries.sort_by(|a, b| a.1.z.partial_cmp(&b.1.z).unwrap_or(std::cmp::Ordering::Equal));
        for (id, entry) in entries {
            for tab_id in float_tab_ids(id, Some(entry)) {
                if state.tiles.contains_key(&tab_id) && !out.contains(&tab_id) {
                    out.push(tab_id);
                }
            }
        }
    }
    out
}

/// Deterministic, collision-free `row-N` derived from all existing row ids.
pub fn next_row_id(rows: &[GridRow]) -> String {
    let mut max = 0u64;
    let used: std::collections::BTreeSet<&str> = rows.iter().map(|row| row.id.as_str()).collect();
    for row in rows {
        if let Some(value) = row.id.strip_prefix("row-") {
            if let Ok(number) = value.parse::<u64>() {
                max = max.max(number);
            }
        }
    }
    let mut candidate = format!("row-{}", max + 1);
    while used.contains(candidate.as_str()) {
        candidate = format!("row-{}-{}", max + 1, candidate.len());
    }
    candidate
}

fn row_is_empty(state: &StudySpaceState, row: &GridRow) -> bool {
    !columns_in_row(state, &row.id)
        .iter()
        .any(|column| !column_tile_ids(column).is_empty())
}

fn with_row(column: &Column, row_id: &str) -> Column {
    if row_id == BASE_ROW_ID {
        let mut copy = column.clone();
        copy.row_id = None;
        copy
    } else {
        let mut copy = column.clone();
        copy.row_id = Some(row_id.to_owned());
        copy
    }
}

/// Remove empty rows, keeping at most one trailing scratch row.
pub fn prune_empty_rows(state: &StudySpaceState) -> StudySpaceState {
    let rows = rows_of(state);
    let mut final_rows: Vec<GridRow> = rows
        .iter()
        .enumerate()
        .filter(|(index, row)| !row_is_empty(state, row) || (row.scratch == Some(true) && *index == rows.len() - 1))
        .map(|(_, row)| row.clone())
        .collect();
    if final_rows.is_empty() {
        final_rows.push(GridRow::scratch(BASE_ROW_ID));
    }
    final_rows = final_rows
        .iter()
        .map(|row| {
            if row.scratch == Some(true) && !row_is_empty(state, row) {
                GridRow::new(&row.id)
            } else {
                row.clone()
            }
        })
        .collect();

    let kept: std::collections::BTreeSet<&str> = final_rows.iter().map(|row| row.id.as_str()).collect();
    let columns: Vec<Column> = state
        .columns
        .iter()
        .map(|column| {
            if kept.contains(row_id_of_column(Some(column)).as_str()) {
                column.clone()
            } else {
                with_row(column, &final_rows[0].id)
            }
        })
        .collect();
    let rows_changed = final_rows.len() != rows.len()
        || final_rows.iter().zip(rows.iter()).any(|(a, b)| a.id != b.id || a.scratch != b.scratch);
    let columns_changed = columns.iter().zip(state.columns.iter()).any(|(a, b)| a != b);
    if !rows_changed && !columns_changed {
        return state.clone();
    }
    StudySpaceState { columns, rows: Some(final_rows), ..state.clone() }
}

/// Prune empty groups/columns, repair row references and prune empty rows.
pub fn prune_grid(state: &StudySpaceState) -> StudySpaceState {
    let rows = rows_of(state);
    let first_row_id = rows[0].id.clone();
    let known: std::collections::BTreeSet<&str> = rows.iter().map(|row| row.id.as_str()).collect();

    let mut changed = false;
    let stripped: Vec<Column> = state
        .columns
        .iter()
        .map(|column| {
            let groups: Vec<TabGroup> = column
                .groups
                .iter()
                .filter(|group| !group.tab_ids.is_empty())
                .cloned()
                .collect();
            if groups.len() == column.groups.len() {
                column.clone()
            } else {
                changed = true;
                Column { groups, ..column.clone() }
            }
        })
        .collect();
    let has_empty_column = stripped.iter().any(|column| column.groups.is_empty());
    let absorbed = if has_empty_column {
        absorb_empty_columns(&stripped, &[])
    } else {
        stripped
    };
    if absorbed.len() != state.columns.len() {
        changed = true;
    }

    let repaired: Vec<Column> = absorbed
        .iter()
        .map(|column| {
            if known.contains(row_id_of_column(Some(column)).as_str()) {
                column.clone()
            } else {
                changed = true;
                with_row(column, &first_row_id)
            }
        })
        .collect();

    let next = if changed {
        StudySpaceState { columns: repaired, ..state.clone() }
    } else {
        state.clone()
    };
    prune_empty_rows(&next)
}

/// Map a keyboard chord to a grid move. The modifier is owned by the caller.
pub fn grid_key_for(key: &str, shift_key: bool) -> Option<GridKey> {
    let normalized = key.to_lowercase();
    let direction = match normalized.as_str() {
        "arrowleft" | "arrowup" => -1,
        "arrowright" | "arrowdown" => 1,
        _ => return None,
    };
    Some(GridKey {
        axis: if normalized == "arrowleft" || normalized == "arrowright" {
            GridAxis::Column
        } else {
            GridAxis::Row
        },
        direction,
        move_tile: shift_key,
    })
}

/// Translate an overview drop into a grid-aware reducer action.
pub fn grid_drop_action(
    state: &StudySpaceState,
    id: &str,
    drop: &OverviewDrop,
    row_id: &str,
) -> StudySpaceAction {
    let source_row = if row_id.is_empty() { row_for_tile(state, id) } else { row_id.to_owned() };
    match drop {
        OverviewDrop::Tile { column_id: _, group_id, tile_id, edge: _, row_id: drop_row } => {
            if tile_id == id {
                return StudySpaceAction::Focus { id: id.to_owned() };
            }
            let target_row = drop_row
                .clone()
                .unwrap_or_else(|| row_for_tile(state, tile_id));
            if target_row != source_row {
                return StudySpaceAction::MoveTileToRow {
                    id: id.to_owned(),
                    to_row_id: target_row,
                    column_id: None,
                    new_column: None,
                    insert_before: None,
                    group_id: Some(group_id.clone()),
                };
            }
            StudySpaceAction::JoinTab { id: id.to_owned(), onto_id: tile_id.clone() }
        }
        OverviewDrop::ColumnEdge { index, row_id: drop_row, column_id, edge } => {
            if state.columns.iter().any(|column| column.id == *id) {
                let row_columns = columns_in_row(state, &source_row);
                return StudySpaceAction::MoveColumn {
                    column_id: id.to_owned(),
                    to_index: (*index as i64).clamp(0, row_columns.len().saturating_sub(1) as i64),
                };
            }
            let target_row = drop_row.clone().unwrap_or_else(|| source_row.clone());
            let in_row = columns_in_row(state, &target_row);
            let anchor = column_id
                .as_ref()
                .and_then(|wanted| in_row.iter().find(|column| &column.id == wanted))
                .or_else(|| in_row.get((*index).clamp(0, in_row.len().saturating_sub(1) as usize) as usize))
                .cloned();
            let before = edge.as_deref() == Some("before");
            if target_row != source_row {
                return match anchor {
                    Some(anchor) => StudySpaceAction::MoveTileToRow {
                        id: id.to_owned(),
                        to_row_id: target_row,
                        column_id: Some(anchor.id),
                        new_column: Some(true),
                        insert_before: Some(before),
                        group_id: None,
                    },
                    None => StudySpaceAction::MoveTileToRow {
                        id: id.to_owned(),
                        to_row_id: target_row,
                        column_id: None,
                        new_column: Some(true),
                        insert_before: Some(false),
                        group_id: None,
                    },
                };
            }
            StudySpaceAction::MoveTile {
                id: id.to_owned(),
                to_column_id: anchor.map(|column| column.id).unwrap_or_default(),
                new_column: Some(true),
                insert_before: Some(before),
                index: None,
                width: None,
            }
        }
        _ => StudySpaceAction::Focus { id: id.to_owned() },
    }
}

/// Reorder `columnId` inside its own row only, keeping global ids untouched.
pub fn reorder_column_in_row(
    state: &StudySpaceState,
    column_id: &str,
    from: usize,
    to: usize,
) -> StudySpaceState {
    let row_columns = columns_in_row(state, &row_id_of_column(state.columns.get(from)));
    let mut without: Vec<Column> = row_columns
        .iter()
        .filter(|column| column.id != column_id)
        .cloned()
        .collect();
    let target = to.clamp(0, row_columns.len().saturating_sub(1));
    if let Some(column) = state.columns.get(from) {
        without.insert(target, column.clone());
    }
    let replacements: std::collections::BTreeMap<&str, Column> = row_columns
        .iter()
        .zip(without.iter())
        .map(|(original, replacement)| (original.id.as_str(), replacement.clone()))
        .collect();
    StudySpaceState {
        columns: state
            .columns
            .iter()
            .map(|column| replacements.get(column.id.as_str()).cloned().unwrap_or_else(|| column.clone()))
            .collect(),
        ..state.clone()
    }
}

/// The active tile of a group (active tab first, else its first tab).
pub fn group_focus_id(group: &TabGroup, tiles: &crate::kinds::TileMap) -> Option<String> {
    if !group.active_tab_id.is_empty() && tiles.contains_key(&group.active_tab_id) {
        return Some(group.active_tab_id.clone());
    }
    group.tab_ids.iter().find(|id| tiles.contains_key(*id)).cloned()
}
