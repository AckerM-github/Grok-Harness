//! ACP client plumbing for the desktop frontend.
//!
//! rpc is the transport-agnostic JSON-RPC layer; client is the ACP-shaped API
//! the UI (or the probe) talks to. Neither owns a session or an agent process:
//! the shared leader fans traffic out to every attached client.

pub mod client;
pub mod rpc;

pub use client::{
    AcpClient, AcpEvent, CLIENT_TYPE, CLIENT_VERSION, NewSession, PromptImage, SessionSummary,
    allow_once_option_id,
};
pub use rpc::{
    ChannelTransport, IncomingRequest, RpcClient, RpcError, RpcEvent, RpcResponse, Transport,
    TransportError,
};
