//! Types shared by the native app and its sidecar, plus the snapshot cache
//! and the pure-Rust mirror of the theme/motion token tables.
//!
//! T170 (NA foundation). See `../ARCHITECTURE.md` and `../PROTOCOL.md`.

pub mod data;
pub mod model;
pub mod protocol;
pub mod snapshot;
pub mod theme;

pub use data::{data_dir, snapshot_path};
pub use model::{Look, Mode, Page, SNAPSHOT_PATHS};
pub use snapshot::Snapshot;
pub use theme::{motion, tokens, MotionTokens, ThemeTokens};
