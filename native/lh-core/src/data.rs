//! The data-directory seam, shared with the Electron app (`config.ts`).
//!
//! `LH_DATA_DIR` relocates every mutable record. Unset, the native app
//! resolves `<repo>/data` by walking up from the executable's location, then
//! from the compile-time source directory (the shared target dir used by this
//! workspace sits outside the checkout). This matches `config.ts` and means a
//! launch from another working directory still finds the snapshot. A packaged
//! build with no repo markers falls back to `data` beside the executable.
//! The snapshot lives in a `native/` subfolder so it cannot collide with the
//! Electron app's files.

use std::path::{Path, PathBuf};

/// Markers of a source checkout root (both are present at `<repo>/`).
const ROOT_MARKERS: [&str; 2] = ["native/Cargo.toml", "config.ts"];

/// Where this crate was built (`<repo>/native/lh-core`). The second anchor is
/// needed because this workspace uses a shared target dir *outside* the
/// checkout, so walking up from `current_exe()` alone cannot find `<repo>`.
const SOURCE_DIR: &str = env!("CARGO_MANIFEST_DIR");

/// Resolve the data directory synchronously (no I/O, no async runtime).
pub fn data_dir() -> PathBuf {
    std::env::var_os("LH_DATA_DIR").map(PathBuf::from).unwrap_or_else(default_data_dir)
}

/// Default data dir for this process: anchor on `current_exe()`, never on the
/// current working directory (which may be anything for a packaged app).
fn default_data_dir() -> PathBuf {
    let exe = std::env::current_exe().ok();
    resolve_default(exe.as_deref(), Some(Path::new(SOURCE_DIR)))
}

/// Pure form of the default resolution, so it can be tested with fake paths.
/// `source` is the compile-time source directory; it is ignored when the
/// executable itself sits inside a checkout (e.g. a normal dev build).
fn resolve_default(exe: Option<&Path>, source: Option<&Path>) -> PathBuf {
    let exe_root = exe.and_then(Path::parent).and_then(find_repo_root);
    if let Some(root) = exe_root.or_else(|| source.and_then(find_repo_root)) {
        return root.join("data");
    }
    match exe.and_then(Path::parent) {
        Some(dir) => dir.join("data"),
        None => PathBuf::from("data"),
    }
}

/// Walk up from the executable looking for the checkout root.
fn find_repo_root(start: &Path) -> Option<PathBuf> {
    start
        .ancestors()
        .find(|dir| ROOT_MARKERS.iter().all(|marker| dir.join(marker).exists()))
        .map(Path::to_path_buf)
}

/// Path of the snapshot file inside `data_dir`.
pub fn snapshot_path(data_dir: &Path) -> PathBuf {
    data_dir.join("native").join("snapshot.json")
}

/// Path of the native settings file inside `data_dir`. The Workspace layout
/// and its shortcut bindings live in a namespaced `workspace` section here;
/// the shared backend's `settings.json` is a different, sidecar-owned file.
pub fn native_settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join("native").join("settings.json")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT_DIR: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("lh-data-test-{}-{id}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn snapshot_path_is_namespaced() {
        assert_eq!(snapshot_path(Path::new("data")), Path::new("data/native/snapshot.json"));
    }

    #[test]
    fn native_settings_path_is_namespaced() {
        assert_eq!(native_settings_path(Path::new("data")), Path::new("data/native/settings.json"));
    }

    #[test]
    fn default_resolves_to_repo_data_from_exe_path() {
        let dir = TempDir::new();
        for marker in ROOT_MARKERS {
            let path = dir.0.join(marker);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"").unwrap();
        }
        let exe = dir.0.join("target").join("debug").join("lh-app.exe");
        assert_eq!(resolve_default(Some(&exe), None), dir.0.join("data"));
    }

    #[test]
    fn shared_target_dir_uses_the_compile_time_source_root() {
        let repo = TempDir::new();
        for marker in ROOT_MARKERS {
            let path = repo.0.join(marker);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"").unwrap();
        }
        // The shared target dir can live outside the checkout; the exe path
        // then has no repo markers, but the source anchor still does.
        let exe = TempDir::new();
        let source = repo.0.join("native").join("lh-core");
        std::fs::create_dir_all(&source).unwrap();
        let exe_path = exe.0.join("release").join("lh-app.exe");
        assert_eq!(resolve_default(Some(&exe_path), Some(&source)), repo.0.join("data"));
    }

    #[test]
    fn packaged_fallback_uses_executable_directory() {
        let dir = TempDir::new();
        let exe = dir.0.join("bin").join("lh-app.exe");
        assert_eq!(resolve_default(Some(&exe), None), dir.0.join("bin").join("data"));
        assert_eq!(resolve_default(None, None), PathBuf::from("data"));
    }
}
