//! Workspace drag and drop: geometry classification and the pure drop action.
//! Ported from `dnd.ts`.

use crate::geometry::{Point, Rect};
use crate::layout::{apply, StackEdge, StudySpaceAction, StudySpaceState};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum DragSource {
    Tab { tab_id: String, from_group_id: String },
    Window { group_id: String },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum DndTarget {
    Tabbar { group_id: String, index: i64, marker: Rect, #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String> },
    Gap { column_index: i64, marker: Rect, #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String> },
    Stack { column_id: String, group_id: String, edge: StackEdge, marker: Rect, #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String> },
    Center { group_id: String, marker: Rect, #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String> },
    RowEdge { row_index: i64, marker: Rect },
    None,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DndTab {
    pub id: String,
    pub rect: Rect,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DndGroup {
    pub id: String,
    pub rect: Rect,
    pub tab_bar: Rect,
    pub tabs: Vec<DndTab>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DndColumn {
    pub id: String,
    pub index: i64,
    pub rect: Rect,
    pub groups: Vec<DndGroup>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DndRow {
    pub id: String,
    pub strip: Rect,
    pub columns: Vec<DndColumn>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DndGeometry {
    pub strip: Rect,
    pub columns: Vec<DndColumn>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<DndRow>>,
}

pub const GAP_ZONE: f64 = 40.0;
pub const GAP_EXPANDED: f64 = 120.0;
pub const ROW_EDGE_ZONE: f64 = 16.0;

fn contains(rect: &Rect, point: &Point) -> bool {
    point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
}

fn box_rect(left: f64, top: f64, right: f64, bottom: f64) -> Rect {
    Rect { left, top, right, bottom, width: right - left, height: bottom - top }
}

fn tab_slot_marker(x: f64, bar: &Rect) -> Rect {
    box_rect(x, bar.top, x + 2.0, bar.bottom)
}

fn gap_marker(x: f64, strip: &Rect) -> Rect {
    box_rect(x - GAP_EXPANDED / 2.0, strip.top, x + GAP_EXPANDED / 2.0, strip.bottom)
}

fn row_edge_marker(y: f64, strip: &Rect) -> Rect {
    box_rect(strip.left, y - 1.0, strip.right, y + 1.0)
}

fn half_marker(rect: &Rect, edge: StackEdge) -> Rect {
    let middle = (rect.top + rect.bottom) / 2.0;
    match edge {
        StackEdge::Top => box_rect(rect.left, rect.top, rect.right, middle),
        StackEdge::Bottom => box_rect(rect.left, middle, rect.right, rect.bottom),
    }
}

/// The n+1 boundaries of an n-column strip: before the first, each pair in
/// between, and after the last.
fn column_boundaries(columns: &[DndColumn]) -> Vec<f64> {
    let mut boundaries = Vec::new();
    if columns.is_empty() {
        return boundaries;
    }
    boundaries.push(columns[0].rect.left);
    for index in 0..columns.len() - 1 {
        boundaries.push((columns[index].rect.right + columns[index + 1].rect.left) / 2.0);
    }
    boundaries.push(columns[columns.len() - 1].rect.right);
    boundaries
}

fn tag(target: DndTarget, row_id: Option<&str>) -> DndTarget {
    match (target, row_id) {
        (DndTarget::Tabbar { group_id, index, marker, .. }, Some(row)) => DndTarget::Tabbar { group_id, index, marker, row_id: Some(row.to_owned()) },
        (DndTarget::Gap { column_index, marker, .. }, Some(row)) => DndTarget::Gap { column_index, marker, row_id: Some(row.to_owned()) },
        (DndTarget::Stack { column_id, group_id, edge, marker, .. }, Some(row)) => DndTarget::Stack { column_id, group_id, edge, marker, row_id: Some(row.to_owned()) },
        (DndTarget::Center { group_id, marker, .. }, Some(row)) => DndTarget::Center { group_id, marker, row_id: Some(row.to_owned()) },
        (other, _) => other,
    }
}

fn target_in_strip(columns: &[DndColumn], strip: &Rect, pointer: &Point, source: &DragSource, row_id: Option<&str>) -> DndTarget {
    // Tab bars first: a tab strip owns its rectangle even where a neighbouring
    // gap hot zone overlaps its outer edge.
    for column in columns {
        for group in &column.groups {
            let bar = &group.tab_bar;
            if !contains(bar, pointer) {
                continue;
            }
            let mut index = 0i64;
            for tab in &group.tabs {
                if pointer.x < tab.rect.left + tab.rect.width / 2.0 {
                    break;
                }
                index += 1;
            }
            if let DragSource::Window { group_id: source_id } = source {
                if source_id == &group.id {
                    return DndTarget::None;
                }
            }
            if let DragSource::Tab { tab_id, from_group_id } = source {
                if from_group_id == &group.id {
                    let original = group.tabs.iter().position(|tab| &tab.id == tab_id).map_or(-1, |at| at as i64);
                    if original >= 0 && (index == original || index == original + 1) {
                        return DndTarget::None;
                    }
                }
            }
            let tabs = &group.tabs;
            let slot_x = if (index as usize) < tabs.len() {
                tabs[index as usize].rect.left
            } else if !tabs.is_empty() {
                tabs[tabs.len() - 1].rect.right
            } else {
                bar.left
            };
            return tag(
                DndTarget::Tabbar { group_id: group.id.clone(), index, marker: tab_slot_marker(slot_x, bar), row_id: None },
                row_id,
            );
        }
    }

    // Gap: within GAP_ZONE of a column boundary, outside every tab bar.
    for (index, boundary) in column_boundaries(columns).iter().enumerate() {
        if (pointer.x - boundary).abs() <= GAP_ZONE {
            return tag(
                DndTarget::Gap { column_index: index as i64, marker: gap_marker(*boundary, strip), row_id: None },
                row_id,
            );
        }
    }

    // Group bodies: top/bottom third stacks, middle third joins the group.
    for column in columns {
        for group in &column.groups {
            let body_top = group.tab_bar.bottom;
            let height = group.rect.bottom - body_top;
            if height <= 0.0 || pointer.x < group.rect.left || pointer.x > group.rect.right
                || pointer.y < body_top || pointer.y > group.rect.bottom
            {
                continue;
            }
            let third = height / 3.0;
            let offset = pointer.y - body_top;
            if offset < third {
                return tag(
                    DndTarget::Stack {
                        column_id: column.id.clone(),
                        group_id: group.id.clone(),
                        edge: StackEdge::Top,
                        marker: half_marker(&group.rect, StackEdge::Top),
                        row_id: None,
                    },
                    row_id,
                );
            }
            if offset < 2.0 * third {
                if let DragSource::Window { group_id: source_id } = source {
                    if source_id == &group.id {
                        return DndTarget::None;
                    }
                }
                return tag(
                    DndTarget::Center { group_id: group.id.clone(), marker: group.rect.clone(), row_id: None },
                    row_id,
                );
            }
            return tag(
                DndTarget::Stack {
                    column_id: column.id.clone(),
                    group_id: group.id.clone(),
                    edge: StackEdge::Bottom,
                    marker: half_marker(&group.rect, StackEdge::Bottom),
                    row_id: None,
                },
                row_id,
            );
        }
    }
    DndTarget::None
}

/// Classify a pointer position. Pure: the source only excludes no-op drops.
pub fn drop_target_at(geometry: &DndGeometry, pointer: &Point, source: &DragSource) -> DndTarget {
    if let Some(rows) = &geometry.rows {
        if !rows.is_empty() {
            for row in rows {
                if !contains(&row.strip, pointer) {
                    continue;
                }
                let target = target_in_strip(&row.columns, &row.strip, pointer, source, Some(&row.id));
                if !matches!(target, DndTarget::None) {
                    return target;
                }
                if row.columns.is_empty() {
                    return DndTarget::Gap { column_index: 0, row_id: Some(row.id.clone()), marker: gap_marker(row.strip.left, &row.strip) };
                }
            }
            for index in 0..rows.len() - 1 {
                let boundary = (rows[index].strip.bottom + rows[index + 1].strip.top) / 2.0;
                if (pointer.y - boundary).abs() <= ROW_EDGE_ZONE
                    && pointer.x >= rows[index].strip.left && pointer.x <= rows[index].strip.right
                {
                    return DndTarget::RowEdge { row_index: index as i64, marker: row_edge_marker(boundary, &rows[index].strip) };
                }
            }
            return DndTarget::None;
        }
    }
    target_in_strip(&geometry.columns, &geometry.strip, pointer, source, None)
}

/// Pure drop application: the reducer's `drop` action, callable on its own.
pub fn apply_drop(state: &StudySpaceState, source: &DragSource, target: &DndTarget) -> StudySpaceState {
    apply(state, StudySpaceAction::Drop { source: source.clone(), target: target.clone() })
}
