//! Launch seam for the real backend sidecar (T171).
//!
//! The native app and Electron share one data directory. A lock file at its
//! root makes that explicit instead of relying on two silent writers: the
//! first app creates `<data-dir>/.lh-data.lock`, the second gets a clear
//! message. The lock is released on drop (including early startup failures).
//!
//! The capability token for the desktop gate is generated here and passed
//! ONLY in the child's environment. stdio-host turns it into the
//! `x-learnharness-desktop` header on each Request; it never appears in a
//! command line or on the protocol stream.

use crate::ClientConfig;
use getrandom::fill;
use serde::Deserialize;
use std::env;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

/// Lock file name at the SHARED data-dir root (not under native/): both
/// Electron and the native app look for exactly this file.
pub const LOCK_FILE: &str = ".lh-data.lock";
/// The origin stdio-host builds Requests on; dispatch trusts it via
/// LH_APP_ORIGIN (passed to the child below).
pub const SIDECAR_ORIGIN: &str = "http://lh.local";

#[derive(Debug, thiserror::Error)]
pub enum LaunchError {
    #[error("data directory {path} is locked by another LearnHarness app (pid {pid}); close that app before starting this one, or remove the lock file if it exited unexpectedly")]
    Locked { path: PathBuf, pid: u32 },
    #[error("data directory i/o error: {0}")]
    Io(#[from] io::Error),
}

#[derive(Deserialize)]
struct LockRecord {
    pid: u32,
}

/// Resolve the sidecar executable: LH_SIDECAR wins; otherwise the real
/// `lh-sidecar(.exe)` next to the running app; otherwise the mock (next to
/// the app when present, else from PATH). Pure so it can be tested with
/// fake paths instead of touching this test process's directory.
pub fn resolve_sidecar(exe: Option<&Path>, override_path: Option<&OsStr>) -> PathBuf {
    if let Some(value) = override_path {
        if !value.is_empty() {
            return PathBuf::from(value);
        }
    }
    let (sidecar, mock) = if cfg!(windows) {
        ("lh-sidecar.exe", "lh-mock-sidecar.exe")
    } else {
        ("lh-sidecar", "lh-mock-sidecar")
    };
    if let Some(dir) = exe.and_then(Path::parent) {
        let real = dir.join(sidecar);
        if real.is_file() {
            return real;
        }
        let fallback = dir.join(mock);
        if fallback.is_file() {
            return fallback;
        }
    }
    PathBuf::from(mock)
}

fn current_exe() -> Option<PathBuf> {
    std::env::current_exe().ok()
}

/// The executable chosen for this process.
pub fn sidecar_command() -> PathBuf {
    let override_path = env::var_os("LH_SIDECAR");
    resolve_sidecar(current_exe().as_deref(), override_path.as_deref())
}

/// A fresh per-launch capability (>= 64 chars, as the gate requires). An
/// operator-supplied secret is honoured so tests/fixtures can pin it.
fn desktop_token() -> String {
    if let Ok(existing) = env::var("LH_DESKTOP_API_SECRET") {
        if existing.len() >= 64 {
            return existing;
        }
    }
    let mut bytes = [0u8; 32];
    if fill(&mut bytes).is_err() {
        // Last-ditch entropy if the OS RNG is unavailable; never a short
        // token, because the dispatcher would refuse it outright.
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
        bytes[..8].copy_from_slice(&now.as_nanos().to_le_bytes()[..8]);
        bytes[8..12].copy_from_slice(&std::process::id().to_le_bytes());
    }
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A `ClientConfig` pointed at the real sidecar with the same data/auth-dir
/// seam the Electron backend uses (`config.ts`, `electron/main.cjs`).
pub fn sidecar_config(data_dir: &Path) -> Result<ClientConfig, LaunchError> {
    let command = sidecar_command();
    let mut config = ClientConfig::new(&command);
    if let Some(dir) = command.parent() {
        config = config.current_dir(dir);
    }
    for arg in env::var("LH_SIDECAR_ARGS").unwrap_or_default().split_whitespace() {
        config = config.arg(arg);
    }
    let auth_file = env::var_os("LH_AUTH_FILE")
        .map(PathBuf::from)
        .unwrap_or_else(|| data_dir.join("auth.json"));
    config = config
        .env("LH_DATA_DIR", data_dir.as_os_str().to_string_lossy())
        .env("LH_AUTH_FILE", auth_file.as_os_str().to_string_lossy())
        .env("LH_DESKTOP_SERVER", "1")
        .env("LH_DESKTOP_API_SECRET", desktop_token())
        .env("LH_APP_ORIGIN", SIDECAR_ORIGIN)
        .env("NODE_ENV", "production");
    Ok(config)
}

/// Best-effort liveness check for a stale lock. Failure to check fails
/// closed: keep the lock and show the clear "locked" message.
fn pid_alive(pid: u32) -> bool {
    let expected = pid.to_string();
    #[cfg(windows)]
    {
        match Command::new("tasklist").args(["/FI", &format!("PID eq {expected}"), "/NH"]).output() {
            Ok(output) => String::from_utf8_lossy(&output.stdout)
                .lines()
                .any(|line| line.split_whitespace().nth(1) == Some(expected.as_str())),
            Err(_) => true,
        }
    }
    #[cfg(not(windows))]
    {
        Command::new("kill")
            .args(["-0", &expected])
            .status()
            .map(|status| status.success())
            .unwrap_or(true)
    }
}

pub fn lock_path(data_dir: &Path) -> PathBuf {
    data_dir.join(LOCK_FILE)
}

/// Exclusive ownership of the shared data dir, held for the app's lifetime.
/// A lock left by a process that is no longer running is reclaimed once.
#[derive(Debug)]
pub struct DataDirLock {
    // Held open for the lifetime of the guard; the file itself is removed
    // on drop, so the handle is intentionally never read.
    _file: File,
    path: PathBuf,
    pid: u32,
}

impl DataDirLock {
    pub fn acquire(data_dir: &Path) -> Result<Self, LaunchError> {
        let path = lock_path(data_dir);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let pid = std::process::id();
        for attempt in 0..2 {
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut file) => {
                    writeln!(
                        file,
                        "{{\"pid\":{pid},\"app\":\"native\",\"at\":\"{}\"}}",
                        SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
                    )?;
                    file.flush()?;
                    return Ok(Self { _file: file, path, pid });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    let owner = fs::read_to_string(&path)
                        .ok()
                        .and_then(|text| serde_json::from_str::<LockRecord>(&text).ok())
                        .map(|record| record.pid);
                    let stale = owner.map(|owner| owner != pid && !pid_alive(owner)).unwrap_or(false);
                    if stale && attempt == 0 {
                        let _ = fs::remove_file(&path);
                        continue;
                    }
                    return Err(LaunchError::Locked { path, pid: owner.unwrap_or(0) });
                }
                Err(error) => return Err(error.into()),
            }
        }
        unreachable!("the stale-lock path is retried exactly once")
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for DataDirLock {
    fn drop(&mut self) {
        // Only remove our own lock: a reclaimed stale lock may already have
        // a new owner by the time this guard is dropped.
        let ours = fs::read_to_string(&self.path)
            .ok()
            .and_then(|text| serde_json::from_str::<LockRecord>(&text).ok())
            .map(|record| record.pid == self.pid)
            .unwrap_or(false);
        if ours {
            let _ = fs::remove_file(&self.path);
        }
    }
}
