//! End-to-end check against the REAL dispatcher sidecar.
//!
//! Ignored by default: it needs the SEA built by
//! `node scripts/build-sidecar.mjs`. The executable is resolved from
//! `CARGO_MANIFEST_DIR/../dist`, so no env setup is required; override it with
//! an ABSOLUTE path when testing a build elsewhere:
//!   $env:LH_SIDECAR = "C:\path\to\repo\native\dist\lh-sidecar.exe"
//!   cargo test --manifest-path native/Cargo.toml --test sidecar -- --ignored
use lh_client::launch::{sidecar_config, DataDirLock};
use lh_client::SidecarClient;
use lh_core::model::{snapshot_route, SNAPSHOT_PATHS};
use serde_json::Value;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};

struct EnvGuard {
    key: &'static str,
    previous: Option<OsString>,
}

impl EnvGuard {
    fn set(key: &'static str, value: &OsStr) -> Self {
        let guard = Self { key, previous: std::env::var_os(key) };
        std::env::set_var(key, value);
        guard
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        match &self.previous {
            Some(value) => std::env::set_var(self.key, value),
            None => std::env::remove_var(self.key),
        }
    }
}

/// The built sidecar lives two directories above this crate's manifest
/// (`native/lh-client` → `native/dist`), independent of the test's cwd.
fn default_sidecar() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("dist")
        .join(if cfg!(windows) { "lh-sidecar.exe" } else { "lh-sidecar" })
}

#[tokio::test]
#[ignore = "requires the real sidecar built by node scripts/build-sidecar.mjs"]
async fn real_sidecar_answers_every_snapshot_path() {
    let chosen = std::env::var_os("LH_SIDECAR").map(PathBuf::from).unwrap_or_else(default_sidecar);
    let chosen = if chosen.is_absolute() {
        chosen
    } else {
        // A relative override is relative to the crate, not the test cwd.
        Path::new(env!("CARGO_MANIFEST_DIR")).join(chosen)
    };
    assert!(
        chosen.is_file(),
        "{} must name an existing executable (build it with `node scripts/build-sidecar.mjs`)",
        chosen.display()
    );
    let _env = EnvGuard::set("LH_SIDECAR", chosen.as_os_str());

    let dir = std::env::temp_dir().join(format!("lh-sidecar-e2e-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let _lock = DataDirLock::acquire(&dir).unwrap();
    let config = sidecar_config(&dir).unwrap();
    let client = SidecarClient::spawn(config).unwrap();

    for path in SNAPSHOT_PATHS {
        let route = snapshot_route(path).unwrap_or(path);
        let response = client
            .get_response(route)
            .await
            .unwrap_or_else(|error| panic!("{route} ({path}) did not answer: {error}"));
        assert!(
            (200..300).contains(&response.status),
            "{route} ({path}): HTTP {} {}",
            response.status,
            response.body
        );
        let value: Value = serde_json::from_str(&response.body).expect("JSON response body");
        assert!(value.is_object(), "{route}: expected an object, got {value}");
        match *path {
            "/api/settings" => assert!(value.get("settings").is_some(), "{route}: missing settings envelope"),
            "/api/today" => {
                assert!(value.get("date").is_some(), "{route}: missing date");
                assert!(value.get("groups").and_then(Value::as_array).is_some(), "{route}: missing groups");
            }
            "/api/health" => assert!(
                value.get("themes").and_then(Value::as_array).is_some(),
                "{route}: missing theme catalog"
            ),
            "/api/subjects" => assert!(
                value.get("library").and_then(|library| library.get("subjects")).and_then(Value::as_array).is_some(),
                "{route}: missing library subjects"
            ),
            "/api/workspace" => assert!(
                value.get("nodes").and_then(Value::as_array).is_some(),
                "{route}: missing graph nodes"
            ),
            _ => panic!("unmapped snapshot path {path}"),
        }
    }

    drop(_lock);
    let _ = fs::remove_dir_all(&dir);
}
