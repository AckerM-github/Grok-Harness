import { useEffect, useState } from "react";
import { useI18n } from "../hooks/useI18n";
import type { SettingsModel, SettingsSnapshot } from "../lib/bridge";
import { formatTokens } from "../lib/format";
import type { LangPref } from "../lib/i18n";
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
  const { t } = useI18n();
  let credential = t("settings.credentialLogin");
  if (model.hasApiKey === true) {
    credential = t("settings.credentialApiKey");
  } else if (model.envKey !== undefined) {
    credential = t("settings.credentialEnv", { name: model.envKey });
  }
  return (
    <div className="settings-model">
      <div className="settings-model-head">
        <span className="settings-model-id">{model.modelId}</span>
        {isDefault ? (
          <span className="settings-tag">{t("settings.default")}</span>
        ) : null}
      </div>
      <div className="settings-model-meta">
        <span>{model.model ?? model.modelId}</span>
        {model.apiBackend !== undefined ? <span>· {model.apiBackend}</span> : null}
        {model.contextWindow !== undefined ? (
          <span>
            · {formatTokens(model.contextWindow)} {t("settings.context")}
          </span>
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
  const { t, pref, setPref } = useI18n();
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
      configState = t("settings.parseError");
    } else if (snapshot.configExists) {
      configState = t("settings.loaded");
    } else {
      configState = t("settings.missing");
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
        aria-label={t("settings.title")}
      >
        <header className="settings-head">
          <span className="settings-title">{t("settings.title")}</span>
          <div className="settings-head-actions">
            <button
              type="button"
              className="settings-icon-button"
              onClick={onRefresh}
              title={t("settings.reread")}
              aria-label={t("settings.reread")}
            >
              <BookOpen size={13} />
            </button>
            <button
              type="button"
              className="settings-icon-button"
              onClick={onClose}
              title={t("settings.close")}
              aria-label={t("settings.closeAria")}
            >
              <X size={13} />
            </button>
          </div>
        </header>

        <div className="settings-body">
          {error !== null ? <div className="settings-error">{error}</div> : null}

          <section className="settings-section">
            <div className="settings-label">
              <Folder size={11} /> {t("settings.workspace")}
            </div>
            <div className="settings-row">
              <div className="settings-path" title={effectiveWorkspace ?? undefined}>
                {effectiveWorkspace ?? t("settings.notSet")}
                {workspace === null && effectiveWorkspace !== null ? (
                  <span className="settings-path-tag">{t("settings.processCwd")}</span>
                ) : null}
              </div>
              <button type="button" className="settings-button" onClick={onPickWorkspace}>
                {t("settings.changeFolder")}
              </button>
            </div>
            <div className="settings-hint">
              {workspace === null
                ? t("settings.workspaceHintUnset")
                : t("settings.workspaceHintSet")}
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-label">
              <Cpu size={11} /> {t("settings.models")}
            </div>
            {loading && snapshot === null ? (
              <div className="settings-hint">{t("settings.reading")}</div>
            ) : null}
            {!loading && models.length === 0 ? (
              <div className="settings-hint">{t("settings.noModels")}</div>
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
            <div className="settings-label">{t("settings.config")}</div>
            <div className="settings-kv">
              <span>{t("settings.file")}</span>
              <code title={snapshot?.configPath}>
                {snapshot === null ? "-" : shorten(snapshot.configPath)}
              </code>
            </div>
            <div className="settings-kv">
              <span>{t("settings.status")}</span>
              <code>{configState}</code>
            </div>
            <div className="settings-kv">
              <span>{t("settings.defaultModel")}</span>
              <code>{snapshot?.defaultModel ?? t("settings.builtin")}</code>
            </div>
            <div className="settings-kv">
              <span>{t("settings.loginToken")}</span>
              <code>
                {snapshot === null
                  ? "-"
                  : snapshot.authJson
                    ? t("settings.authPresent")
                    : t("settings.authNone")}
              </code>
            </div>
            {snapshot?.parseError !== undefined ? (
              <div className="settings-error">{snapshot.parseError}</div>
            ) : null}
            <div className="settings-row settings-row--end">
              <button type="button" className="settings-button" onClick={onOpenConfig}>
                {t("settings.openConfig")}
              </button>
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-label">{t("settings.language")}</div>
            <div
              className="settings-lang"
              role="group"
              aria-label={t("settings.language")}
            >
              {(
                [
                  ["auto", t("settings.langAuto")],
                  ["en", t("settings.langEn")],
                  ["zh", t("settings.langZh")],
                ] as Array<[LangPref, string]>
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  data-lang-option={value}
                  className={
                    "settings-button settings-lang-option" +
                    (pref === value ? " is-active" : "")
                  }
                  aria-pressed={pref === value}
                  onClick={() => setPref(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="settings-hint">{t("settings.languageHint")}</div>
          </section>

          <section className="settings-section">
            <div className="settings-label">{t("settings.about")}</div>
            <div className="settings-kv">
              <span>{t("settings.shell")}</span>
              <code>grok desktop {snapshot?.version ?? "0.1.0"}</code>
            </div>
            <div className="settings-kv">
              <span>{t("settings.protocol")}</span>
              <code>ACP over leader IPC</code>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
