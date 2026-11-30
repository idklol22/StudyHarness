//! Named study-space workflows with three zoom stages, ported from
//! `workflows.ts`. v2 storage is the root key; each grid keeps the v1 bytes.

use crate::layout::{
    apply, empty_study_space, parse_study_space, serialize_study_space, StudySpaceAction,
    StudySpaceState, STUDY_SPACE_STORAGE_KEY,
};
use serde::{Deserialize, Serialize};

pub const WORKFLOW_STORAGE_KEY: &str = "lh.studyspace.v2";
pub const WORKFLOW_NAME_MAX: usize = 60;
pub const PINCH_ZOOM_THRESHOLD: f64 = 80.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkflowZoom {
    Grid,
    Overview,
    Workflows,
}

impl WorkflowZoom {
    pub fn as_str(self) -> &'static str {
        match self {
            WorkflowZoom::Grid => "grid",
            WorkflowZoom::Overview => "overview",
            WorkflowZoom::Workflows => "workflows",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    pub id: String,
    pub name: String,
    pub grid: StudySpaceState,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowState {
    pub workflows: Vec<Workflow>,
    pub active_workflow_id: String,
    pub zoom: WorkflowZoom,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum WorkflowAction {
    Grid { action: StudySpaceAction },
    SetZoom { zoom: WorkflowZoom },
    ZoomOut,
    ZoomIn,
    SelectWorkflow { id: String },
    SwitchWorkflow { direction: i8 },
    CreateWorkflow { #[serde(skip_serializing_if = "Option::is_none")] name: Option<String> },
    RenameWorkflow { id: String, name: String },
    DuplicateWorkflow { id: String },
    DeleteWorkflow { id: String },
    MoveTileToWorkflow {
        tile_id: String,
        from_workflow_id: String,
        to_workflow_id: String,
        #[serde(skip_serializing_if = "Option::is_none")] row_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")] column_id: Option<String>,
    },
    NoOp,
}

/// Mirror JS `.slice(0, 60)` by UTF-16 code units (not Unicode scalars): an
/// emoji/non-BMP character consumes two units and never gets split in half.
/// (JS can end on a lone surrogate; a Rust `String` cannot represent one, so
/// that final half-pair is left off instead.)
fn take_utf16(text: &str, max_units: usize) -> String {
    let mut out = String::new();
    let mut units = 0;
    for ch in text.chars() {
        let needed = ch.len_utf16();
        if units + needed > max_units {
            break;
        }
        out.push(ch);
        units += needed;
    }
    out
}

pub fn normalize_workflow_name(value: Option<&str>, fallback: &str) -> String {
    let text = value.unwrap_or("").trim();
    let source = if text.is_empty() { fallback } else { text };
    take_utf16(source, WORKFLOW_NAME_MAX)
}

pub fn next_workflow_id(workflows: &[Workflow]) -> String {
    let mut max = 0u64;
    let used: std::collections::BTreeSet<&str> = workflows.iter().map(|workflow| workflow.id.as_str()).collect();
    for workflow in workflows {
        if let Some(number) = workflow.id.strip_prefix("wf-").and_then(|value| value.parse::<u64>().ok()) {
            max = max.max(number);
        }
    }
    let mut candidate = format!("wf-{}", max + 1);
    while used.contains(candidate.as_str()) {
        candidate = format!("wf-{}-{}", max + 1, candidate.len());
    }
    candidate
}

pub fn active_workflow(state: &WorkflowState) -> Workflow {
    if state.workflows.is_empty() {
        return Workflow { id: "wf-1".to_owned(), name: "Workflow 1".to_owned(), grid: empty_study_space() };
    }
    state.workflows.iter().find(|workflow| workflow.id == state.active_workflow_id)
        .cloned()
        .unwrap_or_else(|| state.workflows[0].clone())
}

fn empty_workflow_state() -> WorkflowState {
    WorkflowState {
        workflows: vec![Workflow { id: "wf-1".to_owned(), name: "Workflow 1".to_owned(), grid: empty_study_space() }],
        active_workflow_id: "wf-1".to_owned(),
        zoom: WorkflowZoom::Grid,
    }
}

pub fn workflow_state_from_v1(raw: Option<&str>) -> WorkflowState {
    let grid = parse_study_space(raw);
    WorkflowState {
        workflows: vec![Workflow { id: "wf-1".to_owned(), name: "Workflow 1".to_owned(), grid: grid.clone() }],
        active_workflow_id: "wf-1".to_owned(),
        zoom: if grid.overview_open { WorkflowZoom::Overview } else { WorkflowZoom::Grid },
    }
}

fn grid_from_raw(value: Option<&serde_json::Value>) -> StudySpaceState {
    match value {
        Some(serde_json::Value::String(raw)) => parse_study_space(Some(raw)),
        Some(value) => parse_study_space(Some(&serde_json::to_string(value).unwrap_or_else(|_| "null".to_owned()))),
        None => parse_study_space(None),
    }
}

pub fn parse_workflow_state(raw: Option<&str>, v1_raw: Option<&str>) -> WorkflowState {
    let parsed = raw.and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok());
    if let Some(root) = parsed.as_ref().and_then(|value| value.as_object()) {
        if let Some(values) = root.get("workflows").and_then(|value| value.as_array()) {
            if !values.is_empty() {
                let mut workflows: Vec<Workflow> = Vec::new();
                let mut used_ids = std::collections::BTreeSet::new();
                for (index, value) in values.iter().enumerate() {
                    let record = value.as_object();
                    let raw_id = record.and_then(|record| record.get("id")).and_then(|id| id.as_str());
                    let mut id = raw_id.filter(|id| !id.is_empty()).map_or_else(|| format!("wf-{}", index + 1), str::to_owned);
                    if used_ids.contains(&id) {
                        id = next_workflow_id(&workflows);
                    }
                    used_ids.insert(id.clone());
                    let name = normalize_workflow_name(
                        record.and_then(|record| record.get("name")).and_then(|name| name.as_str()),
                        &format!("Workflow {}", index + 1),
                    );
                    workflows.push(Workflow {
                        id,
                        name,
                        grid: grid_from_raw(record.and_then(|record| record.get("grid"))),
                    });
                }
                let active = root.get("activeWorkflowId").and_then(|value| value.as_str())
                    .filter(|id| workflows.iter().any(|workflow| &workflow.id == id))
                    .map_or_else(|| workflows[0].id.clone(), str::to_owned);
                let zoom = root.get("zoom").and_then(|value| value.as_str()).and_then(|value| match value {
                    "grid" => Some(WorkflowZoom::Grid),
                    "overview" => Some(WorkflowZoom::Overview),
                    "workflows" => Some(WorkflowZoom::Workflows),
                    _ => None,
                }).unwrap_or(WorkflowZoom::Grid);
                return WorkflowState { workflows, active_workflow_id: active, zoom };
            }
        }
        // A raw v1 grid passed directly as the test seam is migrated in place.
        if root.contains_key("columns") && root.get("tiles").is_some_and(|value| value.is_object()) {
            return workflow_state_from_v1(raw);
        }
    }
    if let Some(v1) = v1_raw {
        return workflow_state_from_v1(Some(v1));
    }
    empty_workflow_state()
}

/// v2-first storage read with a v1 fallback. The native port takes explicit
/// raw strings instead of touching `localStorage`.
pub fn read_workflow_state(raw: Option<&str>, v1_raw: Option<&str>) -> WorkflowState {
    parse_workflow_state(raw, v1_raw)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SerializedWorkflow<'a> {
    id: &'a str,
    name: &'a str,
    grid: serde_json::Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SerializedWorkflowState<'a> {
    workflows: Vec<SerializedWorkflow<'a>>,
    active_workflow_id: &'a str,
    zoom: &'static str,
}

pub fn serialize_workflow_state(state: &WorkflowState) -> String {
    let payload = SerializedWorkflowState {
        workflows: state.workflows.iter().map(|workflow| SerializedWorkflow {
            id: &workflow.id,
            name: &workflow.name,
            grid: serde_json::from_str(&serialize_study_space(&workflow.grid)).unwrap_or(serde_json::Value::Null),
        }).collect(),
        active_workflow_id: &state.active_workflow_id,
        zoom: state.zoom.as_str(),
    };
    serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_owned())
}

fn with_grid_at(state: &WorkflowState, index: usize, grid: StudySpaceState) -> WorkflowState {
    if state.workflows.get(index).is_none_or(|workflow| workflow.grid == grid) {
        return state.clone();
    }
    let mut workflows = state.workflows.clone();
    workflows[index].grid = grid;
    WorkflowState { workflows, ..state.clone() }
}

fn grid_owns_tile(grid: &StudySpaceState, id: &str) -> bool {
    grid.columns.iter().any(|column| column.groups.iter().any(|group| group.tab_ids.iter().any(|tab| tab == id)))
        || grid.floating.as_ref().is_some_and(|floating| floating.contains_key(id))
}

fn move_tile_between(
    state: &WorkflowState,
    from_index: usize,
    to_index: usize,
    tile_id: &str,
    column_id: Option<&str>,
    row_id: Option<&str>,
) -> WorkflowState {
    let source = &state.workflows[from_index];
    let target = &state.workflows[to_index];
    let Some(reference) = source.grid.tiles.get(tile_id).cloned() else { return state.clone() };
    let source_grid = apply(&source.grid, StudySpaceAction::Close { id: tile_id.to_owned() });
    if &source_grid == &source.grid {
        return state.clone();
    }
    let target_grid = if let Some(row_id) = row_id {
        let mut seeded = target.grid.clone();
        seeded.tiles.insert(tile_id.to_owned(), reference);
        let grid = apply(&seeded, StudySpaceAction::MoveTileToRow {
            id: tile_id.to_owned(),
            to_row_id: row_id.to_owned(),
            column_id: column_id.map(str::to_owned),
            new_column: None,
            insert_before: None,
            group_id: None,
        });
        if grid == seeded {
            return state.clone();
        }
        grid
    } else {
        let grid = apply(&target.grid, StudySpaceAction::Open {
            tile: reference,
            opts: Some(crate::layout::OpenOpts { column_id: column_id.map(str::to_owned), new_column: None, focus: Some(true) }),
        });
        if grid == target.grid {
            return state.clone();
        }
        grid
    };
    let mut workflows = state.workflows.clone();
    workflows[from_index].grid = source_grid;
    workflows[to_index].grid = target_grid;
    WorkflowState { workflows, ..state.clone() }
}

pub fn workflow_reducer(state: &WorkflowState, action: WorkflowAction) -> WorkflowState {
    if state.workflows.is_empty() {
        return state.clone();
    }
    let index = state.workflows.iter().position(|workflow| workflow.id == state.active_workflow_id).unwrap_or(0);
    match action {
        WorkflowAction::NoOp => state.clone(),
        WorkflowAction::Grid { action } => {
            if let StudySpaceAction::SetOverview { open } = &action {
                return workflow_reducer(state, WorkflowAction::SetZoom {
                    zoom: if *open { WorkflowZoom::Overview } else { WorkflowZoom::Grid },
                });
            }
            let grid = apply(&active_workflow(state).grid, action);
            with_grid_at(state, index, grid)
        }
        WorkflowAction::SetZoom { zoom } => {
            if state.zoom == zoom { state.clone() } else { WorkflowState { zoom, ..state.clone() } }
        }
        WorkflowAction::ZoomOut => {
            let zoom = if state.zoom == WorkflowZoom::Grid { WorkflowZoom::Overview } else { WorkflowZoom::Workflows };
            if state.zoom == zoom { state.clone() } else { WorkflowState { zoom, ..state.clone() } }
        }
        WorkflowAction::ZoomIn => {
            let zoom = if state.zoom == WorkflowZoom::Workflows { WorkflowZoom::Overview } else { WorkflowZoom::Grid };
            if state.zoom == zoom { state.clone() } else { WorkflowState { zoom, ..state.clone() } }
        }
        WorkflowAction::SelectWorkflow { id } => {
            let Some(at) = state.workflows.iter().position(|workflow| workflow.id == id) else { return state.clone() };
            let target = &state.workflows[at % state.workflows.len()];
            if target.id == state.active_workflow_id && state.zoom == WorkflowZoom::Grid {
                return state.clone();
            }
            WorkflowState { active_workflow_id: target.id.clone(), zoom: WorkflowZoom::Grid, ..state.clone() }
        }
        WorkflowAction::SwitchWorkflow { direction } => {
            let count = state.workflows.len();
            let next = (index as i64 + direction as i64 + count as i64) as usize % count;
            let target = &state.workflows[next];
            if target.id == state.active_workflow_id && state.zoom == WorkflowZoom::Grid {
                return state.clone();
            }
            WorkflowState { active_workflow_id: target.id.clone(), zoom: WorkflowZoom::Grid, ..state.clone() }
        }
        WorkflowAction::CreateWorkflow { name } => {
            let id = next_workflow_id(&state.workflows);
            let number = id.strip_prefix("wf-").and_then(|value| value.parse::<usize>().ok()).unwrap_or(state.workflows.len() + 1);
            let workflow = Workflow {
                id: id.clone(),
                name: normalize_workflow_name(name.as_deref(), &format!("Workflow {number}")),
                grid: empty_study_space(),
            };
            let mut workflows = state.workflows.clone();
            workflows.push(workflow);
            WorkflowState { workflows, active_workflow_id: id, ..state.clone() }
        }
        WorkflowAction::RenameWorkflow { id, name } => {
            let name = normalize_workflow_name(Some(&name), "");
            if name.is_empty() {
                return state.clone();
            }
            let Some(at) = state.workflows.iter().position(|workflow| workflow.id == id) else { return state.clone() };
            if state.workflows[at].name == name {
                return state.clone();
            }
            let mut workflows = state.workflows.clone();
            workflows[at].name = name;
            WorkflowState { workflows, ..state.clone() }
        }
        WorkflowAction::DuplicateWorkflow { id } => {
            let Some(at) = state.workflows.iter().position(|workflow| workflow.id == id) else { return state.clone() };
            let source = state.workflows[at].clone();
            let new_id = next_workflow_id(&state.workflows);
            let copy = Workflow {
                id: new_id.clone(),
                name: normalize_workflow_name(Some(&format!("Copy of {}", source.name)), ""),
                grid: parse_study_space(Some(&serialize_study_space(&source.grid))),
            };
            let mut workflows = state.workflows.clone();
            workflows.insert(at + 1, copy);
            WorkflowState { workflows, active_workflow_id: new_id, ..state.clone() }
        }
        WorkflowAction::DeleteWorkflow { id } => {
            if state.workflows.len() <= 1 || !state.workflows.iter().any(|workflow| workflow.id == id) {
                return state.clone();
            }
            let at = state.workflows.iter().position(|workflow| workflow.id == id).unwrap();
            let workflows: Vec<Workflow> = state.workflows.iter().filter(|workflow| workflow.id != id).cloned().collect();
            let neighbour = workflows[at.saturating_sub(1)].clone();
            let active = if state.active_workflow_id == id { neighbour.id } else { state.active_workflow_id.clone() };
            WorkflowState { workflows, active_workflow_id: active, ..state.clone() }
        }
        WorkflowAction::MoveTileToWorkflow { tile_id, from_workflow_id, to_workflow_id, row_id, column_id } => {
            if tile_id.is_empty() || from_workflow_id == to_workflow_id {
                return state.clone();
            }
            let from_index = state.workflows.iter().position(|workflow| workflow.id == from_workflow_id);
            let to_index = state.workflows.iter().position(|workflow| workflow.id == to_workflow_id);
            let (Some(from_index), Some(to_index)) = (from_index, to_index) else { return state.clone() };
            let source = &state.workflows[from_index];
            let target = &state.workflows[to_index];
            if !source.grid.tiles.contains_key(&tile_id) {
                return state.clone();
            }
            if grid_owns_tile(&target.grid, &tile_id) {
                let focused = apply(&target.grid, StudySpaceAction::Focus { id: tile_id.clone() });
                return with_grid_at(
                    &WorkflowState { active_workflow_id: to_workflow_id, zoom: WorkflowZoom::Grid, ..state.clone() },
                    to_index,
                    focused,
                );
            }
            move_tile_between(state, from_index, to_index, &tile_id, column_id.as_deref(), row_id.as_deref())
        }
    }
}

pub fn workflow_switch_direction(
    event: Option<&KeyEventLike>,
) -> Option<i8> {
    let event = event?;
    if !event.ctrl_key || !event.alt_key || event.meta_key || event.shift_key {
        return None;
    }
    match event.key.to_lowercase().as_str() {
        "arrowleft" => Some(-1),
        "arrowright" => Some(1),
        _ => None,
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyEventLike {
    pub key: String,
    pub ctrl_key: bool,
    pub alt_key: bool,
    pub meta_key: bool,
    pub shift_key: bool,
}

pub fn zoom_step_from_pinch(delta_y: f64, delta_mode: i64, accumulator: f64) -> (f64, i8, bool) {
    let delta = if delta_y.is_finite() { delta_y } else { 0.0 };
    let pixels = delta * if delta_mode == 1 { 16.0 } else { 1.0 };
    let acc = (if accumulator.is_finite() { accumulator } else { 0.0 }) + pixels;
    if acc.abs() >= PINCH_ZOOM_THRESHOLD {
        (0.0, if acc > 0.0 { 1 } else { -1 }, true)
    } else {
        (acc, 0, false)
    }
}

pub fn workflow_drop_action(tile_id: &str, from: &str, to: &str, row_id: Option<&str>) -> WorkflowAction {
    WorkflowAction::MoveTileToWorkflow {
        tile_id: tile_id.to_owned(),
        from_workflow_id: from.to_owned(),
        to_workflow_id: to.to_owned(),
        row_id: row_id.map(str::to_owned),
        column_id: None,
    }
}

#[allow(dead_code)]
fn unused_storage_keys() -> (&'static str, &'static str) {
    (STUDY_SPACE_STORAGE_KEY, WORKFLOW_STORAGE_KEY)
}
