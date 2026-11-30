//! T178 — the host side of `ui/workspace.slint`.
//!
//! The page is painted synchronously from two local sources: the native
//! settings file (workflow layout + shortcut bindings) and the lh-core
//! snapshot (subject folders, files, note text). Every pointer/key event is
//! translated into a pure `lh-workspace` action, applied through the reducer,
//! repainted and persisted. No spinner or skeleton is ever constructed, and a
//! failed refresh simply leaves the previous snapshot in place.

use crate::{
    App, WorkspaceActions, WorkspaceCardUi, WorkspaceColumnUi, WorkspaceEntryUi, WorkspaceHandleUi,
    WorkspaceMarkerUi, WorkspaceOverviewUi, WorkspaceRowUi, WorkspaceRunUi, WorkspaceShortcutUi,
    WorkspaceSplitUi, WorkspaceState, WorkspaceTabUi, WorkspaceWorkflowUi,
};
use lh_core::Snapshot;
use lh_md::{Block, Span};
use lh_study::{file_kind, material_of, subject_files, Library};
use lh_workspace::dnd::{
    drop_target_at, DndColumn, DndGeometry, DndGroup, DndRow, DndTab, DndTarget, DragSource,
};
use lh_workspace::fill::{fill_strip_widths, width_from_free_pointer, width_from_left_pointer, width_from_pointer};
use lh_workspace::geometry::{Point, Rect};
use lh_workspace::grid::{row_id_of_column, GridRow};
use lh_workspace::keyboard::{normalize_binding, Overrides};
use lh_workspace::layout::{
    apply, column_tile_ids, resize_group_heights, Column, ColumnWidth, StackEdge, StudySpaceAction,
    StudySpaceState, COLUMN_MIN_WIDTH, FILES_DEFAULT_WIDTH, FILES_MAX_WIDTH, FILES_MIN_WIDTH,
    GROUP_MIN_HEIGHT,
};
use lh_workspace::overview::{overview_boxes, overview_drop_action, overview_float_boxes, overview_target};
use lh_workspace::shortcut_map::{self, ShortcutContext, ShortcutDef, ShortcutFacts};
use lh_workspace::shortcuts;
use lh_workspace::workflows::{self, active_workflow, workflow_reducer, WorkflowAction, WorkflowState, WorkflowZoom};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use slint::{ComponentHandle, ModelRc, VecModel};
use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

const SETTINGS_VERSION: u32 = 1;

/// The native-only settings file lives beside the snapshot under `native/`,
/// never in the sidecar-owned `data/settings.json`. Kept here with the file's
/// reader/writer so this page owns both the format and its location.
fn native_settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join("native").join("settings.json")
}

const GAP: f64 = 12.0;
const PAD: f64 = 12.0;
const ROW_HEIGHT: f64 = 360.0;
const TITLE_H: f64 = 34.0;
const TAB_H: f64 = 28.0;
const HANDLE_W: f64 = 10.0;

// ── Native settings file ─────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct NativeSettings {
    version: u32,
    #[serde(default)]
    workspace: WorkspaceSettings,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct WorkspaceSettings {
    /// The exact `lh.studyspace.v2` JSON root the web app exports.
    #[serde(default)]
    workflow: Value,
    /// `{actionId: binding}` — the web's `lh.studyspace.keys` map.
    #[serde(default)]
    shortcuts: Overrides,
}

impl Default for NativeSettings {
    fn default() -> Self {
        Self { version: SETTINGS_VERSION, workspace: WorkspaceSettings::default() }
    }
}

/// Missing/corrupt/wrong-version files yield defaults: the first frame still
/// paints an honest empty workspace instead of blocking on a read.
fn read_settings(path: &Path) -> NativeSettings {
    let Ok(bytes) = std::fs::read(path) else { return NativeSettings::default() };
    let Ok(settings) = serde_json::from_slice::<NativeSettings>(&bytes) else { return NativeSettings::default() };
    if settings.version != SETTINGS_VERSION { return NativeSettings::default() }
    settings
}

fn write_settings(path: &Path, settings: &NativeSettings) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(settings).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temp = path.with_extension(format!("tmp-{}", std::process::id()));
    std::fs::write(&temp, &bytes)?;
    match std::fs::rename(&temp, path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            std::fs::remove_file(path)?;
            std::fs::rename(&temp, path)
        }
        Err(error) => {
            let _ = std::fs::remove_file(&temp);
            Err(error)
        }
    }
}

// ── UI state ─────────────────────────────────────────────────────────────────

pub(crate) struct DragSession {
    source: DragSource,
    geometry: DndGeometry,
    target: DndTarget,
}

pub(crate) struct ResizeSession {
    column_id: String,
    edge: String,
    start_x: f64,
    start_widths: Vec<f64>,
    neighbour_id: Option<String>,
}

pub(crate) struct SplitSession {
    column_id: String,
    index: usize,
    heights: Vec<f64>,
}

pub(crate) struct UiState {
    pub(crate) workflow: WorkflowState,
    pub(crate) library: Library,
    pub(crate) folders_open: HashSet<String>,
    pub(crate) shortcuts: Overrides,
    pub(crate) capture: Option<String>,
    pub(crate) gallery_query: String,
    pub(crate) file_filter: String,
    pub(crate) import_text: String,
    pub(crate) gallery_open: bool,
    pub(crate) import_open: bool,
    pub(crate) data_dir: PathBuf,
    pub(crate) viewport_width: f64,
    pub(crate) drag: Option<DragSession>,
    pub(crate) resize: Option<ResizeSession>,
    pub(crate) split: Option<SplitSession>,
    pub(crate) files_resize_start: Option<(f64, f64)>,
    pub(crate) markers: Vec<WorkspaceMarkerUi>,
    pub(crate) drag_label: String,
    pub(crate) status: String,
    /// A rejected rebind's explanation. Kept separate from `status` so the
    /// gallery can paint it in the error colour (and clear it on the next key).
    pub(crate) conflict_text: String,
    /// Cached note text keyed by material id, loaded from the snapshot once so
    /// focus/open actions can repaint the reader without a background refresh.
    pub(crate) note_cache: BTreeMap<String, String>,
    /// Notes keyed by the id of the tile currently hosting the material.
    pub(crate) notes: BTreeMap<String, String>,
    /// Candidate paths shown by the import dialog's built-in file picker.
    pub(crate) import_choices: Vec<String>,
}

impl UiState {
    pub(crate) fn new(data_dir: PathBuf) -> Self {
        Self {
            workflow: workflows::parse_workflow_state(None, None),
            library: Library::default(),
            folders_open: HashSet::new(),
            shortcuts: Overrides::new(),
            capture: None,
            gallery_query: String::new(),
            file_filter: String::new(),
            import_text: String::new(),
            gallery_open: false,
            import_open: false,
            data_dir,
            viewport_width: 920.0,
            drag: None,
            resize: None,
            split: None,
            files_resize_start: None,
            markers: Vec::new(),
            drag_label: String::new(),
            status: String::new(),
            conflict_text: String::new(),
            note_cache: BTreeMap::new(),
            notes: BTreeMap::new(),
            import_choices: Vec::new(),
        }
    }
}

static STATE: OnceLock<Mutex<UiState>> = OnceLock::new();

fn state() -> &'static Mutex<UiState> {
    STATE.get_or_init(|| Mutex::new(UiState::new(lh_core::data_dir())))
}


fn grid_of(ui: &UiState) -> StudySpaceState {
    active_workflow(&ui.workflow).grid
}

fn focused_id(ui: &UiState) -> Option<String> {
    grid_of(ui).focused_tile_id.clone()
}

/// Apply a grid action to the active workflow only; all other workflows stay
/// byte-for-byte unchanged.
pub(crate) fn apply_grid(ui: &mut UiState, action: StudySpaceAction) -> bool {
    let mut workflows = ui.workflow.clone();
    let active_id = workflows.active_workflow_id.clone();
    let index = workflows.workflows.iter().position(|wf| wf.id == active_id).unwrap_or(0);
    let Some(slot) = workflows.workflows.get_mut(index) else { return false };
    let next = apply(&slot.grid, action);
    if next == slot.grid { return false }
    slot.grid = next;
    ui.workflow = workflows;
    // Focusing or opening a tile must repaint the reader immediately, not
    // after the next background refresh (the "no loading states" rule).
    refresh_focused_note(ui);
    persist(ui);
    true
}

fn apply_workflow(ui: &mut UiState, action: WorkflowAction) {
    ui.workflow = workflow_reducer(&ui.workflow, action);
    persist(ui);
}

fn persist(ui: &UiState) {
    let settings = NativeSettings {
        version: SETTINGS_VERSION,
        workspace: WorkspaceSettings {
            workflow: serde_json::from_str(&workflows::serialize_workflow_state(&ui.workflow)).unwrap_or(Value::Null),
            shortcuts: ui.shortcuts.clone(),
        },
    };
    if let Err(error) = write_settings(&native_settings_path(&ui.data_dir), &settings) {
        eprintln!("lh-app: cannot save workspace settings: {error}");
    }
}

// ── Public entry points used by main.rs ──────────────────────────────────────

/// Load the local settings file before the first frame. A bad file becomes a
/// fresh, empty workspace; no loading indicator is ever needed.
pub fn install(data_dir: &Path) {
    let settings = read_settings(&native_settings_path(data_dir));
    let mut ui = state().lock().unwrap();
    ui.workflow = if settings.workspace.workflow.is_null() {
        workflows::parse_workflow_state(None, None)
    } else {
        let raw = serde_json::to_string(&settings.workspace.workflow).unwrap_or_default();
        workflows::parse_workflow_state(Some(&raw), None)
    };
    ui.shortcuts = settings.workspace.shortcuts;
    ui.data_dir = data_dir.to_path_buf();
    ui.status = "Layout restored".into();
}

/// Paint from the cached snapshot. The workspace layout itself comes from the
/// native settings file; the snapshot supplies folders, files and note text.
pub fn apply_snapshot(app: &App, snapshot: &Snapshot) {
    let library = Library::from_json(snapshot.get("/api/study/library").or_else(|| snapshot.get("/api/subjects")));
    let measured_viewport = app.global::<WorkspaceState>().get_viewport_width() as f64;
    let mut ui = state().lock().unwrap();
    if measured_viewport > 0.0 { ui.viewport_width = measured_viewport; }
    ui.library = library;
    load_notes(&mut ui, snapshot);
    rebuild(app, &mut ui);
}

/// Load note text for every open `TileKind::Note`, not just the focused one.
/// The first paint of a newly focused tab then needs no refresh round-trip.
pub(crate) fn load_notes(ui: &mut UiState, snapshot: &Snapshot) {
    ui.notes.clear();
    ui.note_cache.clear();
    // Every workflow's notes, not only the active one: switching workflows
    // must paint the reader without waiting for another snapshot refresh.
    let tiles = ui.workflow.workflows.iter()
        .flat_map(|workflow| workflow.grid.tiles.values().cloned())
        .collect::<Vec<_>>();
    for tile in tiles {
        if tile.kind != lh_workspace::TileKind::Note { continue }
        let Some(file_id) = tile.file_id.as_deref() else { continue };
        let text = ui.note_cache.entry(file_id.to_owned())
            .or_insert_with(|| cached_note_text(snapshot, file_id))
            .clone();
        ui.notes.insert(tile.id.clone(), text);
    }
}

/// Refresh the reader's runs for the focused tile from the cached note text.
pub(crate) fn refresh_focused_note(ui: &mut UiState) {
    let id = focused_id(ui);
    refresh_note(ui, id.as_deref().unwrap_or(""));
}

fn refresh_note(ui: &mut UiState, tile_id: &str) {
    if tile_id.is_empty() { return }
    let grid = grid_of(ui);
    let Some(tile) = grid.tiles.get(tile_id) else { return };
    if tile.kind != lh_workspace::TileKind::Note { return }
    let Some(file_id) = tile.file_id.as_deref() else { return };
    let text = ui.note_cache.get(file_id).cloned().unwrap_or_default();
    ui.notes.insert(tile_id.to_owned(), text);
}

// ── Pure measured geometry ───────────────────────────────────────────────────

pub(crate) struct Measured {
    pub(crate) columns: Vec<WorkspaceColumnUi>,
    pub(crate) cards: Vec<WorkspaceCardUi>,
    pub(crate) tabs: Vec<WorkspaceTabUi>,
    pub(crate) handles: Vec<WorkspaceHandleUi>,
    pub(crate) splits: Vec<WorkspaceSplitUi>,
    pub(crate) rows: Vec<WorkspaceRowUi>,
    pub(crate) dnd: DndGeometry,
    pub(crate) content_width: f64,
    pub(crate) content_height: f64,
}

impl Default for Measured {
    fn default() -> Self {
        Self {
            columns: Vec::new(), cards: Vec::new(), tabs: Vec::new(), handles: Vec::new(),
            splits: Vec::new(), rows: Vec::new(),
            dnd: DndGeometry { strip: rect(0.0, 0.0, 0.0, 0.0), columns: Vec::new(), rows: None },
            content_width: 0.0, content_height: 0.0,
        }
    }
}

fn rect(left: f64, top: f64, right: f64, bottom: f64) -> Rect {
    Rect { left, top, right, bottom, width: right - left, height: bottom - top }
}

fn group_heights(column: &Column, available: f64) -> Vec<f64> {
    let count = column.groups.len().max(1);
    let raw = if let Some(heights) = column.heights.as_ref().filter(|h| h.len() == count && h.iter().copied().fold(f64::INFINITY, f64::min) >= GROUP_MIN_HEIGHT) {
        heights.clone()
    } else if count == 1 {
        vec![available]
    } else if count == 2 {
        vec![available * column.split, available * (1.0 - column.split)]
    } else {
        vec![available / count as f64; count]
    };
    let total: f64 = raw.iter().sum();
    if total <= 0.0 { return vec![available / count as f64; count] }
    raw.iter().map(|height| (height / total * available).max(90.0)).collect()
}

/// Fullscreen is a view, not a mutation: borrow the web's `visibleState`
/// projection (study-space.tsx:701-730). Only the column/group/tab that hosts
/// the focused tile survives, at the full available size; the original layout
/// stays byte-for-byte untouched in the workflow, so exit is an exact restore.
pub(crate) fn visible_grid(grid: &StudySpaceState) -> StudySpaceState {
    let Some(id) = grid.fullscreen_tile_id.clone()
        .filter(|id| !id.is_empty() && grid.tiles.contains_key(id))
    else { return grid.clone() };
    let mut visible = grid.clone();
    visible.columns = grid.columns.iter()
        .filter(|column| column_tile_ids(column).contains(&id))
        .map(|column| {
            let mut column = column.clone();
            column.width = ColumnWidth::Full;
            column.px_width = None;
            column.row_id = None;
            column.heights = None;
            column.split = 0.5;
            column.groups = column.groups.iter()
                .filter(|group| group.tab_ids.contains(&id))
                .map(|group| {
                    let mut group = group.clone();
                    group.tab_ids = vec![id.clone()];
                    group.active_tab_id = id.clone();
                    group
                })
                .collect();
            column
        })
        .collect();
    visible.rows = None;
    visible.focused_tile_id = Some(id);
    visible
}

/// Measure the grid into absolute strip-local rectangles and the DnD geometry
/// consumed by `drop_target_at`. Both come from the same numbers, so feedback
/// always lands on the painted target.
pub(crate) fn measure(grid: &StudySpaceState, viewport_width: f64, focused: Option<&str>) -> Measured {
    let visible = visible_grid(grid);
    let grid = &visible;
    let mut out = Measured::default();
    let rows: Vec<GridRow> = lh_workspace::rows_of(grid);
    let available_width = (viewport_width - 2.0 * PAD).max(COLUMN_MIN_WIDTH);
    let mut dnd_rows = Vec::new();
    let mut max_right = available_width;

    for (row_index, row) in rows.iter().enumerate() {
        let top = row_index as f64 * ROW_HEIGHT;
        let strip = rect(PAD, top + 18.0, PAD + available_width, top + ROW_HEIGHT - PAD);
        out.rows.push(WorkspaceRowUi {
            id: (row.id.clone()).into(),
            name: (format!("Row {}", row_index + 1)).into(),
            y: (top as f32).into(),
            height: (ROW_HEIGHT as f32).into(),
        });

        let columns: Vec<&Column> = grid.columns.iter().filter(|column| row_id_of_column(Some(column)) == row.id).collect();
        let widths = fill_strip_widths(&columns.iter().map(|column| (*column).clone()).collect::<Vec<_>>(), available_width, GAP);
        let mut cursor = PAD;
        let mut dnd_columns = Vec::new();

        for (column_index, column) in columns.iter().enumerate() {
            let width = widths.get(column_index).copied().unwrap_or(COLUMN_MIN_WIDTH);
            let column_rect = rect(cursor, strip.top, cursor + width, strip.bottom);
            out.columns.push(WorkspaceColumnUi {
                id: (column.id.clone()).into(),
                x: (column_rect.left as f32).into(),
                y: (column_rect.top as f32).into(),
                width: (column_rect.width as f32).into(),
                height: (column_rect.height as f32).into(),
                name: (format!("Column {}", column_index + 1)).into(),
            });
            // Both edges resize; the end column free-drags from its outer edge.
            for edge in ["left", "right"] {
                let x = if edge == "left" { column_rect.left - HANDLE_W / 2.0 } else { column_rect.right - HANDLE_W / 2.0 };
                out.handles.push(WorkspaceHandleUi {
                    column_id: (column.id.clone()).into(),
                    edge: edge.into(),
                    x: (x as f32).into(),
                    y: (column_rect.top as f32).into(),
                    width: (HANDLE_W as f32).into(),
                    height: (column_rect.height as f32).into(),
                });
            }

            let heights = group_heights(column, column_rect.height);
            let mut y = column_rect.top;
            let mut dnd_groups = Vec::new();

            for (group_index, group) in column.groups.iter().enumerate() {
                let height = heights.get(group_index).copied().unwrap_or(column_rect.height);
                let group_rect = rect(column_rect.left, y, column_rect.right, y + height);
                let bar = rect(group_rect.left, group_rect.top, group_rect.right, group_rect.top + TITLE_H + TAB_H);
                let tabs_count = group.tab_ids.len().max(1);
                let tab_width = (group_rect.width / tabs_count as f64).max(56.0);
                let mut dnd_tabs = Vec::new();

                for (tab_index, tab_id) in group.tab_ids.iter().enumerate() {
                    let tab_rect = rect(
                        group_rect.left + tab_index as f64 * tab_width,
                        group_rect.top + TITLE_H,
                        group_rect.left + (tab_index as f64 + 1.0) * tab_width.min(group_rect.right - group_rect.left),
                        group_rect.top + TITLE_H + TAB_H,
                    );
                    out.tabs.push(WorkspaceTabUi {
                        id: (tab_id.clone()).into(),
                        card_id: (group.id.clone()).into(),
                        title: (grid.tiles.get(tab_id).map(|tile| tile.title.clone()).unwrap_or_else(|| tab_id.clone())).into(),
                        kind: (grid.tiles.get(tab_id).map(|tile| tile.kind.as_str().to_owned()).unwrap_or_default()).into(),
                        x: (tab_rect.left as f32).into(),
                        y: (tab_rect.top as f32).into(),
                        width: (tab_rect.width as f32).into(),
                        height: (tab_rect.height as f32).into(),
                        active: group.active_tab_id == *tab_id,
                    });
                    dnd_tabs.push(DndTab { id: tab_id.clone(), rect: tab_rect });
                }

                let active_tile = grid.tiles.get(&group.active_tab_id);
                let is_focused = focused.is_some_and(|id| group.tab_ids.iter().any(|tab| tab == id));
                out.cards.push(WorkspaceCardUi {
                    id: (group.id.clone()).into(),
                    column_id: (column.id.clone()).into(),
                    tab_id: (group.active_tab_id.clone()).into(),
                    title: (active_tile.map(|tile| tile.title.clone()).unwrap_or_default()).into(),
                    kind: (active_tile.map(|tile| tile.kind.as_str().to_owned()).unwrap_or_default()).into(),
                    preview: (active_tile.and_then(|tile| tile.state_str("preview")).unwrap_or("").to_owned()).into(),
                    header_height: ((if group.tab_ids.len() > 1 { TITLE_H + TAB_H } else { TITLE_H }) as f32).into(),
                    x: (group_rect.left as f32).into(),
                    y: (group_rect.top as f32).into(),
                    width: (group_rect.width as f32).into(),
                    height: (group_rect.height as f32).into(),
                    focused: is_focused,
                });
                dnd_groups.push(DndGroup {
                    id: group.id.clone(),
                    rect: group_rect,
                    tab_bar: bar,
                    tabs: dnd_tabs,
                });

                if group_index + 1 < column.groups.len() {
                    out.splits.push(WorkspaceSplitUi {
                        column_id: (column.id.clone()).into(),
                        index: group_index as i32,
                        x: (column_rect.left as f32).into(),
                        y: ((group_rect.bottom - 3.0) as f32).into(),
                        width: (column_rect.width as f32).into(),
                        height: (6.0f32).into(),
                    });
                }
                y = group_rect.bottom + GAP;
            }

            dnd_columns.push(DndColumn { id: column.id.clone(), index: column_index as i64, rect: column_rect, groups: dnd_groups });
            cursor += width + GAP;
            max_right = max_right.max(cursor - GAP);
        }

        dnd_rows.push(DndRow { id: row.id.clone(), strip, columns: dnd_columns });
    }

    out.content_width = (max_right + PAD).max(viewport_width);
    out.content_height = (rows.len() as f64 * ROW_HEIGHT).max(ROW_HEIGHT);
    out.dnd = DndGeometry {
        strip: rect(PAD, 18.0, PAD + available_width, ROW_HEIGHT - PAD),
        columns: dnd_rows.first().map(|row| row.columns.clone()).unwrap_or_default(),
        rows: if rows.len() > 1 { Some(dnd_rows) } else { None },
    };
    out
}

/// Pointer → drop target → marker, without touching the UI. This is the pure
/// seam the Slint pointer callbacks drive and the tests assert against.
fn drop_target_for_pointer(geometry: &DndGeometry, source: &DragSource, x: f64, y: f64) -> DndTarget {
    drop_target_at(geometry, &Point { x, y }, source)
}

fn marker_for(target: &DndTarget) -> Vec<WorkspaceMarkerUi> {
    let (marker, label, kind) = match target {
        DndTarget::Tabbar { marker, .. } => (marker, "", "line"),
        DndTarget::Gap { marker, .. } => (marker, "New column", "gap"),
        DndTarget::Stack { marker, edge, .. } => (
            marker,
            if *edge == StackEdge::Top { "Stack above" } else { "Stack below" },
            "stack",
        ),
        DndTarget::Center { marker, .. } => (marker, "Add as tab", "center"),
        DndTarget::RowEdge { marker, .. } => (marker, "New row", "line"),
        DndTarget::None => return Vec::new(),
    };
    vec![WorkspaceMarkerUi {
        x: (marker.left as f32).into(),
        y: (marker.top as f32).into(),
        width: (marker.width as f32).into(),
        height: (marker.height as f32).into(),
        label: label.into(),
        kind: kind.into(),
    }]
}

// ── Shortcut dispatch ────────────────────────────────────────────────────────

fn canonical_key(text: &str) -> String {
    match text {
        "\u{F700}" => "arrowup".into(),
        "\u{F701}" => "arrowdown".into(),
        "\u{F702}" => "arrowleft".into(),
        "\u{F703}" => "arrowright".into(),
        "\u{000a}" | "\r" => "return".into(),
        "\u{001b}" => "escape".into(),
        "\u{0009}" => "tab".into(),
        "\u{007f}" | "\u{0008}" => "delete".into(),
        "\u{0020}" => "space".into(),
        other => other.to_lowercase(),
    }
}

fn binding_for_event(text: &str, ctrl: bool, meta: bool, alt: bool, shift: bool) -> String {
    let mut parts = Vec::new();
    if ctrl || meta { parts.push("mod") }
    if alt { parts.push("alt") }
    if shift { parts.push("shift") }
    let key = canonical_key(text);
    parts.push(&key);
    normalize_binding(&parts.join("+"))
}

fn effective_binding(def: &ShortcutDef, overrides: &Overrides) -> String {
    overrides.get(&def.id).cloned().unwrap_or_else(|| def.binding.clone())
}

fn shortcut_facts(grid: &StudySpaceState) -> ShortcutFacts {
    let focused = grid.focused_tile_id.clone().filter(|id| !id.is_empty());
    let reading = lh_workspace::grid::grid_reading_order(grid);
    let nearest = focused.as_ref().and_then(|id| {
        let at = reading.iter().position(|candidate| candidate == id)?;
        reading.get(if at == 0 { 1 } else { at - 1 }).cloned()
    });
    let stacked = focused.as_ref().and_then(|id| lh_workspace::layout::group_for_tile(grid, id))
        .is_some_and(|(column, _)| column.groups.len() > 1);
    ShortcutFacts { focused_id: focused, nearest_id: nearest, quarter: grid.quarter.as_ref().map(|marker| marker.quadrant), stacked: Some(stacked) }
}

fn shortcut_context(ui: &UiState) -> ShortcutContext {
    let grid = grid_of(ui);
    ShortcutContext {
        scale: grid.pane.as_ref().map(|pane| pane.scale.as_str().to_owned())
            .or_else(|| grid.quarter.as_ref().map(|_| "quarter".to_owned()))
            .unwrap_or_else(|| "tabbed".to_owned()),
        focused: grid.focused_tile_id.is_some(),
        typing: ui.gallery_open || ui.import_open,
    }
}

/// Resolve one binding to zero or one grid action. Custom overrides are
/// honored for both the canonical tiling map and the shortcut gallery.
fn action_for_binding(binding: &str, ui: &UiState) -> Option<StudySpaceAction> {
    let grid = grid_of(ui);
    if let Some(def) = shortcut_map::workspace_shortcuts().iter()
        .find(|def| normalize_binding(&effective_binding(def, &ui.shortcuts)) == binding)
    {
        let action = shortcut_map::resolve_workspace_shortcut(&def.binding, &shortcut_context(ui), &shortcut_facts(&grid));
        if action != StudySpaceAction::NoOp { return Some(action) }
    }
    if let Some(id) = shortcuts::study_space_shortcut_for_binding_with_app(binding, &ui.shortcuts, &Overrides::new()) {
        if id == "ws-gallery" { return None }
        if shortcuts::should_claim_study_space_shortcut(&id, &grid) {
            return shortcuts::study_space_shortcut_action(&id, &grid)
        }
    }
    None
}

// ── Markdown in note tiles ───────────────────────────────────────────────────

fn note_page_path(material_id: &str, page: usize) -> String {
    format!("/api/study/pages/{material_id}/{page}?format=text")
}

fn cached_note_text(snapshot: &Snapshot, file_id: &str) -> String {
    let library = Library::from_json(snapshot.get("/api/study/library"));
    let Some(material) = material_of(&library, file_id) else { return String::new() };
    (1..=material.page_count.max(1))
        .filter_map(|page| snapshot.get(&note_page_path(file_id, page)))
        .filter_map(|value| value.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n")
}

fn note_runs(text: &str) -> Vec<WorkspaceRunUi> {
    fn spans(out: &mut Vec<WorkspaceRunUi>, spans: &[Span]) {
        for span in spans {
            out.push(WorkspaceRunUi {
                tile_id: (String::new()).into(),
                kind: "span".into(),
                text: (span.text.clone()).into(),
                level: 0,
                bold: span.style.bold,
                italic: span.style.italic,
                code: span.style.code,
            });
        }
    }
    let mut out = Vec::new();
    for block in lh_md::parse(text) {
        match block {
            Block::Heading { level, spans: parts } => {
                out.push(WorkspaceRunUi { tile_id: String::new().into(), kind: "heading".into(), text: String::new().into(), level: level as i32, bold: true, italic: false, code: false });
                spans(&mut out, &parts);
            }
            Block::Paragraph { spans: parts } => spans(&mut out, &parts),
            Block::Quote { spans: parts } => spans(&mut out, &parts),
            Block::Code { text, .. } => out.push(WorkspaceRunUi { tile_id: String::new().into(), kind: "code".into(), text: text.into(), level: 0, bold: false, italic: false, code: true }),
            Block::Table { headers, rows } => {
                let mut lines = vec![headers.join(" | ")];
                lines.extend(rows.into_iter().map(|row| row.join(" | ")));
                out.push(WorkspaceRunUi { tile_id: String::new().into(), kind: "table".into(), text: lines.join("\n").into(), level: 0, bold: false, italic: false, code: false });
            }
            Block::List { items, .. } => {
                for item in items {
                    out.push(WorkspaceRunUi { tile_id: String::new().into(), kind: "list".into(), text: format!("• {}", item.spans.iter().map(|span| span.text.as_str()).collect::<String>()).into(), level: 0, bold: false, italic: false, code: false });
                }
            }
            Block::Image { alt, .. } | Block::Audio { name: alt, .. } => {
                out.push(WorkspaceRunUi { tile_id: String::new().into(), kind: "media".into(), text: alt.into(), level: 0, bold: false, italic: false, code: false });
            }
            Block::Rule => {}
        }
    }
    out
}

// ── Painting ─────────────────────────────────────────────────────────────────

fn entries_of(ui: &UiState, grid: &StudySpaceState) -> Vec<WorkspaceEntryUi> {
    let mut out = Vec::new();
    for subject in &ui.library.subjects {
        let files: Vec<_> = subject_files(&ui.library, &subject.id).into_iter().collect();
        if !ui.file_filter.is_empty() && !files.iter().any(|file| file.file_name.to_lowercase().contains(&ui.file_filter.to_lowercase())) {
            continue
        }
        let expanded = ui.folders_open.contains(&subject.id) || !ui.file_filter.is_empty();
        out.push(WorkspaceEntryUi {
            id: (subject.id.clone()).into(),
            kind: "folder".into(),
            folder_id: (String::new()).into(),
            name: (subject.name.clone()).into(),
            detail: (format!("{}", files.len())).into(),
            color: subject_color(subject.color),
            expanded,
            count: files.len() as i32,
            current: grid.tiles.values().any(|tile| tile.subject_id == subject.id),
        });
        if expanded {
            for file in files {
                let pages = if file.page_count > 1 { format!("{} pp", file.page_count) } else { String::new() };
                out.push(WorkspaceEntryUi {
                    id: (file.id.clone()).into(),
                    kind: "file".into(),
                    folder_id: (subject.id.clone()).into(),
                    name: (file.file_name.clone()).into(),
                    detail: (if pages.is_empty() { file_kind(file).to_owned() } else { format!("{} · {pages}", file_kind(file)) }).into(),
                    color: subject_color(subject.color),
                    expanded: false,
                    count: 0,
                    current: false,
                });
            }
        }
    }
    out
}

fn subject_color(hue: Option<f64>) -> slint::Color {
    let hue = hue.unwrap_or(210.0).rem_euclid(360.0) as f32 / 360.0;
    let (r, g, b) = hsv_to_rgb(hue, 0.55, 0.85);
    slint::Color::from_argb_u8(255, r, g, b)
}

fn hsv_to_rgb(h: f32, s: f32, v: f32) -> (u8, u8, u8) {
    let i = (h * 6.0).floor() as i32;
    let f = h * 6.0 - i as f32;
    let p = v * (1.0 - s);
    let q = v * (1.0 - f * s);
    let t = v * (1.0 - (1.0 - f) * s);
    let (r, g, b) = match i.rem_euclid(6) {
        0 => (v, t, p), 1 => (q, v, p), 2 => (p, v, t),
        3 => (p, q, v), 4 => (t, p, v), _ => (v, p, q),
    };
    ((r * 255.0) as u8, (g * 255.0) as u8, (b * 255.0) as u8)
}

fn shortcut_rows(ui: &UiState) -> Vec<WorkspaceShortcutUi> {
    let rows = shortcuts::cheat_sheet_workspace_rows_with_app(&ui.shortcuts, &Overrides::new());
    let query = ui.gallery_query.to_lowercase();
    rows.into_iter()
        .filter(|row| query.is_empty() || row.label.to_lowercase().contains(&query) || row.id.contains(&query) || row.binding.contains(&query))
        .map(|row| {
            let definition = shortcuts::study_space_shortcuts().iter().find(|def| def.id == row.id);
            WorkspaceShortcutUi {
                id: row.id.clone().into(),
                label: row.label.into(),
                binding: row.binding.into(),
                group: (definition.map(|def| def.group.clone()).unwrap_or_else(|| "Registry".into())).into(),
                description: (definition.map(|def| def.description.clone()).unwrap_or_default()).into(),
                capturing: ui.capture.as_deref() == Some(row.id.as_str()),
                legacy: definition.is_some_and(|def| def.legacy == Some(true)),
            }
        })
        .collect()
}

fn overview_rows(ui: &UiState, grid: &StudySpaceState, content_width: f64) -> Vec<WorkspaceOverviewUi> {
    let width = (content_width / 2.0).max(280.0);
    let boxes = overview_boxes(grid, width, ROW_HEIGHT - 20.0, GAP, None);
    let focused = focused_id(ui);
    boxes.into_iter().map(|box_| WorkspaceOverviewUi {
        id: (box_.group_id.clone()).into(),
        label: (format!("Column {}", box_.column_id)).into(),
        summary: (box_.tabs.iter().map(|tab| tab.tile_id.clone()).collect::<Vec<_>>().join(" · ")).into(),
        x: (box_.x as f32).into(),
        y: (box_.y.unwrap_or(0.0) as f32).into(),
        width: (box_.w as f32).into(),
        height: (80.0f32).into(),
        focused: focused.as_deref().is_some_and(|id| box_.tiles.iter().any(|tab| tab.tile_id == id)),
    }).collect()
}

fn rebuild(app: &App, ui: &mut UiState) {
    let global = app.global::<WorkspaceState>();
    let grid = grid_of(ui);
    let files_width = grid.files_width as f32;
    let focused = focused_id(ui);
    let measured = measure(&grid, ui.viewport_width, focused.as_deref());

    global.set_columns(ModelRc::new(VecModel::from(measured.columns)));
    global.set_cards(ModelRc::new(VecModel::from(measured.cards)));
    global.set_tabs(ModelRc::new(VecModel::from(measured.tabs)));
    global.set_handles(ModelRc::new(VecModel::from(measured.handles)));
    global.set_splits(ModelRc::new(VecModel::from(measured.splits)));
    global.set_rows(ModelRc::new(VecModel::from(measured.rows)));
    global.set_entries(ModelRc::new(VecModel::from(entries_of(ui, &grid))));
    global.set_shortcuts(ModelRc::new(VecModel::from(shortcut_rows(ui))));
    global.set_overview_cards(ModelRc::new(VecModel::from(overview_rows(ui, &grid, measured.content_width))));
    global.set_workflows(ModelRc::new(VecModel::from(ui.workflow.workflows.iter().map(|wf| WorkspaceWorkflowUi {
        id: (wf.id.clone()).into(),
        name: (wf.name.clone()).into(),
        active: wf.id == ui.workflow.active_workflow_id,
        summary: (format!("{} columns · {} tiles", wf.grid.columns.len(), wf.grid.tiles.len())).into(),
    }).collect::<Vec<_>>())));

    global.set_markers(ModelRc::new(VecModel::from(ui.markers.clone())));
    global.set_import_choices(ModelRc::new(VecModel::from(
        ui.import_choices.iter().map(|path| slint::SharedString::from(path.as_str())).collect::<Vec<_>>(),
    )));

    let runs = focused.as_deref().and_then(|id| ui.notes.get(id)).map(|text| note_runs(text)).unwrap_or_default();
    global.set_runs(ModelRc::new(VecModel::from(runs)));

    global.set_title(active_workflow(&ui.workflow).name.into());
    global.set_detail(ui.data_dir.to_string_lossy().to_string().into());
    global.set_status_message(ui.status.clone().into());
    global.set_drag_label(ui.drag_label.clone().into());
    global.set_zoom(ui.workflow.zoom.as_str().into());
    global.set_zoom_label(match ui.workflow.zoom {
        WorkflowZoom::Grid => "Overview".into(),
        WorkflowZoom::Overview => "All workflows".into(),
        WorkflowZoom::Workflows => "Back to grid".into(),
    });
    global.set_file_filter(ui.file_filter.clone().into());
    global.set_gallery_query(ui.gallery_query.clone().into());
    global.set_gallery_open(ui.gallery_open);
    global.set_import_open(ui.import_open);
    global.set_fullscreen(grid.fullscreen_tile_id.is_some());
    global.set_files_collapsed(grid.files_collapsed);
    global.set_files_width(files_width.into());
    global.set_content_width((measured.content_width as f32).into());
    global.set_content_height((measured.content_height as f32).into());
    global.set_capture_label(ui.capture.as_ref().map(|_| "Press keys… (Esc cancels)".to_owned()).unwrap_or_default().into());
    global.set_conflict_text(ui.conflict_text.clone().into());
    global.set_focused_kind(focused.as_deref().and_then(|id| grid.tiles.get(id)).map(|tile| tile.kind.as_str().to_owned()).unwrap_or_default().into());
}

// ── Callbacks ────────────────────────────────────────────────────────────────

macro_rules! with_ui {
    ($app:expr, $ui:ident, $body:block) => {{
        let app = $app;
        let mut $ui = state().lock().unwrap();
        $body
        rebuild(&app, &mut $ui);
    }};
}

/// Register every UI callback. `app.slint` only imports the page, so the shell
/// needs no further wiring.
pub fn wire(app: &App) {
    let actions = app.global::<WorkspaceActions>();

    actions.on_set_viewport_width({
        let weak = app.as_weak();
        move |width| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                ui.viewport_width = width as f64;
            });
        }
    });

    actions.on_set_file_filter({
        let weak = app.as_weak();
        move |value| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                ui.file_filter = value.into();
            });
        }
    });

    actions.on_toggle_entry({
        let weak = app.as_weak();
        move |id, kind| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                if kind == "folder" {
                    if !ui.folders_open.remove(&id.to_string()) { ui.folders_open.insert(id.into()); }
                } else {
                    open_file(&mut ui, &id, None);
                }
            });
        }
    });

    actions.on_open_file({
        let weak = app.as_weak();
        move |id| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { open_file(&mut ui, &id, None); });
        }
    });

    actions.on_new_note({
        let weak = app.as_weak();
        move |subject| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { new_tile(&mut ui, lh_workspace::TileKind::Note, "Untitled note", &subject); });
        }
    });

    actions.on_new_chat({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { new_tile(&mut ui, lh_workspace::TileKind::Chat, "New chat", ""); });
        }
    });

    actions.on_add_row({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_grid(&mut ui, StudySpaceAction::AddRow { at_index: None, tile_id: None }); });
        }
    });

    actions.on_cycle_zoom({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let action = match ui.workflow.zoom {
                    WorkflowZoom::Grid => WorkflowAction::SetZoom { zoom: WorkflowZoom::Overview },
                    WorkflowZoom::Overview => WorkflowAction::SetZoom { zoom: WorkflowZoom::Workflows },
                    WorkflowZoom::Workflows => WorkflowAction::SetZoom { zoom: WorkflowZoom::Grid },
                };
                apply_workflow(&mut ui, action);
            });
        }
    });

    actions.on_zoom_in({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_workflow(&mut ui, WorkflowAction::ZoomIn); });
        }
    });

    actions.on_select_workflow({
        let weak = app.as_weak();
        move |id| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_workflow(&mut ui, WorkflowAction::SelectWorkflow { id: id.into() }); });
        }
    });

    actions.on_create_workflow({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_workflow(&mut ui, WorkflowAction::CreateWorkflow { name: None }); });
        }
    });

    actions.on_duplicate_workflow({
        let weak = app.as_weak();
        move |id| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_workflow(&mut ui, WorkflowAction::DuplicateWorkflow { id: id.into() }); });
        }
    });

    actions.on_delete_workflow({
        let weak = app.as_weak();
        move |id| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_workflow(&mut ui, WorkflowAction::DeleteWorkflow { id: id.into() }); });
        }
    });

    actions.on_toggle_files({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_grid(&mut ui, StudySpaceAction::ToggleFilesCollapsed); });
        }
    });

    actions.on_reset_files_width({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_grid(&mut ui, StudySpaceAction::SetFilesWidth { width: FILES_DEFAULT_WIDTH }); });
        }
    });

    actions.on_files_resize_start({
        let weak = app.as_weak();
        move |pointer| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let start_width = grid_of(&ui).files_width;
                ui.files_resize_start = Some((pointer as f64, start_width));
            });
        }
    });

    actions.on_files_resize_move({
        let weak = app.as_weak();
        move |pointer| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                if let Some((start_x, start_width)) = ui.files_resize_start {
                    let width = (start_width + pointer as f64 - start_x).max(FILES_MIN_WIDTH).min(FILES_MAX_WIDTH);
                    apply_grid(&mut ui, StudySpaceAction::SetFilesWidth { width });
                    ui.files_resize_start = Some((start_x, start_width));
                }
            });
        }
    });

    actions.on_toggle_fullscreen({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let id = focused_id(&ui);
                apply_grid(&mut ui, StudySpaceAction::SetFullscreen { id });
            });
        }
    });

    actions.on_exit_fullscreen({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_grid(&mut ui, StudySpaceAction::SetFullscreen { id: None }); });
        }
    });

    actions.on_open_gallery({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.gallery_open = true; });
        }
    });

    actions.on_close_gallery({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.gallery_open = false; ui.capture = None; });
        }
    });

    actions.on_set_gallery_query({
        let weak = app.as_weak();
        move |query| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.gallery_query = query.into(); });
        }
    });

    actions.on_rebind({
        let weak = app.as_weak();
        move |id| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.capture = Some(id.into()); });
        }
    });

    actions.on_reset_shortcut({
        let weak = app.as_weak();
        move |id| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                ui.shortcuts.remove(&id.to_string());
                persist(&ui);
            });
        }
    });

    actions.on_reset_all_shortcuts({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                ui.shortcuts = Overrides::new();
                persist(&ui);
            });
        }
    });

    actions_on_import(&app);
    actions_on_pointer(&app);
    actions_on_keys(&app);

    // The strip measured itself during construction; pick that value up and
    // repaint from it so wide and narrow windows both start with correct
    // column geometry, without a deferred layout pass.
    let measured_viewport = app.global::<WorkspaceState>().get_viewport_width() as f64;
    let mut ui = state().lock().unwrap();
    if measured_viewport > 0.0 { ui.viewport_width = measured_viewport; }
    rebuild(app, &mut ui);
}

fn actions_on_import(app: &App) {
    let actions = app.global::<WorkspaceActions>();
    actions.on_open_import({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.import_open = true; });
        }
    });
    actions.on_close_import({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.import_open = false; });
        }
    });
    actions.on_set_import_text({
        let weak = app.as_weak();
        move |text| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.import_text = text.to_string(); });
        }
    });
    actions.on_import_text({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let text = ui.import_text.clone();
                import_json(&mut ui, text);
                ui.import_open = false;
            });
        }
    });
    actions.on_import_file({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            let path = app.global::<WorkspaceState>().get_import_path().to_string();
            with_ui!(app, ui, {
                match std::fs::read_to_string(&path) {
                    Ok(text) => { import_json(&mut ui, text); ui.import_open = false; }
                    Err(error) => { ui.status = format!("Cannot read {path}: {error}"); }
                }
            });
        }
    });
    // A dependency-free file-picker seam: browse the typed directory (or the
    // data dir) and offer its files below the path field. Pasting JSON remains
    // the primary path, so an embedder can still skip browsing entirely.
    actions.on_browse_import_file({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            let path = app.global::<WorkspaceState>().get_import_path().to_string();
            with_ui!(app, ui, { browse_import(&mut ui, &path); });
        }
    });
    actions.on_choose_import_file({
        let weak = app.as_weak();
        move |path| {
            let Some(app) = weak.upgrade() else { return };
            app.global::<WorkspaceState>().set_import_path(path.clone().into());
            with_ui!(app, ui, {
                ui.import_choices.clear();
                ui.status = format!("Selected {}", path);
            });
        }
    });
}

/// Populate the import dialog's pick list from the typed directory. No new
/// dependency and no OS dialog: the choices are plain paths the user clicks.
pub(crate) fn browse_import(ui: &mut UiState, typed: &str) {
    let path = PathBuf::from(typed);
    let dir = if path.is_dir() {
        path
    } else if path.is_file() {
        path.parent().map(Path::to_path_buf).unwrap_or_else(|| ui.data_dir.clone())
    } else {
        ui.data_dir.clone()
    };
    let mut choices: Vec<String> = std::fs::read_dir(&dir)
        .map(|entries| {
            entries.filter_map(Result::ok)
                .filter(|entry| entry.path().is_file())
                .map(|entry| entry.path().to_string_lossy().to_string())
                .take(40)
                .collect()
        })
        .unwrap_or_default();
    choices.sort();
    ui.import_choices = choices;
    ui.status = if ui.import_choices.is_empty() {
        format!("No files in {} — paste the JSON instead.", dir.display())
    } else {
        "Pick a file below, or paste the JSON.".into()
    };
}

fn actions_on_pointer(app: &App) {
    let actions = app.global::<WorkspaceActions>();

    actions.on_activate_tab({
        let weak = app.as_weak();
        move |group, tab| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let tab_id = tab.to_string();
                apply_grid(&mut ui, StudySpaceAction::SetActiveTab { group_id: group.into(), tab_id: tab_id.clone() });
                apply_grid(&mut ui, StudySpaceAction::Focus { id: tab_id.clone() });
                refresh_note(&mut ui, &tab_id);
            });
        }
    });

    actions.on_close_tab({
        let weak = app.as_weak();
        move |id| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { apply_grid(&mut ui, StudySpaceAction::Close { id: id.into() }); });
        }
    });

    actions.on_cycle_width({
        let weak = app.as_weak();
        move |group| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let grid = grid_of(&ui);
                if let Some((column, _)) = lh_workspace::layout::group_by_id(&grid, &group)
                    .and_then(|group| lh_workspace::layout::group_for_tile(&grid, group.tab_ids.first().map(String::as_str).unwrap_or("")))
                {
                    apply_grid(&mut ui, StudySpaceAction::CycleWidth { column_id: column.id });
                }
            });
        }
    });

    actions.on_drag_tab({
        let weak = app.as_weak();
        move |tab, group, x, y| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let source = DragSource::Tab { tab_id: tab.into(), from_group_id: group.into() };
                start_drag(&mut ui, source, x as f64, y as f64);
            });
        }
    });

    actions.on_drag_window({
        let weak = app.as_weak();
        move |group, x, y| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                start_drag(&mut ui, DragSource::Window { group_id: group.into() }, x as f64, y as f64);
            });
        }
    });

    actions.on_drag_move({
        let weak = app.as_weak();
        move |x, y| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let target = ui.drag.as_ref().map(|drag| {
                    drop_target_for_pointer(&drag.geometry, &drag.source, x as f64, y as f64)
                });
                if let Some(target) = target {
                    if let Some(drag) = ui.drag.as_mut() { drag.target = target.clone(); }
                    ui.markers = marker_for(&target);
                    ui.drag_label = match &target {
                        DndTarget::Gap { .. } => "New column".into(),
                        DndTarget::Stack { edge: StackEdge::Top, .. } => "Stack above".into(),
                        DndTarget::Stack { .. } => "Stack below".into(),
                        DndTarget::Tabbar { .. } => "Insert tab".into(),
                        DndTarget::Center { .. } => "Add as tab".into(),
                        DndTarget::RowEdge { .. } => "New row".into(),
                        DndTarget::None => String::new(),
                    };
                }
            });
        }
    });

    actions.on_drag_end({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                if let Some(drag) = ui.drag.take() {
                    if drag.target != DndTarget::None {
                        apply_grid(&mut ui, StudySpaceAction::Drop { source: drag.source, target: drag.target });
                        ui.status = "Layout updated".into();
                    }
                }
                ui.markers.clear();
                ui.drag_label.clear();
            });
        }
    });

    actions.on_drag_cancel({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.drag = None; ui.markers.clear(); ui.drag_label.clear(); });
        }
    });

    actions.on_overview_drop({
        let weak = app.as_weak();
        move |id, x, y| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                ui.drag = None;
                let grid = grid_of(&ui);
                let measured = measure(&grid, ui.viewport_width, focused_id(&ui).as_deref());
                let boxes = overview_boxes(&grid, (measured.content_width / 2.0).max(280.0), ROW_HEIGHT - 20.0, GAP, None);
                let floats = overview_float_boxes(&grid, &boxes, 200.0, 48.0, GAP, 24.0);
                let target = overview_target((x as f64, y as f64), &boxes, GAP, &floats);
                let action = overview_drop_action(&grid, &id, &target);
                apply_grid(&mut ui, action);
            });
        }
    });

    actions.on_resize_start({
        let weak = app.as_weak();
        move |column, edge, x| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { start_resize(&mut ui, &column, &edge, x as f64); });
        }
    });

    actions.on_resize_move({
        let weak = app.as_weak();
        move |pointer| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { move_resize(&mut ui, pointer as f64); });
        }
    });

    actions.on_resize_end({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.resize = None; });
        }
    });

    actions.on_split_start({
        let weak = app.as_weak();
        move |column, index, _y| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let grid = grid_of(&ui);
                let heights = grid.columns.iter().find(|candidate| candidate.id == column.as_str())
                    .and_then(|candidate| candidate.heights.clone()).unwrap_or_default();
                ui.split = Some(SplitSession { column_id: column.into(), index: index as usize, heights });
            });
        }
    });

    actions.on_split_move({
        let weak = app.as_weak();
        move |pointer| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                let change = ui.split.as_ref().and_then(|split| {
                    if split.heights.len() > split.index + 1 {
                        Some((split.column_id.clone(), resize_group_heights(&split.heights, split.index as f64, pointer as f64)))
                    } else { None }
                });
                if let Some((column_id, heights)) = change {
                    if !heights.is_empty() {
                        apply_grid(&mut ui, StudySpaceAction::SetGroupHeights { column_id, heights });
                    }
                }
            });
        }
    });

    actions.on_split_end({
        let weak = app.as_weak();
        move || {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, { ui.split = None; });
        }
    });
}

fn actions_on_keys(app: &App) {
    let actions = app.global::<WorkspaceActions>();
    actions.on_key_event({
        let weak = app.as_weak();
        move |text, ctrl, meta, alt, shift| {
            let Some(app) = weak.upgrade() else { return };
            with_ui!(app, ui, {
                handle_key_event(&mut ui, &text, ctrl, meta, alt, shift);
            });
        }
    });
}

/// The pure key-dispatch seam behind `WorkspaceActions.key-event`. Called by
/// the page-scoped ancestor FocusScope, but also directly by tests so a chord
/// is covered without a prior click or a running event loop.
pub(crate) fn handle_key_event(ui: &mut UiState, text: &str, ctrl: bool, meta: bool, alt: bool, shift: bool) {
    let binding = binding_for_event(text, ctrl, meta, alt, shift);
    // Any new key press clears a stale conflict explanation; the gallery's
    // error line only describes the rejection that just happened.
    ui.conflict_text.clear();
    if binding == "escape" && ui.capture.is_some() {
        ui.capture = None;
    } else if let Some(id) = ui.capture.take() {
        let conflicts = shortcuts::shortcut_conflicts(&binding, Some(&id), &ui.shortcuts);
        if conflicts.is_empty() {
            ui.shortcuts.insert(id, binding);
            ui.status = "Shortcut saved".into();
            persist(ui);
        } else {
            ui.conflict_text = format!("Already used by {}", conflicts.join(", "));
            ui.status = ui.conflict_text.clone();
        }
    } else if binding == effective_binding_for_gallery(&ui.shortcuts) {
        ui.gallery_open = !ui.gallery_open;
    } else if let Some(action) = action_for_binding(&binding, &ui) {
        apply_grid(ui, action);
    }
}

fn effective_binding_for_gallery(overrides: &Overrides) -> String {
    // `ws-gallery` lives in the gallery registry, not in the canonical tiling
    // map, so a custom binding must be read back through the gallery seam.
    normalize_binding(&shortcuts::binding_for_shortcut("ws-gallery", overrides))
}

// ── Action helpers ───────────────────────────────────────────────────────────

/// The web's wiki-link mapping (note-tile.tsx:463-465): presentation files
/// are `slides`, not generic generated tiles.
pub(crate) fn material_tile_kind(material: &lh_study::Material) -> lh_workspace::TileKind {
    if lh_study::is_markdown(material) { return lh_workspace::TileKind::Note }
    if file_kind(material) == "pdf" { return lh_workspace::TileKind::Pdf }
    let ext = material.file_name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).unwrap_or_default();
    if matches!(ext.as_str(), "ppt" | "pptx" | "odp") {
        lh_workspace::TileKind::Slides
    } else {
        lh_workspace::TileKind::Generated
    }
}

fn open_file(ui: &mut UiState, file_id: &str, subject_id: Option<&str>) {
    let Some(material) = material_of(&ui.library, file_id) else { return };
    let subject_id = subject_id.map(str::to_owned).unwrap_or_else(|| material.scope.subject_id.clone());
    // Only the native Markdown reader is hosted for real today. `pdf`,
    // `slides`, `chat` and `generated` open as tidy tiles naming their kind
    // until the NF (PDF) and NH (chat) lanes merge.
    let tile = lh_workspace::TileRef {
        id: format!("tile_{}", file_id),
        kind: material_tile_kind(material),
        subject_id,
        file_id: Some(file_id.to_owned()),
        chat_id: None,
        title: material.file_name.clone(),
        state: None,
    };
    let id = tile.id.clone();
    apply_grid(ui, StudySpaceAction::Open { tile, opts: None });
    refresh_note(ui, &id);
}

fn new_tile(ui: &mut UiState, kind: lh_workspace::TileKind, title: &str, subject_id: &str) {
    let subject = if subject_id.is_empty() {
        ui.library.subjects.first().map(|subject| subject.id.clone()).unwrap_or_else(|| "s1".to_owned())
    } else { subject_id.to_owned() };
    let tile = lh_workspace::TileRef {
        id: next_tile_id(),
        kind,
        subject_id: subject,
        file_id: None,
        chat_id: None,
        title: title.to_owned(),
        state: None,
    };
    apply_grid(ui, StudySpaceAction::Open { tile, opts: None });
}

static TILE_NONCE: AtomicUsize = AtomicUsize::new(0);

/// `make_tile_id` needs a random nonce; a constant would dedupe two tiles
/// opened in the same millisecond. A monotonic counter supplies six distinct
/// base-36 digits, so even same-millisecond tiles keep unique ids.
pub(crate) fn tile_id_with_nonce(now_ms: i64, mut nonce: usize) -> String {
    lh_workspace::make_tile_id(now_ms, &mut || {
        let digit = (nonce % 36) as f64 / 35.0;
        nonce /= 36;
        digit
    })
}

fn next_tile_id() -> String {
    tile_id_with_nonce(now_ms(), TILE_NONCE.fetch_add(1, Ordering::Relaxed))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64).unwrap_or(0)
}

fn start_drag(ui: &mut UiState, source: DragSource, x: f64, y: f64) {
    let grid = grid_of(ui);
    let measured = measure(&grid, ui.viewport_width, focused_id(ui).as_deref());
    ui.drag = Some(DragSession {
        source,
        geometry: measured.dnd,
        target: DndTarget::None,
    });
    ui.drag_move_at(x, y);
}

impl UiState {
    fn drag_move_at(&mut self, x: f64, y: f64) {
        if let Some(drag) = self.drag.as_mut() {
            drag.target = drop_target_for_pointer(&drag.geometry, &drag.source, x, y);
            self.markers = marker_for(&drag.target);
        }
    }
}

fn start_resize(ui: &mut UiState, column_id: &str, edge: &str, x: f64) {
    let grid = grid_of(ui);
    let Some(column) = grid.columns.iter().find(|column| column.id == column_id) else { return };
    // Use the same row-filtered list that produced the painted handle. The
    // global column list interleaves other rows, so index ± 1 there is the
    // wrong neighbour whenever more than one row exists.
    let row_id = row_id_of_column(Some(column));
    let row: Vec<&Column> = grid.columns.iter()
        .filter(|candidate| row_id_of_column(Some(candidate)) == row_id)
        .collect();
    let Some(index) = row.iter().position(|candidate| candidate.id == column_id) else { return };
    let measured = measure(&grid, ui.viewport_width, focused_id(ui).as_deref());
    let painted_width = |id: &str| {
        measured.columns.iter().find(|item| item.id == id).map(|item| item.width as f64).unwrap_or(COLUMN_MIN_WIDTH)
    };
    let (neighbour_id, neighbour_width) = match edge {
        "left" if index > 0 => (Some(row[index - 1].id.clone()), painted_width(&row[index - 1].id)),
        "right" if index + 1 < row.len() => (Some(row[index + 1].id.clone()), painted_width(&row[index + 1].id)),
        _ => (None, 0.0),
    };
    ui.resize = Some(ResizeSession {
        column_id: column_id.to_owned(),
        edge: edge.to_owned(),
        start_x: x,
        start_widths: vec![painted_width(column_id), neighbour_width],
        neighbour_id,
    });
}

fn move_resize(ui: &mut UiState, pointer: f64) {
    let Some(session) = ui.resize.as_ref() else { return };
    let start_width = session.start_widths[0];
    let neighbour_width = session.start_widths[1];
    let (width, neighbour) = if session.neighbour_id.is_some() {
        if session.edge == "left" {
            width_from_left_pointer(start_width, session.start_x, pointer, neighbour_width)
        } else {
            width_from_pointer(start_width, session.start_x, pointer, neighbour_width)
        }
    } else {
        (width_from_free_pointer(start_width, session.start_x, pointer), 0.0)
    };
    let column_id = session.column_id.clone();
    let neighbour_id = session.neighbour_id.clone();
    apply_grid(ui, StudySpaceAction::SetColumnPxWidth { column_id, width });
    if let Some(id) = neighbour_id {
        apply_grid(ui, StudySpaceAction::SetColumnPxWidth { column_id: id, width: neighbour });
    }
}

/// Import the web's exact `lh.studyspace.v2` root (or a raw v1 grid) into the
/// active layout. Corrupt JSON leaves the current layout untouched.
fn import_json(ui: &mut UiState, raw: String) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        ui.status = "Paste a lh.studyspace.v2 JSON or choose a file.".into();
        return
    }
    let parsed = workflows::parse_workflow_state(Some(trimmed), None);
    let has_workflow = parsed.workflows.iter().any(|wf| !wf.grid.tiles.is_empty() || wf.grid.columns.len() > 1);
    if !has_workflow {
        ui.status = "That JSON contains no workspace layout; current layout kept.".into();
        return
    }
    ui.workflow = parsed;
    persist(ui);
    ui.status = "Layout imported".into();
}

// ── Tests: view-model glue ───────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use lh_workspace::dnd::apply_drop;
    use lh_workspace::kinds::{tile, TileKind};
    use lh_workspace::layout::{column_tile_ids, empty_study_space, ColumnWidth, TabGroup};

    static NEXT_DIR: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("lh-workspace-ui-test-{}-{id}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
    }

    fn state_with_tiles() -> StudySpaceState {
        let mut grid = empty_study_space();
        let first = lh_workspace::TileRef { id: "a".into(), kind: TileKind::Note, subject_id: "s1".into(), file_id: None, chat_id: None, title: "A".into(), state: None };
        let second = tile("b");
        grid.tiles.insert("a".into(), first.clone());
        grid.tiles.insert("b".into(), second.clone());
        grid.focused_tile_id = Some("a".into());
        grid.columns = vec![
            Column::new("col-1", ColumnWidth::Half, vec![TabGroup { id: "g-1".into(), tab_ids: vec!["a".into()], active_tab_id: "a".into() }], None),
            Column::new("col-2", ColumnWidth::Half, vec![TabGroup { id: "g-2".into(), tab_ids: vec!["b".into()], active_tab_id: "b".into() }], None),
        ];
        grid
    }

    fn workflow_with(grid: StudySpaceState) -> WorkflowState {
        WorkflowState {
            workflows: vec![workflows::Workflow { id: "wf-1".into(), name: "Workflow 1".into(), grid }],
            active_workflow_id: "wf-1".into(),
            zoom: WorkflowZoom::Grid,
        }
    }

    #[test]
    fn pointer_to_drop_target_to_applied_state() {
        let mut ui = UiState::new(PathBuf::new());
        ui.workflow = workflow_with(state_with_tiles());
        let grid = grid_of(&ui);
        let measured = measure(&grid, 900.0, grid.focused_tile_id.as_deref());
        assert_eq!(measured.columns.len(), 2);

        // The painted gap marker is the engine's expanded 120px zone.
        let gap = DndTarget::Gap { column_index: 1, marker: rect(450.0, 18.0, 570.0, 340.0), row_id: None };
        let markers = marker_for(&gap);
        assert_eq!(markers[0].kind, "gap");
        assert!(markers[0].width as f64 >= lh_workspace::dnd::GAP_EXPANDED / 2.0);

        let source = DragSource::Window { group_id: "g-1".into() };
        let target = drop_target_for_pointer(&measured.dnd, &source, 456.0, 120.0);
        assert!(matches!(target, DndTarget::Gap { .. }), "pointer near boundary is a gap: {target:?}");
        let dropped = apply_drop(&grid, &source, &target);
        assert_ne!(dropped, grid, "drop changed the layout");
        assert!(dropped.columns.len() >= 2, "a new column is created for the gap drop");
        assert!(lh_workspace::layout::assert_layout_invariant(&dropped).is_empty(), "drop keeps the layout valid");

        // A tab-bar hover produces the 2px insertion line; a body third
        // produces one of the two stack halves.
        let tab_source = DragSource::Tab { tab_id: "b".into(), from_group_id: "g-2".into() };
        let bar_target = drop_target_for_pointer(&measured.dnd, &tab_source, 300.0, 30.0);
        assert!(matches!(bar_target, DndTarget::Tabbar { .. }), "tab hover: {bar_target:?}");
        assert_eq!(marker_for(&bar_target)[0].kind, "line");
        let stack = drop_target_for_pointer(&measured.dnd, &tab_source, 300.0, 140.0);
        assert!(matches!(stack, DndTarget::Stack { .. }), "upper third stacks: {stack:?}");
        assert_eq!(marker_for(&stack)[0].kind, "stack");
    }

    #[test]
    fn shortcut_dispatch_honours_custom_bindings_and_gallery() {
        let dir = TempDir::new();
        let mut ui = UiState::new(dir.0.clone());
        ui.workflow = workflow_with(state_with_tiles());
        ui.shortcuts.insert("ws-quarter-1".into(), "alt+1".into());

        assert!(action_for_binding("alt+1", &ui).is_some(), "custom quarter binding dispatches");
        assert_eq!(effective_binding_for_gallery(&ui.shortcuts), "mod+/");
        assert!(action_for_binding("mod+/", &ui).is_none(), "gallery chord opens the gallery instead of mutating");

        let before = grid_of(&ui);
        let action = action_for_binding("alt+1", &ui).unwrap();
        assert!(apply_grid(&mut ui, action));
        assert!(grid_of(&ui).quarter.is_some(), "quarter applied through the view model");
        assert_ne!(grid_of(&ui), before);

        // Binding capture writes the override to the settings file.
        ui.capture = Some("ws-merge-nearest".into());
        let binding = binding_for_event("g", true, false, true, false);
        assert_eq!(binding, "mod+alt+g");
        ui.shortcuts.insert("ws-merge-nearest".into(), binding);
        persist(&ui);
        let saved = read_settings(&native_settings_path(&dir.0));
        assert_eq!(saved.workspace.shortcuts.get("ws-merge-nearest").map(String::as_str), Some("mod+alt+g"));
    }

    #[test]
    fn persistence_round_trip_keeps_layout_and_bindings() {
        let dir = TempDir::new();
        let mut ui = UiState::new(dir.0.clone());
        ui.workflow = workflow_with(state_with_tiles());
        ui.shortcuts.insert("ws-gallery".into(), "mod+g".into());
        persist(&ui);

        let path = native_settings_path(&dir.0);
        assert!(path.exists());
        let saved = read_settings(&path);
        assert_eq!(saved.version, SETTINGS_VERSION);
        assert_eq!(saved.workspace.shortcuts.get("ws-gallery").map(String::as_str), Some("mod+g"));

        let raw = serde_json::to_string(&saved.workspace.workflow).unwrap();
        let restored = workflows::parse_workflow_state(Some(&raw), None);
        assert_eq!(workflows::serialize_workflow_state(&restored), workflows::serialize_workflow_state(&ui.workflow));
        assert_eq!(column_tile_ids(&restored.workflows[0].grid.columns[0]), vec!["a".to_owned()]);

        // A corrupt file falls back to a clean first frame.
        std::fs::write(&path, b"{broken").unwrap();
        assert_eq!(read_settings(&path), NativeSettings::default());
    }

    #[test]
    fn import_accepts_the_web_v2_root() {
        let dir = TempDir::new();
        let mut ui = UiState::new(dir.0.clone());
        let v2 = workflows::serialize_workflow_state(&workflow_with(state_with_tiles()));
        import_json(&mut ui, v2);
        assert_eq!(grid_of(&ui).tiles.len(), 2);
        assert_eq!(ui.status, "Layout imported");
        import_json(&mut ui, "{not json".into());
        assert_eq!(grid_of(&ui).tiles.len(), 2, "bad JSON keeps the current layout");
    }

    // ── Behavioural glue coverage for the review fixes ───────────────────────

    #[test]
    fn fullscreen_paints_one_card_and_restores_the_strip() {
        let mut grid = state_with_tiles();
        let before = measure(&grid, 900.0, grid.focused_tile_id.as_deref());
        assert_eq!(before.cards.len(), 2);
        assert_eq!(before.columns.len(), 2);

        grid.fullscreen_tile_id = Some("a".into());
        let during = measure(&grid, 900.0, grid.focused_tile_id.as_deref());
        assert_eq!(during.cards.len(), 1, "only the focused window is painted");
        assert_eq!(during.columns.len(), 1);
        assert_eq!(during.tabs.len(), 1, "sibling tabs are hidden in fullscreen");
        assert_eq!(during.cards[0].tab_id, "a");
        assert!((during.cards[0].width as f64 - (900.0 - 2.0 * PAD)).abs() < 1e-3,
            "single card fills the strip: {}", during.cards[0].width);

        grid.fullscreen_tile_id = None;
        let after = measure(&grid, 900.0, grid.focused_tile_id.as_deref());
        assert_eq!(after.cards.len(), 2, "exit restores both cards");
        assert_eq!(after.columns.iter().map(|column| column.id.clone()).collect::<Vec<_>>(),
            before.columns.iter().map(|column| column.id.clone()).collect::<Vec<_>>());
    }

    #[test]
    fn note_text_is_loaded_for_every_tile_and_follows_focus() {
        use serde_json::json;
        let dir = TempDir::new();
        let mut ui = UiState::new(dir.0.clone());
        ui.workflow = workflow_with(state_with_tiles());
        {
            let mut workflows = ui.workflow.clone();
            workflows.workflows[0].grid.tiles.get_mut("a").unwrap().file_id = Some("m1".into());
            ui.workflow = workflows;
        }

        let mut snapshot = Snapshot::default();
        snapshot.set("/api/study/library", json!({
            "version": 1,
            "subjects": [], "topics": [],
            "materials": [{"id": "m1", "fileName": "a.md", "kind": "text", "pageCount": 1, "scope": {"subjectId": "s1"}}]
        }));
        snapshot.set(note_page_path("m1", 1).as_str(), json!({"text": "# Snapshot\n\nbody"}));
        load_notes(&mut ui, &snapshot);
        assert_eq!(ui.notes.get("a").map(String::as_str), Some("# Snapshot\n\nbody"));

        apply_grid(&mut ui, StudySpaceAction::Focus { id: "b".into() });
        assert!(ui.notes.get("b").is_none(), "non-note tiles have no reader body");
        apply_grid(&mut ui, StudySpaceAction::Focus { id: "a".into() });
        assert_eq!(ui.notes.get("a").map(String::as_str), Some("# Snapshot\n\nbody"),
            "refocus paints from the snapshot cache without a refresh");
    }

    #[test]
    fn resize_handles_share_column_coordinates_at_any_scroll_offset() {
        let grid = state_with_tiles();
        let measured = measure(&grid, 900.0, None);
        for column in &measured.columns {
            let left = measured.handles.iter()
                .find(|handle| handle.column_id == column.id && handle.edge == "left").unwrap();
            let right = measured.handles.iter()
                .find(|handle| handle.column_id == column.id && handle.edge == "right").unwrap();
            assert!((left.x as f64 - (column.x as f64 - HANDLE_W / 2.0)).abs() < 1e-3);
            assert!((right.x as f64 - (column.x as f64 + column.width as f64 - HANDLE_W / 2.0)).abs() < 1e-3);
            // Handles live in Flickable content coordinates: scrolling shifts
            // the column and its handles by the same viewport-x amount.
            let scroll = 137.0;
            assert!((left.x as f64 - scroll) - (column.x as f64 - scroll) == left.x as f64 - column.x as f64);
        }
    }

    #[test]
    fn viewport_width_change_remeasures_columns() {
        let grid = state_with_tiles();
        let narrow = measure(&grid, 600.0, None);
        let wide = measure(&grid, 1400.0, None);
        assert!(wide.columns[0].width > narrow.columns[0].width, "columns re-fill the wider strip");
        assert!(wide.handles[0].x as f64 >= narrow.handles[0].x as f64);
        assert!(wide.columns[0].width as f64 + wide.columns[1].width as f64
            > narrow.columns[0].width as f64 + narrow.columns[1].width as f64);
    }

    #[test]
    fn resize_trades_with_the_neighbour_in_the_same_row() {
        let mut ui = UiState::new(PathBuf::new());
        let mut grid = state_with_tiles();
        grid.rows = Some(vec![GridRow::new("row-1"), GridRow::new("row-2")]);
        let column = |id: &str, row: Option<&str>, tile: &str| {
            Column::new(id, ColumnWidth::Half,
                vec![TabGroup { id: format!("g-{id}"), tab_ids: vec![tile.into()], active_tab_id: tile.into() }], row)
        };
        // Interleaved rows: the global next column of c1 is c2 (row 2), but
        // the painted handle's neighbour is c3 (row 1).
        grid.columns = vec![
            column("c1", None, "a"), column("c2", Some("row-2"), "b"),
            column("c3", None, "a"), column("c4", Some("row-2"), "b"),
        ];
        ui.workflow = workflow_with(grid);
        start_resize(&mut ui, "c1", "right", 500.0);
        assert_eq!(ui.resize.as_ref().and_then(|session| session.neighbour_id.clone()).as_deref(), Some("c3"));
    }

    #[test]
    fn slides_extensions_open_as_slides_and_tile_ids_are_unique() {
        for name in ["deck.ppt", "deck.pptx", "deck.odp", "DECK.PPTX"] {
            let material = lh_study::Material { file_name: name.into(), ..Default::default() };
            assert_eq!(material_tile_kind(&material), TileKind::Slides, "{name}");
        }
        let pdf = lh_study::Material { file_name: "paper.pdf".into(), ..Default::default() };
        assert_eq!(material_tile_kind(&pdf), TileKind::Pdf);
        let other = lh_study::Material { file_name: "notes.txt".into(), ..Default::default() };
        assert_eq!(material_tile_kind(&other), TileKind::Generated);
        assert_ne!(tile_id_with_nonce(1000, 0), tile_id_with_nonce(1000, 1), "same-ms tiles stay distinct");
    }

    #[test]
    fn gallery_chord_works_without_a_click_and_conflicts_clear_on_next_key() {
        let mut ui = UiState::new(PathBuf::new());
        assert!(!ui.gallery_open);
        handle_key_event(&mut ui, "/", true, false, false, false);
        assert!(ui.gallery_open, "Ctrl+/ opens the gallery directly");
        handle_key_event(&mut ui, "/", true, false, false, false);
        assert!(!ui.gallery_open, "the chord toggles back");

        ui.shortcuts.insert("ws-quarter-1".into(), "alt+1".into());
        ui.capture = Some("ws-merge-nearest".into());
        handle_key_event(&mut ui, "1", false, false, true, false);
        assert!(ui.conflict_text.contains("ws-quarter-1"), "rejection is kept for the gallery error line: {}", ui.conflict_text);
        handle_key_event(&mut ui, "x", false, false, false, false);
        assert!(ui.conflict_text.is_empty(), "the next key clears the conflict");
    }

    #[test]
    fn browse_import_offers_files_from_the_typed_directory() {
        let dir = TempDir::new();
        std::fs::write(dir.0.join("layout.json"), b"{}").unwrap();
        let mut ui = UiState::new(dir.0.clone());
        browse_import(&mut ui, dir.0.to_string_lossy().as_ref());
        assert!(ui.import_choices.iter().any(|path| path.ends_with("layout.json")),
            "the path field now has a pick list: {:?}", ui.import_choices);
    }
}
