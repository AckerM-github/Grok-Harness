//! Error classification for the desktop shell.
//!
//! ACP, the leader and the model provider each report failures differently: a
//! JSON-RPC error code, a plain string from the leader, or an HTTP status buried
//! in a provider message. The UI should not have to guess, so every failure that
//! reaches a command is folded into one small shape it can render:
//!
//! ```json
//! { "kind": "auth", "message": "...", "hint": "...", "actions": ["retry"] }
//! ```
//!
//! `kind` decides the copy and the offered actions; `message` is the raw text
//! kept for the details row.

use serde_json::{json, Value};

use crate::acp::RpcError;

/// Human-facing classification of a failure.
pub const KIND_AUTH: &str = "auth";
pub const KIND_RATE_LIMIT: &str = "rate-limit";
pub const KIND_LEADER: &str = "leader";
pub const KIND_OTHER: &str = "other";

/// Build the `acp:notice` payload for a failed command.
pub fn notice(error: &anyhow::Error) -> Value {
    let mut message = format!("{error:#}");
    let mut data: Option<String> = None;
    if let Some(rpc) = error.downcast_ref::<RpcError>() {
        message = rpc.message.clone();
        if let Some(extra) = &rpc.data {
            data = Some(match extra {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            });
        }
    }
    let detail = match &data {
        Some(extra) if !extra.is_empty() => format!("{message}: {extra}"),
        _ => message.clone(),
    };
    build(&detail, &message)
}

/// Build a notice from free-form text, e.g. a provider error echoed inside a
/// `session/update`. Returns `None` when the text is not a known failure.
pub fn notice_from_text(text: &str) -> Option<Value> {
    let kind = classify(text)?;
    Some(build_with_kind(kind, text, text))
}

/// Classify free-form text; `None` means "nothing actionable to show".
pub fn classify(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    if lower.contains("authentication required")
        || lower.contains("no auth method")
        || lower.contains("not authenticated")
        || lower.contains("sign in")
        || lower.contains("log in")
        || lower.contains("login required")
        || lower.contains("token expired")
        || lower.contains("invalid api key")
        || lower.contains("invalid_api_key")
        || lower.contains("api key is not set")
        || (lower.contains("401") && (lower.contains("unauth") || lower.contains("auth") || lower.contains("api key")))
    {
        return Some(KIND_AUTH);
    }
    if lower.contains("429")
        || lower.contains("rate limit")
        || lower.contains("rate-limit")
        || lower.contains("quota")
        || lower.contains("insufficient credit")
    {
        return Some(KIND_RATE_LIMIT);
    }
    if lower.contains("leader closed")
        || lower.contains("connection to the leader")
        || lower.contains("could not connect to the grok leader")
        || lower.contains("failed to start the grok leader")
    {
        return Some(KIND_LEADER);
    }
    Some(KIND_OTHER).filter(|_| lower.contains("error") || lower.contains("failed"))
}

fn build(detail: &str, message: &str) -> Value {
    let kind = classify(detail).unwrap_or(KIND_OTHER);
    build_with_kind(kind, detail, message)
}

fn build_with_kind(kind: &str, detail: &str, message: &str) -> Value {
    let (hint, actions) = match kind {
        KIND_AUTH => (
            "This session needs credentials. Add an 'api_key' to config.toml for a BYOK model, or run 'grok login' in a terminal to sign in to xAI.",
            json!(["open-config", "copy-login", "retry"]),
        ),
        KIND_RATE_LIMIT => (
            "The provider rejected the request because of a rate limit or exhausted quota. Wait a moment, then retry.",
            json!(["retry"]),
        ),
        KIND_LEADER => (
            "The grok leader is not reachable. The desktop app will try to restart it; if this keeps happening check that the grok binary is on PATH or set GROK_DESKTOP_GROK_BIN.",
            json!(["retry"]),
        ),
        _ => {
            if detail.to_lowercase().contains("internal error") {
                // The leader folds provider failures into a bare "Internal
                // error"; the real message only reaches its log file.
                (
                    "The agent reported a generic \"Internal error\" without the provider's message. Its log ($GROK_HOME/logs/unified.jsonl) has the detail; for image turns a model server without a vision encoder is a common cause.",
                    json!(["retry"]),
                )
            } else {
                (
                    "The request failed. Retry once; if it keeps failing the details above are worth reporting.",
                    json!(["retry"]),
                )
            }
        }
    };
    json!({
        "kind": kind,
        "message": message,
        "detail": detail,
        "hint": hint,
        "actions": actions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_leader_auth_errors() {
        let error = anyhow::anyhow!("session/new failed: JSON-RPC error -32000: Authentication required");
        let payload = notice(&error);
        assert_eq!(payload["kind"], KIND_AUTH);
        assert_eq!(payload["actions"][0], "open-config");
    }

    #[test]
    fn classifies_provider_401_text() {
        let notice = notice_from_text("API error (401 Unauthorized): invalid api key").unwrap();
        assert_eq!(notice["kind"], KIND_AUTH);
    }

    #[test]
    fn classifies_rate_limit() {
        assert_eq!(classify("HTTP 429 Too Many Requests"), Some(KIND_RATE_LIMIT));
    }

    #[test]
    fn classifies_leader_socket_failure() {
        let notice = notice_from_text("could not connect to the grok leader at ~/.grok/leader.sock");
        assert_eq!(notice.unwrap()["kind"], KIND_LEADER);
    }

    #[test]
    fn ignores_plain_output() {
        assert!(notice_from_text("fatal: not a git repository").is_none());
    }

    #[test]
    fn points_at_the_leader_log_for_bare_internal_errors() {
        let notice = notice_from_text("Internal error").unwrap();
        assert_eq!(notice["kind"], KIND_OTHER);
        assert!(notice["hint"].as_str().unwrap().contains("unified.jsonl"));
    }

    #[test]
    fn keeps_rpc_data_in_detail() {
        let rpc = RpcError {
            code: -32000,
            message: "Authentication required".into(),
            data: Some(json!("Run grok login to re-authenticate.")),
        };
        let error = anyhow::Error::new(rpc);
        let payload = notice(&error);
        assert_eq!(payload["kind"], KIND_AUTH);
        assert!(payload["detail"].as_str().unwrap().contains("grok login"));
    }
}
