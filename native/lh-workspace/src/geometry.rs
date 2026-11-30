//! Pure geometry for the study-space strip, ported from `geometry.ts`.

use crate::fill::{fill_strip_widths, FALLBACK_STRIP_WIDTH};
use crate::layout::{
    column_tile_ids, Column, PaneAnchor, PaneRect, PaneScale, StudySpaceState, COLUMN_MIN_WIDTH,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub fn new(left: f64, top: f64, right: f64, bottom: f64) -> Self {
        Self { left, top, right, bottom, width: right - left, height: bottom - top }
    }
}

/// Keep a floating drag label inside the viewport.
pub fn clamp_drag_label(anchor: Point, size: (f64, f64), viewport: (f64, f64), offset: f64) -> Point {
    let px = if anchor.x.is_finite() { anchor.x } else { 0.0 };
    let py = if anchor.y.is_finite() { anchor.y } else { 0.0 };
    let vw = if viewport.0.is_finite() && viewport.0 > 0.0 { viewport.0 } else { 0.0 };
    let vh = if viewport.1.is_finite() && viewport.1 > 0.0 { viewport.1 } else { 0.0 };
    if vw == 0.0 || vh == 0.0 {
        return Point { x: px + offset, y: py + offset };
    }
    let w = if size.0.is_finite() && size.0 > 0.0 { size.0 } else { 0.0 };
    let h = if size.1.is_finite() && size.1 > 0.0 { size.1 } else { 0.0 };
    Point {
        x: (8.0f64).max((px + offset).min((vw - w - 8.0).max(8.0))),
        y: (8.0f64).max((py + offset).min((vh - h - 8.0).max(8.0))),
    }
}

/// The ONE pure geometry rule for non-destructive pane modes.
pub fn pane_geometry(scale: PaneScale, anchor: PaneAnchor, rect: PaneRect) -> PaneRect {
    let width = if rect.width.is_finite() { rect.width.max(0.0) } else { 0.0 };
    let height = if rect.height.is_finite() { rect.height.max(0.0) } else { 0.0 };
    let left = if rect.left.is_finite() { rect.left } else { 0.0 };
    let top = if rect.top.is_finite() { rect.top } else { 0.0 };
    if scale == PaneScale::Tabbed || scale == PaneScale::Full {
        return PaneRect { left, top, width, height };
    }
    let is_quarter = scale == PaneScale::Quarter;
    let is_horizontal_edge = anchor == PaneAnchor::Top || anchor == PaneAnchor::Bottom;
    let pane_width = if !is_quarter && is_horizontal_edge { width } else { width / 2.0 };
    let pane_height = if !is_quarter && !is_horizontal_edge { height } else { height / 2.0 };
    let at_right = matches!(anchor, PaneAnchor::TopRight | PaneAnchor::BottomRight | PaneAnchor::Right);
    let at_bottom = matches!(anchor, PaneAnchor::BottomLeft | PaneAnchor::BottomRight | PaneAnchor::Bottom);
    PaneRect {
        left: if at_right { left + width - pane_width } else { left },
        top: if at_bottom { top + height - pane_height } else { top },
        width: pane_width,
        height: pane_height,
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnBox {
    pub id: String,
    pub rect: Rect,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabBox {
    pub id: String,
    pub rect: Rect,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TileBox {
    pub id: String,
    pub rect: Rect,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tabs: Option<Vec<TabBox>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum DropTarget {
    Edge { column_id: String, marker: Rect, #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String> },
    Stack { column_id: String, tile_id: String, before: bool, marker: Rect, #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String> },
    Tab { column_id: String, tab_id: String, before: bool, marker: Rect, #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String> },
    Background { column_id: String, marker: Rect, #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String> },
}

pub const EDGE_ZONE: f64 = 24.0;

fn line_at(rect: &Rect, y: f64) -> Rect {
    Rect { left: rect.left, top: y, right: rect.right, bottom: y, width: rect.width, height: 0.0 }
}

fn background_line(columns: &[ColumnBox], index: usize, side: bool) -> Rect {
    let clamped = index.min(columns.len().saturating_sub(1));
    let Some(anchor) = columns.get(clamped) else {
        return Rect { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0, width: 0.0, height: 0.0 };
    };
    let x = if side { anchor.rect.left } else { anchor.rect.right };
    Rect { left: x, top: anchor.rect.top, right: x, bottom: anchor.rect.bottom, width: 0.0, height: anchor.rect.height }
}

/// Resolve a viewport point against the measured columns and tiles.
pub fn drop_target_from_point(point: &Point, columns: &[ColumnBox], tiles: &[TileBox]) -> Option<DropTarget> {
    if columns.is_empty() {
        return None;
    }
    for column in columns {
        let rect = &column.rect;
        if point.y < rect.top || point.y > rect.bottom {
            continue;
        }
        let row = column.row_id.clone();

        if point.x >= rect.left - EDGE_ZONE && point.x <= rect.left + EDGE_ZONE {
            return Some(DropTarget::Edge {
                column_id: column.id.clone(),
                marker: Rect { left: rect.left, top: rect.top, right: rect.left, bottom: rect.bottom, width: 0.0, height: rect.height },
                row_id: row,
            });
        }
        if point.x >= rect.right - EDGE_ZONE && point.x <= rect.right + EDGE_ZONE {
            return Some(DropTarget::Edge {
                column_id: column.id.clone(),
                marker: Rect { left: rect.right, top: rect.top, right: rect.right, bottom: rect.bottom, width: 0.0, height: rect.height },
                row_id: row,
            });
        }

        if point.x >= rect.left && point.x <= rect.right {
            for tile in tiles {
                for tab in tile.tabs.as_deref().unwrap_or(&[]) {
                    if point.x < tab.rect.left || point.x > tab.rect.right
                        || point.y < tab.rect.top || point.y > tab.rect.bottom
                    {
                        continue;
                    }
                    let before = point.x < tab.rect.left + tab.rect.width / 2.0;
                    let x = if before { tab.rect.left } else { tab.rect.right };
                    return Some(DropTarget::Tab {
                        column_id: column.id.clone(),
                        tab_id: tab.id.clone(),
                        before,
                        marker: Rect { left: x, top: tab.rect.top, right: x, bottom: tab.rect.bottom, width: 0.0, height: tab.rect.height },
                        row_id: row,
                    });
                }
            }
            let tile = tiles.iter().find(|candidate| {
                candidate.rect.left <= point.x && point.x <= candidate.rect.right
                    && candidate.rect.top <= point.y && point.y <= candidate.rect.bottom
                    && (column.row_id.is_none() || candidate.row_id.is_none() || candidate.row_id == column.row_id)
            });
            if let Some(tile) = tile {
                let h = tile.rect.height;
                let band_top = tile.rect.top + h * 0.2;
                let band_bottom = tile.rect.top + h * 0.8;
                if point.y >= band_top && point.y <= band_bottom {
                    let before = point.y < tile.rect.top + h * 0.5;
                    return Some(DropTarget::Stack {
                        column_id: column.id.clone(),
                        tile_id: tile.id.clone(),
                        before,
                        marker: line_at(&tile.rect, if before { tile.rect.top } else { tile.rect.bottom }),
                        row_id: row,
                    });
                }
            }
            let index = columns.iter().position(|candidate| candidate.id == column.id).unwrap_or(0);
            return Some(DropTarget::Background {
                column_id: column.id.clone(),
                marker: background_line(columns, index, false),
                row_id: row,
            });
        }
    }

    let mut index = columns.len() - 1;
    for (i, column) in columns.iter().enumerate() {
        if point.x < (column.rect.left + column.rect.right) / 2.0 {
            index = i.saturating_sub(1);
            break;
        }
    }
    let anchor = columns[index.min(columns.len() - 1)].clone();
    Some(DropTarget::Background {
        column_id: anchor.id,
        marker: background_line(columns, index, index + 1 < columns.len()),
        row_id: anchor.row_id,
    })
}

/// Empty-space pan: dragging content left (clientX decreases) scrolls right.
pub fn scroll_left_for_drag(start_scroll_left: f64, start_x: f64, client_x: f64, max_scroll_left: f64) -> f64 {
    let start = if start_scroll_left.is_finite() { start_scroll_left } else { 0.0 };
    let max = if max_scroll_left.is_finite() { max_scroll_left.max(0.0) } else { 0.0 };
    let delta = if client_x.is_finite() && start_x.is_finite() { start_x - client_x } else { 0.0 };
    (0.0f64).max((start + delta).min(max))
}

/// Where a NEW column should be inserted so it lands fully on-screen.
pub fn new_column_placement(
    state: &StudySpaceState,
    view: (f64, f64, Option<f64>),
    requested_column_id: Option<&str>,
) -> (i64, f64) {
    let gap = view.2.filter(|gap| gap.is_finite()).unwrap_or(12.0).max(0.0);
    let width = if view.1.is_finite() { view.1.max(1.0) } else { FALLBACK_STRIP_WIDTH };
    let start_scroll = if view.0.is_finite() { view.0.max(0.0) } else { 0.0 };
    let columns = &state.columns;
    let n = columns.len();
    let filled = fill_strip_widths(columns, width, gap);
    let widths: Vec<f64> = columns
        .iter()
        .enumerate()
        .map(|(index, column)| match column.px_width {
            Some(px) if px.is_finite() => COLUMN_MIN_WIDTH.max(px),
            _ => filled.get(index).copied().unwrap_or(COLUMN_MIN_WIDTH),
        })
        .collect();
    let new_width = widths
        .iter()
        .fold(COLUMN_MIN_WIDTH, |largest, width| largest.max(*width))
        .max(COLUMN_MIN_WIDTH);

    let mut offsets = vec![0.0; n + 1];
    let mut cursor = 0.0;
    for index in 0..n {
        offsets[index] = cursor;
        cursor += widths[index] + gap;
    }
    offsets[n] = cursor;

    let visible_start = start_scroll;
    let visible_end = start_scroll + width;
    let visible: Vec<usize> = (0..n)
        .filter(|index| {
            let left = offsets[*index];
            let right = left + widths.get(*index).copied().unwrap_or(COLUMN_MIN_WIDTH);
            right > visible_start && left < visible_end
        })
        .collect();
    if visible.is_empty() {
        let reveal = (offsets[0] + new_width - width).max(0.0);
        return (0, start_scroll.min(offsets[0]).min(reveal));
    }
    let first = visible[0];
    let last = visible[visible.len() - 1];
    let min_slot = first;
    let max_slot = last + 1;
    let requested = requested_column_id.and_then(|id| columns.iter().position(|column| column.id == id));
    let requested_centre = requested.map_or(f64::NEG_INFINITY, |index| {
        offsets[index] + widths.get(index).copied().unwrap_or(COLUMN_MIN_WIDTH) / 2.0
    });
    let anchor_visible = requested.is_some_and(|requested| {
        requested >= min_slot && requested + 1 <= max_slot
            && requested_centre >= visible_start && requested_centre <= visible_end
    });
    let mut index = if anchor_visible {
        requested.unwrap() + 1
    } else {
        let centre = start_scroll + width / 2.0;
        let mut best = min_slot;
        let mut best_distance = f64::INFINITY;
        for slot in min_slot..=max_slot {
            let slot_x = if slot < n { offsets[slot] } else { offsets[n] - gap };
            let distance = (slot_x - centre).abs();
            if distance < best_distance {
                best_distance = distance;
                best = slot;
            }
        }
        best
    };
    index = index.clamp(0, n);

    let new_left = offsets[index];
    let new_right = new_left + new_width;
    let mut scroll_left = start_scroll;
    if new_left < scroll_left {
        scroll_left = new_left;
    }
    if new_right > scroll_left + width {
        scroll_left = new_right - width;
    }
    (index as i64, scroll_left.max(0.0))
}

/// Convert a measured column to the box geometry expects.
pub fn column_box(column: &Column, rect: Rect) -> ColumnBox {
    ColumnBox { id: column.id.clone(), rect, row_id: column.row_id.clone() }
}

#[allow(dead_code)]
fn column_tile_ids_unused(column: &Column) -> usize {
    column_tile_ids(column).len()
}
