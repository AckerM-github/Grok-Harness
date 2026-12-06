//! Tauri 2 webview shell for the Grok Build desktop UI.
//!
//! The React app in `ui/` is compiled to `ui/dist` and embedded by
//! `tauri::generate_context!`. This module owns the ACP background loop and the
//! command/event bridge. The wire shapes are the contract documented in
//! `ui/src/lib/events.ts` (camelCase fields, `acp:` event names).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use anyhow::Context;
use serde_json::{json, Value};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tokio::sync::{broadcast, watch};

use crate::acp::{AcpClient, AcpEvent, PromptImage};
use crate::errors;

/// Event names consumed by `ui/src/lib/bridge.ts`.
const EVENT_STATUS: &str = "acp:status";
const EVENT_SESSION: &str = "acp:session";
const EVENT_UPDATE: &str = "acp:update";
const EVENT_REQUEST: &str = "acp:request";
const EVENT_RESOLVED: &str = "acp:resolved";
/// Why a command failed, in a shape the UI can render (see `src/errors.rs`).
const EVENT_NOTICE: &str = "acp:notice";

/// Re-send the current state shortly after a page load. React subscribes in a
/// `useEffect`, which can run after the ACP task already emitted
/// `ready`; without the replay the UI would stay on "connecting" forever.
/// The delay also covers a reload racing the event registration.
const STATUS_REPLAY_DELAYS: [Duration; 2] =
    [Duration::from_millis(250), Duration::from_millis(1500)];

/// Connection state shared between the ACP task and the commands.
///
/// Commands wait for `Ready` instead of failing immediately, so a command
/// issued while the leader is still starting up works once the connection is
/// established, while a failed connection produces a real error instead of a
/// hung promise.
#[derive(Clone)]
enum AcpState {
    Connecting,
    Ready(Arc<AcpClient>),
    Disconnected,
    Failed(String),
}

#[derive(Default)]
struct SessionSlot {
    session_id: Option<String>,
    cwd: Option<PathBuf>,
    /// Last `acp:session` payload, replayed verbatim after a webview reload so
    /// the model and mode catalogues survive Ctrl+R.
    payload: Option<Value>,
}

pub struct AppState {
    /// Dedicated runtime for the ACP client so its tasks never depend on the
    /// webview's async runtime staying alive.
    runtime: tokio::runtime::Runtime,
    acp: watch::Sender<AcpState>,
    acp_rx: watch::Receiver<AcpState>,
    session: Mutex<SessionSlot>,
    /// Guards against two connection supervisors racing onto the same socket.
    supervising: AtomicBool,
    /// Local shells for the right rail's Shell tab. Independent of ACP: these
    /// are the desktop process's own PTYs.
    pty: crate::pty::PtyManager,
    app: AppHandle,
}

impl AppState {
    /// Wait until the ACP client is connected (or report why it cannot be).
    async fn client(&self) -> Result<Arc<AcpClient>, String> {
        let mut rx = self.acp_rx.clone();
        loop {
            let current = (*rx.borrow_and_update()).clone();
            match current {
                AcpState::Ready(client) => return Ok(client),
                AcpState::Failed(message) => return Err(message),
                AcpState::Disconnected => {
                    return Err("the ACP connection is closed".to_string());
                }
                AcpState::Connecting => {}
            }
            rx.changed()
                .await
                .map_err(|_| "the ACP connection task stopped".to_string())?;
        }
    }

    fn session(&self) -> Result<MutexGuard<'_, SessionSlot>, String> {
        self.session
            .lock()
            .map_err(|_| "the session state was poisoned".to_string())
    }
}

/// Start the Tauri application. Returns once the window loop exits.
pub fn run() -> anyhow::Result<()> {
    // Tauri picks dev-vs-shipped assets at compile time: `is_dev()` is true
    // unless the crate was built with `custom-protocol`. A release build that
    // forgot it would silently open a window pointed at the Vite dev server
    // (blank unless something listens on 5173), so refuse to start instead.
    if !cfg!(debug_assertions) && tauri::is_dev() {
        anyhow::bail!(
            "this build lacks the custom-protocol feature, so it would load the Vite \
             dev server instead of the bundled UI; rebuild with --features \
             desktop-bundle --release"
        );
    }
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .thread_name("grok-desktop-acp")
        .build()
        .context("failed to create the ACP runtime")?;
    let (acp, acp_rx) = watch::channel(AcpState::Connecting);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let handle = app.handle().clone();
            app.manage(AppState {
                runtime,
                acp,
                acp_rx,
                session: Mutex::new(SessionSlot::default()),
                supervising: AtomicBool::new(false),
                pty: crate::pty::PtyManager::new(),
                app: handle.clone(),
            });
            spawn_connect(handle);
            fit_window_to_monitor(&app.handle().clone());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Finished {
                replay_state(webview.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            new_session,
            list_sessions,
            rename_session,
            delete_session,
            load_session,
            search_files,
            set_model,
            set_mode,
            set_config_option,
            prompt,
            answer,
            cancel,
            reconnect,
            window_control,
            read_settings,
            set_workspace,
            pick_workspace,
            open_config,
            pty_open,
            pty_write,
            pty_resize,
            pty_close
        ])
        .run(tauri::generate_context!())
        .map_err(|error| anyhow::anyhow!("tauri runtime failed: {error}"))
}

/* ------------------------------------------------------------------ */
/* Window sizing                                                      */
/* ------------------------------------------------------------------ */

/// Tauri sizes windows in logical pixels, so a 1280x800 default becomes
/// 1920x1200 physical at 150% scaling: taller and wider than a 1080p work
/// area, which pushes the composer and the right rail off screen. Clamp the
/// window to the monitor's work area and re-center it.
fn fit_window_to_monitor(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(Some(monitor)) = window.current_monitor() else {
        return;
    };
    let scale = monitor.scale_factor();
    if scale <= 0.0 {
        return;
    }
    let work = monitor.work_area();
    let max_width = work.size.width as f64 / scale;
    let max_height = work.size.height as f64 / scale;
    let current = window
        .outer_size()
        .map(|size| (size.width as f64 / scale, size.height as f64 / scale))
        .unwrap_or((max_width, max_height));
    let target = tauri::LogicalSize::new(current.0.min(max_width), current.1.min(max_height));
    let _ = window.set_size(target);
    let _ = window.center();
}

/* ------------------------------------------------------------------ */
/* ACP background loop                                                */
/* ------------------------------------------------------------------ */

/// Restart delays for the connection supervisor. The leader is a shared
/// daemon, so a crash (or a laptop waking from sleep) usually heals on the first
/// retry; the later delays only matter when the grok binary itself is missing.
const RECONNECT_DELAYS: [Duration; 3] = [
    Duration::from_secs(2),
    Duration::from_secs(5),
    Duration::from_secs(10),
];

/// Start the connection supervisor.
///
/// Only one supervisor may run at a time: a manual `reconnect` issued while the
/// retry loop is sleeping would otherwise race a second client onto the same
/// leader socket.
fn spawn_connect(app: AppHandle) {
    let state = app.state::<AppState>();
    if state.supervising.swap(true, Ordering::SeqCst) {
        return;
    }
    let runtime = state.runtime.handle().clone();
    drop(state);

    runtime.spawn(async move {
        supervise(app.clone()).await;
        app.state::<AppState>().supervising.store(false, Ordering::SeqCst);
    });
}

/// Connect, pump events, and reconnect with backoff until the leader is gone
/// for good. Every state change is mirrored to the UI as `acp:status`.
async fn supervise(app: AppHandle) {
    let mut attempt = 0usize;
    let mut last_error = String::new();
    loop {
        {
            let state = app.state::<AppState>();
            state.acp.send_replace(AcpState::Connecting);
        }
        emit(&app, EVENT_STATUS, json!({ "status": "connecting" }));

        match connect_once(&app).await {
            Ok(client) => {
                attempt = 0;
                last_error.clear();
                pump_events(&app, client).await;
                {
                    let state = app.state::<AppState>();
                    // Commands now fail fast instead of waiting on a dead transport.
                    state.acp.send_replace(AcpState::Disconnected);
                }
                emit(&app, EVENT_STATUS, json!({ "status": "disconnected" }));
            }
            Err(message) => last_error = message,
        }

        if attempt >= RECONNECT_DELAYS.len() {
            let message = if last_error.is_empty() {
                "the ACP connection closed and could not be re-established".to_string()
            } else {
                last_error
            };
            fail_connect(&app, message);
            break;
        }

        let delay = RECONNECT_DELAYS[attempt];
        attempt += 1;
        emit(
            &app,
            EVENT_STATUS,
            json!({
                "status": "reconnecting",
                "attempt": attempt,
                "of": RECONNECT_DELAYS.len(),
                "detail": last_error,
            }),
        );
        tokio::time::sleep(delay).await;
    }
}

async fn connect_once(app: &AppHandle) -> Result<Arc<AcpClient>, String> {
    let client = match AcpClient::connect().await {
        Ok(client) => Arc::new(client),
        Err(error) => {
            emit(app, EVENT_NOTICE, errors::notice(&error));
            return Err(format!("failed to connect to the grok leader: {error:#}"));
        }
    };

    if let Err(error) = client.initialize().await {
        return Err(format!("ACP initialize failed: {error:#}"));
    }

    {
        let state = app.state::<AppState>();
        state.acp.send_replace(AcpState::Ready(Arc::clone(&client)));
    }
    emit(app, EVENT_STATUS, json!({ "status": "ready" }));
    Ok(client)
}

/// Pump events until the transport dies. The caller owns the reconnect policy.
async fn pump_events(app: &AppHandle, client: Arc<AcpClient>) {
    let mut events = client.events();
    loop {
        match events.recv().await {
            Ok(AcpEvent::Update { session_id, update }) => {
                log_tool_updates(&session_id, &update);
                remember_config_options(app, &session_id, &update);
                // A provider failure mid-turn (401, 429) arrives as an error on
                // the update, not as a failed request: surface it as a notice so
                // the banner can offer a retry instead of leaving the user
                // staring at a stopped turn.
                if let Some(text) = update_error_text(&update) {
                    if let Some(notice) = errors::notice_from_text(&text) {
                        emit(app, EVENT_NOTICE, notice);
                    }
                }
                if let Some(tool_call_id) = resolved_tool_call_id(&update) {
                    emit(app, EVENT_RESOLVED, json!({ "toolCallId": tool_call_id }));
                    continue;
                }
                emit(
                    app,
                    EVENT_UPDATE,
                    json!({ "sessionId": session_id, "update": update }),
                );
            }
            Ok(AcpEvent::Request { id, method, params }) => {
                log_request(&method, &params);
                emit(app, EVENT_REQUEST, request_event(id, &method, &params));
            }
            Ok(AcpEvent::Resolved {
                session_id,
                tool_call_id,
            }) => {
                tracing::debug!(%session_id, %tool_call_id, "interaction resolved by another client");
                emit(app, EVENT_RESOLVED, json!({ "toolCallId": tool_call_id }));
            }
            Ok(AcpEvent::Disconnected) => break,
            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                tracing::warn!(skipped, "ACP event stream lagged; some updates were dropped");
            }
            Err(broadcast::error::RecvError::Closed) => break,
        }
    }
}

/// Keep the cached `acp:session` payload's `configOptions` current.
///
/// A webview reload replays that payload verbatim (see `emit_snapshot`), and the
/// leader does not resend the option list merely because a window attached. A
/// stale copy would snap the effort chip back to whatever `session/new` said,
/// so every `config_option_update` also rewrites the cache.
fn remember_config_options(app: &AppHandle, session_id: &str, update: &Value) {
    if update.get("sessionUpdate").and_then(Value::as_str) != Some("config_option_update") {
        return;
    }
    let Some(options) = update.get("configOptions").cloned() else {
        return;
    };
    let state = app.state::<AppState>();
    let Ok(mut slot) = state.session() else {
        return;
    };
    if slot.session_id.as_deref() != Some(session_id) {
        return;
    }
    if let Some(payload) = slot.payload.as_mut().and_then(Value::as_object_mut) {
        payload.insert("configOptions".to_string(), options);
    }
}

/// Dump tool-call updates to stderr when `GROK_DESKTOP_LOG_ACP=1`.
///
/// The desktop thread view is a projection of `session/update`; when a tool
/// card renders but the inspector stays empty, the difference is always in the
/// wire shape, so the raw JSON is the fastest way to see it.
fn log_tool_updates(session_id: &str, update: &Value) {
    if std::env::var_os("GROK_DESKTOP_LOG_ACP").is_none_or(|value| value == "0") {
        return;
    }
    let kind = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or("?");
    if kind.starts_with("tool_call") {
        eprintln!("[acp] {session_id} {kind} {update}");
    }
}

/// Dump reverse requests (permission prompts, questions) when
/// `GROK_DESKTOP_LOG_ACP=1`. The option ids and names decide which button maps
/// to which leader behaviour, so they are worth seeing verbatim.
fn log_request(method: &str, params: &Value) {
    if std::env::var_os("GROK_DESKTOP_LOG_ACP").is_none_or(|value| value == "0") {
        return;
    }
    eprintln!("[acp] request {method} {params}");
}

/// Build the `acp:request` payload from a reverse request.
///
/// The UI understands four kinds; `payload` is the raw ACP params object so
/// parsePermission() can read the nested `toolCall` and `options`.
fn request_event(id: Value, method: &str, params: &Value) -> Value {
    let kind = request_kind(method);
    let session_id = params
        .get("sessionId")
        .or_else(|| params.get("session_id"))
        .and_then(Value::as_str);
    let mut event = json!({ "id": id, "kind": kind, "payload": params });
    if let (Some(session_id), Some(object)) = (session_id, event.as_object_mut()) {
        object.insert("sessionId".to_string(), Value::String(session_id.to_string()));
    }
    event
}

fn request_kind(method: &str) -> &'static str {
    match method {
        "session/request_permission" => "permission",
        "x.ai/ask_user_question" => "question",
        "x.ai/exit_plan_mode" => "plan",
        "x.ai/mcp/elicit" => "elicit",
        // The leader may namespace methods (`_x.ai/...`, unwrapped by the
        // client) or add new ones; classify conservatively so a permission
        // request is never silently dropped, and leave everything else to a
        // kind the current UI ignores.
        other if other.contains("permission") => "permission",
        other if other.contains("elicit") => "elicit",
        other if other.contains("question") => "question",
        _ => "question",
    }
}

/// Pull a provider error message out of a `session/update`.
///
/// The leader reports mid-turn provider failures either as a plain string in
/// `error` or as an object with a `message` field, sometimes nested under
/// `_meta`. Anything else is a normal update.
fn update_error_text(update: &Value) -> Option<String> {
    for candidate in [update.get("error"), update.pointer("/_meta/error")] {
        let Some(value) = candidate else { continue };
        if let Some(text) = value.as_str() {
            if !text.trim().is_empty() {
                return Some(text.to_string());
            }
        }
        if let Some(text) = value.get("message").and_then(Value::as_str) {
            if !text.trim().is_empty() {
                return Some(text.to_string());
            }
        }
    }
    None
}

/// A `session/update` with `sessionUpdate == "interaction_resolved"` can
/// arrive directly (the client already unwraps `x.ai/session_notification`).
fn resolved_tool_call_id(update: &Value) -> Option<String> {
    if update.get("sessionUpdate").and_then(Value::as_str) != Some("interaction_resolved") {
        return None;
    }
    update
        .get("toolCallId")
        .or_else(|| update.get("tool_call_id"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn status_payload(state: &AcpState) -> Value {
    match state {
        AcpState::Connecting => json!({ "status": "connecting" }),
        AcpState::Ready(_) => json!({ "status": "ready" }),
        AcpState::Disconnected => json!({ "status": "disconnected" }),
        AcpState::Failed(message) => json!({ "status": "error", "detail": message }),
    }
}

fn fail_connect(app: &AppHandle, message: String) {
    tracing::error!(%message, "ACP connection failed");
    {
        let state = app.state::<AppState>();
        state.acp.send_replace(AcpState::Failed(message.clone()));
    }
    emit(app, EVENT_STATUS, json!({ "status": "error", "detail": message }));
}

/// Report a failed ACP command as a structured notice and return the string the
/// rejected promise carries. The notice carries the classification the composer
/// renders as an actionable banner (auth, rate limit, leader down, other).
fn acp_error(app: &AppHandle, what: &str, error: anyhow::Error) -> String {
    emit(app, EVENT_NOTICE, errors::notice(&error));
    format!("{what}: {error:#}")
}

/// Re-emit the current connection/session state, used after a page load.
fn replay_state(app: &AppHandle) {
    emit_snapshot(app);
    replay_transcript(app);
    for delay in STATUS_REPLAY_DELAYS {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(delay);
            emit_snapshot(&app);
        });
    }
}

/// Re-attach to the session that was open before the page reloaded.
///
/// The snapshot only carries the session id: the transcript lives in the
/// leader, so a fresh webview would otherwise show an empty thread for a
/// session that is still attached. `session/load` replays it, and the call is
/// idempotent when the client is already attached.
///
/// The call is delayed past the first snapshot re-emit: notifications that
/// arrive before the fresh webview has subscribed to `acp:update` are simply
/// dropped, which would leave the thread empty.
fn replay_transcript(app: &AppHandle) {
    let target = {
        let state = app.state::<AppState>();
        let slot = match state.session() {
            Ok(slot) => slot,
            Err(_) => return,
        };
        slot.session_id
            .clone()
            .zip(slot.cwd.clone())
            .map(|(session_id, cwd)| (session_id, cwd))
    };
    let Some((session_id, cwd)) = target else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let client = match state.client().await {
            Ok(client) => client,
            Err(_) => return,
        };
        tokio::time::sleep(Duration::from_millis(500)).await;
        if let Err(error) = client.load_session(&cwd, &session_id).await {
            tracing::warn!(%error, session_id, "failed to replay the session transcript");
        }
    });
}

fn emit_snapshot(app: &AppHandle) {
    let (status, session) = {
        let state = app.state::<AppState>();
        let status = (*state.acp.borrow()).clone();
        let session = state.session().ok().and_then(|slot| {
            slot.session_id.as_ref().map(|session_id| {
                slot.payload
                    .clone()
                    .unwrap_or_else(|| json!({ "sessionId": session_id }))
            })
        });
        (status, session)
    };
    emit(app, EVENT_STATUS, status_payload(&status));
    if let Some(payload) = session {
        emit(app, EVENT_SESSION, payload);
    }
}

fn emit(app: &AppHandle, event: &str, payload: Value) {
    if let Err(error) = app.emit(event, payload) {
        tracing::warn!(event, %error, "failed to emit a webview event");
    }
}

/* ------------------------------------------------------------------ */
/* Commands                                                           */
/* ------------------------------------------------------------------ */

/// Create an ACP session and tell the UI about it.
///
/// `useSession()` ignores the command's return value and only updates its
/// store from the `acp:session` event, so both are returned here.
#[tauri::command]
async fn new_session(state: State<'_, AppState>, cwd: String) -> Result<Value, String> {
    let client = state.client().await?;
    let cwd = resolve_cwd(&cwd);
    let created = client
        .new_session_info(&cwd)
        .await
        .map_err(|error| acp_error(&state.app, "session/new failed", error))?;
    let session_id = created.session_id;

    // The model and mode catalogues come from session/new; the composer's chips
    // are populated from them and kept in sync by model_changed /
    // current_mode_update updates. The cwd is echoed so the rail can label the
    // workspace without guessing.
    let mut payload = json!({ "sessionId": session_id, "cwd": cwd.to_string_lossy() });
    if let Some(object) = payload.as_object_mut() {
        if let Some(models) = created.models {
            object.insert("models".to_string(), models);
        }
        if let Some(modes) = created.modes {
            object.insert("modes".to_string(), modes);
        }
        if let Some(config_options) = created.config_options {
            object.insert("configOptions".to_string(), config_options);
        }
    }

    {
        let mut slot = state.session()?;
        slot.session_id = Some(session_id);
        slot.cwd = Some(cwd);
        slot.payload = Some(payload.clone());
    }

    emit(&state.app, EVENT_SESSION, payload.clone());
    Ok(payload)
}

/// List the leader's session roster for the left rail.
///
/// The roster is a machine-wide list: resident sessions plus recently-touched
/// dormant ones read from disk. It is polled once when the UI mounts and after
/// each turn, not streamed.
#[tauri::command]
async fn list_sessions(state: State<'_, AppState>) -> Result<Value, String> {
    let client = state.client().await?;
    let sessions = client
        .list_sessions()
        .await
        .map_err(|error| format!("{error:#}"))?;
    serde_json::to_value(sessions)
        .map_err(|error| format!("failed to serialise the session roster: {error:#}"))
}

/// Rename a session from the left rail.
///
/// The leader persists the title and broadcasts `session_summary_generated` for
/// a session it is hosting, so the roster row is refreshed after this returns
/// rather than being patched locally only.
#[tauri::command]
async fn rename_session(
    state: State<'_, AppState>,
    session_id: String,
    title: String,
    cwd: Option<String>,
) -> Result<(), String> {
    let client = state.client().await?;
    client
        .rename_session(&session_id, &title, cwd.as_deref())
        .await
        .map_err(|error| format!("{error:#}"))?;
    Ok(())
}

/// Delete a session and its stored history from the left rail.
#[tauri::command]
async fn delete_session(
    state: State<'_, AppState>,
    session_id: String,
    cwd: Option<String>,
) -> Result<(), String> {
    let client = state.client().await?;
    client
        .delete_session(&session_id, cwd.as_deref())
        .await
        .map_err(|error| format!("{error:#}"))?;
    // The slot feeds the post-reload replay: leaving a deleted session in it
    // would make every Ctrl+R resurrect the id in the webview and rewrite it
    // into the restore pointer.
    let mut slot = state.session()?;
    if slot.session_id.as_deref() == Some(session_id.as_str()) {
        *slot = SessionSlot::default();
    }
    Ok(())
}

/// Search the workspace for the composer's `@` reference picker.
///
/// The walk runs on a blocking thread: a cold NTFS cache over a few thousand
/// files costs tens of milliseconds, which would otherwise jitter the webview
/// runtime. The session's own directory wins over the remembered workspace so
/// reopening an older session searches the tree it actually runs in.
#[tauri::command]
async fn search_files(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Value, String> {
    let session_cwd = {
        let slot = state.session()?;
        slot.cwd.clone()
    };
    let remembered = crate::settings::read_last_workspace(&xai_dirs::grok_home())
        .map(PathBuf::from);
    let root = crate::files::resolve_root(session_cwd, remembered);
    let limit = limit.unwrap_or(40).clamp(1, 200);

    let hits = tokio::task::spawn_blocking(move || crate::files::search(&root, &query, limit))
        .await
        .map_err(|error| format!("the file search panicked: {error}"))?;
    serde_json::to_value(hits).map_err(|error| format!("failed to serialise the file list: {error:#}"))
}

/// Attach this window to an existing session.
///
/// The leader replays the transcript as `session/update` notifications while
/// `session/load` is still in flight, so the session is announced to the UI
/// first: otherwise the replay would render against the previous session.
#[tauri::command]
async fn load_session(
    state: State<'_, AppState>,
    session_id: String,
    cwd: Option<String>,
) -> Result<Value, String> {
    let client = state.client().await?;
    let cwd = resolve_cwd(cwd.as_deref().unwrap_or_default());

    let early = json!({
        "sessionId": session_id,
        "cwd": cwd.to_string_lossy(),
        "replay": true,
    });
    {
        let mut slot = state.session()?;
        slot.session_id = Some(session_id.clone());
        slot.cwd = Some(cwd.clone());
        slot.payload = Some(early.clone());
    }
    emit(&state.app, EVENT_SESSION, early);

    let loaded = client
        .load_session(&cwd, &session_id)
        .await
        .map_err(|error| acp_error(&state.app, "session/load failed", error))?;

    let mut payload = json!({
        "sessionId": session_id,
        "cwd": cwd.to_string_lossy(),
        "replay": true,
    });
    if let Some(object) = payload.as_object_mut() {
        if let Some(models) = loaded.models {
            object.insert("models".to_string(), models);
        }
        if let Some(modes) = loaded.modes {
            object.insert("modes".to_string(), modes);
        }
        if let Some(config_options) = loaded.config_options {
            object.insert("configOptions".to_string(), config_options);
        }
    }
    if let Ok(mut slot) = state.session() {
        slot.payload = Some(payload.clone());
    }
    emit(&state.app, EVENT_SESSION, payload.clone());
    Ok(payload)
}

/// Switch the active session's model.
///
/// The leader broadcasts the switch to every client attached to the session, so
/// the UI learns about it through a model_changed session update rather than
/// from this command's return value.
#[tauri::command]
async fn set_model(
    state: State<'_, AppState>,
    session_id: String,
    model_id: String,
) -> Result<Value, String> {
    let client = state.client().await?;
    client
        .set_model(&session_id, &model_id)
        .await
        .map_err(|error| acp_error(&state.app, "session/setModel failed", error))
}

/// Set a session config option (`reasoning_effort` today).
///
/// The leader answers with the full option list and also broadcasts
/// `config_option_update`, so the composer's chip follows the leader rather
/// than its own optimistic state.
#[tauri::command]
async fn set_config_option(
    state: State<'_, AppState>,
    session_id: String,
    config_id: String,
    value: String,
) -> Result<Value, String> {
    let client = state.client().await?;
    client
        .set_config_option(&session_id, &config_id, &value)
        .await
        .map_err(|error| acp_error(&state.app, "session/set_config_option failed", error))
}

/// Switch the active session's mode. Same fan-out rule as set_model: the UI
/// learns the new mode from the leader's current_mode_update.
#[tauri::command]
async fn set_mode(
    state: State<'_, AppState>,
    session_id: String,
    mode_id: String,
) -> Result<Value, String> {
    let client = state.client().await?;
    client
        .set_mode(&session_id, &mode_id)
        .await
        .map_err(|error| acp_error(&state.app, "session/set_mode failed", error))
}

#[tauri::command]
async fn prompt(
    state: State<'_, AppState>,
    session_id: String,
    text: String,
    images: Option<Vec<PromptImage>>,
) -> Result<Value, String> {
    let client = state.client().await?;
    let images = images.unwrap_or_default();
    client
        .prompt_with_images(&session_id, &text, &images)
        .await
        .map_err(|error| acp_error(&state.app, "session/prompt failed", error))
}

#[tauri::command]
async fn answer(
    state: State<'_, AppState>,
    id: Value,
    result: Value,
) -> Result<Value, String> {
    let client = state.client().await?;
    client
        .answer(id, normalize_permission_result(result))
        .map_err(|error| acp_error(&state.app, "permission answer failed", error))?;
    Ok(Value::Null)
}

#[tauri::command]
async fn cancel(state: State<'_, AppState>, session_id: String) -> Result<Value, String> {
    let client = state.client().await?;
    client
        .cancel(&session_id)
        .map_err(|error| acp_error(&state.app, "session/cancel failed", error))?;
    Ok(json!({ "cancelled": true }))
}

/// Restart the ACP connection after the supervisor ran out of retries.
///
/// The supervisor stampedes are guarded by `AppState::supervising`, so clicking
/// retry twice is harmless.
#[tauri::command]
async fn reconnect(app: AppHandle) -> Result<Value, String> {
    {
        let state = app.state::<AppState>();
        if matches!(*state.acp.borrow(), AcpState::Ready(_)) {
            return Ok(json!({ "status": "ready" }));
        }
    }
    spawn_connect(app);
    Ok(json!({ "status": "connecting" }))
}

#[tauri::command]
async fn window_control(window: WebviewWindow, action: String) -> Result<Value, String> {
    match action.as_str() {
        "minimize" => window
            .minimize()
            .map_err(|error| format!("failed to minimize the window: {error}"))?,
        // tauri 2.10 exposes maximize/unmaximize but not toggle_maximize.
        "maximize" => {
            let maximized = window.is_maximized().unwrap_or(false);
            let result = if maximized {
                window.unmaximize()
            } else {
                window.maximize()
            };
            result.map_err(|error| format!("failed to toggle maximize: {error}"))?
        }
        "close" => window
            .close()
            .map_err(|error| format!("failed to close the window: {error}"))?,
        other => return Err(format!("unknown window action: {other}")),
    }
    Ok(json!({ "action": action }))
}

#[tauri::command]
fn read_settings() -> Value {
    let snapshot = crate::settings::snapshot(&xai_dirs::grok_home());
    serde_json::to_value(snapshot).unwrap_or(Value::Null)
}

/// Point the shell at a different workspace.
///
/// The ACP session is created against a directory, so the choice has to survive
/// restarts; it is stored in `$GROK_HOME/desktop-state.json` rather than in
/// `config.toml`, which the TUI and the leader also read.
#[tauri::command]
fn set_workspace(path: String) -> Result<Value, String> {
    let candidate = PathBuf::from(path.trim());
    if !candidate.is_dir() {
        return Err(format!("not a directory: {}", candidate.display()));
    }
    let workspace = std::path::absolute(&candidate).unwrap_or(candidate);
    if let Err(error) = crate::settings::write_last_workspace(&xai_dirs::grok_home(), &workspace) {
        tracing::warn!(%error, "failed to persist the workspace choice");
    }
    Ok(json!({ "workspace": workspace.to_string_lossy() }))
}

/// Native folder picker. Resolves `None` when the user cancels.
#[tauri::command]
async fn pick_workspace(app: AppHandle) -> Result<Value, String> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |picked| {
        let _ = tx.send(picked);
    });
    let picked = rx
        .await
        .map_err(|_| "the folder picker closed without a result".to_string())?;
    let Some(picked) = picked else {
        return Ok(json!({ "workspace": Value::Null }));
    };
    let path = picked
        .into_path()
        .map_err(|error| format!("the picker returned an invalid path: {error}"))?;
    let workspace = std::path::absolute(&path).unwrap_or(path);
    if let Err(error) = crate::settings::write_last_workspace(&xai_dirs::grok_home(), &workspace) {
        tracing::warn!(%error, "failed to persist the workspace choice");
    }
    Ok(json!({ "workspace": workspace.to_string_lossy() }))
}

/// Open `config.toml` in the platform editor (or its folder when the file does
/// not exist yet, so the user is never dropped into an empty buffer that would
/// silently become the config).
#[tauri::command]
fn open_config() -> Result<Value, String> {
    let home = xai_dirs::grok_home();
    let config = home.join("config.toml");
    let spawn = if config.is_file() {
        #[cfg(windows)]
        {
            std::process::Command::new("notepad.exe").arg(&config).spawn()
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg(&config).spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open").arg(&config).spawn()
        }
    } else {
        #[cfg(windows)]
        {
            std::process::Command::new("explorer.exe").arg(&home).spawn()
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg(&home).spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open").arg(&home).spawn()
        }
    };
    spawn.map_err(|error| format!("failed to open the config: {error}"))?;
    Ok(json!({ "path": config.to_string_lossy(), "exists": config.is_file() }))
}

/// Open a local interactive shell in a pseudoterminal and return its id.
///
/// The grok agent does not implement ACP `terminal/*`, so this shell belongs to
/// the desktop process, not to the ACP session: the UI renders it with xterm.js
/// and talks to these commands only.
#[tauri::command]
async fn pty_open(
    state: State<'_, AppState>,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<String, String> {
    let cwd = cwd.as_deref().map(resolve_cwd);
    state
        .pty
        .open(state.app.clone(), cwd, cols, rows)
        .map_err(|error| format!("{error:#}"))
}

/// Forward bytes typed into the webview terminal to the shell's stdin.
#[tauri::command]
async fn pty_write(state: State<'_, AppState>, id: String, data: String) -> Result<(), String> {
    state
        .pty
        .write(&id, data.as_bytes())
        .map_err(|error| format!("{error:#}"))
}

/// Resize the pseudoterminal after the terminal widget was laid out again.
#[tauri::command]
async fn pty_resize(
    state: State<'_, AppState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state
        .pty
        .resize(&id, cols, rows)
        .map_err(|error| format!("{error:#}"))
}

/// Terminate a shell when its terminal component unmounts.
#[tauri::command]
async fn pty_close(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.pty.close(&id).map_err(|error| format!("{error:#}"))
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

/// Resolve the directory a session is created against.
///
/// An explicit, existing path wins. Otherwise the last workspace chosen in the
/// settings panel is used, and only then the process CWD: ACP requires an
/// absolute directory that exists, and the desktop shell is usually launched
/// from somewhere unrelated to the user's repository.
fn resolve_cwd(input: &str) -> PathBuf {
    let fallback = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let input = input.trim();
    if input.is_empty() {
        let remembered = crate::settings::read_last_workspace(&xai_dirs::grok_home())
            .map(PathBuf::from)
            .filter(|path| path.is_dir());
        return remembered.unwrap_or(fallback);
    }
    let path = PathBuf::from(input);
    if path.is_absolute() {
        return path;
    }
    let joined = fallback.join(path);
    if joined.is_dir() {
        joined
    } else {
        fallback
    }
}

/// Accept the shape the UI sends (`{ optionId }`) and the ACP response shape
/// (`{ outcome: { outcome: "selected", optionId } }`).
///
/// `RequestPermissionOutcome` is internally tagged, and the wrapper field has
/// the same name as the tag, hence the double `outcome` key.
fn normalize_permission_result(result: Value) -> Value {
    if let Some(outcome) = result.get("outcome") {
        match outcome {
            // Already the wire shape.
            Value::Object(_) => return result,
            // Tolerate the flat shape a hand-written client (e.g. src/bin/probe.rs)
            // may send.
            Value::String(kind) => {
                let mut inner = serde_json::Map::new();
                inner.insert("outcome".to_string(), Value::String(kind.clone()));
                if let Some(option_id) = result
                    .get("optionId")
                    .or_else(|| result.get("option_id"))
                {
                    inner.insert("optionId".to_string(), option_id.clone());
                }
                return json!({ "outcome": Value::Object(inner) });
            }
            _ => return result,
        }
    }

    if let Some(option_id) = result.get("optionId").or_else(|| result.get("option_id")) {
        return json!({ "outcome": { "outcome": "selected", "optionId": option_id } });
    }

    result
}
