//! ACP client for the Grok desktop frontend.
//!
//! One desktop window is one ACP client attached to the shared grok leader,
//! exactly like the TUI. It does not own the agent process: the leader fans
//! session traffic and permission prompts out to every attached client, and the
//! first answer to a prompt wins. Everything here is therefore stateless with
//! respect to sessions; the UI decides what to show.

use std::path::Path;
use std::time::Duration;

use agent_client_protocol as acp;
use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc};
use tracing::{info, warn};

use crate::leader::{GROK_BIN_ENV, ensure_leader, leader_socket};
use xai_grok_shell::auth::GrokComConfig;
use xai_grok_shell::leader::{ClientCapabilities, ClientMode, LeaderClient, LeaderEnvUrls};

use super::rpc::{ChannelTransport, IncomingRequest, RpcClient, RpcError, RpcEvent, Transport};

/// Client type registered with the leader. Must stay stable: the leader keys
/// per-client capability injection off it.
pub const CLIENT_TYPE: &str = "grok-desktop";
/// Version reported in the registration capabilities.
pub const CLIENT_VERSION: &str = "grok-desktop/0.1.0";
/// Delay before the single retry of a failed leader registration.
const CONNECT_RETRY_DELAY: Duration = Duration::from_millis(500);

/// Events a UI consumes. Everything is already shaped for the frontend: session
/// ids are hoisted, agent update payloads are passed through untouched.
#[derive(Debug, Clone, PartialEq)]
pub enum AcpEvent {
    /// A session/update notification (standard or the x.ai extension envelope).
    Update { session_id: String, update: Value },
    /// A reverse request from the agent, such as a permission prompt. The id
    /// must be handed back to AcpClient::answer verbatim.
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    /// The agent resolved an interaction for a tool call, so the UI can dismiss
    /// the matching permission dialog even though another client answered it.
    Resolved {
        session_id: String,
        tool_call_id: String,
    },
    /// The leader connection is gone; no further events will arrive.
    Disconnected,
}

/// A connected ACP client. Cheap to keep alive; drop it to disconnect.
/// Result of `session/new` reduced to what the desktop UI consumes.
#[derive(Debug, Clone)]
pub struct NewSession {
    pub session_id: String,
    /// Raw ACP `models` object: `{currentModelId, availableModels: [{modelId, name?, description?}]}`.
    pub models: Option<Value>,
    /// Raw ACP `modes` object: `{currentModeId, availableModes: [{id, name?, description?}]}`.
    /// The leader only reports `default`, `plan` and `ask`
    /// (see xai-grok-tools/src/types/session_mode.rs).
    pub modes: Option<Value>,
    /// Raw ACP `configOptions` list. The leader publishes two `select`
    /// options here: `model` and `reasoning_effort` (category
    /// `thought_level`), each with its current value and choices.
    pub config_options: Option<Value>,
}

/// One image pasted into the composer: base64 payload plus its MIME type.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptImage {
    pub mime_type: String,
    /// Base64 without the `data:<mime>;base64,` prefix.
    pub data: String,
}

/// One row of the leader's session roster (`x.ai/sessions/list`).
///
/// The roster carries every session the leader hosts plus recently-touched
/// dormant sessions read from disk, which is what the left rail lists.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub session_id: String,
    /// Generated title, absent until the first turn ends.
    #[serde(default)]
    pub title: Option<String>,
    pub cwd: String,
    #[serde(default)]
    pub is_worktree: bool,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub yolo: bool,
    /// `working` | `idle` | `needs_input` | `dormant` | `completed` | `dead`.
    #[serde(default)]
    pub activity: Option<String>,
    /// Ultra-short summary of the last turn, for the row's secondary line.
    #[serde(default)]
    pub last_turn_summary: Option<String>,
    /// True while a resident actor hosts the session (vs. read from disk).
    #[serde(default)]
    pub resident: bool,
    /// Best-effort last-change timestamp (unix millis); roster sort key.
    #[serde(default)]
    pub last_change_unix_ms: i64,
}

pub struct AcpClient {
    rpc: RpcClient,
    events: broadcast::Sender<AcpEvent>,
}

impl AcpClient {
    /// Connect to an existing leader, spawning one if necessary, and register
    /// as the desktop client.
    pub async fn connect() -> Result<Self> {
        let config = GrokComConfig::default();
        let env_urls = LeaderEnvUrls::from(&config);
        let socket = leader_socket(&env_urls);
        // The shell's connect_or_spawn cannot be used here: it starts the leader
        // by re-running std::env::current_exe(), which for the desktop binary
        // would open a second window instead of the grok CLI. Start the CLI
        // ourselves; a leader that is already listening is reused as-is because
        // it is shared with the TUI.
        let leader = ensure_leader(&env_urls, &socket).await.with_context(|| {
            format!(
                "failed to start the grok leader at {} (set {GROK_BIN_ENV} to the grok executable if the CLI is installed elsewhere)",
                socket.display()
            )
        })?;
        if let Some(leader) = &leader {
            info!(
                pid = leader.pid(),
                socket = %socket.display(),
                "started the grok leader"
            );
        }
        // Dropping the handle does not stop the leader; see SpawnedLeader.
        drop(leader);

        let capabilities = ClientCapabilities {
            yolo_mode: false,
            auto_mode: false,
            default_model: None,
            client_version: Some(CLIENT_VERSION.to_string()),
            code_nav_enabled: false,
            terminal: false,
            fs_read: false,
            fs_write: false,
            status_line: false,
            user_message_echo: true,
        };
        let connection = connect_leader(&socket, capabilities).await?;
        let (outbound, inbound) = connection.into_channels();
        Ok(Self::from_transport(ChannelTransport::new(
            outbound, inbound,
        )))
    }

    /// Build a client over an arbitrary transport. Used by tests and by the
    /// probe; production callers should use connect.
    pub fn from_transport<T: Transport>(transport: T) -> Self {
        let rpc = RpcClient::new(transport);
        let (events, _) = broadcast::channel(1024);
        match rpc.take_requests() {
            Some(requests) => {
                tokio::spawn(pump(requests, rpc.subscribe(), events.clone()));
            }
            None => warn!("reverse-request channel was already taken"),
        }
        Self { rpc, events }
    }

    /// Negotiate the ACP protocol version and advertise what this client can
    /// do. The desktop answers no filesystem or terminal requests; the leader
    /// routes those to whichever client advertised the capability.
    pub async fn initialize(&self) -> Result<Value> {
        let protocol_version = serde_json::to_value(acp::ProtocolVersion::LATEST)?;
        let params = json!({
            "protocolVersion": protocol_version,
            "clientCapabilities": {
                "fs": {"readTextFile": false, "writeTextFile": false},
                "terminal": false,
            },
            "clientInfo": {"name": CLIENT_TYPE, "version": env!("CARGO_PKG_VERSION")},
        });
        self.call("initialize", params).await
    }

    /// Create a new session and return its id.
    pub async fn new_session(&self, cwd: &Path) -> Result<String> {
        Ok(self.new_session_info(cwd).await?.session_id)
    }

    /// Create a session and keep the parts the UI needs: the id and the model
    /// catalogue (`models.currentModelId` / `models.availableModels`), which is
    /// how the composer's model picker is populated.
    pub async fn new_session_info(&self, cwd: &Path) -> Result<NewSession> {
        let params = json!({
            "cwd": cwd.to_string_lossy(),
            "mcpServers": [],
        });
        let result = self.call("session/new", params).await?;
        let session_id = result
            .get("sessionId")
            .or_else(|| result.get("session_id"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| {
                anyhow!("session/new response did not contain a session id: {result}")
            })?;
        Ok(NewSession {
            session_id,
            models: result.get("models").cloned(),
            modes: result.get("modes").cloned(),
            config_options: result.get("configOptions").cloned(),
        })
    }

    /// Attach to an existing session and replay its transcript.
    ///
    /// The leader replays history as ordinary `session/update` notifications, so
    /// the caller must start listening before this returns: events arrive while
    /// the call is still in flight.
    pub async fn load_session(&self, cwd: &Path, session_id: &str) -> Result<NewSession> {
        let params = json!({
            "sessionId": session_id,
            "cwd": cwd.to_string_lossy(),
            "mcpServers": [],
        });
        let result = self.call("session/load", params).await?;
        Ok(NewSession {
            session_id: session_id.to_string(),
            models: result.get("models").cloned(),
            modes: result.get("modes").cloned(),
            config_options: result.get("configOptions").cloned(),
        })
    }

    /// List every session the leader knows about (`x.ai/sessions/list`).
    ///
    /// This is an ACP extension method: the wire name carries the leading
    /// underscore, while the agent-side router matches the unprefixed spelling.
    /// The response is `{"sessions": [RosterEntry, ...]}`.
    pub async fn list_sessions(&self) -> Result<Vec<SessionSummary>> {
        let result = self
            .call("_x.ai/sessions/list", json!({}))
            .await
            .context("x.ai/sessions/list failed")?;
        let sessions = result
            .get("sessions")
            .or_else(|| result.get("result")?.get("sessions"))
            .cloned()
            .unwrap_or_else(|| Value::Array(Vec::new()));
        serde_json::from_value(sessions).context("unexpected session roster shape")
    }

    /// Rename a session (`x.ai/session/rename`).
    ///
    /// The title is persisted with the session, and a session the leader is
    /// currently hosting also gets a `session_summary_generated` broadcast, so
    /// every open window updates without reloading the transcript.
    pub async fn rename_session(
        &self,
        session_id: &str,
        title: &str,
        cwd: Option<&str>,
    ) -> Result<Value> {
        let mut params = json!({"sessionId": session_id, "title": title});
        if let Some(cwd) = cwd {
            params["cwd"] = json!(cwd);
        }
        self.call("_x.ai/session/rename", params)
            .await
            .context("x.ai/session/rename failed")
    }

    /// Delete a session and its stored history (`x.ai/session/delete`).
    ///
    /// The leader tears down a live actor before touching disk, so this is safe
    /// while the session is open here or in the TUI.
    pub async fn delete_session(&self, session_id: &str, cwd: Option<&str>) -> Result<Value> {
        let mut params = json!({"sessionId": session_id});
        if let Some(cwd) = cwd {
            params["cwd"] = json!(cwd);
        }
        self.call("_x.ai/session/delete", params)
            .await
            .context("x.ai/session/delete failed")
    }

    /// Set one of the session's ACP config options (`session/set_config_option`).
    ///
    /// The leader accepts `model` and `reasoning_effort`; the request's
    /// `value` field is flattened from the schema's `SessionConfigOptionValue`
    /// enum, so a select option serialises as a bare `"<id>"` string — not as
    /// `{"value": "<id>"}`.
    pub async fn set_config_option(
        &self,
        session_id: &str,
        config_id: &str,
        value_id: &str,
    ) -> Result<Value> {
        let params = json!({
            "sessionId": session_id,
            "configId": config_id,
            "value": value_id,
        });
        self.call("session/set_config_option", params).await
    }

    /// Switch the model of an existing session.
    ///
    /// The leader broadcasts the switch to every client subscribed to the
    /// session, so the TUI and the desktop stay in sync.
    pub async fn set_model(&self, session_id: &str, model_id: &str) -> Result<Value> {
        let params = json!({"sessionId": session_id, "modelId": model_id});
        self.call("session/setModel", params).await
    }

    /// Switch the session mode (`default` / `plan` / `ask`).
    ///
    /// This is the ACP session mode, not the permission policy: it selects how
    /// the next turn starts (plan-first vs directly acting). The leader persists
    /// it per session and broadcasts `current_mode_update` to every client.
    pub async fn set_mode(&self, session_id: &str, mode_id: &str) -> Result<Value> {
        let params = json!({"sessionId": session_id, "modeId": mode_id});
        self.call("session/set_mode", params).await
    }

    /// Send a user prompt and await the agent's response (which carries the
    /// stop reason). Updates stream through events meanwhile.
    pub async fn prompt(&self, session_id: &str, text: &str) -> Result<Value> {
        self.prompt_with_images(session_id, text, &[]).await
    }

    /// Same as [`Self::prompt`] with images pasted into the composer.
    ///
    /// ACP carries images as a `ContentBlock::Image` with base64 `data` (no
    /// `data:` URL prefix) plus `mimeType`.
    pub async fn prompt_with_images(
        &self,
        session_id: &str,
        text: &str,
        images: &[PromptImage],
    ) -> Result<Value> {
        let mut blocks = Vec::with_capacity(images.len() + 1);
        if !text.is_empty() || images.is_empty() {
            blocks.push(json!({"type": "text", "text": text}));
        }
        for image in images {
            blocks.push(json!({
                "type": "image",
                "mimeType": image.mime_type,
                "data": image.data,
            }));
        }
        let params = json!({ "sessionId": session_id, "prompt": blocks });
        self.call("session/prompt", params).await
    }

    /// Ask the agent to cancel the in-flight prompt. Fire-and-forget.
    pub fn cancel(&self, session_id: &str) -> Result<()> {
        self.rpc
            .notify("session/cancel", json!({"sessionId": session_id}))
    }

    /// Answer a reverse request from the agent (permission prompts).
    pub fn answer(&self, id: Value, result: Value) -> Result<()> {
        self.rpc.respond(id, result)
    }

    /// Answer a reverse request with an error.
    pub fn answer_error(&self, id: Value, code: i64, message: impl Into<String>) -> Result<()> {
        self.rpc.respond_error(id, code, message)
    }

    /// Subscribe to session traffic. Call once per UI consumer; late subscribers
    /// only see events from subscribe time onward.
    pub fn events(&self) -> broadcast::Receiver<AcpEvent> {
        self.events.subscribe()
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let rx = self.rpc.request(method, params)?;
        rx.await
            .map_err(|_| anyhow!("{method} was cancelled before a response arrived"))?
            .map_err(|error: RpcError| anyhow!(error))
    }
}

/// Connect to the leader, retrying once after [`CONNECT_RETRY_DELAY`].
///
/// `ensure_leader` only guarantees that the socket answers: a leader that is
/// still finishing its own startup can refuse the registration that follows, so
/// one delayed retry turns that race into a slow connect instead of an error.
async fn connect_leader(socket: &Path, capabilities: ClientCapabilities) -> Result<LeaderClient> {
    let first = LeaderClient::connect(
        socket.to_path_buf(),
        CLIENT_TYPE,
        ClientMode::Stdio,
        capabilities.clone(),
    )
    .await;
    let error = match first {
        Ok(client) => return Ok(client),
        Err(error) => error,
    };

    warn!(
        error = %error,
        socket = %socket.display(),
        "the grok leader refused the first connection; retrying once"
    );
    tokio::time::sleep(CONNECT_RETRY_DELAY).await;
    LeaderClient::connect(
        socket.to_path_buf(),
        CLIENT_TYPE,
        ClientMode::Stdio,
        capabilities,
    )
    .await
    .with_context(|| {
        format!(
            "failed to connect to the grok leader at {} (first attempt: {error})",
            socket.display()
        )
    })
}

async fn pump(
    mut requests: mpsc::UnboundedReceiver<IncomingRequest>,
    mut rpc_events: broadcast::Receiver<RpcEvent>,
    events: broadcast::Sender<AcpEvent>,
) {
    loop {
        let step = tokio::select! {
            request = requests.recv() => Step::Request(request),
            event = rpc_events.recv() => Step::Rpc(event),
        };
        match step {
            Step::Request(None) => break,
            Step::Request(Some(request)) => {
                let (method, params) = normalize(request.method, request.params);
                let _ = events.send(AcpEvent::Request {
                    id: request.id,
                    method,
                    params,
                });
            }
            Step::Rpc(Ok(RpcEvent::Notification { method, params })) => {
                let (method, params) = normalize(method, params);
                if let Some(event) = translate(&method, &params) {
                    let _ = events.send(event);
                }
            }
            Step::Rpc(Ok(RpcEvent::Disconnected)) => {
                let _ = events.send(AcpEvent::Disconnected);
                break;
            }
            Step::Rpc(Err(broadcast::error::RecvError::Lagged(count))) => {
                warn!(count, "dropped ACP events because the UI fell behind");
            }
            Step::Rpc(Err(broadcast::error::RecvError::Closed)) => break,
        }
    }
}

enum Step {
    Request(Option<IncomingRequest>),
    Rpc(std::result::Result<RpcEvent, broadcast::error::RecvError>),
}

/// Unwrap the leader extension envelope. The leader wraps ACP methods as
/// _x.ai/... with params {method, params}; direct ACP messages pass through
/// untouched.
fn normalize(method: String, params: Value) -> (String, Value) {
    if let (Some(inner_method), Some(inner_params)) = (
        params.get("method").and_then(Value::as_str),
        params.get("params"),
    ) {
        return (inner_method.to_string(), inner_params.clone());
    }
    if let Some(stripped) = method.strip_prefix('_') {
        return (stripped.to_string(), params);
    }
    (method, params)
}

fn translate(method: &str, params: &Value) -> Option<AcpEvent> {
    let session_id = session_id_of(params);

    if method == "x.ai/session_notification" {
        let update = params.get("update")?;
        if update.get("sessionUpdate").and_then(Value::as_str) == Some("interaction_resolved") {
            let tool_call_id = update
                .get("tool_call_id")
                .or_else(|| update.get("toolCallId"))
                .and_then(Value::as_str);
            match (session_id, tool_call_id) {
                (Some(session_id), Some(tool_call_id)) => {
                    return Some(AcpEvent::Resolved {
                        session_id,
                        tool_call_id: tool_call_id.to_string(),
                    });
                }
                (session_id, tool_call_id) => {
                    warn!(
                        has_session_id = session_id.is_some(),
                        has_tool_call_id = tool_call_id.is_some(),
                        "ignoring interaction_resolved notification without session id or tool call id"
                    );
                    return None;
                }
            }
        }
    }

    let session_id = session_id?;
    let update = params
        .get("update")
        .cloned()
        .unwrap_or_else(|| params.clone());
    Some(AcpEvent::Update { session_id, update })
}

fn session_id_of(params: &Value) -> Option<String> {
    let direct = params
        .get("sessionId")
        .or_else(|| params.get("session_id"))
        .and_then(Value::as_str);
    if let Some(session_id) = direct {
        return Some(session_id.to_string());
    }
    let nested = params.get("params").and_then(|inner| {
        inner
            .get("sessionId")
            .or_else(|| inner.get("session_id"))
            .and_then(Value::as_str)
    })?;
    Some(nested.to_string())
}

/// Pick the allow_once option from a session/request_permission payload. Used
/// by the probe and by the desktop auto-approval setting.
pub fn allow_once_option_id(params: &Value) -> Option<String> {
    params
        .get("options")?
        .as_array()?
        .iter()
        .find(|option| option.get("kind").and_then(Value::as_str) == Some("allow_once"))
        .and_then(|option| option.get("optionId").or_else(|| option.get("option_id")))
        .and_then(Value::as_str)
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp::rpc::TransportError;
    use std::time::Duration;
    use tokio::sync::mpsc;

    struct FakeTransport {
        outbound: mpsc::UnboundedSender<String>,
        inbound: mpsc::UnboundedReceiver<String>,
    }

    impl Transport for FakeTransport {
        fn send(&self, payload: String) -> std::result::Result<(), TransportError> {
            self.outbound
                .send(payload)
                .map_err(|_| TransportError("peer gone".into()))
        }

        async fn recv(&mut self) -> Option<String> {
            self.inbound.recv().await
        }
    }

    struct Peer {
        inbound: mpsc::UnboundedReceiver<String>,
        outbound: mpsc::UnboundedSender<String>,
    }

    impl Peer {
        async fn recv_json(&mut self) -> Value {
            let payload = tokio::time::timeout(Duration::from_secs(2), self.inbound.recv())
                .await
                .expect("peer timed out")
                .expect("transport closed");
            serde_json::from_str(&payload).expect("payload is not JSON")
        }

        fn send(&self, payload: Value) {
            self.outbound
                .send(payload.to_string())
                .expect("client is gone");
        }
    }

    fn fake() -> (FakeTransport, Peer) {
        let (client_tx, client_rx) = mpsc::unbounded_channel();
        let (peer_tx, peer_rx) = mpsc::unbounded_channel();
        (
            FakeTransport {
                outbound: client_tx,
                inbound: peer_rx,
            },
            Peer {
                inbound: client_rx,
                outbound: peer_tx,
            },
        )
    }

    fn client() -> (AcpClient, Peer) {
        let (transport, peer) = fake();
        (AcpClient::from_transport(transport), peer)
    }

    async fn next_event(events: &mut broadcast::Receiver<AcpEvent>) -> AcpEvent {
        tokio::time::timeout(Duration::from_secs(2), events.recv())
            .await
            .expect("timed out waiting for an AcpEvent")
            .expect("event channel closed")
    }

    #[tokio::test]
    async fn initialize_advertises_minimal_capabilities() {
        let (client, mut peer) = client();
        let handle = tokio::spawn(async move { client.initialize().await });

        let request = peer.recv_json().await;
        assert_eq!(request["method"], "initialize");
        assert_eq!(request["params"]["protocolVersion"], 1);
        assert_eq!(
            request["params"]["clientCapabilities"]["fs"]["readTextFile"],
            false
        );
        assert_eq!(
            request["params"]["clientCapabilities"]["fs"]["writeTextFile"],
            false
        );
        assert_eq!(request["params"]["clientCapabilities"]["terminal"], false);
        assert_eq!(request["params"]["clientInfo"]["name"], CLIENT_TYPE);

        peer.send(json!({
            "jsonrpc": "2.0",
            "id": request["id"],
            "result": {"protocolVersion": 1, "agentCapabilities": {}}
        }));
        let result = handle.await.unwrap().unwrap();
        assert_eq!(result["protocolVersion"], 1);
    }

    #[tokio::test]
    async fn new_session_sends_cwd_and_returns_id() {
        let (client, mut peer) = client();
        let cwd = Path::new("C:/work/project");
        let handle = tokio::spawn(async move {
            let id = client.new_session(cwd).await;
            (id, client)
        });

        let request = peer.recv_json().await;
        assert_eq!(request["method"], "session/new");
        assert_eq!(request["params"]["cwd"], "C:/work/project");
        assert_eq!(request["params"]["mcpServers"], json!([]));

        peer.send(
            json!({"jsonrpc": "2.0", "id": request["id"], "result": {"sessionId": "sess-1"}}),
        );
        let (id, client) = handle.await.unwrap();
        assert_eq!(id.unwrap(), "sess-1");
        drop(client);
    }

    #[tokio::test]
    async fn prompt_sends_text_content_block() {
        let (client, mut peer) = client();
        let handle = tokio::spawn(async move { client.prompt("sess-1", "hello").await });

        let request = peer.recv_json().await;
        assert_eq!(request["method"], "session/prompt");
        assert_eq!(request["params"]["sessionId"], "sess-1");
        assert_eq!(
            request["params"]["prompt"],
            json!([{"type": "text", "text": "hello"}])
        );

        peer.send(
            json!({"jsonrpc": "2.0", "id": request["id"], "result": {"stopReason": "end_turn"}}),
        );
        let result = handle.await.unwrap().unwrap();
        assert_eq!(result["stopReason"], "end_turn");
    }

    #[tokio::test]
    async fn cancel_is_a_notification() {
        let (client, mut peer) = client();
        client.cancel("sess-1").unwrap();
        let message = peer.recv_json().await;
        assert_eq!(message["method"], "session/cancel");
        assert_eq!(message["params"]["sessionId"], "sess-1");
        assert!(message.get("id").is_none());
    }

    #[tokio::test]
    async fn session_update_becomes_an_update_event() {
        let (client, peer) = client();
        let mut events = client.events();
        peer.send(json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "sess-1",
                "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "hi"}}
            }
        }));

        match next_event(&mut events).await {
            AcpEvent::Update { session_id, update } => {
                assert_eq!(session_id, "sess-1");
                assert_eq!(update["sessionUpdate"], "agent_message_chunk");
            }
            other => panic!("unexpected event: {other:?}"),
        }
        drop(client);
    }

    #[tokio::test]
    async fn interaction_resolved_is_translated_from_the_ext_envelope() {
        let (client, peer) = client();
        let mut events = client.events();
        peer.send(json!({
            "jsonrpc": "2.0",
            "method": "_x.ai/session_notification",
            "params": {
                "method": "x.ai/session_notification",
                "params": {
                    "sessionId": "sess-1",
                    "update": {"sessionUpdate": "interaction_resolved", "tool_call_id": "tc-9"}
                }
            }
        }));

        match next_event(&mut events).await {
            AcpEvent::Resolved {
                session_id,
                tool_call_id,
            } => {
                assert_eq!(session_id, "sess-1");
                assert_eq!(tool_call_id, "tc-9");
            }
            other => panic!("unexpected event: {other:?}"),
        }
        drop(client);
    }

    #[tokio::test]
    async fn reverse_requests_become_request_events() {
        let (client, peer) = client();
        let mut events = client.events();
        peer.send(json!({
            "jsonrpc": "2.0",
            "id": 42,
            "method": "session/request_permission",
            "params": {
                "sessionId": "sess-1",
                "options": [
                    {"optionId": "no", "name": "Reject", "kind": "reject_once"},
                    {"optionId": "yes", "name": "Allow", "kind": "allow_once"}
                ]
            }
        }));

        match next_event(&mut events).await {
            AcpEvent::Request { id, method, params } => {
                assert_eq!(id, json!(42));
                assert_eq!(method, "session/request_permission");
                assert_eq!(allow_once_option_id(&params).as_deref(), Some("yes"));
            }
            other => panic!("unexpected event: {other:?}"),
        }
        drop(client);
    }

    #[tokio::test]
    async fn disconnect_is_reported_to_event_subscribers() {
        let (client, peer) = client();
        let mut events = client.events();
        drop(peer);
        assert_eq!(next_event(&mut events).await, AcpEvent::Disconnected);
        drop(client);
    }

    #[tokio::test]
    async fn answering_a_request_sends_the_result() {
        let (client, mut peer) = client();
        client
            .answer(json!(7), json!({"outcome": "selected", "optionId": "yes"}))
            .unwrap();
        let message = peer.recv_json().await;
        assert_eq!(message["id"], 7);
        assert_eq!(message["result"]["optionId"], "yes");
    }
}
