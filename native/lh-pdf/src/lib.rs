//! PDF viewer engine for the native app (T177).
//!
//! Pure, testable pieces live here: an LRU page-image cache and the web's
//! zoom/fit maths. The pdfium-backed engine loads a matching prebuilt DLL at
//! runtime and reports its absence instead of showing a loading state. Slint
//! images are created on the UI thread by `lh-app`, so none of this crate
//! depends on Slint.

pub mod cache;
pub mod engine;
pub mod zoom;

pub use cache::{CachedPage, PageCache};
pub use engine::{engine_available, library_path, Engine, PageImage};
pub use zoom::{
    clamp_scale, fit_page, fit_width, next_zoom_step, previous_zoom_step, wheel_delta_to_scale, zoom_anchor_offset,
    zoom_percent, MAX_SCALE, MIN_SCALE, ZOOM_STEPS,
};
