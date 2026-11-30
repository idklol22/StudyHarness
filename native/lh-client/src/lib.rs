//! Async client for the JSON-lines sidecar protocol.
//!
//! One supervisor task owns the child process, multiplexes requests by id,
//! restarts the child when it exits, and enforces a per-request timeout.
//! In-flight requests at restart get `Error::Restarted` and are retried once
//! by `request()` on the replacement child. See `../PROTOCOL.md`.

pub mod launch;

use base64::Engine;
use bytes::Bytes;
use futures::channel::mpsc as futures_mpsc;
use futures::{SinkExt, Stream};
use lh_core::protocol::{decode_line, request_line, Message, Request, Response};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io;
use std::path::PathBuf;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::task::{Context, Poll};
use std::time::Duration;
use thiserror::Error;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{mpsc, oneshot};

#[derive(Debug, Error)]
pub enum Error {
    #[error("sidecar i/o error: {0}")]
    Io(#[from] io::Error),
    #[error("sidecar JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("request timed out after {0:?}")]
    Timeout(Duration),
    #[error("sidecar returned HTTP {status}: {body}")]
    HttpStatus { status: u16, body: String },
    #[error("sidecar connection closed")]
    Closed,
    #[error("sidecar restarted while a request was in flight")]
    Restarted,
}

pub type Result<T> = std::result::Result<T, Error>;

/// How to launch and talk to the sidecar.
#[derive(Debug, Clone)]
pub struct ClientConfig {
    pub command: PathBuf,
    pub args: Vec<String>,
    pub envs: Vec<(String, String)>,
    pub timeout: Duration,
    /// Working directory for the child (runtime assets are resolved from it).
    pub current_dir: Option<PathBuf>,
}

impl ClientConfig {
    pub fn new(command: impl Into<PathBuf>) -> Self {
        Self {
            command: command.into(),
            args: Vec::new(),
            envs: Vec::new(),
            timeout: Duration::from_secs(5),
            current_dir: None,
        }
    }

    pub fn current_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.current_dir = Some(dir.into());
        self
    }

    pub fn arg(mut self, arg: impl Into<String>) -> Self {
        self.args.push(arg.into());
        self
    }

    pub fn env(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.envs.push((key.into(), value.into()));
        self
    }

    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }
}

enum PendingReply {
    Once(oneshot::Sender<Result<Response>>),
    Stream(futures_mpsc::Sender<Bytes>),
}

struct Pending {
    reply: PendingReply,
}

enum CommandMsg {
    Send { id: u64, request: Request, reply: PendingReply },
    Cancel { id: u64 },
}

/// A handle to the running sidecar. Clones share one child process and one
/// id space.
#[derive(Debug, Clone)]
pub struct SidecarClient {
    commands: mpsc::UnboundedSender<CommandMsg>,
    timeout: Duration,
    next_id: std::sync::Arc<AtomicU64>,
}

impl SidecarClient {
    /// Start the supervisor. Must be called from inside a Tokio runtime.
    pub fn spawn(config: ClientConfig) -> Result<Self> {
        let (commands, receiver) = mpsc::unbounded_channel();
        let timeout = config.timeout;
        tokio::spawn(supervise(config, receiver));
        Ok(Self { commands, timeout, next_id: std::sync::Arc::new(AtomicU64::new(1)) })
    }

    fn next_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    async fn request(&self, method: &str, path: &str, body: Value) -> Result<Response> {
        for attempt in 0..3 {
            let id = self.next_id();
            let (sender, receiver) = oneshot::channel();
            let request = Request::new(id, method, path, body.clone());
            if self
                .commands
                .send(CommandMsg::Send { id, request, reply: PendingReply::Once(sender) })
                .is_err()
            {
                return Err(Error::Closed);
            }
            match tokio::time::timeout(self.timeout, receiver).await {
                Ok(Ok(Ok(response))) => {
                    if !(200..300).contains(&response.status) {
                        return Err(Error::HttpStatus { status: response.status, body: response.body });
                    }
                    return Ok(response);
                }
                // The child died mid-request. Retry on the replacement child.
                Ok(Ok(Err(Error::Restarted))) if attempt < 2 => {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                    continue;
                }
                Ok(Ok(Err(error))) => return Err(error),
                Ok(Err(_)) => return Err(Error::Closed),
                Err(_) => {
                    let _ = self.commands.send(CommandMsg::Cancel { id });
                    return Err(Error::Timeout(self.timeout));
                }
            }
        }
        Err(Error::Closed)
    }

    /// `GET path`, keeping the status and raw body (e.g. for checking that a
    /// real backend route answered 2xx before inspecting its shape).
    pub async fn get_response(&self, path: &str) -> Result<Response> {
        self.request("GET", path, Value::Null).await
    }

    /// `GET path` and parse the UTF-8 body as JSON.
    pub async fn get_json<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        let response = self.get_response(path).await?;
        Ok(serde_json::from_str(&response.body)?)
    }

    /// `POST path` with a JSON body and parse the response body as JSON.
    pub async fn post_json<B: Serialize, T: DeserializeOwned>(&self, path: &str, body: &B) -> Result<T> {
        let response = self.request("POST", path, serde_json::to_value(body)?).await?;
        Ok(serde_json::from_str(&response.body)?)
    }

    /// `PUT path` with a JSON body (settings sections, key saves).
    pub async fn put_json<B: Serialize, T: DeserializeOwned>(&self, path: &str, body: &B) -> Result<T> {
        let response = self.request("PUT", path, serde_json::to_value(body)?).await?;
        Ok(serde_json::from_str(&response.body)?)
    }

    /// `PATCH path` with a JSON body (task check-off and edits).
    pub async fn patch_json<B: Serialize, T: DeserializeOwned>(&self, path: &str, body: &B) -> Result<T> {
        let response = self.request("PATCH", path, serde_json::to_value(body)?).await?;
        Ok(serde_json::from_str(&response.body)?)
    }

    /// `DELETE path` (task deletion). The native app extends the same protocol
    /// with this route; the web API has no delete handler of its own.
    pub async fn delete_json<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        let response = self.request("DELETE", path, Value::Null).await?;
        Ok(serde_json::from_str(&response.body)?)
    }

    /// Stream raw bytes: `{id, chunk}` frames (base64) until `{id, end:true}`.
    /// A transport error or child restart ends the stream.
    pub fn stream(&self, path: impl Into<String>, body: Value) -> impl Stream<Item = Bytes> {
        self.stream_method("POST", path, body)
    }

    /// The same stream with an explicit verb. Chat turns are submitted with a
    /// POST (which only acknowledges) and then read from a GET SSE endpoint.
    pub fn stream_method(&self, method: &str, path: impl Into<String>, body: Value) -> impl Stream<Item = Bytes> {
        let id = self.next_id();
        let (sender, receiver) = futures_mpsc::channel(16);
        let request = Request::new(id, method, path, body);
        match self.commands.send(CommandMsg::Send { id, request, reply: PendingReply::Stream(sender) }) {
            Ok(()) => SidecarStream { receiver: Some(receiver) },
            Err(_) => SidecarStream { receiver: None },
        }
    }
}

/// Concrete stream type returned by `SidecarClient::stream`.
pub struct SidecarStream {
    receiver: Option<futures_mpsc::Receiver<Bytes>>,
}

impl Stream for SidecarStream {
    type Item = Bytes;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        match self.receiver.as_mut() {
            Some(receiver) => Pin::new(receiver).poll_next(cx),
            None => Poll::Ready(None),
        }
    }
}

fn spawn_child(config: &ClientConfig) -> io::Result<Child> {
    let mut command = Command::new(&config.command);
    command
        .args(&config.args)
        .envs(config.envs.iter().map(|(key, value)| (key.as_str(), value.as_str())))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if let Some(dir) = &config.current_dir {
        command.current_dir(dir);
    }
    command.spawn()
}

async fn write_request(stdin: &mut ChildStdin, request: &Request) -> io::Result<()> {
    let line = request_line(request).map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    stdin.write_all(line.as_bytes()).await?;
    stdin.flush().await
}

fn fail(reply: PendingReply) {
    match reply {
        PendingReply::Once(sender) => {
            let _ = sender.send(Err(Error::Restarted));
        }
        PendingReply::Stream(mut sender) => sender.close_channel(),
    }
}

async fn dispatch(line: &str, pending: &mut HashMap<u64, Pending>) {
    let message = match decode_line(line) {
        Ok(message) => message,
        Err(error) => {
            eprintln!("lh-client: ignoring unparsable sidecar line ({error}): {line}");
            return;
        }
    };
    match message {
        Message::Response(response) => {
            if let Some(item) = pending.remove(&response.id) {
                if let PendingReply::Once(sender) = item.reply {
                    let _ = sender.send(Ok(response));
                }
            }
        }
        Message::Chunk { id, chunk } => {
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&chunk) {
                let mut failed = false;
                if let Some(item) = pending.get_mut(&id) {
                    if let PendingReply::Stream(sender) = &mut item.reply {
                        failed = sender.send(Bytes::from(bytes)).await.is_err();
                    }
                }
                if failed {
                    pending.remove(&id);
                }
            }
        }
        Message::End { id, end: true } => {
            if let Some(item) = pending.remove(&id) {
                fail(item.reply);
            }
        }
        Message::End { .. } => {}
    }
}

/// Owns the read buffer across `select!` iterations. Dropping a partially
/// read `lines()` future would lose bytes; this buffer never drops.
struct LineReader<R> {
    reader: R,
    buffer: Vec<u8>,
}

impl<R: AsyncRead + Unpin> LineReader<R> {
    async fn next_line(&mut self) -> io::Result<Option<String>> {
        loop {
            if let Some(position) = self.buffer.iter().position(|byte| *byte == b'\n') {
                let bytes: Vec<u8> = self.buffer.drain(..=position).collect();
                return Ok(Some(String::from_utf8_lossy(&bytes[..bytes.len() - 1]).into_owned()));
            }
            let mut chunk = [0u8; 4096];
            let read = self.reader.read(&mut chunk).await?;
            if read == 0 {
                if self.buffer.is_empty() {
                    return Ok(None);
                }
                let line = String::from_utf8_lossy(&self.buffer).into_owned();
                self.buffer.clear();
                return Ok(Some(line));
            }
            self.buffer.extend_from_slice(&chunk[..read]);
        }
    }
}

/// Owns the child and all in-flight requests. When the child exits, every
/// pending one-shot gets `Error::Restarted` (which `request()` retries);
/// streams end, because their framing cannot be resumed safely.
async fn supervise(config: ClientConfig, mut commands: mpsc::UnboundedReceiver<CommandMsg>) {
    const RESTART_DELAY: Duration = Duration::from_millis(50);

    let mut pending: HashMap<u64, Pending> = HashMap::new();
    loop {
        let mut child = match spawn_child(&config) {
            Ok(child) => child,
            Err(error) => {
                eprintln!("lh-client: cannot start sidecar: {error}");
                tokio::time::sleep(RESTART_DELAY).await;
                continue;
            }
        };
        let mut stdin = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let mut lines = LineReader { reader: stdout, buffer: Vec::new() };

        loop {
            tokio::select! {
                message = commands.recv() => {
                    match message {
                        Some(CommandMsg::Send { id, request, reply }) => {
                            if write_request(&mut stdin, &request).await.is_err() {
                                fail(reply);
                                break;
                            }
                            pending.insert(id, Pending { reply });
                        }
                        Some(CommandMsg::Cancel { id }) => {
                            pending.remove(&id);
                        }
                        None => return, // client dropped
                    }
                }
                line = lines.next_line() => {
                    match line {
                        Ok(Some(line)) => dispatch(&line, &mut pending).await,
                        Ok(None) | Err(_) => break, // child exited
                    }
                }
            }
        }

        for (_, item) in pending.drain() {
            fail(item.reply);
        }
        drop(stdin);
        let _ = child.kill().await;
        tokio::time::sleep(RESTART_DELAY).await;
    }
}
