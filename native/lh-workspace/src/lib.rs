//! Pure Workspace layout engine ported from `src/core/study-space`.
//!
//! No UI, no async, no filesystem: the crate mirrors the web reducer, fill,
//! geometry, drag-and-drop, shortcut and workflow rules so the native shell can
//! paint a layout from the same localStorage JSON (`lh.studyspace.v1` grid bytes
//! inside the `lh.studyspace.v2` workflow root). See `../../native/ARCHITECTURE.md`.

pub mod dnd;
pub mod fill;
pub mod geometry;
pub mod grid;
pub mod keyboard;
pub mod kinds;
pub mod layout;
pub mod overview;
pub mod shortcut_map;
pub mod shortcuts;
pub mod workflows;

pub use dnd::{apply_drop, drop_target_at, DndGeometry, DndTarget, DragSource};
pub use fill::{absorb_empty_columns, fill_strip_widths, width_from_free_pointer, width_from_left_pointer, width_from_pointer};
pub use geometry::{drop_target_from_point, pane_geometry, scroll_left_for_drag};
pub use grid::{grid_key_for, grid_reading_order, prune_grid, rows_of};
pub use kinds::{is_tile_kind, make_tile_id, tile, visible_context_of, TileKind, TileMap, TileRef, TileState};
pub use layout::{
    empty_study_space, parse_study_space, read_study_space, serialize_study_space,
    study_space_reducer, visible_context, write_study_space, FloatingMap, Quarter, StudySpaceAction,
    StudySpaceState, TabGroup, TileStorage, STUDY_SPACE_STORAGE_KEY,
};
pub use shortcuts::{study_space_action_for_workspace, QuarterMoveDirection};
pub use workflows::{
    parse_workflow_state, read_workflow_state, serialize_workflow_state, workflow_reducer,
    WorkflowState, WORKFLOW_STORAGE_KEY,
};
