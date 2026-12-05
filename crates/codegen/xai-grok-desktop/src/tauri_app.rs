//! Tauri 2 webview shell for the Grok Build desktop UI.
//!
//! The React app in `ui/` is compiled to `ui/dist` and embedded by
//! `tauri::generate_context!`. This module owns the ACP background loop and the
//! command/event bridge. The wire shapes are the contract documented in
//! `ui/src/lib/events.ts` (camelCase fields, `acp:` event names).

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use anyhow::Context;
use serde_json::{json, Value};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tokio::sync::{broadcast, watch};

use crate::acp::{AcpClient, AcpEvent};

/// Event names consumed by `ui/src/lib/bridge.ts`.
const EVENT_STATUS: &str = "acp:status";
const EVENT_SESSION: &str = "acp:session";
const EVENT_UPDATE: &str = "acp:update";
const EVENT_REQUEST: &str = "acp:request";
const EVENT_RESOLVED: &str = "acp:resolved";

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
            set_model,
            set_mode,
            prompt,
            answer,
            cancel,
            window_control,
            read_settings,
            set_workspace,
            pick_workspace,
            open_config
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

fn spawn_connect(app: AppHandle) {
    let runtime = {
        let state = app.state::<AppState>();
        state.runtime.handle().clone()
    };

    runtime.spawn(async move {
        emit(&app, EVENT_STATUS, json!({ "status": "connecting" }));

        let client = match AcpClient::connect().await {
            Ok(client) => Arc::new(client),
            Err(error) => {
                fail_connect(
                    &app,
                    format!("failed to connect to the grok leader: {error:#}"),
                );
                return;
            }
        };

        if let Err(error) = client.initialize().await {
            fail_connect(&app, format!("ACP initialize failed: {error:#}"));
            return;
        }

        {
            let state = app.state::<AppState>();
            state.acp.send_replace(AcpState::Ready(Arc::clone(&client)));
        }
        emit(&app, EVENT_STATUS, json!({ "status": "ready" }));

        pump_events(app, client).await;
    });
}

async fn pump_events(app: AppHandle, client: Arc<AcpClient>) {
    let mut events = client.events();
    loop {
        match events.recv().await {
            Ok(AcpEvent::Update { session_id, update }) => {
                log_tool_updates(&session_id, &update);
                if let Some(tool_call_id) = resolved_tool_call_id(&update) {
                    emit(&app, EVENT_RESOLVED, json!({ "toolCallId": tool_call_id }));
                    continue;
                }
                emit(
                    &app,
                    EVENT_UPDATE,
                    json!({ "sessionId": session_id, "update": update }),
                );
            }
            Ok(AcpEvent::Request { id, method, params }) => {
                log_request(&method, &params);
                emit(&app, EVENT_REQUEST, request_event(id, &method, &params));
            }
            Ok(AcpEvent::Resolved {
                session_id,
                tool_call_id,
            }) => {
                tracing::debug!(%session_id, %tool_call_id, "interaction resolved by another client");
                emit(&app, EVENT_RESOLVED, json!({ "toolCallId": tool_call_id }));
            }
            Ok(AcpEvent::Disconnected) => {
                mark_disconnected(&app);
                break;
            }
            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                tracing::warn!(skipped, "ACP event stream lagged; some updates were dropped");
            }
            Err(broadcast::error::RecvError::Closed) => {
                mark_disconnected(&app);
                break;
            }
        }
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

fn mark_disconnected(app: &AppHandle) {
    {
        let state = app.state::<AppState>();
        if !matches!(*state.acp.borrow(), AcpState::Failed(_)) {
            state.acp.send_replace(AcpState::Disconnected);
        }
    }
    emit(app, EVENT_STATUS, json!({ "status": "disconnected" }));
}

/// Re-emit the current connection/session state, used after a page load.
fn replay_state(app: &AppHandle) {
    emit_snapshot(app);
    for delay in STATUS_REPLAY_DELAYS {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(delay);
            emit_snapshot(&app);
        });
    }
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
        .map_err(|error| format!("session/new failed: {error:#}"))?;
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
        .map_err(|error| format!("session/setModel failed: {error:#}"))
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
        .map_err(|error| format!("session/set_mode failed: {error:#}"))
}

#[tauri::command]
async fn prompt(
    state: State<'_, AppState>,
    session_id: String,
    text: String,
) -> Result<Value, String> {
    let client = state.client().await?;
    client
        .prompt(&session_id, &text)
        .await
        .map_err(|error| format!("session/prompt failed: {error:#}"))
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
        .map_err(|error| format!("permission answer failed: {error:#}"))?;
    Ok(Value::Null)
}

#[tauri::command]
async fn cancel(state: State<'_, AppState>, session_id: String) -> Result<Value, String> {
    let client = state.client().await?;
    client
        .cancel(&session_id)
        .map_err(|error| format!("session/cancel failed: {error:#}"))?;
    Ok(json!({ "cancelled": true }))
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
