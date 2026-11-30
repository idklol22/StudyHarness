//! Pure overview geometry and drop rules, ported from `overview.ts`.

use crate::grid::{grid_drop_action, row_for_tile, row_id_of_column, rows_of};
use crate::layout::{column_fraction, column_tile_ids, floating_tab_ids, Column, StudySpaceAction, StudySpaceState};
use serde::{Deserialize, Serialize};

pub const OVERVIEW_ROW_GAP: f64 = 24.0;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewTabBox {
    pub tile_id: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewColumnBox {
    pub column_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    pub group_id: String,
    pub x: f64,
    pub w: f64,
    pub tabs: Vec<OverviewTabBox>,
    pub tiles: Vec<OverviewTabBox>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewFloatBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub float_key: String,
    pub tab_id: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum OverviewDrop {
    Tile {
        column_id: String,
        group_id: String,
        tile_id: String,
        edge: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        row_id: Option<String>,
    },
    Float { float_key: String, tab_id: String },
    ColumnEdge {
        index: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        row_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        column_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        edge: Option<String>,
    },
    Empty { #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String> },
}

fn in_row_band(box_: &OverviewColumnBox, y: f64) -> bool {
    if box_.row_id.is_none() || box_.tabs.is_empty() {
        return true;
    }
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    for tab in &box_.tabs {
        if !tab.y.is_finite() || !tab.h.is_finite() {
            return true;
        }
        min = min.min(tab.y);
        max = max.max(tab.y + tab.h);
    }
    y >= min - 8.0 && y <= max + 8.0
}

fn round3(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

pub fn overview_scale(content_width: f64, viewport_width: f64) -> f64 {
    if !content_width.is_finite() || !viewport_width.is_finite() || content_width <= 0.0 || viewport_width <= 0.0 {
        return 1.0;
    }
    round3((viewport_width / content_width).clamp(0.25, 1.0))
}

/// Resolve a point against the cards produced by `overview_boxes`.
pub fn overview_target(
    point: (f64, f64),
    boxes: &[OverviewColumnBox],
    gap_px: f64,
    float_boxes: &[OverviewFloatBox],
) -> OverviewDrop {
    if !point.0.is_finite() || !point.1.is_finite() {
        return OverviewDrop::Empty { row_id: None };
    }
    for float_box in float_boxes {
        if point.0 >= float_box.x && point.0 <= float_box.x + float_box.w
            && point.1 >= float_box.y && point.1 <= float_box.y + float_box.h
        {
            return OverviewDrop::Float { float_key: float_box.float_key.clone(), tab_id: float_box.tab_id.clone() };
        }
    }

    let zone = 16.0f64.min(if gap_px.is_finite() && gap_px > 0.0 { gap_px } else { 12.0 });
    for (index, box_) in boxes.iter().enumerate() {
        if !box_.x.is_finite() || !box_.w.is_finite() || !in_row_band(box_, point.1) {
            continue;
        }
        let slot = match &box_.row_id {
            Some(row) => {
                let mut columns: Vec<&str> = Vec::new();
                for candidate in boxes {
                    if candidate.row_id.as_deref() == Some(row.as_str()) && !columns.contains(&candidate.column_id.as_str()) {
                        columns.push(candidate.column_id.as_str());
                    }
                }
                columns.iter().position(|id| *id == box_.column_id).map_or(0, |at| at) as i64
            }
            None => index as i64,
        };
        let edge_drop = |slot: i64, edge: &str| OverviewDrop::ColumnEdge {
            index: slot as usize,
            row_id: box_.row_id.clone(),
            column_id: box_.row_id.as_ref().map(|_| box_.column_id.clone()),
            edge: box_.row_id.as_ref().map(|_| edge.to_owned()),
        };
        if (point.0 - box_.x).abs() <= zone {
            return edge_drop(slot, "before");
        }
        let next = boxes.get(index + 1);
        let last_in_band = next.is_none() || next.map(|next| next.row_id != box_.row_id).unwrap_or(true);
        if last_in_band && (point.0 - (box_.x + box_.w)).abs() <= zone {
            return edge_drop(slot + 1, "after");
        }
    }

    for box_ in boxes {
        if !in_row_band(box_, point.1) {
            continue;
        }
        for tab in &box_.tabs {
            if !tab.y.is_finite() || !tab.h.is_finite() || !box_.x.is_finite() || !box_.w.is_finite() {
                continue;
            }
            let has_tab_x = tab.x.is_finite() && tab.w.is_finite();
            let left = if has_tab_x { box_.x + tab.x } else { box_.x + box_.w * 0.15 };
            let right = if has_tab_x { left + tab.w } else { box_.x + box_.w * 0.85 };
            if point.0 >= left && point.0 <= right && point.1 >= tab.y && point.1 <= tab.y + tab.h {
                return OverviewDrop::Tile {
                    column_id: box_.column_id.clone(),
                    group_id: box_.group_id.clone(),
                    tile_id: tab.tile_id.clone(),
                    edge: if point.0 < left + tab.w / 2.0 { "before".to_owned() } else { "after".to_owned() },
                    row_id: box_.row_id.clone(),
                };
            }
        }
    }
    OverviewDrop::Empty { row_id: None }
}

pub const OVERVIEW_LABEL_H: f64 = 22.0;
pub const OVERVIEW_TAB_ROW_H: f64 = 48.0;
pub const OVERVIEW_CARD_PAD: f64 = 10.0;
pub const OVERVIEW_CARD_HEIGHT: f64 = OVERVIEW_LABEL_H + OVERVIEW_TAB_ROW_H + OVERVIEW_CARD_PAD;
pub const OVERVIEW_TAB_GAP: f64 = 4.0;
pub const OVERVIEW_TAB_X: f64 = 8.0;

/// Deterministic, non-overlapping layout of groups into cards.
pub fn overview_boxes(
    state: &StudySpaceState,
    tile_width: f64,
    tile_height: f64,
    gap: f64,
    widths: Option<&[f64]>,
) -> Vec<OverviewColumnBox> {
    let width = if tile_width.is_finite() { tile_width.max(120.0) } else { 120.0 };
    let height = if tile_height.is_finite() { tile_height.max(0.0) } else { 0.0 };
    let spacing = if gap.is_finite() { gap } else { 12.0 };
    let mut boxes = Vec::new();
    for (row_index, row) in rows_of(state).iter().enumerate() {
        let mut x = 0.0;
        let y_offset = row_index as f64 * (height + OVERVIEW_ROW_GAP);
        for column in &state.columns {
            if row_id_of_column(Some(column)) != row.id {
                continue;
            }
            let index = state.columns.iter().position(|candidate| candidate.id == column.id).unwrap_or(0);
            let measured = widths.and_then(|widths| widths.get(index)).copied();
            let w = 120.0f64.max(match measured {
                Some(measured) if measured.is_finite() && measured > 0.0 => measured,
                _ => width * column_fraction(&column.width),
            });
            let group_count = column.groups.len().max(1);
            let slot_height = ((height - spacing) / group_count as f64).round();
            let tab_w = 80.0f64.max(120.0f64.min((w / 3.0).round()));
            for (group_index, group) in column.groups.iter().enumerate() {
                let ids: Vec<String> = group.tab_ids.iter().filter(|id| state.tiles.contains_key(*id)).cloned().collect();
                let slot_top = group_index as f64 * slot_height + y_offset;
                let tabs: Vec<OverviewTabBox> = ids
                    .iter()
                    .enumerate()
                    .map(|(tab_index, tile_id)| OverviewTabBox {
                        tile_id: tile_id.clone(),
                        x: OVERVIEW_TAB_X + tab_index as f64 * (tab_w + OVERVIEW_TAB_GAP),
                        y: slot_top + OVERVIEW_LABEL_H,
                        w: tab_w,
                        h: OVERVIEW_TAB_ROW_H,
                    })
                    .collect();
                boxes.push(OverviewColumnBox {
                    column_id: column.id.clone(),
                    row_id: column.row_id.clone(),
                    y: if y_offset != 0.0 { Some(y_offset) } else { None },
                    group_id: group.id.clone(),
                    x,
                    w,
                    tiles: tabs.clone(),
                    tabs,
                });
            }
            x += w + spacing;
        }
    }
    boxes
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OverviewMarker {
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

pub fn overview_box_height(box_: &OverviewColumnBox) -> f64 {
    match box_.tiles.last() {
        Some(last) => last.y + last.h,
        None => OVERVIEW_CARD_HEIGHT,
    }
}

pub fn overview_marker_for(drop: &OverviewDrop, boxes: &[OverviewColumnBox]) -> Option<OverviewMarker> {
    if boxes.is_empty() {
        return None;
    }
    match drop {
        OverviewDrop::ColumnEdge { index, row_id, column_id, edge } => {
            let band: Vec<&OverviewColumnBox> = match row_id {
                Some(row) => boxes.iter().filter(|box_| box_.row_id.as_ref() == Some(row)).collect(),
                None => Vec::new(),
            };
            let group: Vec<&OverviewColumnBox> = if band.is_empty() { boxes.iter().collect() } else { band };
            let box_ = column_id
                .as_ref()
                .and_then(|wanted| group.iter().find(|box_| &box_.column_id == wanted))
                .or_else(|| group.get((*index).clamp(0, group.len().saturating_sub(1))))?;
            let after = edge.as_deref() == Some("after") || (edge.is_none() && *index >= group.len());
            let x = if after { box_.x + box_.w } else { box_.x };
            let y = box_.y.unwrap_or(0.0);
            Some(OverviewMarker {
                kind: "edge".to_owned(),
                x,
                y,
                w: 2.0,
                h: (overview_box_height(box_) - y).max(1.0),
            })
        }
        OverviewDrop::Tile { column_id, tile_id, edge, .. } => {
            let box_ = boxes.iter().find(|box_| &box_.column_id == column_id)?;
            let tab = box_.tiles.iter().find(|candidate| &candidate.tile_id == tile_id)?;
            Some(OverviewMarker {
                kind: "tile".to_owned(),
                x: box_.x + tab.x + if edge == "after" { tab.w } else { 0.0 },
                y: tab.y,
                w: 2.0,
                h: tab.h,
            })
        }
        _ => None,
    }
}

pub fn overview_float_boxes(
    state: &StudySpaceState,
    boxes: &[OverviewColumnBox],
    card_width: f64,
    card_height: f64,
    gap: f64,
    row_gap: f64,
) -> Vec<OverviewFloatBox> {
    let width = if card_width.is_finite() { card_width.max(1.0) } else { 200.0 };
    let height = if card_height.is_finite() { card_height.max(1.0) } else { 48.0 };
    let spacing = if gap.is_finite() { gap } else { 12.0 };
    let row_y = boxes.iter().fold(0.0f64, |bottom, box_| {
        box_.tiles.iter().fold(bottom, |edge, tab| edge.max(tab.y + tab.h))
    }) + if row_gap.is_finite() { row_gap } else { 28.0 };
    let mut entries = Vec::new();
    if let Some(floating) = &state.floating {
        let mut sorted: Vec<_> = floating.iter().collect();
        sorted.sort_by(|a, b| a.1.z.partial_cmp(&b.1.z).unwrap_or(std::cmp::Ordering::Equal));
        for (key, entry) in sorted {
            for tab_id in floating_tab_ids(key, entry) {
                if !state.tiles.contains_key(&tab_id) {
                    continue;
                }
                let index = entries.len() as f64;
                entries.push(OverviewFloatBox {
                    x: index * (width + spacing),
                    y: row_y,
                    w: width,
                    h: height,
                    float_key: key.clone(),
                    tab_id,
                });
            }
        }
    }
    entries
}

fn overview_float_key_for(state: &StudySpaceState, id: &str) -> Option<String> {
    if let Some(floating) = &state.floating {
        if floating.contains_key(id) {
            return Some(id.to_owned());
        }
        for (key, entry) in floating {
            if floating_tab_ids(key, entry).iter().any(|tab| tab == id) {
                return Some(key.clone());
            }
        }
    }
    None
}

pub fn overview_drop_action(state: &StudySpaceState, dragged_id: &str, drop: &OverviewDrop) -> StudySpaceAction {
    match drop {
        OverviewDrop::Float { float_key, tab_id } => {
            if tab_id == dragged_id {
                return StudySpaceAction::Focus { id: dragged_id.to_owned() };
            }
            if let Some(source_key) = overview_float_key_for(state, dragged_id) {
                if &source_key == float_key {
                    return StudySpaceAction::Focus { id: dragged_id.to_owned() };
                }
                return StudySpaceAction::DockTile {
                    id: source_key,
                    column_id: None,
                    index: None,
                    onto_id: Some(tab_id.clone()),
                    active_tab_id: Some(dragged_id.to_owned()),
                };
            }
            StudySpaceAction::JoinTab { id: dragged_id.to_owned(), onto_id: tab_id.clone() }
        }
        _ => grid_drop_action(state, dragged_id, drop, &row_for_tile(state, dragged_id)),
    }
}

#[allow(dead_code)]
fn unused_tile_ids(column: &Column) -> usize {
    column_tile_ids(column).len()
}
