//! The native 3D knowledge graph (T179).
//!
//! `layout` and `camera` are pure and testable without a GPU; `model` folds the
//! web's `/api/study/map` payload into the subject/topic/idea tree; `gl` draws
//! that tree on the femtovg OpenGL context through Slint's rendering notifier.

pub mod camera;
pub mod gl;
pub mod layout;
pub mod model;

pub use camera::{
    ease_in_out_cubic, fit_distance, fit_target_frame, focus_action, focus_distance,
    frame_distance, start_glide, Camera, ClusterBounds, FocusKind, Glide, RotationEvent,
    RotationOutput, RotationState, AUTO_ROTATE_RAMP_MS, AUTO_ROTATE_RESUME_MS,
    AUTO_ROTATE_SPEED, MOTION_MS,
};
pub use layout::{build_knowledge_tree, fibonacci_sphere, Layout3D, Node, Vec3};
pub use model::{decode_study_map, GraphInput, GraphNode, GraphNodeKind};
