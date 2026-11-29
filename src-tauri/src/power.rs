//! T24 power-state equivalent: best-effort battery detection plus a persisted
//! snapshot for the server's daily scheduler. Failures are logs, never boot
//! blockers.

use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use crate::state::{lock, AppState};

/// "power" is the safe default when the OS API is unavailable.
pub fn detect() -> String {
    #[cfg(windows)]
    {
        #[repr(C)]
        #[derive(Default)]
        struct SystemPowerStatus {
            ac_line_status: u8,
            battery_flag: u8,
            battery_life_percent: u8,
            reserved1: u8,
            battery_life_time: u32,
            battery_full_charge_time: u32,
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetSystemPowerStatus(status: *mut SystemPowerStatus) -> i32;
        }
        let mut status = SystemPowerStatus::default();
        // AC line status: 0 = offline, 1 = online, 255 = unknown.
        // Battery flag 0x80 = no battery present.
        if unsafe { GetSystemPowerStatus(&mut status) } != 0
            && status.ac_line_status == 0
            && status.battery_flag & 0x80 == 0
        {
            return "battery".into();
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(entries) = fs::read_dir("/sys/class/power_supply") {
            for entry in entries.flatten() {
                let path = entry.path().join("status");
                if let Ok(contents) = fs::read_to_string(path) {
                    if contents.trim() == "Discharging" {
                        return "battery".into();
                    }
                }
            }
        }
    }
    // macOS: no stable, sandbox-free battery probe here; default to mains.
    "power".into()
}

/// Write the same `power-state.json` record Electron writes for the scheduler.
pub fn write_snapshot(data_dir: Option<&PathBuf>, state: &str) {
    let Some(dir) = data_dir else { return };
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let body = format!(
        "{{\n\t\"state\": \"{state}\",\n\t\"at\": \"{}\"\n}}\n",
        chrono_like_now()
    );
    let _ = fs::write(dir.join("power-state.json"), body);
}

fn chrono_like_now() -> String {
    // RFC 3339 UTC without pulling in a date crate.
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (year, month, day) = civil_from_days(days as i64);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// Howard Hinnant's civil-from-days algorithm.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

/// Poll every 30 s; push only on change. A late renderer gets a snapshot via
/// `lh_power_state`, so a missed event is harmless.
pub fn spawn_monitor(app: AppHandle, state: AppState) {
    thread::spawn(move || loop {
        let next = detect();
        let previous = {
            let mut guard = lock(&state.power);
            let previous = guard.clone();
            if *guard != next {
                *guard = next.clone();
            }
            previous
        };
        let dir = lock(&state.data_dir).clone();
        write_snapshot(dir.as_ref(), &next);
        if previous != next {
            let _ = app.emit("lh-power-state", next);
        }
        thread::sleep(Duration::from_secs(30));
    });
}

/// Handy for the setup path: seed + persist once, no thread involved.
pub fn initialize(app: &AppHandle, state: &AppState) {
    let next = detect();
    *lock(&state.power) = next.clone();
    let dir = lock(&state.data_dir).clone();
    write_snapshot(dir.as_ref(), &next);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit("lh-power-state", next);
    }
}
