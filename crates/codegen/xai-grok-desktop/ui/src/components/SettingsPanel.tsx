import { useEffect, useState } from "react";
import type { SettingsModel, SettingsSnapshot } from "../lib/bridge";
import { formatTokens } from "../lib/format";
import { BookOpen, Cpu, Folder, X } from "./Icons";

export interface SettingsPanelProps {
  snapshot: SettingsSnapshot | null;
  workspace: string | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRefresh: () => void;
  onPickWorkspace: () => void;
  onOpenConfig: () => void;
}

/** D:\Code\grok-build\crates\codegen\xai-grok-desktop → …/codegen/xai-grok-desktop */
function shorten(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) {
    return path;
  }
  return "…/" + parts.slice(-2).join("/");
}

function ModelRow({
  model,
  isDefault,
}: {
  model: SettingsModel;
  isDefault: boolean;
}) {
  let credential = "login or XAI_API_KEY";
  if (model.hasApiKey === true) {
    credential = "api_key in config";
  } else if (model.envKey !== undefined) {
    credential = "env " + model.envKey;
  }
  return (
    <div className="settings-model">
      <div className="settings-model-head">
        <span className="settings-model-id">{model.modelId}</span>
        {isDefault ? <span className="settings-tag">default</span> : null}
      </div>
      <div className="settings-model-meta">
        <span>{model.model ?? model.modelId}</span>
        {model.apiBackend !== undefined ? <span>· {model.apiBackend}</span> : null}
        {model.contextWindow !== undefined ? (
          <span>· {formatTokens(model.contextWindow)} ctx</span>
        ) : null}
      </div>
      <div className="settings-model-meta">
        {model.baseUrl !== undefined ? <span>{model.baseUrl}</span> : null}
        <span>· {credential}</span>
      </div>
    </div>
  );
}

/**
 * Read-only configuration view.
 *
 * The ACP agent owns `config.toml`; editing it here would fork the source of
 * truth that the TUI and the leader also read, so the panel shows the resolved
 * values and opens the file in the user editor instead
 * (see design/settings-panel.md).
 */
export function SettingsPanel({
  snapshot,
  workspace,
  loading,
  error,
  onClose,
  onRefresh,
  onPickWorkspace,
  onOpenConfig,
}: SettingsPanelProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const models = snapshot === null ? [] : snapshot.models;
  // "not set" is the common state on a fresh install; show the directory
  // new sessions would actually use instead of leaving the row empty.
  const fallbackCwd = snapshot === null ? null : snapshot.processCwd ?? null;
  const effectiveWorkspace = workspace ?? fallbackCwd;
  let configState = "-";
  if (snapshot !== null) {
    if (snapshot.parseError !== undefined) {
      configState = "parse error";
    } else if (snapshot.configExists) {
      configState = "loaded";
    } else {
      configState = "missing (defaults apply)";
    }
  }

  return (
    <div
      className={"settings-backdrop" + (mounted ? " settings-backdrop--in" : "")}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
      >
        <header className="settings-head">
          <span className="settings-title">Settings</span>
          <div className="settings-head-actions">
            <button
              type="button"
              className="settings-icon-button"
              onClick={onRefresh}
              title="Re-read config.toml"
              aria-label="Re-read config.toml"
            >
              <BookOpen size={13} />
            </button>
            <button
              type="button"
              className="settings-icon-button"
              onClick={onClose}
              title="Close (Esc)"
              aria-label="Close settings"
            >
              <X size={13} />
            </button>
          </div>
        </header>

        <div className="settings-body">
          {error !== null ? <div className="settings-error">{error}</div> : null}

          <section className="settings-section">
            <div className="settings-label">
              <Folder size={11} /> WORKSPACE
            </div>
            <div className="settings-row">
              <div className="settings-path" title={effectiveWorkspace ?? undefined}>
                {effectiveWorkspace ?? "not set"}
                {workspace === null && effectiveWorkspace !== null ? (
                  <span className="settings-path-tag">process cwd</span>
                ) : null}
              </div>
              <button type="button" className="settings-button" onClick={onPickWorkspace}>
                Change folder…
              </button>
            </div>
            <div className="settings-hint">
              {workspace === null
                ? "No workspace chosen yet: new sessions use the process working directory. Pick a folder to change that."
                : "New sessions start here. The choice is remembered across launches."}
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-label">
              <Cpu size={11} /> MODELS
            </div>
            {loading && snapshot === null ? (
              <div className="settings-hint">Reading config.toml…</div>
            ) : null}
            {!loading && models.length === 0 ? (
              <div className="settings-hint">
                No [model.*] entries. Sessions use the built-in catalogue; pick a
                model in the composer.
              </div>
            ) : null}
            <div className="settings-models">
              {models.map((model) => (
                <ModelRow
                  key={model.modelId}
                  model={model}
                  isDefault={model.modelId === snapshot?.defaultModel}
                />
              ))}
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-label">CONFIG</div>
            <div className="settings-kv">
              <span>file</span>
              <code title={snapshot?.configPath}>
                {snapshot === null ? "-" : shorten(snapshot.configPath)}
              </code>
            </div>
            <div className="settings-kv">
              <span>status</span>
              <code>{configState}</code>
            </div>
            <div className="settings-kv">
              <span>default model</span>
              <code>{snapshot?.defaultModel ?? "built-in"}</code>
            </div>
            <div className="settings-kv">
              <span>login token</span>
              <code>
                {snapshot === null
                  ? "-"
                  : snapshot.authJson
                    ? "auth.json present"
                    : "none (api_key / XAI_API_KEY)"}
              </code>
            </div>
            {snapshot?.parseError !== undefined ? (
              <div className="settings-error">{snapshot.parseError}</div>
            ) : null}
            <div className="settings-row settings-row--end">
              <button type="button" className="settings-button" onClick={onOpenConfig}>
                Open config.toml
              </button>
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-label">ABOUT</div>
            <div className="settings-kv">
              <span>shell</span>
              <code>grok desktop {snapshot?.version ?? "0.1.0"}</code>
            </div>
            <div className="settings-kv">
              <span>protocol</span>
              <code>ACP over leader IPC</code>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
