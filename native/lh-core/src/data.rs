//! The data-directory seam, shared with the Electron app (`config.ts`).
//!
//! `LH_DATA_DIR` relocates every mutable record; unset, the app uses `./data`
//! relative to its working directory. The snapshot lives in a `native/`
//! subfolder so it cannot collide with the Electron app's files.

use std::path::{Path, PathBuf};

/// Resolve the data directory synchronously (no I/O, no async runtime).
pub fn data_dir() -> PathBuf {
    std::env::var_os("LH_DATA_DIR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("data"))
}

/// Path of the snapshot file inside `data_dir`.
pub fn snapshot_path(data_dir: &Path) -> PathBuf {
    data_dir.join("native").join("snapshot.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_path_is_namespaced() {
        assert_eq!(snapshot_path(Path::new("data")), Path::new("data/native/snapshot.json"));
    }
}
