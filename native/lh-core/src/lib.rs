//! Types shared by the native app and its sidecar, plus the snapshot cache
//! and the pure-Rust mirror of the theme/motion token tables.
//!
//! T170 (NA foundation). See `../ARCHITECTURE.md` and `../PROTOCOL.md`.

pub mod data;
pub mod fixtures;
pub mod model;
pub mod protocol;
pub mod settings;
pub mod snapshot;
pub mod theme;
pub mod today;

pub use data::{data_dir, native_settings_path, snapshot_path};
pub use model::{Look, Mode, Page, SNAPSHOT_PATHS};
pub use settings::{decode_keys, decode_models, decode_prompts, decode_themes, mask_key, KeyDraft, SettingsDraft, UsageReport};
pub use snapshot::Snapshot;
pub use theme::{motion, tokens, MotionTokens, ThemeTokens};
pub use today::{build_calendar_cells, widget_tiles, TaskState, TodayResponse, TodayWriteResponse};
