//! T171: sidecar discovery and the shared data-dir lock.
use lh_client::launch::{resolve_sidecar, sidecar_config, DataDirLock, LOCK_FILE, SIDECAR_ORIGIN};
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static ENV_LOCK: Mutex<()> = Mutex::new(());

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!("lh-launch-{tag}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

struct EnvGuard {
    key: &'static str,
    previous: Option<std::ffi::OsString>,
}

impl EnvGuard {
    fn set(key: &'static str, value: &str) -> Self {
        let guard = Self { key, previous: std::env::var_os(key) };
        std::env::set_var(key, value);
        guard
    }

    fn remove(key: &'static str) -> Self {
        let guard = Self { key, previous: std::env::var_os(key) };
        std::env::remove_var(key);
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

#[test]
fn sidecar_path_resolution_env_then_exe_dir_then_mock() {
    let dir = TempDir::new("path");
    let exe = dir.0.join("lh-app.exe");
    let chosen = dir.0.join("custom").join("lh-sidecar.exe");

    // An explicit LH_SIDECAR always wins.
    assert_eq!(resolve_sidecar(Some(&exe), Some(chosen.as_os_str())), chosen);
    // Empty override falls through to discovery; nothing is installed yet.
    assert_eq!(resolve_sidecar(Some(&exe), Some(OsStr::new(""))), PathBuf::from("lh-mock-sidecar.exe"));

    // Without an override the real sidecar next to the app is preferred.
    let real = dir.0.join("lh-sidecar.exe");
    fs::write(&real, b"").unwrap();
    assert_eq!(resolve_sidecar(Some(&exe), None), real);

    // ...and the mock is the fallback when no real sidecar is installed.
    fs::remove_file(&real).unwrap();
    let mock = dir.0.join("lh-mock-sidecar.exe");
    fs::write(&mock, b"").unwrap();
    assert_eq!(resolve_sidecar(Some(&exe), None), mock);

    // No app path at all: let PATH find the mock.
    let bare = resolve_sidecar(None, None);
    assert!(bare.file_name().unwrap().to_string_lossy().starts_with("lh-mock-sidecar"));
}

#[test]
fn data_dir_lock_is_exclusive_until_released() {
    let dir = TempDir::new("lock");
    let first = DataDirLock::acquire(&dir.0).expect("first acquire");
    assert!(first.path().is_file());
    assert_eq!(first.path(), dir.0.join(LOCK_FILE));
    let record: serde_json::Value = serde_json::from_str(&fs::read_to_string(first.path()).unwrap()).unwrap();
    assert_eq!(record["pid"], std::process::id());

    let blocked = DataDirLock::acquire(&dir.0).expect_err("second acquire must fail");
    let message = blocked.to_string();
    assert!(message.contains("locked"), "clear message, got: {message}");
    assert!(message.contains(&std::process::id().to_string()));

    drop(first);
    assert!(!first_path_exists(&dir.0));
    let second = DataDirLock::acquire(&dir.0).expect("lock released on drop");
    drop(second);
    assert!(!first_path_exists(&dir.0));
}

fn first_path_exists(dir: &Path) -> bool { dir.join(LOCK_FILE).exists() }

#[test]
fn config_targets_sidecar_with_shared_data_dir_and_capability() {
    let _guard = ENV_LOCK.lock().unwrap();
    let dir = TempDir::new("config");
    let fake = dir.0.join("lh-sidecar.exe");
    fs::write(&fake, b"").unwrap();
    let _sidecar = EnvGuard::set("LH_SIDECAR", fake.to_str().unwrap());
    let _secret = EnvGuard::remove("LH_DESKTOP_API_SECRET");
    let _args = EnvGuard::remove("LH_SIDECAR_ARGS");

    let config = sidecar_config(&dir.0).unwrap();
    assert_eq!(config.command, fake);
    assert_eq!(config.current_dir.as_deref(), Some(dir.0.as_path()));
    let env = |key: &str| config.envs.iter().find(|(name, _)| name == key).map(|(_, value)| value.clone());
    assert_eq!(env("LH_DATA_DIR").as_deref(), Some(dir.0.to_str().unwrap()));
    assert_eq!(env("LH_AUTH_FILE").as_deref(), Some(dir.0.join("auth.json").to_str().unwrap()));
    assert_eq!(env("LH_DESKTOP_SERVER").as_deref(), Some("1"));
    assert_eq!(env("LH_APP_ORIGIN").as_deref(), Some(SIDECAR_ORIGIN));
    let token = env("LH_DESKTOP_API_SECRET").unwrap();
    assert!(token.len() >= 64, "the desktop gate requires a 64+ char token");
    assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
}
