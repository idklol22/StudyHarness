//! Pure layout reducer and state, ported from `src/core/study-space/layout.ts`.
//!
//! A workspace is an endless horizontal strip of columns. Each column holds at
//! least one group; a group holds at least one tab of ANY kind. Every action is
//! pure and returns an unchanged state for irrelevant actions.

use crate::dnd::{DragSource, DndTarget};
use crate::fill::absorb_empty_columns;
use crate::grid::{
    columns_in_row, grid_reading_order, group_focus_id, next_row_id,
    prune_grid, row_for_tile, row_id_of_column, rows_of, BASE_ROW_ID,
};
use crate::kinds::{is_tile_kind, TileKind, TileMap, TileRef, TileState, VisibleContextEntry};
use crate::overview::OverviewDrop;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};

/// The persisted grid key. The workflows crate owns `lh.studyspace.v2`.
pub const STUDY_SPACE_STORAGE_KEY: &str = "lh.studyspace.v1";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ColumnWidth {
    Third,
    Half,
    Twothirds,
    Full,
}

impl ColumnWidth {
    pub fn as_str(self) -> &'static str {
        match self {
            ColumnWidth::Third => "third",
            ColumnWidth::Half => "half",
            ColumnWidth::Twothirds => "twothirds",
            ColumnWidth::Full => "full",
        }
    }
}

pub fn column_fraction(width: &ColumnWidth) -> f64 {
    match width {
        ColumnWidth::Third => 1.0 / 3.0,
        ColumnWidth::Half => 1.0 / 2.0,
        ColumnWidth::Twothirds => 2.0 / 3.0,
        ColumnWidth::Full => 1.0,
    }
}

pub const COLUMN_FRACTIONS: [(&str, f64); 4] = [
    ("third", 1.0 / 3.0),
    ("half", 1.0 / 2.0),
    ("twothirds", 2.0 / 3.0),
    ("full", 1.0),
];
pub const COLUMN_CYCLE: [ColumnWidth; 4] = [
    ColumnWidth::Third,
    ColumnWidth::Half,
    ColumnWidth::Twothirds,
    ColumnWidth::Full,
];

/// The four screen quarters a window can occupy.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Quarter {
    Tl,
    Tr,
    Bl,
    Br,
}

impl Quarter {
    pub fn as_str(self) -> &'static str {
        match self {
            Quarter::Tl => "tl",
            Quarter::Tr => "tr",
            Quarter::Bl => "bl",
            Quarter::Br => "br",
        }
    }
    pub fn is_quarter(value: &str) -> bool {
        matches!(value, "tl" | "tr" | "bl" | "br")
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "tl" => Some(Self::Tl),
            "tr" => Some(Self::Tr),
            "bl" => Some(Self::Bl),
            "br" => Some(Self::Br),
            _ => None,
        }
    }
    pub fn left(self) -> bool {
        matches!(self, Self::Tl | Self::Bl)
    }
    pub fn top(self) -> bool {
        matches!(self, Self::Tl | Self::Tr)
    }
}

pub const QUARTERS: [Quarter; 4] = [Quarter::Tl, Quarter::Tr, Quarter::Bl, Quarter::Br];

/// The exact pre-quarter layout, captured once on the first `setQuarter`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarterSnapshot {
    pub columns: Vec<Column>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<crate::grid::GridRow>>,
    pub focused_tile_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_group_id: Option<String>,
}

/// Exact cycling order of non-destructive pane scale modes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PaneScale {
    Tabbed,
    Quarter,
    Half,
    Full,
}

impl PaneScale {
    pub fn as_str(self) -> &'static str {
        match self {
            PaneScale::Tabbed => "tabbed",
            PaneScale::Quarter => "quarter",
            PaneScale::Half => "half",
            PaneScale::Full => "full",
        }
    }
}

pub const PANE_SCALE_CYCLE: [PaneScale; 4] = [
    PaneScale::Tabbed,
    PaneScale::Quarter,
    PaneScale::Half,
    PaneScale::Full,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PaneAnchor {
    TopLeft,
    TopRight,
    BottomRight,
    BottomLeft,
    Left,
    Top,
    Right,
    Bottom,
}

impl PaneAnchor {
    pub fn as_str(self) -> &'static str {
        match self {
            PaneAnchor::TopLeft => "top-left",
            PaneAnchor::TopRight => "top-right",
            PaneAnchor::BottomRight => "bottom-right",
            PaneAnchor::BottomLeft => "bottom-left",
            PaneAnchor::Left => "left",
            PaneAnchor::Top => "top",
            PaneAnchor::Right => "right",
            PaneAnchor::Bottom => "bottom",
        }
    }
}

pub const PANE_CORNER_ANCHORS: [PaneAnchor; 4] = [
    PaneAnchor::TopLeft,
    PaneAnchor::TopRight,
    PaneAnchor::BottomRight,
    PaneAnchor::BottomLeft,
];
pub const PANE_EDGE_ANCHORS: [PaneAnchor; 4] = [
    PaneAnchor::Left,
    PaneAnchor::Top,
    PaneAnchor::Right,
    PaneAnchor::Bottom,
];

pub fn pane_anchors_for_scale(scale: PaneScale) -> &'static [PaneAnchor] {
    match scale {
        PaneScale::Quarter => &PANE_CORNER_ANCHORS,
        PaneScale::Half => &PANE_EDGE_ANCHORS,
        _ => &[],
    }
}

pub fn default_pane_anchor(scale: PaneScale) -> PaneAnchor {
    pane_anchors_for_scale(scale).first().copied().unwrap_or(PaneAnchor::TopLeft)
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneState {
    pub tile_id: String,
    pub scale: PaneScale,
    pub anchor: PaneAnchor,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PaneDirection {
    Left,
    Right,
    Up,
    Down,
}

/// The reducer accepts both the numeric ±1 step and arrow names.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum MovePaneDirection {
    Step(i8),
    Arrow(PaneDirection),
}

pub const SPLIT_MIN: f64 = 0.2;
pub const SPLIT_MAX: f64 = 0.8;
pub const GROUP_MIN_HEIGHT: f64 = 240.0;
pub const MAX_GROUPS_PER_COLUMN: usize = 3;
pub const DEFAULT_GROUP_HEIGHT: f64 = 480.0;
pub const COLUMN_MIN_WIDTH: f64 = 240.0;
pub const FILES_MIN_WIDTH: f64 = 220.0;
pub const FILES_MAX_WIDTH: f64 = 360.0;
pub const FILES_DEFAULT_WIDTH: f64 = 280.0;
pub const FLOATING_MIN_WIDTH: f64 = 240.0;
pub const FLOATING_MIN_HEIGHT: f64 = 180.0;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Vestigial float marker. Floats are no longer rendered; the marker exists so
/// the tiling shortcuts can still express "refuses a floating tile".
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingTile {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin_column_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_tab_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_ids: Option<Vec<String>>,
}

/// The tab ids carried by a float, always at least its own id. Set semantics
/// mirror `[...new Set(ids)]`: a repeat at any distance is dropped, keeping the
/// first occurrence so reading order stays stable.
pub fn floating_tab_ids(id: &str, entry: &FloatingTile) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let ids: Vec<String> = entry
        .tab_ids
        .as_ref()
        .map(|ids| {
            ids.iter()
                .filter(|candidate| !candidate.is_empty())
                .filter(|candidate| seen.insert((*candidate).to_owned()))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    if ids.is_empty() { vec![id.to_owned()] } else { ids }
}

/// One Chrome-like tab stack inside a column.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabGroup {
    pub id: String,
    pub tab_ids: Vec<String>,
    pub active_tab_id: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub id: String,
    pub width: ColumnWidth,
    pub groups: Vec<TabGroup>,
    pub split: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heights: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub px_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_id: Option<String>,
}

impl Column {
    pub fn new(id: &str, width: ColumnWidth, groups: Vec<TabGroup>, row_id: Option<&str>) -> Self {
        Self {
            id: id.to_owned(),
            width,
            groups,
            split: 0.5,
            heights: None,
            px_width: None,
            row_id: row_id.filter(|row| *row != BASE_ROW_ID).map(str::to_owned),
        }
    }
}

/// All tab ids in a column, groups top-to-bottom.
pub fn column_tile_ids(column: &Column) -> Vec<String> {
    column.groups.iter().flat_map(|group| group.tab_ids.iter().cloned()).collect()
}

pub fn all_groups(state: &StudySpaceState) -> Vec<TabGroup> {
    state.columns.iter().flat_map(|column| column.groups.iter().cloned()).collect()
}

pub fn group_for_tile(state: &StudySpaceState, id: &str) -> Option<(Column, TabGroup)> {
    for column in &state.columns {
        for group in &column.groups {
            if group.tab_ids.iter().any(|tab| tab == id) {
                return Some((column.clone(), group.clone()));
            }
        }
    }
    None
}

pub fn group_by_id(state: &StudySpaceState, id: &str) -> Option<TabGroup> {
    for column in &state.columns {
        for group in &column.groups {
            if group.id == id {
                return Some(group.clone());
            }
        }
    }
    None
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarterMarker {
    pub tile_id: String,
    pub quadrant: Quarter,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SizeCycle {
    pub tile_id: String,
    pub column_id: String,
    pub previous_width: ColumnWidth,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudySpaceState {
    pub columns: Vec<Column>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<crate::grid::GridRow>>,
    pub tiles: TileMap,
    pub focused_tile_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_group_id: Option<String>,
    pub files_width: f64,
    pub files_collapsed: bool,
    pub overview_open: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fullscreen_tile_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quarter: Option<QuarterMarker>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quarter_snapshot: Option<QuarterSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane: Option<PaneState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_cycle: Option<SizeCycle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub floating: Option<FloatingMap>,
}

/// Insertion ordered like the web's `Record<string, FloatingTile>`; legacy
/// floats are migrated in `Object.entries` order.
pub type FloatingMap = IndexMap<String, FloatingTile>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StackEdge {
    Top,
    Bottom,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOpts {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_column: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus: Option<bool>,
}

/// The one mutation entry point's action union (mirrors `StudySpaceAction`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum StudySpaceAction {
    Open { tile: TileRef, #[serde(skip_serializing_if = "Option::is_none")] opts: Option<OpenOpts> },
    Close { id: String },
    Focus { id: String },
    MoveTile {
        id: String,
        to_column_id: String,
        #[serde(skip_serializing_if = "Option::is_none")] index: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")] new_column: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")] insert_before: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")] width: Option<ColumnWidth>,
    },
    StackTile { id: String, onto_id: String },
    StackWindow { id: String, onto_id: String, #[serde(skip_serializing_if = "Option::is_none")] edge: Option<StackEdge> },
    UnstackWindow { id: String },
    MoveWindow { id: String, direction: i8 },
    SwapWithNeighbour { id: String, direction: i8 },
    UnstackToSide { id: String, #[serde(skip_serializing_if = "Option::is_none")] direction: Option<i8> },
    CycleWindowSize { id: String },
    FocusStackedWindow { id: String, direction: i8 },
    SetGroupHeights { column_id: String, heights: Vec<f64> },
    SplitTile { id: String, #[serde(skip_serializing_if = "Option::is_none")] new_column: Option<bool> },
    JoinTab { id: String, onto_id: String },
    ReorderTab { id: String, to_group_id: String, index: i64 },
    SplitTab { id: String },
    SetActiveTab { group_id: String, tab_id: String },
    ResetSizes,
    ResizeColumn { column_id: String, width: ColumnWidth },
    SetColumnPxWidth { column_id: String, width: f64 },
    CycleWidth { column_id: String },
    SetSplit { column_id: String, split: f64 },
    MoveColumn { column_id: String, to_index: i64 },
    MoveFocus { direction: i8 },
    MoveFocusedColumn { direction: i8 },
    AddRow { #[serde(skip_serializing_if = "Option::is_none")] at_index: Option<i64>, #[serde(skip_serializing_if = "Option::is_none")] tile_id: Option<String> },
    RemoveRow { row_id: String },
    MoveTileToRow {
        id: String,
        to_row_id: String,
        #[serde(skip_serializing_if = "Option::is_none")] column_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")] new_column: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")] insert_before: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")] group_id: Option<String>,
    },
    MoveFocusRow { direction: i8 },
    MoveFocusedTileRow { direction: i8 },
    SetFilesWidth { width: f64 },
    ToggleFilesCollapsed,
    SetOverview { open: bool },
    OverviewDrop { id: String, drop: OverviewDrop },
    JoinNeighbour { id: String, direction: i8 },
    SplitOut { id: String },
    StackFocused { id: String, edge: StackEdge },
    GatherStrip { id: String },
    SpreadWindow { id: String },
    SetQuarter { id: String, quadrant: Quarter },
    RestoreQuarter,
    SetPaneScale { mode: PaneScale, #[serde(skip_serializing_if = "Option::is_none")] anchor: Option<PaneAnchor> },
    ResizePane { direction: PaneDirection },
    CyclePaneScale { delta: i8 },
    MovePane { direction: MovePaneDirection },
    StepColumnWidth { id: String, direction: i8 },
    SetFullscreen { id: Option<String> },
    FloatTile { id: String },
    DockTile {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")] column_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")] index: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")] onto_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")] active_tab_id: Option<String>,
    },
    Drop { source: DragSource, target: DndTarget },
    /// Unknown actions keep the state unchanged.
    NoOp,
}

fn clamp(value: f64, min: f64, max: f64) -> f64 {
    value.max(min).min(max)
}

fn clamp_split(value: f64) -> f64 {
    clamp(value, SPLIT_MIN, SPLIT_MAX)
}

fn omit_floating(
    floating: Option<&FloatingMap>,
    id: &str,
) -> Option<FloatingMap> {
    let floating = floating?;
    if !floating.contains_key(id) {
        return None;
    }
    let mut next = floating.clone();
    next.shift_remove(id);
    Some(next)
}

fn is_finite(value: &Value) -> Option<f64> {
    value.as_f64().filter(|value| value.is_finite())
}

/// Coerce a persisted heights array to aligned, finite, floored pixels.
pub fn clamp_group_heights(heights: &[Value], count: Option<usize>) -> Option<Vec<f64>> {
    let length = count.unwrap_or(heights.len());
    let mut out = Vec::with_capacity(length);
    for index in 0..length {
        let value = heights.get(index).and_then(is_finite);
        out.push(value.map_or(GROUP_MIN_HEIGHT, |value| GROUP_MIN_HEIGHT.max(value.round())));
    }
    Some(out)
}

/// Numeric convenience wrapper for the pure divider rule tests.
pub fn clamp_group_heights_num(heights: &[f64], count: Option<usize>) -> Option<Vec<f64>> {
    let values: Vec<Value> = heights.iter().map(|value| Value::from(*value)).collect();
    clamp_group_heights(&values, count)
}

/// Divider rule: neighbours trade pixels, both stay >= 240px, sum preserved.
pub fn resize_group_heights(heights: &[f64], index: f64, upper: f64) -> Vec<f64> {
    if !index.is_finite() || !upper.is_finite() {
        return heights.to_vec();
    }
    let at = index.trunc() as i64;
    let lower_at = at + 1;
    if at < 0 || lower_at >= heights.len() as i64 {
        return heights.to_vec();
    }
    let current = clamp_group_heights_num(heights, None).unwrap_or_else(|| heights.to_vec());
    let at = at as usize;
    let lower_at = lower_at as usize;
    let pair = current[at] + current[lower_at];
    let upper_height = clamp(upper.round(), GROUP_MIN_HEIGHT, pair - GROUP_MIN_HEIGHT);
    let mut next = current;
    next[at] = upper_height;
    next[lower_at] = pair - upper_height;
    next
}

/// Seed/split a window's height when a new group is inserted at `index`.
fn split_heights_at(heights: Option<&Vec<f64>>, count: usize, index: usize) -> Vec<f64> {
    let mut base: Vec<f64> = match heights {
        Some(heights) if heights.len() == count => clamp_group_heights_num(heights, Some(count))
            .unwrap_or_else(|| vec![DEFAULT_GROUP_HEIGHT; count]),
        _ => vec![DEFAULT_GROUP_HEIGHT; count],
    };
    let donor = if index > 0 { index - 1 } else { 0 };
    let donor_height = (GROUP_MIN_HEIGHT * 2.0).max(base.get(donor).copied().unwrap_or(DEFAULT_GROUP_HEIGHT));
    let half = (donor_height / 2.0).floor();
    if donor < base.len() {
        base[donor] = half;
    } else {
        base.insert(donor, half);
    }
    if index <= base.len() {
        base.insert(index, half);
    } else {
        base.push(half);
    }
    clamp_group_heights_num(&base, None).unwrap_or(base)
}

fn nearest_index(groups: &[TabGroup], center: usize, allowed: impl Fn(&TabGroup) -> bool) -> i64 {
    for offset in 0..groups.len() {
        let below = center + offset;
        if below < groups.len() && allowed(&groups[below]) {
            return below as i64;
        }
        if offset > 0 {
            let above = center as i64 - offset as i64;
            if above >= 0 && allowed(&groups[above as usize]) {
                return above;
            }
        }
    }
    -1
}

/// Carry persisted heights across mutations that change group membership.
fn reconcile_heights(before: &[Column], mut after: Vec<Column>) -> Vec<Column> {
    for column in &mut after {
        let Some(previous) = before.iter().find(|candidate| candidate.id == column.id) else { continue };
        let Some(heights) = column.heights.as_ref() else { continue };
        if heights.is_empty() {
            continue;
        }
        let Some(old_heights) = clamp_group_heights_num(previous.heights.as_deref().unwrap_or(&[]), Some(previous.groups.len())) else { continue };
        if old_heights.len() != previous.groups.len() {
            continue;
        }
        let old_map: BTreeMap<&str, f64> = previous
            .groups
            .iter()
            .zip(old_heights.iter())
            .map(|(group, height)| (group.id.as_str(), *height))
            .collect();
        let mut new_heights: Vec<f64> = column
            .groups
            .iter()
            .map(|group| old_map.get(group.id.as_str()).copied().unwrap_or(0.0))
            .collect();
        for (index, group) in previous.groups.iter().enumerate() {
            if column.groups.iter().any(|kept| kept.id == group.id) {
                continue;
            }
            let survivor = nearest_index(&previous.groups, index, |candidate| {
                column.groups.iter().any(|kept| kept.id == candidate.id)
            });
            if survivor < 0 {
                continue;
            }
            let target = column
                .groups
                .iter()
                .position(|kept| kept.id == previous.groups[survivor as usize].id);
            if let Some(target) = target {
                new_heights[target] += old_heights[index];
            }
        }
        for (index, group) in column.groups.iter().enumerate() {
            if old_map.contains_key(group.id.as_str()) {
                continue;
            }
            let donor = nearest_index(&column.groups, index, |candidate| {
                old_map.contains_key(candidate.id.as_str()) && candidate.id != group.id
            });
            if donor >= 0 && new_heights.get(donor as usize).copied().unwrap_or(0.0) >= GROUP_MIN_HEIGHT * 2.0 {
                let donor = donor as usize;
                let half = (new_heights[donor] / 2.0).floor();
                new_heights[index] = half;
                new_heights[donor] -= half;
            } else {
                new_heights[index] = GROUP_MIN_HEIGHT;
            }
        }
        column.heights = clamp_group_heights_num(&new_heights, Some(column.groups.len()));
    }
    after
}

fn suffix_number(id: &str, prefix: &str) -> Option<u64> {
    id.strip_prefix(prefix)?.parse::<u64>().ok()
}

/// Deterministic, collision-free group id derived from ALL existing group ids.
fn next_group_id(groups: &[TabGroup]) -> String {
    let max = groups
        .iter()
        .filter_map(|group| suffix_number(&group.id, "g-"))
        .max()
        .unwrap_or(0);
    let used: BTreeSet<&str> = groups.iter().map(|group| group.id.as_str()).collect();
    let mut candidate = format!("g-{}", max + 1);
    while used.contains(candidate.as_str()) {
        candidate = format!("g-{}-{}", max + 1, candidate.len());
    }
    candidate
}

#[allow(dead_code)]
fn next_group_id_avoiding(used: &BTreeSet<String>) -> String {
    let max = used.iter().filter_map(|id| suffix_number(id, "g-")).max().unwrap_or(0);
    let mut candidate = format!("g-{}", max + 1);
    while used.contains(&candidate) {
        candidate = format!("g-{}-{}", max + 1, candidate.len());
    }
    candidate
}

fn make_group(tab_ids: Vec<String>, id: Option<String>) -> TabGroup {
    let mut ids: Vec<String> = Vec::new();
    for id in tab_ids {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    TabGroup {
        id: id.unwrap_or_else(|| format!("g-{}", ids.first().cloned().unwrap_or_else(|| "new".to_owned()))),
        active_tab_id: ids.first().cloned().unwrap_or_default(),
        tab_ids: ids,
    }
}

fn make_column(id: &str, all_columns: &[Column], tab_ids: Vec<String>, row_id: Option<&str>) -> Column {
    let mut all_groups: Vec<TabGroup> = Vec::new();
    for column in all_columns {
        all_groups.extend(column.groups.iter().cloned());
    }
    Column::new(
        id,
        ColumnWidth::Half,
        vec![make_group(tab_ids, Some(next_group_id(&all_groups)))],
        row_id,
    )
}

fn with_row_id(column: &Column, row_id: &str) -> Column {
    if row_id == BASE_ROW_ID {
        column.clone()
    } else {
        Column { row_id: Some(row_id.to_owned()), ..column.clone() }
    }
}

fn default_open_row_id(state: &StudySpaceState) -> String {
    match &state.focused_tile_id {
        Some(id) => row_for_tile(state, id),
        None => rows_of(state).last().map(|row| row.id.clone()).unwrap_or_else(|| BASE_ROW_ID.to_owned()),
    }
}

pub fn empty_study_space() -> StudySpaceState {
    StudySpaceState {
        columns: vec![Column::new("col-1", ColumnWidth::Half, vec![], Some(BASE_ROW_ID))],
        rows: Some(vec![crate::grid::GridRow::scratch(BASE_ROW_ID)]),
        tiles: TileMap::new(),
        focused_tile_id: None,
        active_group_id: None,
        files_width: FILES_DEFAULT_WIDTH,
        files_collapsed: false,
        overview_open: false,
        fullscreen_tile_id: None,
        quarter: None,
        quarter_snapshot: None,
        pane: None,
        size_cycle: None,
        floating: None,
    }
}

pub fn open_file_options(existing: bool, new_column: Option<bool>, focus: Option<bool>) -> OpenOpts {
    OpenOpts {
        new_column: Some(!existing && new_column.unwrap_or(false)),
        column_id: None,
        focus,
    }
}

fn next_column_id(columns: &[Column]) -> String {
    let max = columns.iter().filter_map(|column| suffix_number(&column.id, "col-")).max().unwrap_or(0);
    let used: BTreeSet<&str> = columns.iter().map(|column| column.id.as_str()).collect();
    let mut candidate = format!("col-{}", max + 1);
    while used.contains(candidate.as_str()) {
        candidate = format!("col-{}-{}", max + 1, candidate.len());
    }
    candidate
}

pub fn reading_order(state: &StudySpaceState) -> Vec<String> {
    grid_reading_order(state)
}

/// Insertion index for a tab dropped before/after `ontoId`, or -1 for no-op.
pub fn stack_insert_index(state: &StudySpaceState, id: &str, onto_id: &str, before: bool) -> i64 {
    if id.is_empty() || id == onto_id || !state.tiles.contains_key(id) || !state.tiles.contains_key(onto_id) {
        return -1;
    }
    let Some((_, group)) = group_for_tile(state, onto_id) else { return -1 };
    let onto_at = group.tab_ids.iter().position(|tab| tab == onto_id).unwrap_or(0) as i64;
    let source_at = group.tab_ids.iter().position(|tab| tab == id).map(|at| at as i64);
    let target_at = match source_at {
        Some(source_at) if source_at < onto_at => onto_at - 1,
        _ => onto_at,
    };
    if before { target_at } else { target_at + 1 }
}

fn column_index_of(state: &StudySpaceState, tile_id: &str) -> i64 {
    state
        .columns
        .iter()
        .position(|column| column_tile_ids(column).iter().any(|id| id == tile_id))
        .map_or(-1, |at| at as i64)
}

/// Layout invariants; an empty list means ok. The one permitted exception is a
/// single root column with zero groups when the workspace has no tiles.
pub fn assert_layout_invariant(state: &StudySpaceState) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if let Some(rows) = &state.rows {
        if rows.is_empty() {
            errors.push("rows must be a non-empty array".to_owned());
        } else {
            let mut row_ids = BTreeSet::new();
            for row in rows {
                if row.id.is_empty() {
                    errors.push("a row has no id".to_owned());
                } else if !row_ids.insert(row.id.as_str()) {
                    errors.push(format!("duplicate row id {}", row.id));
                }
            }
            for column in &state.columns {
                if let Some(row_id) = &column.row_id {
                    if !row_ids.contains(row_id.as_str()) {
                        errors.push(format!("column {} has unknown rowId {}", column.id, row_id));
                    }
                }
            }
        }
    }
    let mut floating_ids = BTreeSet::new();
    if let Some(floating) = &state.floating {
        for (id, entry) in floating {
            for tab_id in floating_tab_ids(id, entry) {
                floating_ids.insert(tab_id.clone());
                if !state.tiles.contains_key(&tab_id) {
                    errors.push(format!("floating {tab_id} has no tile"));
                }
            }
        }
    }
    let mut placed: BTreeMap<&str, String> = BTreeMap::new();
    for column in &state.columns {
        for group in &column.groups {
            if group.tab_ids.is_empty() {
                errors.push(format!("group {} has no tabs", group.id));
                continue;
            }
            if !group.tab_ids.contains(&group.active_tab_id) {
                errors.push(format!("group {} activeTabId is not a tab", group.id));
            }
            for id in &group.tab_ids {
                if !state.tiles.contains_key(id) {
                    let message = format!("tab {id} has no tile");
                    if !errors.contains(&message) {
                        errors.push(message);
                    }
                }
                if let Some(previous) = placed.get(id.as_str()) {
                    let _ = previous;
                    let message = format!("tile {id} appears in more than one place");
                    if !errors.contains(&message) {
                        errors.push(message);
                    }
                } else {
                    placed.insert(id.as_str(), format!("{}/{}", column.id, group.id));
                }
            }
        }
    }
    let empty = state.columns.len() == 1
        && state.columns[0].groups.is_empty()
        && state.tiles.is_empty();
    if !empty && state.columns.iter().any(|column| column.groups.is_empty()) {
        errors.push("a non-root column has no groups".to_owned());
    }
    let _ = floating_ids;
    errors
}

fn remove_ids_from_layout(state: &StudySpaceState, ids: &[String]) -> Vec<Column> {
    let gone: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    if gone.is_empty() {
        return state.columns.clone();
    }
    state
        .columns
        .iter()
        .map(|column| Column {
            groups: column
                .groups
                .iter()
                .map(|group| TabGroup {
                    tab_ids: group
                        .tab_ids
                        .iter()
                        .filter(|candidate| !gone.contains(candidate.as_str()))
                        .cloned()
                        .collect(),
                    ..group.clone()
                })
                .filter(|group| !group.tab_ids.is_empty())
                .map(|group| {
                    if gone.contains(group.active_tab_id.as_str()) {
                        TabGroup {
                            active_tab_id: group.tab_ids.last().cloned().unwrap_or_default(),
                            ..group
                        }
                    } else {
                        group
                    }
                })
                .collect(),
            ..column.clone()
        })
        .collect()
}

fn remove_from_layout(state: &StudySpaceState, id: &str) -> Vec<Column> {
    remove_ids_from_layout(state, &[id.to_owned()])
}

fn prune_empty_groups(columns: Vec<Column>) -> Vec<Column> {
    let with_groups: Vec<Column> = columns
        .into_iter()
        .map(|column| Column {
            groups: column.groups.into_iter().filter(|group| !group.tab_ids.is_empty()).collect(),
            ..column
        })
        .collect();
    absorb_empty_columns(&with_groups, &[])
}

/// The group a new file/note joins.
fn join_target_group(state: &StudySpaceState, preferred_row_id: Option<&str>) -> (i64, i64) {
    if let Some(id) = &state.focused_tile_id {
        if let Some((column, group)) = group_for_tile(state, id) {
            let ci = state.columns.iter().position(|candidate| candidate.id == column.id);
            let gi = column.groups.iter().position(|candidate| candidate.id == group.id);
            if let (Some(ci), Some(gi)) = (ci, gi) {
                return (ci as i64, gi as i64);
            }
        }
    }
    if let Some(active) = &state.active_group_id {
        for (ci, column) in state.columns.iter().enumerate() {
            if let Some(gi) = column.groups.iter().position(|group| &group.id == active) {
                if preferred_row_id.is_none_or(|row| row_id_of_column(Some(column)) == row) {
                    return (ci as i64, gi as i64);
                }
            }
        }
    }
    let row_columns = match preferred_row_id {
        Some(row) => columns_in_row(state, row),
        None => state.columns.clone(),
    };
    let ci = match row_columns.last() {
        Some(last) => state.columns.iter().position(|column| column.id == last.id).map_or(-1, |at| at as i64),
        None => state.columns.len() as i64,
    };
    let column = if ci >= 0 { state.columns.get(ci as usize) } else { None };
    if let Some(column) = column {
        if !column.groups.is_empty() {
            return (ci, column.groups.len() as i64 - 1);
        }
    }
    (ci, 0)
}

fn join_target_group_for_column(columns: &[Column], column_index: usize) -> i64 {
    let column = &columns[column_index];
    if column.groups.is_empty() { 0 } else { column.groups.len() as i64 - 1 }
}

/// The one mutation entry point. No-ops return the exact input value (as a
/// `Cow::Borrowed`), so identity-sensitive tests can be faithful.
pub fn study_space_reducer(state: &StudySpaceState, action: StudySpaceAction) -> Cow<'_, StudySpaceState> {
    let next = reduce(state.clone(), action);
    if next == *state {
        Cow::Borrowed(state)
    } else {
        Cow::Owned(prune_grid(&next))
    }
}

/// Owning variant for reducers that already own a state (workflows, nested rules).
pub fn apply(state: &StudySpaceState, action: StudySpaceAction) -> StudySpaceState {
    study_space_reducer(state, action).into_owned()
}

fn reduce(mut state: StudySpaceState, action: StudySpaceAction) -> StudySpaceState {
    match action {
        StudySpaceAction::NoOp => state,
        StudySpaceAction::Open { tile, opts } => reduce_open(state, tile, opts),
        StudySpaceAction::Close { id } => reduce_close(state, &id),
        StudySpaceAction::ResetSizes => {
            let needs_reset = state.columns.iter().any(|column| {
                column.width != ColumnWidth::Full
                    || (column.split - 0.5).abs() > f64::EPSILON
                    || column.px_width.is_some()
                    || column.heights.is_some()
            });
            if !needs_reset {
                return state;
            }
            for column in &mut state.columns {
                column.width = ColumnWidth::Full;
                column.split = 0.5;
                column.px_width = None;
                column.heights = None;
            }
            state
        }
        StudySpaceAction::Focus { id } => {
            if id.is_empty() || !state.tiles.contains_key(&id) || state.focused_tile_id.as_deref() == Some(id.as_str()) {
                return state;
            }
            state.focused_tile_id = Some(id);
            state
        }
        StudySpaceAction::MoveTile { id, to_column_id, index, new_column, insert_before, width } => {
            reduce_move_tile(state, &id, &to_column_id, index, new_column.unwrap_or(false), insert_before.unwrap_or(false), width)
        }
        StudySpaceAction::StackTile { id, onto_id } => {
            apply(&state, StudySpaceAction::JoinTab { id, onto_id })
        }
        StudySpaceAction::StackWindow { id, onto_id, edge } => {
            reduce_stack_window(state, &id, &onto_id, edge.unwrap_or(StackEdge::Bottom))
        }
        StudySpaceAction::UnstackWindow { id } => reduce_unstack_window(state, &id),
        StudySpaceAction::MoveWindow { id, direction } => reduce_move_window(state, &id, direction),
        StudySpaceAction::SwapWithNeighbour { id, direction } => reduce_swap_with_neighbour(state, &id, direction),
        StudySpaceAction::UnstackToSide { id, direction } => reduce_unstack_to_side(state, &id, direction.unwrap_or(1)),
        StudySpaceAction::CycleWindowSize { id } => reduce_cycle_window_size(state, &id),
        StudySpaceAction::FocusStackedWindow { id, direction } => reduce_focus_stacked_window(state, &id, direction),
        StudySpaceAction::SetGroupHeights { column_id, heights } => {
            let Some(at) = state.columns.iter().position(|column| column.id == column_id) else { return state };
            let count = state.columns[at].groups.len();
            let Some(next) = clamp_group_heights_num(&heights, Some(count)) else { return state };
            if state.columns[at].heights.as_ref() == Some(&next) {
                return state;
            }
            state.columns[at].heights = Some(next);
            state
        }
        StudySpaceAction::SplitTile { id, .. } => apply(&state, StudySpaceAction::SplitTab { id }),
        StudySpaceAction::JoinTab { id, onto_id } => reduce_join_tab(state, &id, &onto_id),
        StudySpaceAction::ReorderTab { id, to_group_id, index } => reduce_reorder_tab(state, &id, &to_group_id, index),
        StudySpaceAction::SplitTab { id } => reduce_split_tab(state, &id),
        StudySpaceAction::SetActiveTab { group_id, tab_id } => reduce_set_active_tab(state, &group_id, &tab_id),
        StudySpaceAction::ResizeColumn { column_id, width } => {
            let Some(at) = state.columns.iter().position(|column| column.id == column_id) else { return state };
            if state.columns[at].width == width {
                return state;
            }
            state.columns[at].width = width;
            state
        }
        StudySpaceAction::SetColumnPxWidth { column_id, width } => {
            if !width.is_finite() {
                return state;
            }
            let width = COLUMN_MIN_WIDTH.max(width);
            let Some(at) = state.columns.iter().position(|column| column.id == column_id) else { return state };
            if state.columns[at].px_width == Some(width) {
                return state;
            }
            state.columns[at].px_width = Some(width);
            state
        }
        StudySpaceAction::CycleWidth { column_id } => {
            let Some(at) = state.columns.iter().position(|column| column.id == column_id) else { return state };
            let current = COLUMN_CYCLE.iter().position(|width| *width == state.columns[at].width).unwrap_or(0);
            state.columns[at].width = COLUMN_CYCLE[(current + 1) % COLUMN_CYCLE.len()];
            state
        }
        StudySpaceAction::SetSplit { column_id, split } => {
            if !split.is_finite() {
                return state;
            }
            let Some(at) = state.columns.iter().position(|column| column.id == column_id) else { return state };
            let split = clamp_split(split);
            if (state.columns[at].split - split).abs() < f64::EPSILON {
                return state;
            }
            state.columns[at].split = split;
            state.columns[at].heights = None;
            state
        }
        StudySpaceAction::MoveColumn { column_id, to_index } => {
            let Some(from) = state.columns.iter().position(|column| column.id == column_id) else { return state };
            let row_columns = columns_in_row(&state, &row_id_of_column(state.columns.get(from)));
            let to = to_index.clamp(0, row_columns.len().saturating_sub(1) as i64) as usize;
            let local_from = row_columns.iter().position(|column| column.id == column_id);
            if local_from == Some(to) || local_from.is_none() {
                return state;
            }
            crate::grid::reorder_column_in_row(&state, &column_id, from, to)
        }
        StudySpaceAction::MoveFocus { direction } => reduce_move_focus(state, direction),
        StudySpaceAction::MoveFocusedColumn { direction } => {
            let Some(focused) = state.focused_tile_id.clone() else { return state };
            let from = column_index_of(&state, &focused);
            if from < 0 {
                return state;
            }
            let from = from as usize;
            let row_columns = columns_in_row(&state, &row_id_of_column(state.columns.get(from)));
            let local_from = row_columns.iter().position(|column| column.id == state.columns[from].id);
            let Some(local_from) = local_from else { return state };
            let to = local_from as i64 + direction as i64;
            if to < 0 || to >= row_columns.len() as i64 {
                return state;
            }
            crate::grid::reorder_column_in_row(&state, &state.columns[from].id, from, to as usize)
        }
        StudySpaceAction::AddRow { at_index, tile_id } => reduce_add_row(state, at_index, tile_id),
        StudySpaceAction::RemoveRow { row_id } => reduce_remove_row(state, &row_id),
        StudySpaceAction::MoveTileToRow { id, to_row_id, column_id, new_column, insert_before, group_id } => {
            reduce_move_tile_to_row(state, &id, &to_row_id, column_id, new_column.unwrap_or(false), insert_before.unwrap_or(false), group_id)
        }
        StudySpaceAction::MoveFocusRow { direction } => reduce_move_focus_row(state, direction, false),
        StudySpaceAction::MoveFocusedTileRow { direction } => reduce_move_focus_row(state, direction, true),
        StudySpaceAction::SetFilesWidth { width } => {
            if !width.is_finite() {
                return state;
            }
            let width = clamp(width.round(), FILES_MIN_WIDTH, FILES_MAX_WIDTH);
            if (state.files_width - width).abs() < f64::EPSILON {
                return state;
            }
            state.files_width = width;
            state
        }
        StudySpaceAction::ToggleFilesCollapsed => {
            state.files_collapsed = !state.files_collapsed;
            state
        }
        StudySpaceAction::SetOverview { open } => {
            if state.overview_open == open {
                return state;
            }
            state.overview_open = open;
            state
        }
        StudySpaceAction::OverviewDrop { id, drop } => {
            let action = crate::overview::overview_drop_action(&state, &id, &drop);
            apply(&state, action)
        }
        StudySpaceAction::JoinNeighbour { id, direction } => reduce_join_neighbour(state, &id, direction),
        StudySpaceAction::SplitOut { id } => {
            if !id.is_empty() && state.tiles.contains_key(&id) {
                apply(&state, StudySpaceAction::SplitTab { id })
            } else {
                state
            }
        }
        StudySpaceAction::StackFocused { id, edge } => reduce_stack_focused(state, &id, edge),
        StudySpaceAction::GatherStrip { id } => reduce_gather_strip(state, &id),
        StudySpaceAction::SpreadWindow { id } => reduce_spread_window(state, &id),
        StudySpaceAction::SetQuarter { id, quadrant } => apply_quarter(&state, &id, quadrant),
        StudySpaceAction::RestoreQuarter => {
            let Some(snapshot) = state.quarter_snapshot.clone() else { return state };
            state.columns = clone_quarter_columns(&snapshot.columns);
            if let Some(rows) = &snapshot.rows {
                state.rows = Some(rows.clone());
            }
            state.focused_tile_id = snapshot.focused_tile_id.clone();
            state.quarter = None;
            state.quarter_snapshot = None;
            state.active_group_id = snapshot.active_group_id.clone();
            state
        }
        StudySpaceAction::SetPaneScale { mode, anchor } => {
            if !PANE_SCALE_CYCLE.contains(&mode) {
                return state;
            }
            let mut next = pane_for_scale(&state, mode);
            if let (Some(pane), Some(anchor)) = (next.as_mut(), anchor) {
                if pane_anchors_for_scale(mode).contains(&anchor) {
                    pane.anchor = anchor;
                }
            }
            match next {
                Some(pane) => {
                    if state.pane.as_ref() == Some(&pane) {
                        return state;
                    }
                    state.pane = Some(pane);
                }
                None => {
                    if state.pane.is_none() {
                        return state;
                    }
                    state.pane = None;
                }
            }
            state
        }
        StudySpaceAction::CyclePaneScale { delta } => {
            if delta != -1 && delta != 1 {
                return state;
            }
            let current = state.pane.as_ref().map_or(PaneScale::Tabbed, |pane| pane.scale);
            let at = PANE_SCALE_CYCLE.iter().position(|scale| *scale == current).unwrap_or(0);
            let mode = PANE_SCALE_CYCLE[(at as i64 + delta as i64 + PANE_SCALE_CYCLE.len() as i64) as usize % PANE_SCALE_CYCLE.len()];
            let mut next = pane_for_scale(&state, mode);
            if let Some(pane) = next.as_mut() {
                if let Some(previous) = &state.pane {
                    pane.anchor = pane_anchor_for(mode, Some(previous.anchor));
                }
            }
            match next {
                Some(pane) => {
                    if state.pane.as_ref() == Some(&pane) {
                        return state;
                    }
                    state.pane = Some(pane);
                }
                None => {
                    if state.pane.is_none() {
                        return state;
                    }
                    state.pane = None;
                }
            }
            state
        }
        StudySpaceAction::ResizePane { direction } => {
            let Some(pane) = state.pane.clone() else { return state };
            if !state.tiles.contains_key(&pane.tile_id) {
                return state;
            }
            let mode = match pane.scale {
                PaneScale::Quarter => PaneScale::Half,
                PaneScale::Half => PaneScale::Full,
                _ => return state,
            };
            let anchor = match direction {
                PaneDirection::Left => PaneAnchor::Left,
                PaneDirection::Right => PaneAnchor::Right,
                PaneDirection::Up => PaneAnchor::Top,
                PaneDirection::Down => PaneAnchor::Bottom,
            };
            state.pane = Some(PaneState { scale: mode, anchor, ..pane });
            state
        }
        StudySpaceAction::MovePane { direction } => {
            let step = match direction {
                MovePaneDirection::Step(step) => step,
                MovePaneDirection::Arrow(arrow) => match arrow {
                    PaneDirection::Left | PaneDirection::Up => -1,
                    PaneDirection::Right | PaneDirection::Down => 1,
                },
            };
            if step != -1 && step != 1 {
                return state;
            }
            let Some(pane) = state.pane.clone() else { return state };
            if !state.tiles.contains_key(&pane.tile_id) {
                return state;
            }
            let anchors = pane_anchors_for_scale(pane.scale);
            if anchors.is_empty() {
                return state;
            }
            let anchor = cycle_pane_anchor(pane.anchor, step);
            if anchor == pane.anchor {
                return state;
            }
            state.pane = Some(PaneState { anchor, ..pane });
            state
        }
        StudySpaceAction::StepColumnWidth { id, direction } => {
            if id.is_empty() || !state.tiles.contains_key(&id) || (direction != -1 && direction != 1) {
                return state;
            }
            let Some((column, _)) = group_for_tile(&state, &id) else { return state };
            let current = COLUMN_CYCLE.iter().position(|width| *width == column.width).unwrap_or(0);
            let width = COLUMN_CYCLE[(current as i64 + direction as i64 + COLUMN_CYCLE.len() as i64) as usize % COLUMN_CYCLE.len()];
            apply(&state, StudySpaceAction::ResizeColumn { column_id: column.id, width })
        }
        StudySpaceAction::SetFullscreen { id } => {
            if id.as_deref().is_some_and(|id| id.is_empty() || !state.tiles.contains_key(id)) {
                return state;
            }
            let next = id.clone().filter(|id| !id.is_empty());
            if state.fullscreen_tile_id.clone().filter(|id| !id.is_empty()) == next {
                return state;
            }
            state.fullscreen_tile_id = next.clone();
            if let Some(id) = next {
                state.focused_tile_id = Some(id);
            }
            state
        }
        StudySpaceAction::Drop { source, target } => reduce_drop(state, &source, &target),
        StudySpaceAction::FloatTile { id } => {
            if id.is_empty() || !state.tiles.contains_key(&id) {
                return state;
            }
            if state.floating.as_ref().is_some_and(|floating| floating.contains_key(&id)) {
                return state;
            }
            let entry = FloatingTile {
                x: 0.0, y: 0.0, width: 416.0, height: 320.0, z: 1.0,
                origin_column_id: None, index: Some(0), active_tab_id: None, group_id: None, tab_ids: None,
            };
            state.floating.get_or_insert_with(FloatingMap::new).insert(id, entry);
            state
        }
        StudySpaceAction::DockTile { id, .. } => {
            if id.is_empty() || !state.floating.as_ref().is_some_and(|floating| floating.contains_key(&id)) {
                return state;
            }
            state.floating.as_mut().unwrap().shift_remove(&id);
            state
        }
    }
}

fn reduce_open(state: StudySpaceState, tile: TileRef, opts: Option<OpenOpts>) -> StudySpaceState {
    if tile.id.is_empty() {
        return state;
    }
    let opts = opts.unwrap_or(OpenOpts { column_id: None, new_column: None, focus: None });
    let focus = opts.focus.unwrap_or(true);
    if state.tiles.contains_key(&tile.id) {
        let home = group_for_tile(&state, &tile.id);
        if !focus {
            return state;
        }
        if state.focused_tile_id.as_deref() == Some(tile.id.as_str())
            && home.as_ref().is_none_or(|(_, group)| group.active_tab_id == tile.id)
        {
            return state;
        }
        let mut next = state.clone();
        next.focused_tile_id = Some(tile.id.clone());
        if let Some((column, group)) = home {
            for candidate in &mut next.columns {
                if candidate.id != column.id {
                    continue;
                }
                for group_in in &mut candidate.groups {
                    if group_in.id == group.id {
                        group_in.active_tab_id = tile.id.clone();
                    }
                }
            }
            next.active_group_id = Some(group.id);
        }
        return next;
    }

    // A NEW chat always gets its own column, even without `newColumn`.
    let is_new_chat = tile.kind == TileKind::Chat;
    let mut columns = state.columns.clone();
    let (mut target, group_index): (usize, usize);
    if opts.new_column.unwrap_or(false) || is_new_chat {
        let found = opts.column_id.as_ref().and_then(|id| columns.iter().position(|column| &column.id == id));
        if opts.column_id.is_some() && found.is_none() {
            return state;
        }
        let row_id = match found {
            Some(target) => row_id_of_column(columns.get(target)),
            None => default_open_row_id(&state),
        };
        let at = found.map_or(columns.len(), |target| target + 1);
        columns.insert(at, make_column(&next_column_id(&columns), &columns, vec![], Some(&row_id)));
        target = at;
        group_index = 0;
        // The only empty column permitted is the single empty root. Fill it in place.
        if state.columns.len() == 1 && state.columns[0].groups.is_empty() {
            let root = columns[0].clone();
            let fresh = columns[1].clone();
            let mut next_columns = vec![Column { groups: fresh.groups, ..with_row_id(&root, &row_id) }];
            next_columns.extend_from_slice(&columns[2..]);
            columns = next_columns;
            target = 0;
        }
    } else if let Some(column_id) = &opts.column_id {
        let found = columns.iter().position(|column| &column.id == column_id);
        let Some(found) = found else { return state };
        target = found;
        group_index = join_target_group_for_column(&columns, target) as usize;
    } else {
        let row_id = default_open_row_id(&state);
        if columns_in_row(&state, &row_id).is_empty() {
            columns.push(make_column(&next_column_id(&columns), &columns, vec![], Some(&row_id)));
        }
        let (at, gi) = join_target_group(&state, Some(&row_id));
        target = (at as usize).min(columns.len() - 1);
        group_index = gi as usize;
    }
    let Some(bucket) = columns.get_mut(target) else { return state };
    if group_index >= bucket.groups.len() && bucket.groups.len() >= MAX_GROUPS_PER_COLUMN {
        return state;
    }
    if !bucket.groups.get(group_index).is_some() {
        let id = next_group_id(&bucket.groups);
        bucket.groups.insert(group_index, make_group(vec![], Some(id)));
    }
    let group = &mut bucket.groups[group_index];
    group.tab_ids.push(tile.id.clone());
    group.active_tab_id = tile.id.clone();
    let reconciled = reconcile_heights(&state.columns, columns);
    let next_group = reconciled[target].groups[group_index].clone();
    let mut next = state.clone();
    next.columns = reconciled;
    next.tiles.insert(tile.id.clone(), tile);
    if focus {
        next.focused_tile_id = Some(next_group.active_tab_id.clone());
    }
    next.active_group_id = Some(next_group.id);
    next
}

fn reduce_close(state: StudySpaceState, id: &str) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    let home = group_for_tile(&state, id);
    let closed_was_active = home.as_ref().is_some_and(|(_, group)| group.active_tab_id == id);
    let mut next_focus = state.focused_tile_id.clone();
    let mut neighbour: Option<String> = None;
    if let Some((_, group)) = &home {
        if group.tab_ids.len() > 1 {
            let at = group.tab_ids.iter().position(|tab| tab == id).unwrap_or(0);
            neighbour = group.tab_ids.get(at.wrapping_sub(1)).or_else(|| group.tab_ids.get(at + 1)).cloned();
        }
    }
    if state.focused_tile_id.as_deref() == Some(id) {
        if let Some(neighbour) = &neighbour {
            next_focus = Some(neighbour.clone());
        } else {
            let order = reading_order(&state);
            let at = order.iter().position(|tab| tab == id).unwrap_or(0);
            let filtered: Vec<String> = order.into_iter().filter(|tab| tab != id).collect();
            next_focus = if at > 0 {
                filtered.get(at - 1).cloned().or_else(|| filtered.first().cloned())
            } else {
                filtered.first().cloned()
            };
        }
    }
    if closed_was_active && neighbour.is_some() {
        next_focus = neighbour.clone();
    }
    let mut tiles = state.tiles.clone();
    tiles.shift_remove(id);
    let mut columns = reconcile_heights(
        &state.columns,
        prune_empty_groups(remove_from_layout(&state, id)),
    );
    if let (Some(active), Some((column, group))) = (&neighbour, &home) {
        if closed_was_active {
            for candidate in &mut columns {
                if candidate.id != column.id {
                    continue;
                }
                for group_in in &mut candidate.groups {
                    if group_in.id == group.id {
                        group_in.active_tab_id = active.clone();
                    }
                }
            }
        }
    }
    let mut next = state.clone();
    next.columns = columns.clone();
    next.tiles = tiles;
    next.focused_tile_id = next_focus.clone();
    let active_group_still_exists = columns
        .iter()
        .any(|column| column.groups.iter().any(|group| state.active_group_id.as_ref() == Some(&group.id)));
    if state.active_group_id.is_some() && !active_group_still_exists {
        let mut candidate_state = state.clone();
        candidate_state.columns = columns;
        next.active_group_id = next_focus
            .as_ref()
            .and_then(|focus| group_for_tile(&candidate_state, focus))
            .map(|(_, group)| group.id);
    }
    if state.fullscreen_tile_id.as_deref() == Some(id) {
        next.fullscreen_tile_id = None;
    }
    if state.pane.as_ref().is_some_and(|pane| pane.tile_id == id) {
        next.pane = None;
    }
    if state.quarter.as_ref().is_some_and(|quarter| quarter.tile_id == id) {
        next.quarter = None;
    }
    next
}

fn reduce_move_tile(
    state: StudySpaceState,
    id: &str,
    to_column_id: &str,
    index: Option<i64>,
    new_column: bool,
    insert_before: bool,
    width: Option<ColumnWidth>,
) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    let Some(original_target) = state.columns.iter().position(|column| column.id == to_column_id) else {
        return state;
    };
    let source_width_id = group_for_tile(&state, id).map(|(column, _)| column.id);
    let mut columns = remove_from_layout(&state, id);
    let mut target = original_target;
    if new_column {
        let anchor_id = state.columns.get(original_target).map(|column| column.id.clone());
        let anchor_index = anchor_id
            .as_ref()
            .and_then(|anchor| columns.iter().position(|column| &column.id == anchor));
        let at = anchor_index.unwrap_or(target) + if insert_before { 0 } else { 1 };
        let new_id = next_column_id(&columns);
        columns.insert(at, make_column(&new_id, &columns, vec![], None));
        target = at;
    }
    let Some(bucket) = columns.get_mut(target) else { return state };
    if bucket.groups.len() >= MAX_GROUPS_PER_COLUMN {
        return state;
    }
    let at = match index {
        // Web: clamp(Math.trunc(index), 0, groups.length). A negative i64 cast
        // to usize would wrap and land at the END of the stack.
        Some(index) => (index.max(0) as usize).clamp(0, bucket.groups.len()),
        _ => bucket.groups.len(),
    };
    let group = make_group(vec![id.to_owned()], Some(next_group_id(&bucket.groups)));
    let group_id = group.id.clone();
    let bucket_id = bucket.id.clone();
    bucket.groups.insert(at, group);
    let mut columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    if let Some(width) = width {
        for column in &mut columns {
            if source_width_id.as_deref() == Some(column.id.as_str()) || column.id == bucket_id {
                column.width = width;
            }
        }
    }
    let mut next = state.clone();
    next.columns = columns;
    next.active_group_id = Some(group_id);
    next
}

fn reduce_stack_window(
    state: StudySpaceState,
    id: &str,
    onto_id: &str,
    edge: StackEdge,
) -> StudySpaceState {
    if id.is_empty() || onto_id.is_empty() || id == onto_id
        || !state.tiles.contains_key(id) || !state.tiles.contains_key(onto_id)
    {
        return state;
    }
    let Some(source) = group_for_tile(&state, id) else { return state };
    let Some(target) = group_for_tile(&state, onto_id) else { return state };
    if source.1.id == target.1.id {
        return state;
    }
    let ci = state.columns.iter().position(|column| column.id == target.0.id);
    let Some(ci) = ci else { return state };
    if state.columns[ci].groups.len() >= MAX_GROUPS_PER_COLUMN {
        return state;
    }
    let tabs: Vec<String> = source.1.tab_ids.iter().filter(|tab| state.tiles.contains_key(*tab)).cloned().collect();
    if tabs.is_empty() {
        return state;
    }
    let activate = if source.1.tab_ids.contains(&source.1.active_tab_id) {
        source.1.active_tab_id.clone()
    } else {
        tabs[0].clone()
    };
    let mut columns = remove_ids_from_layout(&state, &tabs);
    let Some(column) = columns.iter_mut().find(|candidate| candidate.id == target.0.id) else { return state };
    let surviving = column.groups.iter().position(|group| group.id == target.1.id);
    let Some(surviving) = surviving else { return state };
    let at = clamp(match edge { StackEdge::Top => surviving as f64, _ => surviving as f64 + 1.0 }, 0.0, column.groups.len() as f64) as usize;
    let group_id = next_group_id(&column.groups);
    let mut group = make_group(tabs, Some(group_id));
    group.active_tab_id = activate.clone();
    column.groups.insert(at, group.clone());
    let count = column.groups.len() - 1;
    column.heights = Some(split_heights_at(column.heights.as_ref(), count, at));
    let mut next = state.clone();
    next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    next.focused_tile_id = Some(activate);
    next.active_group_id = Some(group.id);
    next
}

fn reduce_unstack_window(state: StudySpaceState, id: &str) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    if home.0.groups.len() < 2 {
        return state;
    }
    let tabs: Vec<String> = home.1.tab_ids.iter().filter(|tab| state.tiles.contains_key(*tab)).cloned().collect();
    if tabs.is_empty() {
        return state;
    }
    let activate = if home.1.tab_ids.contains(&home.1.active_tab_id) {
        home.1.active_tab_id.clone()
    } else {
        tabs[0].clone()
    };
    let ci = state.columns.iter().position(|column| column.id == home.0.id).unwrap_or(0);
    let mut columns = reconcile_heights(
        &state.columns,
        prune_empty_groups(remove_ids_from_layout(&state, &tabs)),
    );
    let at = clamp(ci as f64 + 1.0, 0.0, columns.len() as f64) as usize;
    let mut fresh = make_column(&next_column_id(&columns), &columns, tabs, home.0.row_id.as_deref());
    fresh.groups[0].active_tab_id = activate.clone();
    let group_id = fresh.groups[0].id.clone();
    columns.insert(at, fresh);
    let mut next = state.clone();
    next.columns = columns;
    next.focused_tile_id = Some(activate);
    next.active_group_id = Some(group_id);
    next
}

fn reduce_move_window(state: StudySpaceState, id: &str, direction: i8) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) || (direction != -1 && direction != 1) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    let ci = state.columns.iter().position(|column| column.id == home.0.id).unwrap_or(0);
    let gi = home.0.groups.iter().position(|group| group.id == home.1.id).unwrap_or(0);
    let swap_at = gi as i64 + direction as i64;
    if swap_at >= 0 && swap_at < home.0.groups.len() as i64 {
        let other = swap_at as usize;
        let mut groups = home.0.groups.clone();
        groups[gi] = groups[other].clone();
        groups[other] = home.1.clone();
        let mut heights = home.0.heights.clone();
        if let Some(heights) = &mut heights {
            if heights.len() == groups.len() {
                heights.swap(gi, other);
            }
        }
        let mut columns = state.columns.clone();
        columns[ci] = Column { groups, heights, ..home.0.clone() };
        let mut next = state.clone();
        next.columns = columns;
        next.active_group_id = Some(home.1.id);
        return next;
    }
    let neighbour_index = ci as i64 + direction as i64;
    if neighbour_index < 0 || neighbour_index >= state.columns.len() as i64 {
        return state;
    }
    let neighbour = &state.columns[neighbour_index as usize];
    if neighbour.groups.len() >= MAX_GROUPS_PER_COLUMN {
        return state;
    }
    let tabs: Vec<String> = home.1.tab_ids.iter().filter(|tab| state.tiles.contains_key(*tab)).cloned().collect();
    if tabs.is_empty() {
        return state;
    }
    let activate = if home.1.tab_ids.contains(&home.1.active_tab_id) {
        home.1.active_tab_id.clone()
    } else {
        tabs[0].clone()
    };
    let mut columns = remove_ids_from_layout(&state, &tabs);
    let Some(column) = columns.iter_mut().find(|candidate| candidate.id == neighbour.id) else { return state };
    let at = if direction < 0 { 0 } else { column.groups.len() };
    let mut moved = make_group(tabs, Some(home.1.id.clone()));
    moved.active_tab_id = activate.clone();
    let group_id = moved.id.clone();
    column.groups.insert(at, moved);
    let count = column.groups.len() - 1;
    column.heights = Some(split_heights_at(column.heights.as_ref(), count, at));
    let mut next = state.clone();
    next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    next.focused_tile_id = Some(activate);
    next.active_group_id = Some(group_id);
    next
}

fn reduce_swap_with_neighbour(state: StudySpaceState, id: &str, direction: i8) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) || (direction != -1 && direction != 1) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    let ci = state.columns.iter().position(|column| column.id == home.0.id).unwrap_or(0);
    let neighbour_index = ci as i64 + direction as i64;
    if neighbour_index < 0 || neighbour_index >= state.columns.len() as i64 {
        return state;
    }
    let neighbour = &state.columns[neighbour_index as usize];
    if neighbour.groups.is_empty() {
        return state;
    }
    let gi = home.0.groups.iter().position(|group| group.id == home.1.id).unwrap_or(0);
    let ti = gi.min(neighbour.groups.len() - 1);
    let target = neighbour.groups[ti].clone();
    if target.id == home.1.id {
        return state;
    }
    let columns = state
        .columns
        .iter()
        .map(|column| {
            if column.id == home.0.id {
                Column {
                    groups: column.groups.iter().map(|group| if group.id == home.1.id { target.clone() } else { group.clone() }).collect(),
                    ..column.clone()
                }
            } else if column.id == neighbour.id {
                Column {
                    groups: column.groups.iter().enumerate().map(|(index, group)| if index == ti { home.1.clone() } else { group.clone() }).collect(),
                    ..column.clone()
                }
            } else {
                column.clone()
            }
        })
        .collect();
    let mut next = state.clone();
    next.columns = columns;
    next.focused_tile_id = Some(id.to_owned());
    next.active_group_id = Some(target.id);
    next
}

fn reduce_unstack_to_side(state: StudySpaceState, id: &str, direction: i8) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    if home.0.groups.len() < 2 {
        return state;
    }
    let ci = state.columns.iter().position(|column| column.id == home.0.id).unwrap_or(0);
    let others: Vec<TabGroup> = home.0.groups.iter().filter(|group| group.id != home.1.id).cloned().collect();
    let mut kept = home.0.clone();
    kept.groups = vec![home.1.clone()];
    kept.heights = home.0.heights.as_ref().map(|heights| heights[..1.min(heights.len())].to_vec());
    let mut additions: Vec<Column> = Vec::new();
    for group in &others {
        let new_id = next_column_id(&[state.columns.clone(), additions.clone()].concat());
        let mut column = Column::new(&new_id, ColumnWidth::Half, vec![group.clone()], home.0.row_id.as_deref());
        column.split = 0.5;
        additions.push(column);
    }
    let mut columns = Vec::new();
    columns.extend_from_slice(&state.columns[..ci]);
    if direction == -1 {
        columns.extend(additions);
        columns.push(kept);
    } else {
        columns.push(kept);
        columns.extend(additions);
    }
    columns.extend_from_slice(&state.columns[ci + 1..]);
    let mut next = state.clone();
    next.columns = columns;
    next.focused_tile_id = Some(id.to_owned());
    next.active_group_id = Some(home.1.id);
    next
}

fn reduce_cycle_window_size(state: StudySpaceState, id: &str) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    let Some(cycle) = state.size_cycle.clone() else {
        let Some(home) = group_for_tile(&state, id) else { return state };
        let mut next = state.clone();
        next.fullscreen_tile_id = None;
        next.size_cycle = Some(SizeCycle {
            tile_id: id.to_owned(),
            column_id: home.0.id.clone(),
            previous_width: home.0.width,
        });
        for column in &mut next.columns {
            if column.id == home.0.id {
                column.width = ColumnWidth::Half;
                column.px_width = None;
            }
        }
        return next;
    };
    if cycle.tile_id != id {
        let Some(home) = group_for_tile(&state, id) else { return state };
        let mut next = state.clone();
        next.fullscreen_tile_id = None;
        next.size_cycle = Some(SizeCycle {
            tile_id: id.to_owned(),
            column_id: home.0.id.clone(),
            previous_width: home.0.width,
        });
        for column in &mut next.columns {
            if column.id == home.0.id {
                column.width = ColumnWidth::Half;
                column.px_width = None;
            }
        }
        return next;
    }
    if state.fullscreen_tile_id.as_deref() == Some(id) {
        let mut next = state.clone();
        next.fullscreen_tile_id = None;
        next.size_cycle = None;
        for column in &mut next.columns {
            if column.id == cycle.column_id {
                column.width = cycle.previous_width;
                column.px_width = None;
            }
        }
        return next;
    }
    let mut next = state.clone();
    next.fullscreen_tile_id = Some(id.to_owned());
    next
}

fn reduce_focus_stacked_window(state: StudySpaceState, id: &str, direction: i8) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) || (direction != -1 && direction != 1) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    let gi = home.0.groups.iter().position(|group| group.id == home.1.id).unwrap_or(0);
    let next_index = gi as i64 + direction as i64;
    if next_index < 0 || next_index >= home.0.groups.len() as i64 {
        return state;
    }
    let next_group = &home.0.groups[next_index as usize];
    let target = if next_group.tab_ids.contains(&next_group.active_tab_id) {
        next_group.active_tab_id.clone()
    } else {
        next_group.tab_ids.first().cloned().unwrap_or_default()
    };
    let mut next = state.clone();
    next.focused_tile_id = Some(target);
    next.active_group_id = Some(next_group.id.clone());
    next
}

fn reduce_join_tab(state: StudySpaceState, id: &str, onto_id: &str) -> StudySpaceState {
    if id.is_empty() || onto_id.is_empty() || id == onto_id
        || !state.tiles.contains_key(id) || !state.tiles.contains_key(onto_id)
    {
        return state;
    }
    let Some(target) = group_for_tile(&state, onto_id) else { return state };
    let mut columns = remove_from_layout(&state, id);
    let Some(ci) = columns.iter().position(|column| column.id == target.0.id) else { return state };
    let Some(gi) = columns[ci].groups.iter().position(|group| group.id == target.1.id) else { return state };
    let group_id = columns[ci].groups[gi].id.clone();
    columns[ci].groups[gi].tab_ids.push(id.to_owned());
    columns[ci].groups[gi].active_tab_id = id.to_owned();
    let mut next = state.clone();
    next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    next.active_group_id = Some(group_id);
    next
}

fn reduce_reorder_tab(state: StudySpaceState, id: &str, to_group_id: &str, index: i64) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    if !state.columns.iter().any(|column| column.groups.iter().any(|group| group.id == to_group_id)) {
        return state;
    }
    let mut columns = remove_from_layout(&state, id);
    let mut found = false;
    for column in &mut columns {
        if let Some(gi) = column.groups.iter().position(|group| group.id == to_group_id) {
            let at = (index.max(0) as usize).clamp(0, column.groups[gi].tab_ids.len());
            column.groups[gi].tab_ids.insert(at, id.to_owned());
            found = true;
            break;
        }
    }
    if !found {
        return state;
    }
    let mut next = state.clone();
    next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    next.active_group_id = Some(to_group_id.to_owned());
    next
}

fn reduce_split_tab(state: StudySpaceState, id: &str) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    let source_index = state.columns.iter().position(|column| column.id == home.0.id).unwrap_or(0);
    let columns = remove_from_layout(&state, id);
    let mut at = 0;
    for column in columns.iter().take(source_index + 1) {
        if !column_tile_ids(column).is_empty() {
            at += 1;
        }
    }
    let new_id = next_column_id(&columns);
    let fresh = make_column(&new_id, &columns, vec![id.to_owned()], home.0.row_id.as_deref());
    let group_id = fresh.groups[0].id.clone();
    let mut columns = columns;
    columns.insert(at, fresh);
    let mut next = state.clone();
    next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    next.active_group_id = Some(group_id);
    next
}

fn reduce_set_active_tab(state: StudySpaceState, group_id: &str, tab_id: &str) -> StudySpaceState {
    if group_id.is_empty() || tab_id.is_empty() || !state.tiles.contains_key(tab_id) {
        return state;
    }
    let Some(home) = group_by_id(&state, group_id) else { return state };
    if !home.tab_ids.contains(&tab_id.to_owned()) {
        return state;
    }
    let changed = home.active_tab_id != tab_id;
    let columns = state
        .columns
        .iter()
        .map(|column| Column {
            groups: column.groups.iter().map(|group| {
                if group.id != group_id || !group.tab_ids.iter().any(|tab| tab == tab_id) || group.active_tab_id == tab_id {
                    group.clone()
                } else {
                    TabGroup { active_tab_id: tab_id.to_owned(), ..group.clone() }
                }
            }).collect(),
            ..column.clone()
        })
        .collect();
    if !changed && state.focused_tile_id.as_deref() == Some(tab_id) && state.active_group_id.as_deref() == Some(group_id) {
        return state;
    }
    let mut next = state.clone();
    next.columns = columns;
    next.focused_tile_id = Some(tab_id.to_owned());
    next.active_group_id = Some(group_id.to_owned());
    next
}

fn reduce_move_focus(state: StudySpaceState, direction: i8) -> StudySpaceState {
    let order = reading_order(&state);
    if order.is_empty() {
        if state.focused_tile_id.is_none() {
            return state;
        }
        let mut next = state.clone();
        next.focused_tile_id = None;
        return next;
    }
    let at = state.focused_tile_id.as_ref().map_or(-1i64, |focused| {
        order.iter().position(|id| id == focused).map_or(-1, |at| at as i64)
    });
    let next_id = if at < 0 {
        if direction == 1 { order[0].clone() } else { order[order.len() - 1].clone() }
    } else {
        let index = (at + direction as i64 + order.len() as i64) as usize % order.len();
        order[index].clone()
    };
    if state.focused_tile_id.as_ref() == Some(&next_id) {
        return state;
    }
    let mut next = state.clone();
    next.focused_tile_id = Some(next_id);
    next
}

fn reduce_add_row(state: StudySpaceState, at_index: Option<i64>, tile_id: Option<String>) -> StudySpaceState {
    let rows = rows_of(&state);
    let raw = at_index.unwrap_or(rows.len() as i64 - 1);
    let at = raw.clamp(-1, rows.len() as i64 - 1);
    let id = next_row_id(&rows);
    let mut rows_next = rows.clone();
    rows_next.insert((at + 1) as usize, if tile_id.is_some() { crate::grid::GridRow::new(&id) } else { crate::grid::GridRow::scratch(&id) });
    let mut next = StudySpaceState { rows: Some(rows_next), ..state.clone() };
    if tile_id.is_none() {
        next.focused_tile_id = None;
    }
    if let Some(tile_id) = tile_id {
        if state.tiles.contains_key(&tile_id) {
            next = apply(&next, StudySpaceAction::MoveTileToRow {
                id: tile_id,
                to_row_id: id,
                column_id: None,
                new_column: None,
                insert_before: None,
                group_id: None,
            });
        }
    }
    next
}

fn reduce_remove_row(state: StudySpaceState, row_id: &str) -> StudySpaceState {
    let rows = rows_of(&state);
    if rows.len() <= 1 || !rows.iter().any(|row| row.id == row_id) {
        return state;
    }
    if columns_in_row(&state, row_id).iter().any(|column| !column_tile_ids(column).is_empty()) {
        return state;
    }
    StudySpaceState {
        rows: Some(rows.into_iter().filter(|row| row.id != row_id).collect()),
        columns: state.columns.iter().filter(|column| row_id_of_column(Some(column)) != row_id).cloned().collect(),
        ..state
    }
}

fn reduce_move_tile_to_row(
    state: StudySpaceState,
    id: &str,
    to_row_id: &str,
    column_id: Option<String>,
    new_column: bool,
    insert_before: bool,
    group_id: Option<String>,
) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) || !rows_of(&state).iter().any(|row| &row.id == to_row_id) {
        return state;
    }
    let mut columns = remove_from_layout(&state, id);
    let in_row: Vec<Column> = columns
        .iter()
        .filter(|column| row_id_of_column(Some(column)) == to_row_id)
        .cloned()
        .collect();
    let mut target = match &column_id {
        Some(column_id) => in_row.iter().find(|column| &column.id == column_id).cloned(),
        None => in_row.last().cloned(),
    };
    if new_column || target.is_none() {
        let anchor = target.clone().or_else(|| in_row.last().cloned());
        let at = match anchor {
            Some(anchor) => columns.iter().position(|column| column.id == anchor.id).unwrap_or(columns.len()) + if insert_before { 0 } else { 1 },
            None => columns.len(),
        };
        let new_id = next_column_id(&columns);
        let fresh = make_column(&new_id, &columns, vec![], Some(to_row_id));
        columns.insert(at, fresh.clone());
        target = Some(fresh);
    }
    let Some(target) = target else { return state };
    let target_id = target.id.clone();
    let Some(column) = columns.iter_mut().find(|candidate| candidate.id == target_id) else { return state };
    if column.groups.len() >= MAX_GROUPS_PER_COLUMN {
        return state;
    }
    let group = match group_id.as_ref().and_then(|id| column.groups.iter().position(|group| &group.id == id)) {
        Some(index) => index,
        None => {
            let new_id = next_group_id(&column.groups);
            column.groups.push(make_group(vec![], Some(new_id)));
            column.groups.len() - 1
        }
    };
    let group = &mut column.groups[group];
    group.tab_ids.push(id.to_owned());
    group.active_tab_id = id.to_owned();
    let group_id = group.id.clone();
    let mut columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    for column in &mut columns {
        if column.groups.iter().any(|group| group.id == group_id) {
            for group in &mut column.groups {
                if group.id == group_id {
                    group.active_tab_id = id.to_owned();
                }
            }
        }
    }
    let mut next = state.clone();
    next.columns = columns;
    next.focused_tile_id = Some(id.to_owned());
    next.active_group_id = Some(group_id);
    next.floating = omit_floating(state.floating.as_ref(), id).or_else(|| state.floating.clone());
    next
}

fn reduce_move_focus_row(state: StudySpaceState, direction: i8, move_tile: bool) -> StudySpaceState {
    let Some(focused) = state.focused_tile_id.clone() else { return state };
    let Some(home) = group_for_tile(&state, &focused) else { return state };
    let rows = rows_of(&state);
    let from = rows.iter().position(|row| row.id == row_id_of_column(Some(&home.0)));
    let Some(from) = from else { return state };
    let mut to = from as i64 + direction as i64;
    if !move_tile {
        while to >= 0 && to < rows.len() as i64 && columns_in_row(&state, &rows[to as usize].id).is_empty() {
            to += direction as i64;
        }
    }
    if to < 0 || to >= rows.len() as i64 {
        return state;
    }
    let target_row = rows[to as usize].id.clone();
    let row_columns = columns_in_row(&state, &target_row);
    let source_columns = columns_in_row(&state, &row_id_of_column(Some(&home.0)));
    let source_index = source_columns.iter().position(|column| column.id == home.0.id).unwrap_or(0);
    let index = (source_index as i64).clamp(0, row_columns.len().saturating_sub(1) as i64) as usize;
    let target_column = row_columns.get(index);
    if !move_tile {
        let Some(target_column) = target_column else { return state };
        let group = target_column
            .groups
            .iter()
            .find(|group| group.tab_ids.iter().any(|tab| state.tiles.contains_key(tab)))
            .or_else(|| target_column.groups.first());
        let Some(group) = group else { return state };
        let next_focus = group_focus_id(group, &state.tiles);
        if next_focus.as_ref().is_some_and(|focus| focus != &focused) {
            let mut next = state.clone();
            next.focused_tile_id = next_focus;
            return next;
        }
        return state;
    }
    if !state.tiles.contains_key(&focused) {
        return state;
    }
    apply(&state, StudySpaceAction::MoveTileToRow {
        id: focused,
        to_row_id: target_row,
        column_id: target_column.map(|column| column.id.clone()),
        new_column: target_column.map(|_| false).or(Some(true)),
        insert_before: None,
        group_id: None,
    })
}

fn reduce_join_neighbour(state: StudySpaceState, id: &str, direction: i8) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) || (direction != -1 && direction != 1) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    let ci = state.columns.iter().position(|column| column.id == home.0.id).unwrap_or(0);
    let neighbour_index = ci as i64 + direction as i64;
    if neighbour_index < 0 || neighbour_index >= state.columns.len() as i64 {
        return state;
    }
    let neighbour = &state.columns[neighbour_index as usize];
    if neighbour.groups.is_empty() {
        return state;
    }
    let target = if direction < 0 { neighbour.groups.last().unwrap() } else { &neighbour.groups[0] };
    let target_id = target.id.clone();
    let mut columns = reconcile_heights(&state.columns, prune_empty_groups(remove_from_layout(&state, id)));
    let Some(column) = columns.iter_mut().find(|column| column.id == neighbour.id) else { return state };
    let Some(gi) = column.groups.iter().position(|group| group.id == target_id) else { return state };
    column.groups[gi].tab_ids.push(id.to_owned());
    column.groups[gi].active_tab_id = id.to_owned();
    let joined_id = column.groups[gi].id.clone();
    let mut next = state.clone();
    next.columns = columns;
    next.focused_tile_id = Some(id.to_owned());
    next.active_group_id = Some(joined_id);
    next.floating = omit_floating(state.floating.as_ref(), id).or_else(|| state.floating.clone());
    next
}

fn reduce_stack_focused(state: StudySpaceState, id: &str, edge: StackEdge) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    let gi = home.0.groups.iter().position(|group| group.id == home.1.id).unwrap_or(0);
    let neighbour_at = gi as i64 + if matches!(edge, StackEdge::Top) { -1 } else { 1 };
    if neighbour_at >= 0 && neighbour_at < home.0.groups.len() as i64 {
        let neighbour = &home.0.groups[neighbour_at as usize];
        let onto = if neighbour.tab_ids.contains(&neighbour.active_tab_id) {
            neighbour.active_tab_id.clone()
        } else {
            neighbour.tab_ids.first().cloned().unwrap_or_default()
        };
        return if onto.is_empty() {
            state
        } else {
            apply(&state, StudySpaceAction::StackWindow { id: id.to_owned(), onto_id: onto, edge: Some(edge) })
        };
    }
    if home.0.groups.len() >= MAX_GROUPS_PER_COLUMN {
        return state;
    }
    let tabs: Vec<String> = home.1.tab_ids.iter().filter(|tab| state.tiles.contains_key(*tab)).cloned().collect();
    if tabs.is_empty() {
        return state;
    }
    let mut columns = remove_ids_from_layout(&state, &tabs);
    if columns.iter().all(|candidate| candidate.id != home.0.id) {
        let empty = Column { groups: vec![], ..home.0.clone() };
        let at = state.columns.iter().position(|column| column.id == home.0.id).unwrap_or(0);
        columns.insert(at, empty);
    }
    let column = columns.iter_mut().find(|candidate| candidate.id == home.0.id).unwrap();
    let group_id = next_group_id(&column.groups);
    let mut group = make_group(tabs, Some(group_id));
    group.active_tab_id = id.to_owned();
    let at = if matches!(edge, StackEdge::Top) { 0 } else { column.groups.len() };
    let gid = group.id.clone();
    column.groups.insert(at, group);
    let count = column.groups.len() - 1;
    column.heights = Some(split_heights_at(column.heights.as_ref(), count, at));
    let mut next = state.clone();
    next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    next.focused_tile_id = Some(id.to_owned());
    next.active_group_id = Some(gid);
    next
}

fn reduce_gather_strip(state: StudySpaceState, id: &str) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    let mut elsewhere: Vec<String> = Vec::new();
    for column in &state.columns {
        for tab in column_tile_ids(column) {
            if tab != id {
                elsewhere.push(tab);
            }
        }
    }
    let mut tab_ids: Vec<String> = home.1.tab_ids.iter().filter(|tab| *tab != id).cloned().collect();
    tab_ids.push(id.to_owned());
    for tab in elsewhere {
        if !home.1.tab_ids.contains(&tab) {
            tab_ids.push(tab);
        }
    }
    let group = TabGroup { tab_ids: tab_ids.clone(), active_tab_id: id.to_owned(), ..home.1.clone() };
    let column = Column { groups: vec![group.clone()], split: 0.5, heights: None, ..home.0.clone() };
    let mut next = state.clone();
    next.columns = vec![column];
    next.focused_tile_id = Some(id.to_owned());
    next.active_group_id = Some(group.id);
    next
}

fn reduce_spread_window(state: StudySpaceState, id: &str) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state;
    }
    let Some(home) = group_for_tile(&state, id) else { return state };
    let mut next = state.clone();
    for tab in home.1.tab_ids[1..].iter().rev() {
        if next.tiles.contains_key(tab) {
            next = apply(&next, StudySpaceAction::SplitTab { id: tab.clone() });
        }
    }
    next
}

fn reduce_drop(state: StudySpaceState, source: &DragSource, target: &DndTarget) -> StudySpaceState {
    if matches!(target, DndTarget::None) {
        return state;
    }

    let (tabs, activate) = match source {
        DragSource::Tab { tab_id, .. } => {
            if tab_id.is_empty() || !state.tiles.contains_key(tab_id) {
                return state;
            }
            (vec![tab_id.clone()], tab_id.clone())
        }
        DragSource::Window { group_id } => {
            let Some(group) = group_by_id(&state, group_id) else { return state };
            let tabs: Vec<String> = group.tab_ids.iter().filter(|tab| state.tiles.contains_key(*tab)).cloned().collect();
            if tabs.is_empty() {
                return state;
            }
            let activate = if group.tab_ids.contains(&group.active_tab_id) {
                group.active_tab_id.clone()
            } else {
                tabs[0].clone()
            };
            let same_group = match target {
                DndTarget::Tabbar { group_id: target_id, .. } | DndTarget::Center { group_id: target_id, .. } => target_id == group_id,
                _ => false,
            };
            if same_group {
                return state;
            }
            (tabs, activate)
        }
    };

    // Destination coordinates BEFORE lifting the source out.
    let (mut dest_column_id, mut dest_group_id, mut dest_group_index): (Option<String>, Option<String>, i64) = (None, None, -1);
    match target {
        DndTarget::Tabbar { group_id, .. } | DndTarget::Center { group_id, .. } => {
            for (ci, column) in state.columns.iter().enumerate() {
                if let Some(gi) = column.groups.iter().position(|group| &group.id == group_id) {
                    dest_column_id = Some(column.id.clone());
                    dest_group_id = Some(group_id.clone());
                    dest_group_index = gi as i64;
                    let _ = ci;
                    break;
                }
            }
            if dest_column_id.is_none() {
                return state;
            }
        }
        DndTarget::Stack { column_id, group_id, .. } => {
            let Some(column) = state.columns.iter().find(|column| &column.id == column_id) else { return state };
            dest_column_id = Some(column.id.clone());
            dest_group_index = column.groups.iter().position(|group| &group.id == group_id).map_or(-1, |at| at as i64);
            if dest_group_index < 0 {
                return state;
            }
        }
        DndTarget::Gap { .. } => {}
        DndTarget::RowEdge { .. } => {}
        DndTarget::None => return state,
    }

    let mut original_index = -1i64;
    if let (Some(group_id), DragSource::Tab { tab_id, .. }) = (&dest_group_id, source) {
        if let Some(group) = group_by_id(&state, group_id) {
            original_index = group.tab_ids.iter().position(|tab| tab == tab_id).map_or(-1, |at| at as i64);
        }
    }

    let mut columns = remove_ids_from_layout(&state, &tabs);

    if let DndTarget::RowEdge { row_index, .. } = target {
        let first = &tabs[0];
        let mut next = apply(&state, StudySpaceAction::AddRow { at_index: Some(*row_index), tile_id: Some(first.clone()) });
        let to_row_id = row_for_tile(&next, first);
        let home = group_for_tile(&next, first);
        for rest in tabs.iter().skip(1) {
            next = apply(&next, StudySpaceAction::MoveTileToRow {
                id: rest.clone(),
                to_row_id: to_row_id.clone(),
                column_id: home.as_ref().map(|(column, _)| column.id.clone()),
                new_column: None,
                insert_before: None,
                group_id: home.as_ref().map(|(_, group)| group.id.clone()),
            });
        }
        if next == state {
            return state;
        }
        let mut result = next;
        result.focused_tile_id = Some(activate);
        return result;
    }

    if let DndTarget::Gap { column_index, row_id, .. } = target {
        let mut at = (*column_index).clamp(0, columns.len() as i64) as usize;
        if let Some(row_id) = row_id {
            let in_row = columns_in_row(&state, row_id);
            let index = (*column_index).clamp(0, in_row.len() as i64) as usize;
            let anchor = in_row.get(index.min(in_row.len().saturating_sub(1)));
            at = match anchor {
                Some(anchor) => columns.iter().position(|column| column.id == anchor.id).unwrap_or(columns.len()),
                None => columns.len(),
            };
            if index >= in_row.len() {
                at += 1;
            }
        }
        let new_id = next_column_id(&columns);
        let mut fresh = make_column(&new_id, &columns, tabs.clone(), row_id.as_deref());
        fresh.groups[0].active_tab_id = activate.clone();
        let group_id = fresh.groups[0].id.clone();
        columns.insert(at, fresh);
        let mut next = state.clone();
        next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
        next.focused_tile_id = Some(activate);
        next.active_group_id = Some(group_id);
        return next;
    }

    if let DndTarget::Stack { column_id, group_id: target_group_id, edge, .. } = target {
        let Some(ci) = columns.iter().position(|column| &column.id == column_id) else { return state };
        if columns[ci].groups.len() >= MAX_GROUPS_PER_COLUMN {
            return state;
        }
        let surviving = columns[ci].groups.iter().position(|group| &group.id == target_group_id);
        let base = surviving.map_or(dest_group_index, |at| at as i64);
        let at = clamp(
            if matches!(edge, StackEdge::Top) { base as f64 } else { base as f64 + 1.0 },
            0.0,
            columns[ci].groups.len() as f64,
        ) as usize;
        let group_id = next_group_id(&columns[ci].groups);
        let mut group = make_group(tabs.clone(), Some(group_id));
        group.active_tab_id = activate.clone();
        let gid = group.id.clone();
        columns[ci].groups.insert(at, group);
        let count = columns[ci].groups.len() - 1;
        columns[ci].heights = Some(split_heights_at(columns[ci].heights.as_ref(), count, at));
        let mut next = state.clone();
        next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
        next.focused_tile_id = Some(activate);
        next.active_group_id = Some(gid);
        return next;
    }

    // Tab bar / centre: join the destination group.
    let Some(dest_column_id) = dest_column_id else { return state };
    let Some(ci) = columns.iter().position(|column| column.id == dest_column_id) else { return state };
    let mut gi = dest_group_id
        .as_ref()
        .and_then(|group_id| columns[ci].groups.iter().position(|group| &group.id == group_id));
    if gi.is_none() {
        let group = make_group(vec![], dest_group_id.clone());
        let at = clamp(dest_group_index as f64, 0.0, columns[ci].groups.len() as f64) as usize;
        columns[ci].groups.insert(at, group);
        gi = columns[ci].groups.iter().position(|group| dest_group_id.as_ref() == Some(&group.id));
    }
    let Some(gi) = gi else { return state };
    let at = if let DndTarget::Tabbar { index, .. } = target {
        let mut at = (*index).max(0) as usize;
        if original_index >= 0 && (original_index as usize) < at {
            at -= 1;
        }
        at.clamp(0, columns[ci].groups[gi].tab_ids.len())
    } else {
        columns[ci].groups[gi].tab_ids.len()
    };
    let group = &mut columns[ci].groups[gi];
    for (offset, tab) in tabs.into_iter().enumerate() {
        group.tab_ids.insert(at + offset, tab);
    }
    group.active_tab_id = activate.clone();
    let mut next = state.clone();
    next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    next.focused_tile_id = Some(activate);
    next.active_group_id = dest_group_id;
    next
}

fn clone_quarter_columns(columns: &[Column]) -> Vec<Column> {
    columns
        .iter()
        .map(|column| Column {
            groups: column.groups.iter().map(|group| TabGroup { tab_ids: group.tab_ids.clone(), ..group.clone() }).collect(),
            heights: column.heights.clone(),
            ..column.clone()
        })
        .collect()
}

fn capture_quarter_snapshot(state: &StudySpaceState) -> QuarterSnapshot {
    QuarterSnapshot {
        columns: clone_quarter_columns(&state.columns),
        rows: state.rows.clone(),
        focused_tile_id: state.focused_tile_id.clone(),
        active_group_id: state.active_group_id.clone(),
    }
}

fn pane_anchor_for(scale: PaneScale, previous: Option<PaneAnchor>) -> PaneAnchor {
    let anchors = pane_anchors_for_scale(scale);
    match previous {
        Some(anchor) if anchors.contains(&anchor) => anchor,
        _ => default_pane_anchor(scale),
    }
}

fn pane_for_scale(state: &StudySpaceState, scale: PaneScale) -> Option<PaneState> {
    if scale == PaneScale::Tabbed {
        return None;
    }
    let id = state.focused_tile_id.as_ref()?;
    if !state.tiles.contains_key(id) {
        return None;
    }
    Some(PaneState {
        tile_id: id.clone(),
        scale,
        anchor: pane_anchor_for(scale, state.pane.as_ref().map(|pane| pane.anchor)),
    })
}

fn cycle_pane_anchor(anchor: PaneAnchor, direction: i8) -> PaneAnchor {
    for anchors in [&PANE_CORNER_ANCHORS, &PANE_EDGE_ANCHORS] {
        if let Some(at) = anchors.iter().position(|candidate| *candidate == anchor) {
            let next = (at as i64 + direction as i64 + anchors.len() as i64) as usize % anchors.len();
            return anchors[next];
        }
    }
    anchor
}

/// Place a whole WINDOW in a screen quarter: a half-width column at the
/// left/right edge with its group at the top/bottom of that column.
fn apply_quarter(state: &StudySpaceState, id: &str, quadrant: Quarter) -> StudySpaceState {
    if id.is_empty() || !state.tiles.contains_key(id) {
        return state.clone();
    }
    let snapshot = state.quarter_snapshot.clone().unwrap_or_else(|| capture_quarter_snapshot(state));
    let Some(home) = group_for_tile(state, id) else { return state.clone() };
    let ci = state.columns.iter().position(|column| column.id == home.0.id).unwrap_or(0);
    let gi = home.0.groups.iter().position(|group| group.id == home.1.id).unwrap_or(0);
    let mut columns = clone_quarter_columns(&state.columns);
    let mut source = columns[ci].clone();
    if gi >= source.groups.len() {
        return state.clone();
    }
    let group = source.groups.remove(gi);
    let left = quadrant.left();
    let top = quadrant.top();
    let target_index = if left { 0 } else { columns.len() };

    let mut target: Column;
    if ci == if left { 0 } else { state.columns.len() - 1 } {
        target = source.clone();
    } else {
        columns.remove(ci);
        target = if source.groups.is_empty() && !columns.is_empty() {
            source.clone()
        } else {
            make_column(&next_column_id(&columns), &columns, vec![], None)
        };
        columns.insert(target_index.min(columns.len()), target.clone());
    }
    let at = if top { 0 } else { target.groups.len() };
    target.groups.insert(at, group.clone());

    if target.groups.len() < 2 {
        let target_at = columns.iter().position(|column| column.id == target.id);
        let other_index = columns.iter().enumerate().find(|(index, column)| {
            Some(*index) != target_at && !column.groups.is_empty()
        }).map(|(index, _)| index);
        if let Some(other_index) = other_index {
            let partner = columns[other_index].groups.remove(0);
            target.groups.insert(if top { target.groups.len() } else { 0 }, partner);
            if columns[other_index].groups.is_empty() {
                columns.remove(other_index);
            }
        }
    }
    let stack_at = target.groups.iter().position(|candidate| candidate.id == group.id).unwrap_or(0);
    target.heights = Some(split_heights_at(target.heights.as_ref(), target.groups.len() - 1, stack_at));
    target.split = 0.5;
    target.width = ColumnWidth::Half;
    let final_index = columns.iter().position(|column| column.id == target.id).unwrap_or(0);
    columns[final_index] = target.clone();
    let neighbour_index = final_index as i64 + if left { 1 } else { -1 };
    if neighbour_index >= 0 && neighbour_index < columns.len() as i64 {
        columns[neighbour_index as usize].width = ColumnWidth::Half;
    }
    let focus_in_group = state
        .focused_tile_id
        .as_ref()
        .filter(|focus| group.tab_ids.contains(focus))
        .cloned()
        .unwrap_or_else(|| group.active_tab_id.clone());

    let mut next = state.clone();
    next.columns = reconcile_heights(&state.columns, prune_empty_groups(columns));
    next.focused_tile_id = Some(if group.tab_ids.contains(&focus_in_group) { focus_in_group } else { id.to_owned() });
    next.active_group_id = Some(group.id);
    next.quarter = Some(QuarterMarker { tile_id: id.to_owned(), quadrant });
    next.quarter_snapshot = Some(snapshot);
    next
}

/// `JSON.stringify` emits integral finite numbers without a `.0`, while serde
/// renders every `f64` with one. Pin the persisted bytes to the web by using a
/// JSON integer whenever the value has no fractional part.
fn json_number(value: f64) -> Value {
    if value.is_finite()
        && value.fract() == 0.0
        && value >= i64::MIN as f64
        && value <= i64::MAX as f64
    {
        Value::Number(serde_json::Number::from(value as i64))
    } else {
        serde_json::Number::from_f64(value).map_or(Value::Null, Value::Number)
    }
}

fn json_object(fields: Vec<(&str, Value)>) -> Value {
    // serde_json's `preserve_order` map keeps this insertion order.
    let mut object = serde_json::Map::new();
    for (key, value) in fields {
        object.insert(key.to_owned(), value);
    }
    Value::Object(object)
}

fn serialized_groups(groups: &[TabGroup]) -> Value {
    Value::Array(
        groups
            .iter()
            .map(|group| {
                json_object(vec![
                    ("id", Value::String(group.id.clone())),
                    ("tabIds", Value::Array(group.tab_ids.iter().map(|id| Value::String(id.clone())).collect())),
                    ("activeTabId", Value::String(group.active_tab_id.clone())),
                ])
            })
            .collect(),
    )
}

fn serialized_rows(rows: &[crate::grid::GridRow]) -> Value {
    Value::Array(
        rows.iter()
            .map(|row| {
                let mut fields = vec![("id", Value::String(row.id.clone()))];
                if row.scratch == Some(true) {
                    fields.push(("scratch", Value::Bool(true)));
                }
                json_object(fields)
            })
            .collect(),
    )
}

fn serialized_columns(columns: &[Column]) -> Value {
    Value::Array(
        columns
            .iter()
            .map(|column| {
                let mut fields = vec![
                    ("id", Value::String(column.id.clone())),
                    ("width", Value::String(column.width.as_str().to_owned())),
                    ("groups", serialized_groups(&column.groups)),
                    ("split", json_number(column.split)),
                ];
                // Web writes `heights` whenever it is an array, including `[]`.
                if let Some(heights) = &column.heights {
                    fields.push((
                        "heights",
                        Value::Array(heights.iter().map(|height| json_number(*height)).collect()),
                    ));
                }
                if let Some(width) = column.px_width.filter(|width| width.is_finite()) {
                    fields.push(("pxWidth", json_number(width)));
                }
                fields.push(("rowId", Value::String(row_id_of_column(Some(column)))));
                json_object(fields)
            })
            .collect(),
    )
}

fn serialized_tile(tile: &TileRef) -> Value {
    // Web builds `{ id, kind, subjectId, title }` first, then adds the optional
    // `fileId`, `chatId` and `state` keys in that order.
    let mut fields = vec![
        ("id", Value::String(tile.id.clone())),
        ("kind", Value::String(tile.kind.as_str().to_owned())),
        ("subjectId", Value::String(tile.subject_id.clone())),
        ("title", Value::String(tile.title.clone())),
    ];
    if let Some(file_id) = &tile.file_id {
        fields.push(("fileId", Value::String(file_id.clone())));
    }
    if let Some(chat_id) = &tile.chat_id {
        fields.push(("chatId", Value::String(chat_id.clone())));
    }
    if let Some(state) = &tile.state {
        fields.push((
            "state",
            Value::Object(state.iter().map(|(key, value)| (key.clone(), value.clone())).collect()),
        ));
    }
    json_object(fields)
}

/// Deterministic JSON with the web's key order: column fields in a fixed order,
/// tiles sorted by id, integral numbers without a `.0` suffix.
pub fn serialize_study_space(state: &StudySpaceState) -> String {
    let absorbed = absorb_empty_columns(&state.columns, &[]);
    let sorted: BTreeMap<&str, &TileRef> = state.tiles.iter().map(|(id, tile)| (id.as_str(), tile)).collect();
    let tiles = Value::Object(
        sorted
            .into_iter()
            .map(|(id, tile)| (id.to_owned(), serialized_tile(tile)))
            .collect(),
    );
    let mut fields = vec![
        ("columns", serialized_columns(&absorbed)),
        ("rows", serialized_rows(&rows_of(state))),
        ("tiles", tiles),
        ("focusedTileId", state.focused_tile_id.clone().map_or(Value::Null, Value::String)),
    ];
    // Web omits a falsy (empty) activeGroupId.
    if let Some(active) = state.active_group_id.as_ref().filter(|id| !id.is_empty()) {
        fields.push(("activeGroupId", Value::String(active.clone())));
    }
    fields.push(("filesWidth", json_number(state.files_width)));
    fields.push(("filesCollapsed", Value::Bool(state.files_collapsed)));
    fields.push(("overviewOpen", Value::Bool(state.overview_open)));
    if let Some(marker) = state.quarter.as_ref().filter(|marker| {
        Quarter::is_quarter(marker.quadrant.as_str()) && state.tiles.contains_key(&marker.tile_id)
    }) {
        fields.push((
            "quarter",
            json_object(vec![
                ("tileId", Value::String(marker.tile_id.clone())),
                ("quadrant", Value::String(marker.quadrant.as_str().to_owned())),
            ]),
        ));
    }
    if let Some(snapshot) = &state.quarter_snapshot {
        let mut snapshot_fields = vec![("columns", serialized_columns(&snapshot.columns))];
        if let Some(rows) = &snapshot.rows {
            snapshot_fields.push(("rows", serialized_rows(rows)));
        }
        snapshot_fields.push((
            "focusedTileId",
            snapshot.focused_tile_id.clone().map_or(Value::Null, Value::String),
        ));
        if let Some(active) = snapshot.active_group_id.as_ref().filter(|id| !id.is_empty()) {
            snapshot_fields.push(("activeGroupId", Value::String(active.clone())));
        }
        fields.push(("quarterSnapshot", json_object(snapshot_fields)));
    }
    serde_json::to_string(&json_object(fields)).unwrap_or_else(|_| "{}".to_owned())
}

fn as_record(value: &Value) -> Option<&serde_json::Map<String, Value>> {
    value.as_object()
}

fn parse_groups(value: Option<&Value>, used_ids: &mut BTreeSet<String>, tiles: &TileMap) -> Vec<TabGroup> {
    let mut groups = Vec::new();
    let Some(values) = value.and_then(Value::as_array) else { return groups };
    for entry in values {
        let Some(record) = as_record(entry) else { continue };
        let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
        if id.is_empty() || used_ids.contains(id) {
            continue;
        }
        let mut tab_ids = Vec::new();
        if let Some(raw_ids) = record.get("tabIds").and_then(Value::as_array) {
            for candidate in raw_ids {
                let Some(candidate) = candidate.as_str() else { continue };
                if tab_ids.iter().any(|tab| tab == candidate) || !tiles.contains_key(candidate) {
                    continue;
                }
                tab_ids.push(candidate.to_owned());
            }
        }
        if tab_ids.is_empty() {
            continue;
        }
        let active = record
            .get("activeTabId")
            .and_then(Value::as_str)
            .filter(|active| tab_ids.iter().any(|tab| tab == active))
            .unwrap_or(&tab_ids[0])
            .to_owned();
        used_ids.insert(id.to_owned());
        groups.push(TabGroup { id: id.to_owned(), tab_ids, active_tab_id: active });
    }
    groups
}

fn parse_quarter_marker(value: Option<&Value>, tiles: &TileMap) -> Option<QuarterMarker> {
    let record = as_record(value?)?;
    let quadrant = Quarter::parse(record.get("quadrant")?.as_str()?)?;
    let tile_id = record.get("tileId")?.as_str()?.to_owned();
    if !tiles.contains_key(&tile_id) {
        return None;
    }
    Some(QuarterMarker { tile_id, quadrant })
}

fn parse_quarter_snapshot(value: Option<&Value>, _tiles: &TileMap, rows: &[crate::grid::GridRow]) -> Option<QuarterSnapshot> {
    let record = as_record(value?)?;
    let columns_value = record.get("columns")?.as_array()?;
    let mut payload = serde_json::Map::new();
    payload.insert("columns".to_owned(), Value::Array(columns_value.clone()));
    // Web: `Array.isArray(record.rows) ? record.rows : rows`. A present but
    // corrupt `rows: null` / object must keep the live rows, not collapse the
    // snapshot onto the base row.
    let saved_rows = record
        .get("rows")
        .filter(|value| value.is_array())
        .cloned()
        .unwrap_or_else(|| serde_json::to_value(rows).unwrap_or(Value::Null));
    payload.insert("rows".to_owned(), saved_rows);
    payload.insert(
        "focusedTileId".to_owned(),
        record.get("focusedTileId").cloned().unwrap_or(Value::Null),
    );
    if let Some(active) = record.get("activeGroupId").and_then(Value::as_str) {
        payload.insert("activeGroupId".to_owned(), Value::String(active.to_owned()));
    }
    payload.insert("filesWidth".to_owned(), Value::from(FILES_DEFAULT_WIDTH));
    payload.insert(
        "tiles".to_owned(),
        serde_json::to_value(_tiles).ok()?,
    );
    let encoded = serde_json::to_string(&Value::Object(payload)).ok()?;
    let parsed = parse_study_space(Some(&encoded));
    if parsed.columns.is_empty() {
        return None;
    }
    Some(QuarterSnapshot {
        columns: parsed.columns,
        rows: parsed.rows,
        focused_tile_id: parsed.focused_tile_id,
        active_group_id: parsed.active_group_id,
    })
}

/// Defensive parse + repair. Never throws: duplicates keep the first id, bad
/// widths become `full`, bad splits are clamped, orphan tiles join the last
/// group and references to missing tiles are dropped.
pub fn parse_study_space(raw: Option<&str>) -> StudySpaceState {
    let fallback = empty_study_space();
    let Some(raw) = raw else { return fallback };
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else { return fallback };
    let Some(root) = as_record(&parsed) else { return fallback };

    // Object.values/Object.keys order must survive repair: orphan ids that are
    // not alphabetical keep their recorded tab order, just like the web.
    let mut tiles: TileMap = TileMap::new();
    let raw_tiles = root.get("tiles").and_then(|value| {
        if value.is_object() {
            value.as_object().map(|map| map.values().cloned().collect::<Vec<Value>>())
        } else {
            value.as_array().cloned()
        }
    }).unwrap_or_default();
    for value in &raw_tiles {
        let Some(record) = as_record(value) else { continue };
        let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
        if id.is_empty() || tiles.contains_key(id) {
            continue;
        }
        let Ok(kind) = serde_json::from_value::<TileKind>(record.get("kind").cloned().unwrap_or(Value::Null)) else { continue };
        if !is_tile_kind(kind.as_str()) {
            continue;
        }
        let Some(subject_id) = record.get("subjectId").and_then(Value::as_str) else { continue };
        if subject_id.is_empty() {
            continue;
        }
        let Some(title) = record.get("title").and_then(Value::as_str) else { continue };
        if title.is_empty() {
            continue;
        }
        let file_id = record.get("fileId").and_then(Value::as_str).filter(|id| !id.is_empty()).map(str::to_owned);
        let chat_id = record.get("chatId").and_then(Value::as_str).filter(|id| !id.is_empty()).map(str::to_owned);
        let state = record.get("state").and_then(|value| {
            let object = value.as_object()?;
            Some(object.iter().map(|(key, value)| (key.clone(), value.clone())).collect::<TileState>())
        });
        tiles.insert(id.to_owned(), TileRef {
            id: id.to_owned(),
            kind,
            subject_id: subject_id.to_owned(),
            file_id,
            chat_id,
            title: title.to_owned(),
            state,
        });
    }

    let mut row_ids = BTreeSet::new();
    let mut rows: Vec<crate::grid::GridRow> = Vec::new();
    if let Some(values) = root.get("rows").and_then(Value::as_array) {
        for value in values {
            let Some(record) = as_record(value) else { continue };
            let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
            if id.is_empty() || !row_ids.insert(id.to_owned()) {
                continue;
            }
            rows.push(if record.get("scratch") == Some(&Value::Bool(true)) {
                crate::grid::GridRow::scratch(id)
            } else {
                crate::grid::GridRow::new(id)
            });
        }
    }
    if rows.is_empty() {
        rows.push(crate::grid::GridRow::new(BASE_ROW_ID));
    }

    let mut columns: Vec<Column> = Vec::new();
    let mut column_ids = BTreeSet::new();
    let mut group_ids = BTreeSet::new();
    let raw_columns = root.get("columns").and_then(Value::as_array).cloned().unwrap_or_default();
    for value in &raw_columns {
        let Some(record) = as_record(value) else { continue };
        let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
        if id.is_empty() || !column_ids.insert(id.to_owned()) {
            continue;
        }
        let mut groups = parse_groups(record.get("groups"), &mut group_ids, &tiles);
        if groups.is_empty() {
            if let Some(legacy) = record.get("tileIds").and_then(Value::as_array) {
                groups = Vec::new();
                for candidate in legacy {
                    let Some(candidate) = candidate.as_str() else { continue };
                    if !tiles.contains_key(candidate) || groups.iter().any(|group| group.tab_ids.iter().any(|tab| tab == candidate)) {
                        continue;
                    }
                    let mut group_id = format!("g-{candidate}");
                    if group_ids.contains(&group_id) {
                        let mut suffix = 2;
                        while group_ids.contains(&format!("{group_id}-{suffix}")) {
                            suffix += 1;
                        }
                        group_id = format!("{group_id}-{suffix}");
                    }
                    group_ids.insert(group_id.clone());
                    groups.push(make_group(vec![candidate.to_owned()], Some(group_id)));
                }
            }
        }
        let heights = record
            .get("heights")
            .and_then(Value::as_array)
            .and_then(|values| clamp_group_heights(values, Some(groups.len())));
        let widths: Vec<Value> = COLUMN_FRACTIONS.iter().map(|(name, _)| Value::String((*name).to_owned())).collect();
        let _ = widths;
        let width = record
            .get("width")
            .and_then(Value::as_str)
            .and_then(|value| match value {
                "third" => Some(ColumnWidth::Third),
                "half" => Some(ColumnWidth::Half),
                "twothirds" => Some(ColumnWidth::Twothirds),
                "full" => Some(ColumnWidth::Full),
                _ => None,
            })
            .unwrap_or(ColumnWidth::Full);
        let split = record
            .get("split")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite())
            .map_or(0.5, clamp_split);
        let px_width = record
            .get("pxWidth")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && *value >= COLUMN_MIN_WIDTH);
        let row_id = record
            .get("rowId")
            .and_then(Value::as_str)
            .filter(|row| !row.is_empty() && rows.iter().any(|candidate| &candidate.id == row))
            .unwrap_or(&rows[0].id)
            .to_owned();
        columns.push(Column {
            id: id.to_owned(),
            width,
            groups,
            split,
            heights,
            px_width,
            row_id: Some(row_id),
        });
    }
    if columns.is_empty() {
        columns.push(make_column("col-1", &columns, vec![], Some(&rows[0].id)));
    }
    // Only persist a complete, floored height set for a stacked column.
    for column in &mut columns {
        let count = column.groups.len();
        let valid = column.heights.as_ref().is_some_and(|heights| {
            heights.len() == count && count > 0 && heights.iter().all(|height| *height >= GROUP_MIN_HEIGHT)
        });
        if !valid {
            column.heights = None;
        }
    }

    let mut carried_ids: Vec<String> = Vec::new();
    let mut float_active_tab_ids: Vec<String> = Vec::new();
    if let Some(floating) = root.get("floating").and_then(Value::as_object) {
        let mut seen = BTreeSet::new();
        for (id, value) in floating {
            let record = as_record(value);
            let mut ids = vec![id.clone()];
            if let Some(tabs) = record.and_then(|record| record.get("tabIds")).and_then(Value::as_array) {
                for candidate in tabs {
                    if let Some(candidate) = candidate.as_str() {
                        ids.push(candidate.to_owned());
                    }
                }
            }
            for candidate in ids {
                if !tiles.contains_key(&candidate) || !seen.insert(candidate.clone()) {
                    continue;
                }
                carried_ids.push(candidate);
            }
            if let Some(active) = record.and_then(|record| record.get("activeTabId")).and_then(Value::as_str) {
                float_active_tab_ids.push(active.to_owned());
            }
        }
    }
    let carried: BTreeSet<String> = carried_ids.iter().cloned().collect();

    let mut placed = BTreeSet::new();
    for column in &mut columns {
        column.groups = column
            .groups
            .iter()
            .map(|group| TabGroup {
                tab_ids: group.tab_ids.iter().filter(|id| placed.insert((*id).clone())).cloned().collect(),
                ..group.clone()
            })
            .filter(|group| !group.tab_ids.is_empty())
            .collect();
        for group in &mut column.groups {
            if !group.tab_ids.contains(&group.active_tab_id) {
                group.active_tab_id = group.tab_ids[0].clone();
            }
        }
    }
    for id in tiles.keys() {
        if placed.contains(id) || carried.contains(id) {
            continue;
        }
        let last = columns.last_mut().unwrap();
        if last.groups.is_empty() {
            let new_id = next_group_id(&last.groups);
            last.groups.push(make_group(vec![], Some(new_id)));
        }
        let group = last.groups.last_mut().unwrap();
        group.tab_ids.push(id.clone());
        placed.insert(id.clone());
    }
    let migrated: Vec<String> = carried_ids.into_iter().filter(|id| !placed.contains(id)).collect();
    if !migrated.is_empty() {
        let new_id = next_column_id(&columns);
        let mut column = make_column(&new_id, &columns, migrated.clone(), Some(&rows[0].id));
        let focused = root.get("focusedTileId").and_then(Value::as_str).map(str::to_owned);
        let active = focused
            .as_ref()
            .filter(|focus| float_active_tab_ids.contains(focus) && migrated.contains(focus))
            .cloned()
            .or_else(|| float_active_tab_ids.iter().find(|id| migrated.contains(id)).cloned());
        if let Some(active) = active {
            column.groups[0].active_tab_id = active;
        }
        columns.push(column);
    }

    let focused = root
        .get("focusedTileId")
        .and_then(Value::as_str)
        .filter(|id| tiles.contains_key(*id))
        .map(str::to_owned);
    let active_group_id = root
        .get("activeGroupId")
        .and_then(Value::as_str)
        .filter(|id| columns.iter().any(|column| column.groups.iter().any(|group| &group.id == id)))
        .map(str::to_owned);
    let files_width = root
        .get("filesWidth")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
        .map_or(FILES_DEFAULT_WIDTH, |value| clamp(value.round(), FILES_MIN_WIDTH, FILES_MAX_WIDTH));
    let quarter = parse_quarter_marker(root.get("quarter"), &tiles);
    let quarter_snapshot = parse_quarter_snapshot(root.get("quarterSnapshot"), &tiles, &rows);
    let absorbed = absorb_empty_columns(&columns, &[]);
    StudySpaceState {
        columns: absorbed.into_iter().map(|column| Column { row_id: Some(row_id_of_column(Some(&column))), ..column }).collect(),
        rows: Some(rows),
        tiles,
        focused_tile_id: focused,
        active_group_id,
        files_width,
        files_collapsed: root.get("filesCollapsed").and_then(Value::as_bool).unwrap_or(false),
        overview_open: root.get("overviewOpen").and_then(Value::as_bool).unwrap_or(false),
        fullscreen_tile_id: None,
        quarter,
        quarter_snapshot,
        pane: None,
        size_cycle: None,
        floating: None,
    }
}

/// In-memory storage seam mirroring the web's `Storage` port.
pub trait TileStorage {
    fn get_item(&self, key: &str) -> Option<String>;
    fn set_item(&self, key: &str, value: &str);
}

#[derive(Default)]
pub struct MemoryStorage(std::cell::RefCell<BTreeMap<String, String>>);

impl TileStorage for MemoryStorage {
    fn get_item(&self, key: &str) -> Option<String> {
        self.0.borrow().get(key).cloned()
    }
    fn set_item(&self, key: &str, value: &str) {
        self.0.borrow_mut().insert(key.to_owned(), value.to_owned());
    }
}

pub fn read_study_space(raw: Option<&str>, storage: Option<&dyn TileStorage>) -> StudySpaceState {
    let stored = raw.map(str::to_owned).or_else(|| storage.and_then(|storage| storage.get_item(STUDY_SPACE_STORAGE_KEY)));
    parse_study_space(stored.as_deref())
}

pub fn write_study_space(state: &StudySpaceState, storage: Option<&dyn TileStorage>) {
    if let Some(storage) = storage {
        storage.set_item(STUDY_SPACE_STORAGE_KEY, &serialize_study_space(state));
    }
}

/// One compact context entry per open tile, in reading order.
pub fn visible_context(state: &StudySpaceState) -> Vec<VisibleContextEntry> {
    let mut out = Vec::new();
    for id in reading_order(state) {
        let Some(tile) = state.tiles.get(&id) else { continue };
        out.push(VisibleContextEntry {
            kind: tile.kind,
            file_id: tile.file_id.clone().filter(|id| !id.is_empty()),
            title: tile.title.clone(),
            page: tile.positive_page(),
        });
    }
    out
}

#[cfg(test)]
mod self_checks {
    use super::*;

    #[test]
    fn open_fill_root_and_round_trip() {
        let empty = empty_study_space();
        let first = apply(&empty, StudySpaceAction::Open { tile: crate::kinds::tile("a"), opts: None });
        assert_eq!(column_tile_ids(&first.columns[0]), vec!["a"]);
        assert_eq!(first.focused_tile_id.as_deref(), Some("a"));
        let bytes = serialize_study_space(&first);
        let restored = parse_study_space(Some(&bytes));
        assert_eq!(column_tile_ids(&restored.columns[0]), vec!["a"]);
        assert_eq!(serialize_study_space(&restored), bytes);
    }

    #[test]
    fn chat_gets_its_own_column_and_quarter_restores() {
        let empty = empty_study_space();
        let chat = TileRef { kind: TileKind::Chat, ..crate::kinds::tile("c") };
        let opened = apply(&empty, StudySpaceAction::Open { tile: chat, opts: None });
        assert_eq!(opened.columns.len(), 1);
        let second = apply(&opened, StudySpaceAction::Open { tile: crate::kinds::tile("n"), opts: None });
        // The first chat fills the empty root column; a later tile joins its group.
        assert_eq!(second.columns.len(), 1);
        let quartered = apply(&second, StudySpaceAction::SetQuarter { id: "n".to_owned(), quadrant: Quarter::Br });
        assert_eq!(quartered.quarter.as_ref().unwrap().quadrant, Quarter::Br);
        assert!(quartered.quarter_snapshot.is_some());
        let placed: Vec<String> = quartered.columns.iter().flat_map(column_tile_ids).collect();
        assert_eq!(placed, vec!["c", "n"]);
        assert!(quartered.columns.iter().any(|column| column.width == ColumnWidth::Half));
        let restored = apply(&quartered, StudySpaceAction::RestoreQuarter);
        assert_eq!(restored.columns.len(), 1);
        assert!(restored.quarter_snapshot.is_none());
    }

    #[test]
    fn group_height_divider_preserves_pair_sum() {
        let heights = vec![480.0, 480.0];
        let next = resize_group_heights(&heights, 0.0, 600.0);
        assert_eq!(next, vec![600.0, 360.0]);
    }
}
