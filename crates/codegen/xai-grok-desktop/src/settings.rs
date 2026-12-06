//! Read-only view of the on-disk configuration plus the desktop shell's own
//! small state file.
//!
//! The desktop never writes `config.toml`: the TUI, the leader and every other
//! client read the same file, and a half-merged writer would be a second source
//! of truth. The settings panel therefore shows what is configured and opens
//! the file in the user's editor instead of editing it in place (see
//! `design/settings-panel.md`).

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

/// One `[model.<id>]` block, reduced to the fields the panel displays.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSummary {
    pub model_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_backend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<i64>,
    /// Whether the block carries a literal key. The value itself is never read
    /// into the UI, only its presence.
    pub has_api_key: bool,
}

/// What the settings panel shows. Paths are strings so the JSON bridge stays
/// free of platform path types.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSnapshot {
    pub grok_home: String,
    pub config_path: String,
    pub config_exists: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parse_error: Option<String>,
    pub auth_json: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    pub models: Vec<ModelSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_workspace: Option<String>,
    /// What `new_session` falls back to when no workspace has been chosen yet;
    /// shown in the panel so "not set" is never a dead end.
    pub process_cwd: String,
    /// The shell's own version, so ABOUT never hardcodes it in the UI.
    pub version: String,
}

/// Parsed subset of `config.toml`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ConfigSummary {
    pub default_model: Option<String>,
    pub models: Vec<ModelSummary>,
}

fn string_field(table: &toml::map::Map<String, toml::Value>, key: &str) -> Option<String> {
    table
        .get(key)
        .and_then(toml::Value::as_str)
        .map(str::to_string)
}

/// Parse the parts of `config.toml` the panel renders.
///
/// Unknown keys are ignored on purpose: the TUI owns the schema, and a desktop
/// build that rejected a newer config would be unusable until it was rebuilt.
pub fn parse_config(text: &str) -> Result<ConfigSummary, String> {
    let root: toml::Value = toml::from_str(text).map_err(|error| error.to_string())?;
    let mut summary = ConfigSummary::default();
    summary.default_model = root
        .get("models")
        .and_then(|models| models.get("default"))
        .and_then(toml::Value::as_str)
        .map(str::to_string);

    if let Some(models) = root.get("model").and_then(toml::Value::as_table) {
        for (model_id, value) in models {
            let Some(table) = value.as_table() else {
                continue;
            };
            summary.models.push(ModelSummary {
                model_id: model_id.clone(),
                model: string_field(table, "model"),
                base_url: string_field(table, "base_url"),
                api_backend: string_field(table, "api_backend"),
                env_key: string_field(table, "env_key"),
                context_window: table.get("context_window").and_then(toml::Value::as_integer),
                has_api_key: string_field(table, "api_key").is_some_and(|key| !key.is_empty()),
            });
        }
        summary.models.sort_by(|left, right| left.model_id.cmp(&right.model_id));
    }
    Ok(summary)
}

/// The desktop shell's own state. Kept in grok home (not next to the config)
/// so it lives beside the other per-user state and honours `$GROK_HOME`.
const STATE_FILE: &str = "desktop-state.json";

fn state_path(grok_home: &Path) -> PathBuf {
    grok_home.join(STATE_FILE)
}

/// Last workspace chosen in the UI, if any.
pub fn read_last_workspace(grok_home: &Path) -> Option<String> {
    let text = std::fs::read_to_string(state_path(grok_home)).ok()?;
    let parsed: Value = serde_json::from_str(&text).ok()?;
    parsed
        .get("lastWorkspace")
        .and_then(Value::as_str)
        .filter(|path| !path.is_empty())
        .map(str::to_string)
}

/// Persist the workspace so the next launch reopens it.
///
/// A failure here is not fatal for the session: the choice still applies to the
/// running window, so the caller only logs it.
pub fn write_last_workspace(grok_home: &Path, workspace: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(grok_home)?;
    let payload = serde_json::json!({ "lastWorkspace": workspace.to_string_lossy() });
    std::fs::write(
        state_path(grok_home),
        serde_json::to_vec_pretty(&payload).unwrap_or_default(),
    )
}

/// Everything the settings panel needs, read fresh on every open so an external
/// edit is visible without restarting.
pub fn snapshot(grok_home: &Path) -> SettingsSnapshot {
    let config_path = grok_home.join("config.toml");
    let mut snapshot = SettingsSnapshot {
        grok_home: grok_home.to_string_lossy().into_owned(),
        config_path: config_path.to_string_lossy().into_owned(),
        config_exists: false,
        parse_error: None,
        auth_json: grok_home.join("auth.json").is_file(),
        default_model: None,
        models: Vec::new(),
        last_workspace: read_last_workspace(grok_home),
        process_cwd: std::env::current_dir()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    };
    match std::fs::read_to_string(&config_path) {
        Ok(text) => {
            snapshot.config_exists = true;
            match parse_config(&text) {
                Ok(parsed) => {
                    snapshot.default_model = parsed.default_model;
                    snapshot.models = parsed.models;
                }
                Err(error) => snapshot.parse_error = Some(error),
            }
        }
        // A missing config is normal: every model falls back to the built-in
        // catalogue and credentials can come from the login or the environment.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => snapshot.parse_error = Some(error.to_string()),
    }
    snapshot
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"
[models]
default = "mock-local"

[model.mock-local]
model = "mock-model"
base_url = "http://127.0.0.1:8899/v1"
name = "Mock Local"
api_key = "sk-mock"
api_backend = "chat_completions"
context_window = 32768

[model.remote]
model = "gpt-5.5"
env_key = "OPENAI_API_KEY"
"#;

    #[test]
    fn parses_models_and_default() {
        let parsed = parse_config(SAMPLE).expect("sample parses");
        assert_eq!(parsed.default_model.as_deref(), Some("mock-local"));
        assert_eq!(parsed.models.len(), 2);
        let mock = &parsed.models[0];
        assert_eq!(mock.model_id, "mock-local");
        assert_eq!(mock.model.as_deref(), Some("mock-model"));
        assert_eq!(mock.context_window, Some(32768));
        assert!(mock.has_api_key);
        let remote = &parsed.models[1];
        assert_eq!(remote.env_key.as_deref(), Some("OPENAI_API_KEY"));
        assert!(!remote.has_api_key);
    }

    #[test]
    fn ignores_unknown_sections() {
        let parsed = parse_config("[tools]\nweb_search = false\n").expect("parses");
        assert_eq!(parsed, ConfigSummary::default());
    }

    #[test]
    fn reports_parse_errors() {
        let error = parse_config("[model.x\nmodel = 3\n").expect_err("invalid toml");
        assert!(error.contains("model"), "unexpected error: {error}");
    }

    #[test]
    fn missing_config_is_not_an_error() {
        let dir = tempfile::tempdir().expect("tempdir");
        let snapshot = snapshot(dir.path());
        assert!(!snapshot.config_exists);
        assert!(snapshot.parse_error.is_none());
        assert!(snapshot.models.is_empty());
    }

    #[test]
    fn workspace_round_trips() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert_eq!(read_last_workspace(dir.path()), None);
        write_last_workspace(dir.path(), Path::new("D:\\Code\\grok-build")).expect("write");
        assert_eq!(
            read_last_workspace(dir.path()).as_deref(),
            Some("D:\\Code\\grok-build")
        );
    }

    /// The webview reads camelCase; a rename here silently blanks the panel.
    #[test]
    fn snapshot_serializes_as_camel_case() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("config.toml"), SAMPLE).expect("write");
        let value = serde_json::to_value(snapshot(dir.path())).expect("serializes");
        assert!(value.get("configPath").is_some(), "{value}");
        assert!(value.get("processCwd").is_some(), "{value}");
        assert!(value.get("lastWorkspace").is_none(), "{value}");
        let model = &value["models"][0];
        assert!(model.get("modelId").is_some(), "{model}");
        assert!(model.get("hasApiKey").is_some(), "{model}");
    }

    #[test]
    fn corrupt_state_file_is_ignored() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join(STATE_FILE), "{not json").expect("write");
        assert_eq!(read_last_workspace(dir.path()), None);
    }
}
