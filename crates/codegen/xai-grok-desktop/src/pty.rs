//! Local shell sessions for the desktop "Shell" tab.
//!
//! Grok's agent does not implement ACP `terminal/*`, so the desktop process owns
//! a real pseudoterminal itself: `portable-pty` spawns a local shell and the UI
//! renders the byte stream with xterm.js. Nothing in here talks to ACP or to a
//! session; a shell outlives session switches and is closed by the UI.
//!
//! The module compiles without the `webview` feature. Only
//! [`PtyManager::open`] needs a Tauri handle (to emit `pty:data` / `pty:exit`),
//! so the geometry, decoding, and startup helpers stay unit-testable without
//! opening a real terminal.

use std::collections::HashMap;
#[cfg(feature = "webview")]
use std::io::Read;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(feature = "webview")]
use std::time::Duration;

use anyhow::{Context, Result};
#[cfg(feature = "webview")]
use portable_pty::native_pty_system;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize};

/// Event names consumed by `ui/src/lib/pty.ts`.
pub const EVENT_DATA: &str = "pty:data";
pub const EVENT_EXIT: &str = "pty:exit";

/// Output is forwarded to the webview in chunks of this size.
pub const READ_CHUNK: usize = 8 * 1024;

/// Geometry used when the UI has not measured its terminal yet.
pub const DEFAULT_COLS: u16 = 80;
pub const DEFAULT_ROWS: u16 = 24;

/// Upper bound for a resize hint, so a bogus measurement cannot ask the OS for
/// an absurd (or overflowing) window size.
pub const MAX_DIMENSION: u16 = 1000;

/// How long the reader waits for a finished shell before reaping it, so the
/// `pty:exit` event can carry a real exit code instead of "unknown".
#[cfg(feature = "webview")]
const REAP_ATTEMPTS: u32 = 100;
#[cfg(feature = "webview")]
const REAP_INTERVAL: Duration = Duration::from_millis(10);

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// A shell program to try, in order, when a session is opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShellCandidate {
    pub program: &'static str,
    pub args: &'static [&'static str],
}

/// Windows ships Windows PowerShell everywhere; `pwsh` (PowerShell 7) is the
/// preferred shell but is not guaranteed, so it is only the fallback.
#[cfg(windows)]
const WINDOWS_SHELLS: [ShellCandidate; 2] = [
    ShellCandidate {
        program: "powershell.exe",
        args: &["-NoLogo"],
    },
    ShellCandidate {
        program: "pwsh.exe",
        args: &["-NoLogo"],
    },
];

#[cfg(not(windows))]
const UNIX_SHELLS: [ShellCandidate; 1] = [ShellCandidate {
    program: "sh",
    args: &[],
}];

/// Candidate shells, best first. `open` falls back to the next entry when a
/// program cannot be spawned.
pub fn shell_candidates() -> &'static [ShellCandidate] {
    #[cfg(windows)]
    {
        &WINDOWS_SHELLS
    }
    #[cfg(not(windows))]
    {
        &UNIX_SHELLS
    }
}

/// One live shell: the master owns resize, the child owns termination, and the
/// writer feeds stdin. The reader half is owned by the pump thread.
pub struct PtySession {
    /// Id echoed in every `pty:data` / `pty:exit` event.
    pub id: String,
    pub writer: Box<dyn Write + Send>,
    pub child: Box<dyn Child + Send>,
    pub master: Box<dyn MasterPty + Send>,
}

/// Registry of live shells.
///
/// The map sits behind a plain `std::sync::Mutex` and an `Arc` because the
/// blocking reader thread has to remove its own session when the shell exits.
#[derive(Default)]
pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
}

impl PtyManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Start a local shell in a fresh pseudoterminal and return its id.
    ///
    /// A blocking reader thread forwards output as `pty:data` events (8 KiB
    /// chunks, decoded lossily so a stray non-UTF-8 byte cannot kill the stream)
    /// and emits `pty:exit` with the shell's exit code once it ends.
    #[cfg(feature = "webview")]
    pub fn open(
        &self,
        app: tauri::AppHandle,
        cwd: Option<PathBuf>,
        cols: u16,
        rows: u16,
    ) -> Result<String> {
        let (cols, rows) = clamp_size(cols, rows);
        let size = PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = native_pty_system()
            .openpty(size)
            .context("failed to create a pseudoterminal")?;
        let cwd = usable_cwd(cwd);

        let mut spawned = None;
        let mut failures = Vec::new();
        for candidate in shell_candidates() {
            let command = shell_command(candidate, cwd.as_deref());
            match pair.slave.spawn_command(command) {
                Ok(child) => {
                    spawned = Some(child);
                    break;
                }
                Err(error) => failures.push(format!("{}: {error:#}", candidate.program)),
            }
        }
        let Some(child) = spawned else {
            anyhow::bail!("no local shell could be started ({})", failures.join("; "));
        };

        let reader = pair
            .master
            .try_clone_reader()
            .context("failed to read the pseudoterminal")?;
        let writer = pair
            .master
            .take_writer()
            .context("failed to write to the pseudoterminal")?;

        let id = next_id();
        let session = PtySession {
            id: id.clone(),
            writer,
            child,
            master: pair.master,
        };
        self.sessions
            .lock()
            .map_err(|_| anyhow::anyhow!("the shell manager was poisoned"))?
            .insert(id.clone(), session);

        spawn_reader(app, id.clone(), reader, Arc::clone(&self.sessions));
        Ok(id)
    }

    /// Forward keystrokes to the shell's stdin.
    pub fn write(&self, id: &str, data: &[u8]) -> Result<()> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| anyhow::anyhow!("the shell manager was poisoned"))?;
        let session = sessions
            .get_mut(id)
            .with_context(|| format!("unknown shell session: {id}"))?;
        session
            .writer
            .write_all(data)
            .and_then(|()| session.writer.flush())
            .context("failed to write to the shell")
    }

    /// Tell the shell its window changed so full-screen programs redraw.
    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<()> {
        let (cols, rows) = clamp_size(cols, rows);
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| anyhow::anyhow!("the shell manager was poisoned"))?;
        let session = sessions
            .get(id)
            .with_context(|| format!("unknown shell session: {id}"))?;
        session
            .master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .context("failed to resize the shell")
    }

    /// Terminate and forget a shell. Unknown ids are an error so the UI can tell
    /// "already gone" from "never existed".
    pub fn close(&self, id: &str) -> Result<()> {
        let session = {
            let mut sessions = self
                .sessions
                .lock()
                .map_err(|_| anyhow::anyhow!("the shell manager was poisoned"))?;
            sessions.remove(id)
        };
        let Some(mut session) = session else {
            anyhow::bail!("unknown shell session: {id}");
        };
        if let Err(error) = session.child.kill() {
            tracing::warn!(%error, "failed to terminate the shell");
        }
        Ok(())
    }
}

/// Clamp a UI measurement to a usable `PtySize`.
pub fn clamp_size(cols: u16, rows: u16) -> (u16, u16) {
    (
        clamp_dimension(cols, DEFAULT_COLS),
        clamp_dimension(rows, DEFAULT_ROWS),
    )
}

fn clamp_dimension(value: u16, fallback: u16) -> u16 {
    if value == 0 {
        fallback
    } else {
        value.min(MAX_DIMENSION)
    }
}

/// Build the command for one shell candidate, with `cwd` when it is usable.
pub fn shell_command(candidate: &ShellCandidate, cwd: Option<&Path>) -> CommandBuilder {
    let mut command = CommandBuilder::new(candidate.program);
    command.args(candidate.args);
    if let Some(cwd) = cwd {
        command.cwd(cwd);
    }
    // xterm.js implements the 256-color SGR set; advertising it makes tools such
    // as git or ls use color instead of the dumb-terminal fallback.
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command
}

/// Drop a cwd that no longer exists rather than failing to start the shell.
fn usable_cwd(cwd: Option<PathBuf>) -> Option<PathBuf> {
    let cwd = cwd?;
    if cwd.as_os_str().is_empty() {
        return None;
    }
    if cwd.is_dir() {
        Some(cwd)
    } else {
        tracing::warn!(cwd = %cwd.display(), "shell cwd is not a directory; using the default");
        None
    }
}

/// Decode one PTY read. Output is not guaranteed to be valid UTF-8 (a program
/// may write arbitrary bytes), so decoding must never fail.
pub fn decode_output(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// Unique id for a new shell. Ids only need to be unique inside this process.
pub fn next_id() -> String {
    format!("pty-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed))
}

#[cfg(feature = "webview")]
fn spawn_reader(
    app: tauri::AppHandle,
    id: String,
    reader: Box<dyn Read + Send>,
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
) {
    let name = format!("pty-reader-{id}");
    let spawned = std::thread::Builder::new()
        .name(name)
        .spawn(move || pump(app, id, reader, sessions));
    if let Err(error) = spawned {
        tracing::warn!(%error, "failed to start the shell reader thread");
    }
}

/// Blocking output pump: one thread per shell, matching the blocking PTY reader.
#[cfg(feature = "webview")]
fn pump(
    app: tauri::AppHandle,
    id: String,
    mut reader: Box<dyn Read + Send>,
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
) {
    let mut buffer = [0u8; READ_CHUNK];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                let data = decode_output(&buffer[..read]);
                if !data.is_empty() {
                    emit(
                        &app,
                        EVENT_DATA,
                        serde_json::json!({ "id": id, "data": data }),
                    );
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => {
                tracing::debug!(%error, "shell reader stopped");
                break;
            }
        }
    }
    drop(reader);

    // Whoever is still in the map owns the reaping: a session removed by
    // `close` was already killed and its code is not meaningful here.
    let session = sessions
        .lock()
        .ok()
        .and_then(|mut sessions| sessions.remove(&id));
    let code = match session {
        Some(mut session) => reap(&mut *session.child),
        None => -1,
    };
    emit(
        &app,
        EVENT_EXIT,
        serde_json::json!({ "id": id, "code": code }),
    );
}

/// Poll for the shell's exit status, then force-kill it if it somehow outlives
/// the PTY reader. Returns `-1` when the status is unavailable.
#[cfg(feature = "webview")]
fn reap(child: &mut (dyn Child + Send)) -> i32 {
    for _ in 0..REAP_ATTEMPTS {
        match child.try_wait() {
            Ok(Some(status)) => return status.exit_code() as i32,
            Ok(None) => std::thread::sleep(REAP_INTERVAL),
            Err(error) => {
                tracing::debug!(%error, "failed to poll the shell process");
                break;
            }
        }
    }
    let _ = child.kill();
    child
        .try_wait()
        .ok()
        .flatten()
        .map(|status| status.exit_code() as i32)
        .unwrap_or(-1)
}

#[cfg(feature = "webview")]
fn emit(app: &tauri::AppHandle, event: &str, payload: serde_json::Value) {
    use tauri::Emitter;

    if let Err(error) = app.emit(event, payload) {
        tracing::warn!(event, %error, "failed to emit a shell event");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_size_falls_back_and_caps() {
        assert_eq!(clamp_size(0, 0), (DEFAULT_COLS, DEFAULT_ROWS));
        assert_eq!(clamp_size(120, 40), (120, 40));
        assert_eq!(
            clamp_size(u16::MAX, u16::MAX),
            (MAX_DIMENSION, MAX_DIMENSION)
        );
    }

    #[test]
    fn decode_output_survives_invalid_utf8() {
        assert_eq!(decode_output(b"plain ascii"), "plain ascii");
        assert_eq!(decode_output(b"ok\xff"), "ok\u{fffd}");
        assert_eq!(decode_output(b"\xff\xfe"), "\u{fffd}\u{fffd}");
    }

    #[cfg(windows)]
    #[test]
    fn shell_candidates_prefer_windows_powershell() {
        let candidates = shell_candidates();
        assert_eq!(candidates[0].program, "powershell.exe");
        assert_eq!(candidates[1].program, "pwsh.exe");
        assert!(
            candidates
                .iter()
                .all(|candidate| candidate.args == ["-NoLogo"])
        );
    }

    #[test]
    fn shell_command_carries_args_and_cwd() {
        let dir = tempfile::tempdir().expect("tempdir");
        let candidate = &shell_candidates()[0];
        let command = shell_command(candidate, Some(dir.path()));
        let argv = command.get_argv();
        assert_eq!(argv[0], candidate.program);
        assert_eq!(&argv[1..], candidate.args);
        assert_eq!(
            command.get_cwd(),
            Some(&dir.path().as_os_str().to_os_string())
        );
        assert_eq!(
            command.get_env("TERM"),
            Some(std::ffi::OsStr::new("xterm-256color"))
        );
    }

    #[test]
    fn usable_cwd_requires_an_existing_directory() {
        assert_eq!(usable_cwd(None), None);
        assert_eq!(usable_cwd(Some(PathBuf::new())), None);
        assert_eq!(
            usable_cwd(Some(PathBuf::from("Z:\\definitely\\missing"))),
            None
        );

        let dir = tempfile::tempdir().expect("tempdir");
        assert_eq!(
            usable_cwd(Some(dir.path().to_path_buf())),
            Some(dir.path().to_path_buf())
        );

        let file = dir.path().join("file.txt");
        std::fs::write(&file, b"x").expect("write");
        assert_eq!(usable_cwd(Some(file)), None);
    }

    #[test]
    fn ids_are_unique_and_prefixed() {
        let first = next_id();
        let second = next_id();
        assert_ne!(first, second);
        assert!(first.starts_with("pty-"));
    }

    #[test]
    fn operations_on_unknown_sessions_are_errors() {
        let manager = PtyManager::new();
        assert!(manager.write("missing", b"data").is_err());
        assert!(manager.resize("missing", 80, 24).is_err());
        assert!(manager.close("missing").is_err());
    }
}
