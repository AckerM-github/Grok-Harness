//! Leader process management for the desktop frontend.
//!
//! The desktop app is an ACP client of the shared `grok agent leader`, exactly
//! like the TUI, so it has to be able to start that leader itself. The shell's
//! `connect_or_spawn` helper cannot do it here: it spawns
//! `std::env::current_exe()`, and for the desktop binary that would open a
//! second window instead of the CLI. This module finds the real grok binary,
//! runs `grok agent leader ...` against the socket the connection will use, and
//! leaves attaching to `xai_grok_shell::leader::LeaderClient::connect`.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};

use xai_grok_shell::leader::{LeaderEnvUrls, LeaderLock, listener_is_ready};
use xai_grok_shell::util::grok_home::grok_home;

/// Overrides the grok binary used to start the leader.
///
/// Usually the CLI sits next to the desktop executable or in the managed
/// install; this is the escape hatch for development builds and custom layouts.
pub const GROK_BIN_ENV: &str = "GROK_DESKTOP_GROK_BIN";

/// Binaries that may sit next to the desktop executable. `xai-grok-pager` is
/// the development build name of the same CLI.
const SIBLING_BINARIES: &[&str] = &["grok.exe", "grok", "xai-grok-pager.exe"];
/// Binaries of the managed install under `$GROK_HOME/bin`.
const MANAGED_BINARIES: &[&str] = &["grok.exe", "grok"];
/// Binary names looked up on `PATH`.
const PATH_BINARIES: &[&str] = &["grok.exe", "grok"];

/// How long a freshly spawned leader gets to start listening.
const START_TIMEOUT: Duration = Duration::from_secs(30);
/// How often the socket is probed while waiting for the leader.
const START_POLL_INTERVAL: Duration = Duration::from_millis(100);

/// Locate the grok CLI used to start a leader.
///
/// Lookup order:
/// 1. `GROK_DESKTOP_GROK_BIN`;
/// 2. the current executable itself when it is named `grok`;
/// 3. a sibling of the current executable (`grok.exe`, `grok` or
///    `xai-grok-pager.exe`, the development build name);
/// 4. the managed install at `$GROK_HOME/bin/grok`;
/// 5. `PATH`.
///
/// A candidate only counts when it is an existing file, so a stale override
/// falls through to the next location instead of failing the spawn.
pub fn resolve_grok_binary() -> Result<PathBuf> {
    let override_bin = std::env::var_os(GROK_BIN_ENV)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    let current_exe = std::env::current_exe().ok();
    let grok_home = grok_home();

    if let Some(binary) = pick_binary(override_bin.as_deref(), current_exe.as_deref(), &grok_home) {
        return Ok(binary);
    }
    if let Some(binary) = search_path() {
        return Ok(binary);
    }

    Err(anyhow!(
        "could not find the grok CLI (checked {GROK_BIN_ENV}, the directory of the desktop executable, {} and PATH); set {GROK_BIN_ENV} to the grok executable",
        grok_home.join("bin").display()
    ))
}

/// Socket the leader for `env_urls` listens on.
///
/// Delegates to `LeaderLock`, so `GROK_LEADER_SOCKET` overrides and the
/// per-websocket suffix behave exactly like the TUI's. The environment override
/// has to be a filesystem path; a Windows pipe name cannot be passed here.
pub fn leader_socket(env_urls: &LeaderEnvUrls) -> PathBuf {
    LeaderLock::new(&env_urls.grok_ws_url).socket_path().clone()
}

/// A leader process this client started.
///
/// Dropping the handle deliberately does **not** kill the leader: it is shared
/// with the TUI and with every other desktop window, and it keeps running after
/// the window that started it is closed. The child is kept so the caller can
/// report its pid.
#[derive(Debug)]
pub struct SpawnedLeader {
    child: Child,
}

impl SpawnedLeader {
    /// Process id of the spawned leader.
    pub fn pid(&self) -> u32 {
        self.child.id()
    }
}

/// Make sure a leader listens on `socket`, starting one if necessary.
///
/// Returns `None` when a leader was already reachable. An existing leader is
/// never restarted: it is shared with the TUI and other desktop windows.
pub async fn ensure_leader(
    env_urls: &LeaderEnvUrls,
    socket: &Path,
) -> Result<Option<SpawnedLeader>> {
    if listener_is_ready(socket) {
        return Ok(None);
    }

    let binary = resolve_grok_binary()?;
    let mut leader = spawn_leader(&binary, env_urls, socket)?;
    tracing::debug!(
        pid = leader.pid(),
        socket = %socket.display(),
        "spawned the grok leader"
    );

    if wait_until_ready(socket).await {
        return Ok(Some(leader));
    }

    let pid = leader.pid();
    let log_path = leader_log_path();
    let _ = leader.child.kill();
    let _ = leader.child.wait();
    bail!(
        "the grok leader (pid {pid}, spawned from {}) did not accept connections on {} within {}s; see {}",
        binary.display(),
        socket.display(),
        START_TIMEOUT.as_secs(),
        log_path.display()
    )
}

/// Pure lookup core of [`resolve_grok_binary`], split out so the order can be
/// tested without touching the process environment.
fn pick_binary(
    override_bin: Option<&Path>,
    current_exe: Option<&Path>,
    grok_home: &Path,
) -> Option<PathBuf> {
    if let Some(binary) = override_bin.filter(|path| path.is_file()) {
        return Some(binary.to_path_buf());
    }

    if let Some(exe) = current_exe {
        // A binary named `grok` already is the CLI; never look for another one.
        if exe.is_file() && is_grok_name(exe.file_name()) {
            return Some(exe.to_path_buf());
        }
        if let Some(dir) = exe.parent() {
            if let Some(binary) = first_existing(dir, SIBLING_BINARIES) {
                return Some(binary);
            }
        }
    }

    first_existing(&grok_home.join("bin"), MANAGED_BINARIES)
}

/// Find grok on `PATH`.
fn search_path() -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).find_map(|dir| first_existing(&dir, PATH_BINARIES))
}

/// First existing file named after one of `names` in `dir`.
fn first_existing(dir: &Path, names: &[&str]) -> Option<PathBuf> {
    names
        .iter()
        .map(|name| dir.join(name))
        .find(|path| path.is_file())
}

/// Whether a file name is the grok CLI itself.
fn is_grok_name(name: Option<&OsStr>) -> bool {
    name.and_then(OsStr::to_str).is_some_and(|name| {
        name.eq_ignore_ascii_case("grok") || name.eq_ignore_ascii_case("grok.exe")
    })
}

/// Where the leader's stderr goes.
fn leader_log_path() -> PathBuf {
    grok_home().join("leader.log")
}

/// Spawn `grok agent leader` for `socket`.
///
/// stdin and stdout are dropped because the leader is a daemon, and stderr is
/// appended to the shared leader log so a failed startup can be diagnosed.
fn spawn_leader(binary: &Path, env_urls: &LeaderEnvUrls, socket: &Path) -> Result<SpawnedLeader> {
    let log_path = leader_log_path();
    if let Some(dir) = log_path.parent() {
        std::fs::create_dir_all(dir)
            .with_context(|| format!("failed to create {}", dir.display()))?;
    }
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .with_context(|| format!("failed to open the leader log {}", log_path.display()))?;

    // No Windows creation flags on purpose: they would pull in the `windows`
    // crate, and the desktop already gets the process group it needs from its
    // own launcher.
    let child = Command::new(binary)
        .arg("agent")
        .arg("leader")
        .arg("--leader-socket")
        .arg(socket)
        .arg("--no-exit-on-disconnect")
        .arg("--relay-on-demand")
        .arg("--grok-ws-url")
        .arg(&env_urls.grok_ws_url)
        .arg("--grok-ws-origin")
        .arg(&env_urls.grok_ws_origin)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::from(log))
        .spawn()
        .with_context(|| format!("failed to spawn {} agent leader", binary.display()))?;

    Ok(SpawnedLeader { child })
}

/// Poll the socket until a leader answers or [`START_TIMEOUT`] elapses.
async fn wait_until_ready(socket: &Path) -> bool {
    tokio::time::timeout(START_TIMEOUT, async {
        while !listener_is_ready(socket) {
            tokio::time::sleep(START_POLL_INTERVAL).await;
        }
    })
    .await
    .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    /// Create an empty file standing in for a binary.
    fn stub(path: &Path) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("create the stub directory");
        }
        std::fs::write(path, b"stub").expect("write the stub binary");
    }

    #[test]
    fn env_override_wins_over_every_other_candidate() {
        let temp = tempdir().expect("temp dir");
        let override_bin = temp.path().join("custom/grok-custom.exe");
        stub(&override_bin);
        // The current executable is itself named grok, the strongest fallback.
        let exe = temp.path().join("app/grok.exe");
        stub(&exe);
        let home = temp.path().join("home");
        stub(&home.join("bin/grok.exe"));

        assert_eq!(
            pick_binary(Some(&override_bin), Some(&exe), &home),
            Some(override_bin)
        );
    }

    #[test]
    fn sibling_grok_binary_wins_over_the_managed_install() {
        let temp = tempdir().expect("temp dir");
        let exe = temp.path().join("app/grok-desktop.exe");
        stub(&exe);
        let sibling = temp.path().join("app/grok.exe");
        stub(&sibling);
        let home = temp.path().join("home");
        stub(&home.join("bin/grok.exe"));

        assert_eq!(pick_binary(None, Some(&exe), &home), Some(sibling));
    }

    #[test]
    fn sibling_pager_binary_is_the_development_fallback() {
        let temp = tempdir().expect("temp dir");
        let exe = temp.path().join("app/grok-desktop.exe");
        stub(&exe);
        let pager = temp.path().join("app/xai-grok-pager.exe");
        stub(&pager);

        assert_eq!(
            pick_binary(None, Some(&exe), &temp.path().join("home")),
            Some(pager)
        );
    }

    #[test]
    fn managed_install_under_grok_home_is_used() {
        let temp = tempdir().expect("temp dir");
        let exe = temp.path().join("app/grok-desktop.exe");
        stub(&exe);
        let home = temp.path().join("home");
        let managed = home.join("bin/grok.exe");
        stub(&managed);

        assert_eq!(pick_binary(None, Some(&exe), &home), Some(managed));
    }

    #[test]
    fn nothing_found_returns_none() {
        let temp = tempdir().expect("temp dir");
        let exe = temp.path().join("app/grok-desktop.exe");
        stub(&exe);
        let home = temp.path().join("home");

        assert_eq!(pick_binary(None, Some(&exe), &home), None);
        assert_eq!(pick_binary(None, None, &home), None);
    }

    #[test]
    fn current_exe_named_grok_is_used_directly() {
        let temp = tempdir().expect("temp dir");
        let exe = temp.path().join("app/grok.exe");
        stub(&exe);
        // A managed install must not shadow the binary we already are.
        let home = temp.path().join("home");
        stub(&home.join("bin/grok.exe"));

        assert_eq!(pick_binary(None, Some(&exe), &home), Some(exe));
    }
}
