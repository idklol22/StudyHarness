//! Bundled Next standalone server lifecycle.
//!
//! The payload is curated by `scripts/build-server.mjs` (the Electron shell's
//! existing curation model): `next build` produces `.next/standalone/`, then
//! that script copies `.next/static` + `public/`, reassembles plugin assets and
//! refuses to ship `data/` or dev credentials. Here we (a) validate the same
//! invariants at launch, (b) spawn `server.js` with a plain Node runtime, and
//! (c) poll until the loopback HTTP endpoint answers before opening a window.
//!
//! Unlike Electron there is no bundled Node binary in a Tauri app. Resolution
//! order is `LH_NODE_BIN` → `node`/`node.exe` on PATH. No secret is ever stored
//! in source: the desktop capability is a fresh 64-char random hex per launch.

use std::env;
use std::fs;
use std::io::{BufRead, BufReader};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

/// Everything `lib.rs` needs to boot the window.
pub struct Runtime {
    pub url: String,
    pub origin: String,
    pub secret: Option<String>,
    pub server_dir: Option<PathBuf>,
    pub data_dir: PathBuf,
    pub dev: bool,
}

/// Resolve data dir, server payload, port and the per-launch secret.
pub fn prepare(app: &AppHandle) -> Result<Runtime, String> {
    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "cannot resolve repository root from CARGO_MANIFEST_DIR".to_string())?;
    let dev_url = env::var("LH_DEV_URL").ok().filter(|s| !s.trim().is_empty());

    let data_dir = match env::var("LH_DATA_DIR") {
        Ok(path) if !path.trim().is_empty() => PathBuf::from(path),
        _ if dev_url.is_some() => repo_root.join("data"),
        _ => app
            .path()
            .app_data_dir()
            .map_err(|e| format!("cannot resolve app data dir: {e}"))?
            .join("data"),
    };
    fs::create_dir_all(&data_dir)
        .map_err(|e| format!("cannot create data dir {}: {e}", data_dir.display()))?;

    if let Some(url) = dev_url {
        // Dev mirrors Electron: no spawn, no desktop secret, no header gate.
        let url = url.trim_end_matches('/').to_string();
        let origin = origin_of(&url)?;
        return Ok(Runtime {
            url,
            origin,
            secret: None,
            server_dir: None,
            data_dir,
            dev: true,
        });
    }

    let server_dir = resolve_server_dir(app, &repo_root)?;
    validate_payload(&server_dir)?;
    let port = free_port()?;
    let url = format!("http://127.0.0.1:{port}");
    let origin = origin_of(&url)?;
    let secret = random_hex(32)?;

    Ok(Runtime {
        url,
        origin,
        secret: Some(secret),
        server_dir: Some(server_dir),
        data_dir,
        dev: false,
    })
}

fn resolve_server_dir(app: &AppHandle, repo_root: &Path) -> Result<PathBuf, String> {
    if let Ok(dir) = env::var("LH_SERVER_DIR") {
        if !dir.trim().is_empty() {
            let path = PathBuf::from(dir);
            if path.join("server.js").is_file() {
                return Ok(path);
            }
            return Err(format!(
                "LH_SERVER_DIR={} does not contain server.js",
                path.display()
            ));
        }
    }

    // Packaged: tauri.conf.json bundles `.next/standalone` → `server/standalone`.
    if let Ok(resource_dir) = app.path().resource_dir() {
        let path = resource_dir.join("server").join("standalone");
        if path.join("server.js").is_file() {
            return Ok(path);
        }
    }

    // Running from source (without LH_DEV_URL): use the curated repo payload.
    let path = repo_root.join(".next").join("standalone");
    if path.join("server.js").is_file() {
        return Ok(path);
    }

    Err(format!(
        "bundled server not found. Run `npm run build && node scripts/build-server.mjs` \
         (or set LH_SERVER_DIR to a curated .next/standalone). Looked in resource dir and {}",
        path.display()
    ))
}

/// Runtime counterpart of the guards in `scripts/build-server.mjs`.
/// Refusing to launch on a leaked dev secret is deliberately loud.
fn validate_payload(dir: &Path) -> Result<(), String> {
    let required = [
        "server.js",
        ".next/static",
        "public",
        "scripts/plugin-loader.cjs",
        "src/agent/system-prompt.md",
        "src/agent/skills/diagram-design/references/type-flowchart.md",
        "src/agent/prompts/teacher/20-teaching.md",
        "src/agent/prompts/side-chat/00-base.md",
        "src/agent/prompts/side-chat/90-style.md",
    ];
    for asset in required {
        if !dir.join(asset).exists() {
            return Err(format!(
                "server payload is missing {asset}; run `node scripts/build-server.mjs`"
            ));
        }
    }
    for forbidden in [
        "data",
        "auth.json",
        "chatgpt-credentials.json",
        "github-copilot-credentials.json",
        "xai-credentials.json",
        ".env",
        ".env.local",
    ] {
        if dir.join(forbidden).exists() {
            return Err(format!(
                "REFUSING to launch: server payload contains {forbidden} (dev data/secrets would ship)"
            ));
        }
    }
    Ok(())
}

/// Ask the kernel for a free loopback port (same as Electron's `freePort`).
fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("cannot bind a free loopback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("cannot read loopback port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn origin_of(url: &str) -> Result<String, String> {
    let parsed = tauri::Url::parse(url).map_err(|e| format!("invalid server URL {url}: {e}"))?;
    Ok(parsed.origin().ascii_serialization())
}

fn random_hex(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| format!("cannot generate desktop capability: {e}"))?;
    let mut out = String::with_capacity(bytes * 2);
    for byte in buf {
        out.push_str(&format!("{byte:02x}"));
    }
    Ok(out)
}

fn find_node() -> Result<PathBuf, String> {
    if let Ok(bin) = env::var("LH_NODE_BIN") {
        if !bin.trim().is_empty() {
            let path = PathBuf::from(bin);
            if path.is_file() {
                return Ok(path);
            }
            return Err(format!("LH_NODE_BIN={} is not a file", path.display()));
        }
    }
    let name = if cfg!(windows) { "node.exe" } else { "node" };

    // Self-contained builds ship Node beside the executable, so the desktop
    // app works on machines without a system Node install. Check the exe's
    // directory and its common resource layout before falling back to PATH.
    let mut bundled = Vec::new();
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            bundled.push(dir.join(name));
            bundled.push(dir.join("node").join(name));
            bundled.push(dir.join("resources").join(name));
        }
    }
    for candidate in bundled {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    if let Some(paths) = env::var_os("PATH") {
        for dir in env::split_paths(&paths) {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    Err(format!(
        "Node.js not found. Install Node or set LH_NODE_BIN to the node executable."
    ))
}

/// Spawn `server.js` with the same environment contract as Electron's shell.
/// Keys ride in env only, and the child owns its auth file (`LH_AUTH_FILE`).
pub fn spawn(runtime: &Runtime) -> Result<Child, String> {
    let dir = runtime
        .server_dir
        .as_ref()
        .ok_or_else(|| "cannot spawn the server in dev mode".to_string())?;
    let node = find_node()?;
    let port = runtime
        .url
        .rsplit(':')
        .next()
        .ok_or_else(|| "server URL has no port".to_string())?;
    let secret = runtime
        .secret
        .clone()
        .ok_or_else(|| "desktop capability missing".to_string())?;

    let mut command = Command::new(node);
    command
        .arg(dir.join("server.js"))
        .current_dir(dir)
        .env("NODE_ENV", "production")
        .env("PORT", port)
        .env("HOSTNAME", "127.0.0.1")
        .env("LH_DATA_DIR", &runtime.data_dir)
        .env("LH_AUTH_FILE", runtime.data_dir.join("auth.json"))
        .env("LH_DESKTOP_SERVER", "1")
        .env("LH_DESKTOP_API_SECRET", secret)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|e| format!("cannot start the bundled server: {e}"))?;

    // Drain both pipes so a chatty server never blocks on a full buffer.
    if let Some(stdout) = child.stdout.take() {
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                eprintln!("[lh server] {line}");
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("[lh server:err] {line}");
            }
        });
    }

    Ok(child)
}

/// Raw loopback HTTP probe — no HTTP client dependency needed.
fn probe(url: &str) -> bool {
    let Ok(mut stream) = TcpStream::connect(url.trim_start_matches("http://").split('/').next().unwrap_or("")) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1000)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1000)));
    if std::io::Write::write_all(
        &mut stream,
        b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
    )
    .is_err()
    {
        return false;
    }
    let mut buf = [0u8; 16];
    match std::io::Read::read(&mut stream, &mut buf) {
        Ok(n) => n > 0 && buf[..n].starts_with(b"HTTP/"),
        Err(_) => false,
    }
}

/// Poll until the server answers or the child dies / 30 s elapse.
pub fn wait_until_up(url: &str, child: &mut Child) -> Result<(), String> {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Err(format!("bundled server exited before answering ({status})"))
            }
            Ok(None) => {}
            Err(e) => return Err(format!("cannot inspect bundled server: {e}")),
        }
        if probe(url) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(format!("bundled server never answered on {url}"));
        }
        thread::sleep(Duration::from_millis(200));
    }
}
