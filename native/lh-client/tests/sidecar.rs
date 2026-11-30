//! End-to-end check against the REAL dispatcher sidecar.
//!
//! Ignored by default: it needs an LH_SIDECAR built by
//! `node scripts/build-sidecar.mjs`. Run with:
//!   $env:LH_SIDECAR = "native/dist/lh-sidecar.exe"
//!   cargo test --manifest-path native/Cargo.toml -- --ignored
use lh_client::launch::{sidecar_config, DataDirLock};
use lh_client::SidecarClient;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;

#[tokio::test]
#[ignore = "requires LH_SIDECAR (built by node scripts/build-sidecar.mjs)"]
async fn real_sidecar_answers_settings() {
    let Some(sidecar) = std::env::var_os("LH_SIDECAR") else { return };
    assert!(PathBuf::from(&sidecar).is_file(), "LH_SIDECAR must name an existing executable");

    let dir = std::env::temp_dir().join(format!("lh-sidecar-e2e-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let _lock = DataDirLock::acquire(&dir).unwrap();
    let config = sidecar_config(&dir).unwrap();
    let client = SidecarClient::spawn(config).unwrap();

    // /api/settings is a real CA route and needs no BYOK keys or network.
    let settings: Value = client.get_json("/api/settings").await.expect("sidecar reply");
    assert!(settings.is_object(), "expected a settings object, got {settings}");

    drop(_lock);
    let _ = fs::remove_dir_all(&dir);
}
