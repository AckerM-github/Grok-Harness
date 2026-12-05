//! JSON-RPC 2.0 plumbing over an arbitrary message transport.
//!
//! The leader connection is already framed (length-prefixed, not newline
//! delimited), so this layer only deals in whole JSON strings. It owns a single
//! reader task that classifies every inbound message:
//!
//! * id + no method  -> response, matched against the pending table;
//! * method + no id  -> notification, broadcast to subscribers;
//! * method + id     -> reverse request from the agent, forwarded to the
//!   request channel (permission prompts and friends).
//!
//! When the transport closes, every pending request is completed with an
//! RpcError and a single RpcEvent::Disconnected is broadcast.

use std::collections::HashMap;
use std::fmt;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use anyhow::{Result, bail};
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc, oneshot};
use tracing::{debug, warn};

/// Error returned when the underlying transport cannot accept a payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransportError(pub String);

impl fmt::Display for TransportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for TransportError {}

/// A duplex message transport: whole JSON payloads in both directions.
///
/// recv returns None once the peer has gone away.
pub trait Transport: Send + 'static {
    fn send(&self, payload: String) -> std::result::Result<(), TransportError>;
    fn recv(&mut self) -> impl std::future::Future<Output = Option<String>> + Send;
}

/// Transport backed by the leader connection channel pair.
pub struct ChannelTransport {
    outbound: mpsc::UnboundedSender<String>,
    inbound: mpsc::UnboundedReceiver<String>,
}

impl ChannelTransport {
    pub fn new(
        outbound: mpsc::UnboundedSender<String>,
        inbound: mpsc::UnboundedReceiver<String>,
    ) -> Self {
        Self { outbound, inbound }
    }
}

impl Transport for ChannelTransport {
    fn send(&self, payload: String) -> std::result::Result<(), TransportError> {
        self.outbound
            .send(payload)
            .map_err(|_| TransportError("leader connection is closed".into()))
    }

    async fn recv(&mut self) -> Option<String> {
        self.inbound.recv().await
    }
}

/// A JSON-RPC error, either returned by the peer or synthesized locally when the
/// connection goes away.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    fn disconnected() -> Self {
        Self::new(-32000, "connection to the leader closed")
    }

    fn transport(message: impl Into<String>) -> Self {
        Self::new(-32001, message)
    }

    /// Parse the error member of a JSON-RPC response.
    pub fn from_json(value: &Value) -> Self {
        Self {
            code: value.get("code").and_then(Value::as_i64).unwrap_or(-32603),
            message: value
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown JSON-RPC error")
                .to_string(),
            data: value.get("data").cloned(),
        }
    }
}

impl fmt::Display for RpcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "JSON-RPC error {}: {}", self.code, self.message)
    }
}

impl std::error::Error for RpcError {}

/// Result of a request: the JSON-RPC result, or the peer error.
pub type RpcResponse = std::result::Result<Value, RpcError>;

/// A reverse request sent by the agent (for example
/// session/request_permission). The id must be echoed back verbatim in the
/// response, so it stays a Value instead of an integer.
#[derive(Debug, Clone, PartialEq)]
pub struct IncomingRequest {
    pub id: Value,
    pub method: String,
    pub params: Value,
}

/// Events broadcast by the reader task.
#[derive(Debug, Clone, PartialEq)]
pub enum RpcEvent {
    Notification { method: String, params: Value },
    Disconnected,
}

struct Requests {
    tx: mpsc::UnboundedSender<IncomingRequest>,
    rx: Option<mpsc::UnboundedReceiver<IncomingRequest>>,
}

struct Shared {
    outgoing: mpsc::UnboundedSender<String>,
    pending: Mutex<HashMap<u64, oneshot::Sender<RpcResponse>>>,
    requests: Mutex<Requests>,
    events: broadcast::Sender<RpcEvent>,
    next_id: AtomicU64,
    closed: AtomicBool,
}

/// JSON-RPC client with a background reader task.
pub struct RpcClient {
    shared: std::sync::Arc<Shared>,
}

impl RpcClient {
    /// Start the reader task. Must be called inside a Tokio runtime.
    pub fn new<T: Transport>(transport: T) -> Self {
        let (outgoing_tx, outgoing_rx) = mpsc::unbounded_channel();
        let (events, _) = broadcast::channel(512);
        let (requests_tx, requests_rx) = mpsc::unbounded_channel();
        let shared = std::sync::Arc::new(Shared {
            outgoing: outgoing_tx,
            pending: Mutex::new(HashMap::new()),
            requests: Mutex::new(Requests {
                tx: requests_tx,
                rx: Some(requests_rx),
            }),
            events,
            next_id: AtomicU64::new(1),
            closed: AtomicBool::new(false),
        });
        tokio::spawn(run(
            transport,
            outgoing_rx,
            std::sync::Arc::downgrade(&shared),
        ));
        Self { shared }
    }

    /// Take the channel that receives reverse requests. Can only be taken once.
    pub fn take_requests(&self) -> Option<mpsc::UnboundedReceiver<IncomingRequest>> {
        self.shared.requests.lock().ok()?.rx.take()
    }

    /// Subscribe to notifications and the disconnect signal.
    pub fn subscribe(&self) -> broadcast::Receiver<RpcEvent> {
        self.shared.events.subscribe()
    }

    /// Send a request and get a receiver for its response.
    pub fn request(&self, method: &str, params: Value) -> Result<oneshot::Receiver<RpcResponse>> {
        if self.shared.closed.load(Ordering::SeqCst) {
            bail!("cannot send {method}: connection to the leader is closed");
        }
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut pending = self
                .shared
                .pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if self.shared.closed.load(Ordering::SeqCst) {
                bail!("cannot send {method}: connection to the leader is closed");
            }
            pending.insert(id, tx);
        }
        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        })
        .to_string();
        if self.shared.outgoing.send(payload).is_err() {
            self.shared
                .pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .remove(&id);
            bail!("cannot send {method}: connection to the leader is closed");
        }
        Ok(rx)
    }

    /// Send a notification (no response expected).
    pub fn notify(&self, method: &str, params: Value) -> Result<()> {
        if self.shared.closed.load(Ordering::SeqCst) {
            bail!("cannot send {method}: connection to the leader is closed");
        }
        let payload = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        })
        .to_string();
        if self.shared.outgoing.send(payload).is_err() {
            bail!("cannot send {method}: connection to the leader is closed");
        }
        Ok(())
    }

    /// Answer a reverse request with a successful result.
    pub fn respond(&self, id: Value, result: Value) -> Result<()> {
        self.send_raw(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        }))
    }

    /// Answer a reverse request with a JSON-RPC error.
    pub fn respond_error(&self, id: Value, code: i64, message: impl Into<String>) -> Result<()> {
        self.send_raw(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message.into() },
        }))
    }

    fn send_raw(&self, payload: Value) -> Result<()> {
        if self.shared.closed.load(Ordering::SeqCst) {
            bail!("cannot send response: connection to the leader is closed");
        }
        if self.shared.outgoing.send(payload.to_string()).is_err() {
            bail!("cannot send response: connection to the leader is closed");
        }
        Ok(())
    }
}

enum Next {
    Outgoing(Option<String>),
    Incoming(Option<String>),
}

async fn run<T: Transport>(
    mut transport: T,
    mut outgoing: mpsc::UnboundedReceiver<String>,
    shared: std::sync::Weak<Shared>,
) {
    loop {
        let next = tokio::select! {
            biased;
            payload = outgoing.recv() => Next::Outgoing(payload),
            payload = transport.recv() => Next::Incoming(payload),
        };
        match next {
            Next::Outgoing(Some(payload)) => {
                if let Err(err) = transport.send(payload) {
                    if let Some(shared) = shared.upgrade() {
                        fail(&shared, RpcError::transport(format!("send failed: {err}")));
                    }
                    return;
                }
            }
            // All RpcClient handles were dropped; no one can send or receive.
            Next::Outgoing(None) => return,
            Next::Incoming(Some(text)) => match shared.upgrade() {
                Some(shared) => dispatch(&shared, &text),
                None => return,
            },
            Next::Incoming(None) => {
                if let Some(shared) = shared.upgrade() {
                    fail(&shared, RpcError::disconnected());
                }
                return;
            }
        }
    }
}

fn fail(shared: &Shared, error: RpcError) {
    shared.closed.store(true, Ordering::SeqCst);
    let pending = {
        let mut pending = shared
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        std::mem::take(&mut *pending)
    };
    for (_, tx) in pending {
        let _ = tx.send(Err(error.clone()));
    }
    // Drop the reverse-request sender so a consumer waiting on the channel sees
    // the disconnect instead of hanging forever.
    let _ = shared
        .requests
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .rx
        .take();
    let _ = shared.events.send(RpcEvent::Disconnected);
}

fn dispatch(shared: &Shared, text: &str) {
    let value: Value = match serde_json::from_str(text) {
        Ok(value) => value,
        Err(err) => {
            warn!(error = %err, "dropping malformed JSON-RPC payload from leader");
            return;
        }
    };

    let id = value.get("id");
    let method = value.get("method").and_then(Value::as_str);

    match (id, method) {
        (Some(id), None) => {
            let Some(id) = id.as_u64() else {
                warn!(id = %id, "dropping response with a non-numeric id");
                return;
            };
            let sender = shared
                .pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .remove(&id);
            let Some(sender) = sender else {
                debug!(id, "dropping response for unknown request id");
                return;
            };
            let response = match value.get("error") {
                Some(error) => Err(RpcError::from_json(error)),
                None => Ok(value.get("result").cloned().unwrap_or(Value::Null)),
            };
            let _ = sender.send(response);
        }
        (Some(id), Some(method)) => {
            let request = IncomingRequest {
                id: id.clone(),
                method: method.to_string(),
                params: value.get("params").cloned().unwrap_or(Value::Null),
            };
            let requests = shared
                .requests
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if requests.rx.is_none() {
                debug!(
                    method,
                    "no receiver for reverse request; queueing it anyway"
                );
            }
            if requests.tx.send(request).is_err() {
                debug!("reverse-request channel is closed");
            }
        }
        (None, Some(method)) => {
            let event = RpcEvent::Notification {
                method: method.to_string(),
                params: value.get("params").cloned().unwrap_or(Value::Null),
            };
            let _ = shared.events.send(event);
        }
        (None, None) => warn!("dropping JSON-RPC payload with neither id nor method"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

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
        async fn recv(&mut self) -> Option<String> {
            tokio::time::timeout(Duration::from_secs(2), self.inbound.recv())
                .await
                .expect("peer did not receive a payload")
        }

        async fn recv_json(&mut self) -> Value {
            let payload = self.recv().await.expect("transport closed unexpectedly");
            serde_json::from_str(&payload).expect("payload is not JSON")
        }

        fn send(&self, payload: Value) {
            self.outbound
                .send(payload.to_string())
                .expect("the rpc client has gone away");
        }
    }

    fn fake() -> (FakeTransport, Peer) {
        let (client_tx, client_rx) = mpsc::unbounded_channel();
        let (peer_tx, peer_rx) = mpsc::unbounded_channel();
        let transport = FakeTransport {
            outbound: client_tx,
            inbound: peer_rx,
        };
        let peer = Peer {
            inbound: client_rx,
            outbound: peer_tx,
        };
        (transport, peer)
    }

    #[tokio::test]
    async fn matches_responses_to_requests_by_id() {
        let (transport, mut peer) = fake();
        let client = RpcClient::new(transport);
        let rx = client
            .request("session/new", json!({"cwd": "C:/work"}))
            .expect("request should be queued");

        let request = peer.recv_json().await;
        assert_eq!(request["jsonrpc"], "2.0");
        assert_eq!(request["method"], "session/new");
        let id = request["id"].as_u64().expect("numeric request id");
        peer.send(json!({"jsonrpc": "2.0", "id": id, "result": {"sessionId": "s1"}}));

        let response = rx.await.expect("response channel").expect("result");
        assert_eq!(response["sessionId"], "s1");
    }

    #[tokio::test]
    async fn response_errors_are_forwarded() {
        let (transport, mut peer) = fake();
        let client = RpcClient::new(transport);
        let rx = client.request("session/prompt", json!({})).unwrap();

        let request = peer.recv_json().await;
        let id = request["id"].as_u64().unwrap();
        peer.send(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {"code": -32602, "message": "bad params"}
        }));

        let error = rx.await.unwrap().expect_err("peer returned an error");
        assert_eq!(error.code, -32602);
        assert_eq!(error.message, "bad params");
    }

    #[tokio::test]
    async fn broadcasts_notifications() {
        let (transport, peer) = fake();
        let client = RpcClient::new(transport);
        let mut events = client.subscribe();

        peer.send(
            json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s1"}}),
        );

        match events.recv().await.unwrap() {
            RpcEvent::Notification { method, params } => {
                assert_eq!(method, "session/update");
                assert_eq!(params["sessionId"], "s1");
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }

    #[tokio::test]
    async fn forwards_reverse_requests_and_answers_them() {
        let (transport, mut peer) = fake();
        let client = RpcClient::new(transport);
        let mut requests = client.take_requests().expect("request channel");
        assert!(client.take_requests().is_none());

        peer.send(json!({
            "jsonrpc": "2.0",
            "id": "agent-7",
            "method": "session/request_permission",
            "params": {"sessionId": "s1"}
        }));

        let request = tokio::time::timeout(Duration::from_secs(2), requests.recv())
            .await
            .expect("reverse request should arrive")
            .expect("request channel open");
        assert_eq!(request.id, json!("agent-7"));
        assert_eq!(request.method, "session/request_permission");
        assert_eq!(request.params["sessionId"], "s1");

        client
            .respond(request.id.clone(), json!({"outcome": "cancelled"}))
            .unwrap();
        let response = peer.recv_json().await;
        assert_eq!(response["id"], "agent-7");
        assert_eq!(response["result"]["outcome"], "cancelled");
    }

    #[tokio::test]
    async fn disconnect_fails_all_pending_requests() {
        let (transport, peer) = fake();
        let client = RpcClient::new(transport);
        let mut events = client.subscribe();
        let first = client.request("initialize", json!({})).unwrap();
        let second = client.request("session/new", json!({})).unwrap();

        drop(peer);

        let first_error = first
            .await
            .expect("completed")
            .expect_err("pending request fails");
        let second_error = second
            .await
            .expect("completed")
            .expect_err("pending request fails");
        // Depending on scheduling the actor notices the closed read side first
        // (connection closed) or fails while flushing a queued request (send
        // failed); both are disconnects and both must reach every waiter.
        for error in [&first_error, &second_error] {
            assert!(
                error.message.contains("closed") || error.message.contains("send failed"),
                "unexpected pending error: {error}"
            );
        }
        assert_eq!(events.recv().await.unwrap(), RpcEvent::Disconnected);
        assert!(client.request("session/new", json!({})).is_err());
    }

    #[tokio::test]
    async fn send_failure_fails_pending_requests() {
        let (client_tx, client_rx) = mpsc::unbounded_channel();
        let (_peer_tx, peer_rx) = mpsc::unbounded_channel();
        let transport = FakeTransport {
            outbound: client_tx,
            inbound: peer_rx,
        };
        drop(client_rx);

        let client = RpcClient::new(transport);
        let rx = client.request("initialize", json!({})).unwrap();
        let error = rx
            .await
            .expect("completed")
            .expect_err("send failure surfaces");
        assert!(error.message.contains("send failed") || error.message.contains("closed"));
    }
}
