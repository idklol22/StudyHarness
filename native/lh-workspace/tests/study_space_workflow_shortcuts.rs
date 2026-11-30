//! One-for-one ports of `tests/study-space-workflow-shortcuts.test.ts` (9 cases).

mod common;

use lh_workspace::layout::empty_study_space;
use lh_workspace::workflows::{
    active_workflow, workflow_reducer, workflow_switch_direction, zoom_step_from_pinch,
    KeyEventLike, Workflow, WorkflowAction, WorkflowState, WorkflowZoom, PINCH_ZOOM_THRESHOLD,
};

fn key(name: &str, ctrl: bool, alt: bool, meta: bool, shift: bool) -> KeyEventLike {
    KeyEventLike {
        key: name.to_owned(),
        ctrl_key: ctrl,
        alt_key: alt,
        meta_key: meta,
        shift_key: shift,
    }
}

fn wf(id: &str, name: &str) -> Workflow {
    Workflow { id: id.to_owned(), name: name.to_owned(), grid: empty_study_space() }
}

fn root(workflows: Vec<Workflow>, active: &str, zoom: WorkflowZoom) -> WorkflowState {
    WorkflowState { workflows, active_workflow_id: active.to_owned(), zoom }
}

// -------------------------------------- exact-modifier detection of the switch chord

#[test]
fn accepts_ctrl_alt_arrow_left_right() {
    assert_eq!(workflow_switch_direction(Some(&key("ArrowLeft", true, true, false, false))), Some(-1));
    assert_eq!(workflow_switch_direction(Some(&key("ArrowRight", true, true, false, false))), Some(1));
    // Lower-case keys are accepted too (the pure helper lower-cases `key`).
    assert_eq!(workflow_switch_direction(Some(&key("arrowleft", true, true, false, false))), Some(-1));
    assert_eq!(workflow_switch_direction(Some(&key("arrowright", true, true, false, false))), Some(1));
}

#[test]
fn rejects_every_other_chord_and_key() {
    assert_eq!(workflow_switch_direction(Some(&key("ArrowLeft", false, true, false, false))), None, "Alt only is not enough");
    assert_eq!(workflow_switch_direction(Some(&key("ArrowLeft", true, false, false, false))), None, "Ctrl only is not enough");
    assert_eq!(workflow_switch_direction(Some(&key("ArrowLeft", true, true, true, false))), None, "Meta must be absent");
    assert_eq!(workflow_switch_direction(Some(&key("ArrowLeft", true, true, false, true))), None, "Shift must be absent");
    assert_eq!(workflow_switch_direction(Some(&key("ArrowUp", true, true, false, false))), None);
    assert_eq!(workflow_switch_direction(Some(&key("ArrowDown", true, true, false, false))), None);
    assert_eq!(workflow_switch_direction(Some(&key("a", true, true, false, false))), None);
    assert_eq!(workflow_switch_direction(Some(&key("", true, true, false, false))), None);
    assert_eq!(workflow_switch_direction(None), None);
    assert_eq!(workflow_switch_direction(Some(&key("", true, true, false, false))), None, "no key is a no-op");
}

#[test]
fn wraps_at_both_ends_via_switch_workflow() {
    let state = root(vec![wf("wf-1", "A"), wf("wf-2", "B"), wf("wf-3", "C")], "wf-1", WorkflowZoom::Workflows);
    let direction = workflow_switch_direction(Some(&key("ArrowLeft", true, true, false, false))).unwrap();
    let prev = workflow_reducer(&state, WorkflowAction::SwitchWorkflow { direction });
    assert_eq!(prev.active_workflow_id, "wf-3", "left from the first wraps to the last");
    assert_eq!(prev.zoom, WorkflowZoom::Grid);
    let last = root(state.workflows.clone(), "wf-3", WorkflowZoom::Grid);
    let direction = workflow_switch_direction(Some(&key("ArrowRight", true, true, false, false))).unwrap();
    let next = workflow_reducer(&last, WorkflowAction::SwitchWorkflow { direction });
    assert_eq!(next.active_workflow_id, "wf-1", "right from the last wraps to the first");
    assert_eq!(next.zoom, WorkflowZoom::Grid);
}

// ---------------------------------------------------------------- zoomStepFromPinch

#[test]
fn accumulates_pixel_mode_deltas_and_fires_at_the_threshold() {
    let (acc, _dir, fired) = zoom_step_from_pinch(50.0, 0, 0.0);
    assert!(!fired);
    assert_eq!(acc, 50.0);
    let (acc, dir, fired) = zoom_step_from_pinch(50.0, 0, acc);
    assert!(fired);
    assert_eq!(acc, 0.0, "the accumulator resets after a step");
    assert_eq!(dir, 1, "positive delta means zoom out");
}

#[test]
fn converts_line_mode_deltas_by_16_pixels() {
    let (_, dir, fired) = zoom_step_from_pinch(5.0, 1, 0.0); // 5 lines * 16 = 80px
    assert!(fired);
    assert_eq!(dir, 1);
    let (_, _, fired) = zoom_step_from_pinch(4.0, 1, 0.0);
    assert!(!fired, "64px stays below the threshold");
}

#[test]
fn fires_zoom_in_on_negative_deltas_and_ignores_nan() {
    let (acc, dir, fired) = zoom_step_from_pinch(-90.0, 0, 0.0);
    assert!(fired);
    assert_eq!(dir, -1, "negative delta means zoom in");
    assert_eq!(acc, 0.0);
    let (acc, _, fired) = zoom_step_from_pinch(f64::NAN, 0, 0.0);
    assert!(!fired);
    assert_eq!(acc, 0.0);
    let (acc, _, _) = zoom_step_from_pinch(f64::INFINITY, 0, 0.0);
    assert_eq!(acc, 0.0, "non-finite deltas are treated as zero");
}

#[test]
fn uses_the_shared_80px_threshold() {
    assert_eq!(PINCH_ZOOM_THRESHOLD, 80.0);
    let (_, _, fired) = zoom_step_from_pinch(79.0, 0, 0.0);
    assert!(!fired);
    let (_, _, fired) = zoom_step_from_pinch(80.0, 0, 0.0);
    assert!(fired);
}

// -------------------------------------------------------- zoomOut / zoomIn stage order

#[test]
fn walks_grid_overview_workflows_and_back_staying_at_the_ends() {
    let mut state = root(vec![wf("wf-1", "A")], "wf-1", WorkflowZoom::Grid);
    assert_eq!(state.zoom, WorkflowZoom::Grid);
    state = workflow_reducer(&state, WorkflowAction::ZoomOut);
    assert_eq!(state.zoom, WorkflowZoom::Overview);
    state = workflow_reducer(&state, WorkflowAction::ZoomOut);
    assert_eq!(state.zoom, WorkflowZoom::Workflows);
    assert_eq!(workflow_reducer(&state, WorkflowAction::ZoomOut), state, "stays at workflows");
    state = workflow_reducer(&state, WorkflowAction::ZoomIn);
    assert_eq!(state.zoom, WorkflowZoom::Overview);
    state = workflow_reducer(&state, WorkflowAction::ZoomIn);
    assert_eq!(state.zoom, WorkflowZoom::Grid);
    assert_eq!(workflow_reducer(&state, WorkflowAction::ZoomIn), state, "stays at grid");
}

#[test]
fn selecting_or_switching_a_workflow_always_returns_to_grid() {
    let state = root(vec![wf("wf-1", "A"), wf("wf-2", "B")], "wf-1", WorkflowZoom::Workflows);
    assert_eq!(workflow_reducer(&state, WorkflowAction::SelectWorkflow { id: "wf-2".to_owned() }).zoom, WorkflowZoom::Grid);
    assert_eq!(workflow_reducer(&state, WorkflowAction::SwitchWorkflow { direction: 1 }).zoom, WorkflowZoom::Grid);
    assert_eq!(active_workflow(&state).id, "wf-1", "activeWorkflow resolves the active id");
}
