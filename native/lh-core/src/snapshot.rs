//! Snapshot cache: a synchronous read before the first frame and an atomic
//! write after each background refresh. No loading states (DECISIONS.md).

use crate::model::SNAPSHOT_VERSION;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// The last known good JSON of the main API responses.
///
/// A mismatched `version` makes `read_sync` return `None`: snapshots are a
/// cache, never a migration source.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub version: u32,
    /// ISO-8601 UTC, e.g. `2026-11-30T12:34:56Z`.
    pub saved_at: String,
    /// Path (`/api/…`) → raw response JSON.
    #[serde(default)]
    pub responses: BTreeMap<String, Value>,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self { version: SNAPSHOT_VERSION, saved_at: String::new(), responses: BTreeMap::new() }
    }
}

impl Snapshot {
    /// Read the snapshot synchronously. Missing, corrupt, or wrong-version
    /// files are ignored — the caller starts with an empty cache.
    pub fn read_sync(data_dir: &Path) -> Option<Self> {
        let bytes = fs::read(crate::snapshot_path(data_dir)).ok()?;
        let snapshot: Self = serde_json::from_slice(&bytes).ok()?;
        (snapshot.version == SNAPSHOT_VERSION).then_some(snapshot)
    }

    /// Write temp → fsync → rename, so readers never see a partial file.
    pub fn write_atomic(&self, data_dir: &Path) -> io::Result<()> {
        self.write_atomic_to(&crate::snapshot_path(data_dir))
    }

    /// The same atomic write, with an explicit destination (used by tests).
    pub fn write_atomic_to(&self, target: &Path) -> io::Result<()> {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp = target.with_extension(format!("tmp-{}", std::process::id()));
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        {
            let mut file = File::create(&tmp)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
        }
        match fs::rename(&tmp, target) {
            Ok(()) => Ok(()),
            // Some Windows filesystems still refuse rename-over-existing.
            // Removing first is a fallback; the temp file is fully written
            // and fsynced either way.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                fs::remove_file(target)?;
                fs::rename(&tmp, target)
            }
            Err(error) => {
                let _ = fs::remove_file(&tmp);
                Err(error)
            }
        }
    }

    pub fn get(&self, path: &str) -> Option<&Value> {
        self.responses.get(path)
    }

    pub fn set(&mut self, path: impl Into<String>, value: Value) {
        self.responses.insert(path.into(), value);
    }

    /// Stamp `saved_at` with the current UTC time before writing.
    pub fn stamp(&mut self) {
        self.saved_at = iso_utc_now();
    }
}

/// Minimal civil-from-days conversion: no `chrono` dependency in the app.
fn iso_utc_now() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64;
    let days = secs.div_euclid(86_400);
    let seconds_of_day = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    let year = if month <= 2 { year + 1 } else { year };
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        seconds_of_day / 3_600,
        (seconds_of_day % 3_600) / 60,
        seconds_of_day % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT_DIR: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new() -> Self {
            let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("lh-snapshot-test-{}-{id}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn atomic_write_then_sync_read() {
        let dir = TempDir::new();
        let mut snapshot = Snapshot::default();
        snapshot.set("/api/health", json!({"status": "ok"}));
        snapshot.set("/api/settings", json!({"version": 1}));
        snapshot.write_atomic(&dir.0).unwrap();

        let target = crate::snapshot_path(&dir.0);
        assert!(target.is_file());
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1, "no temp file left behind");

        let read = Snapshot::read_sync(&dir.0).unwrap();
        assert_eq!(read, snapshot);

        // A second write replaces the first atomically.
        let mut next = Snapshot::default();
        next.set("/api/health", json!({"status": "updated"}));
        next.write_atomic(&dir.0).unwrap();
        assert_eq!(Snapshot::read_sync(&dir.0).unwrap(), next);
    }

    #[test]
    fn version_mismatch_ignored() {
        let dir = TempDir::new();
        let mut wrong = Snapshot { version: SNAPSHOT_VERSION + 1, ..Snapshot::default() };
        wrong.set("/api/health", json!({"status": "future"}));
        wrong.write_atomic(&dir.0).unwrap();
        assert!(Snapshot::read_sync(&dir.0).is_none());
    }

    #[test]
    fn missing_or_corrupt_file_ignored() {
        let dir = TempDir::new();
        assert!(Snapshot::read_sync(&dir.0).is_none());
        fs::create_dir_all(dir.0.join("native")).unwrap();
        fs::write(crate::snapshot_path(&dir.0), b"{not json").unwrap();
        assert!(Snapshot::read_sync(&dir.0).is_none());
    }

    #[test]
    fn stamp_is_iso_utc() {
        let mut snapshot = Snapshot::default();
        snapshot.stamp();
        assert!(snapshot.saved_at.ends_with('Z'));
        assert_eq!(snapshot.saved_at.len(), 20);
        assert_eq!(&snapshot.saved_at[4..5], "-");
        assert_eq!(&snapshot.saved_at[10..11], "T");
    }
}
