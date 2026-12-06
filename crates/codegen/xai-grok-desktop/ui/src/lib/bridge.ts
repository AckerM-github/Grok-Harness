import { EVENT_NAMES } from "./events";
import type { RequestId, SessionRow } from "./session";
import type {
  AcpEventName,
  BridgeEvent,
  BridgeEventListener,
} from "./events";
import { createMockBridge } from "./mock";

export interface NewSessionResult {
  sessionId?: string;
}

export type WindowControlAction = "minimize" | "maximize" | "close";

/** One `[model.<id>]` block as the settings panel renders it. */
export interface SettingsModel {
  modelId: string;
  model?: string;
  baseUrl?: string;
  apiBackend?: string;
  envKey?: string;
  contextWindow?: number;
  hasApiKey?: boolean;
}

/** Read-only view of `$GROK_HOME/config.toml` plus the shell's own state. */
export interface SettingsSnapshot {
  grokHome: string;
  configPath: string;
  configExists: boolean;
  parseError?: string;
  authJson: boolean;
  defaultModel?: string;
  models: SettingsModel[];
  lastWorkspace?: string;
  /** Where `new_session` falls back to when no workspace is set. */
  processCwd?: string;
  /** The shell's own version, shown in ABOUT. */
  version?: string;
}

/** One image pasted into the composer; base64 has no `data:` prefix. */
export interface PromptImage {
  mimeType: string;
  data: string;
}

/** One row of the composer's `@` reference picker. */
export interface FileHit {
  /** Workspace-relative path with forward slashes. */
  path: string;
  /** Final component, highlighted by the picker. */
  name: string;
}

export interface Bridge {
  newSession(cwd: string): Promise<NewSessionResult>;
  /** The leader's roster: resident sessions plus recently-touched dormant ones. */
  listSessions(): Promise<SessionRow[]>;
  /**
   * Attach this window to an existing session. The leader replays the
   * transcript as session updates, so the UI fills in from events.
   */
  loadSession(sessionId: string, cwd?: string): Promise<void>;
  /** Persist a new title for a session; the leader broadcasts it to every client. */
  renameSession(sessionId: string, title: string, cwd?: string): Promise<void>;
  /** Delete a session together with its stored transcript. */
  deleteSession(sessionId: string, cwd?: string): Promise<void>;
  /** Switch the session's model; the leader broadcasts it to every client. */
  setModel(sessionId: string, modelId: string): Promise<void>;
  /** Switch the ACP session mode (`default` / `plan` / `ask`). */
  setMode(sessionId: string, modeId: string): Promise<void>;
  /** Set one ACP config option (today: `reasoning_effort`). */
  setConfigOption(sessionId: string, configId: string, value: string): Promise<void>;
  prompt(sessionId: string, text: string, images?: PromptImage[]): Promise<void>;
  answer(id: RequestId, result: unknown): Promise<void>;
  cancel(sessionId: string): Promise<void>;
  /** Config view for the settings panel; re-read on every open. */
  readSettings(): Promise<SettingsSnapshot>;
  /** Remember the workspace new sessions are created against. */
  setWorkspace(path: string): Promise<string>;
  /** Native folder picker; resolves null when cancelled. */
  pickWorkspace(): Promise<string | null>;
  /** Open config.toml (or $GROK_HOME when it does not exist yet). */
  openConfig(): Promise<void>;
  /** Restart the ACP connection after the supervisor gave up. */
  reconnect(): Promise<void>;
  /** Workspace files matching a fuzzy query, best match first. */
  searchFiles(query: string): Promise<FileHit[]>;
  /** Custom titlebar controls; a no-op outside the Tauri shell. */
  windowControl(action: WindowControlAction): Promise<void>;
  subscribe(listener: BridgeEventListener): () => void;
}

interface TauriInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  transformCallback(callback: (payload: unknown) => void, once?: boolean): number;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && window.__TAURI_INTERNALS__ !== undefined;
}

export function isMockMode(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  const value = new URLSearchParams(window.location.search).get("mock");
  return value !== null && value !== "0" && value !== "false";
}

function invokeCommand<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const internals = window.__TAURI_INTERNALS__;
  if (internals === undefined) {
    return Promise.reject(new Error("Tauri is not available in this context"));
  }
  return internals.invoke<T>(command, args);
}

/** Accept both camelCase (our serializer) and snake_case (older payloads). */
function readString(source: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

export function normalizeSettings(raw: unknown): SettingsSnapshot {
  const empty: SettingsSnapshot = {
    grokHome: "",
    configPath: "",
    configExists: false,
    authJson: false,
    models: [],
  };
  if (!isRecord(raw)) {
    return empty;
  }
  const models: SettingsModel[] = [];
  const list = Array.isArray(raw.models) ? raw.models : [];
  for (const entry of list) {
    if (!isRecord(entry)) {
      continue;
    }
    const modelId = readString(entry, "modelId", "model_id");
    if (modelId === undefined) {
      continue;
    }
    models.push({
      modelId,
      model: readString(entry, "model"),
      baseUrl: readString(entry, "baseUrl", "base_url"),
      apiBackend: readString(entry, "apiBackend", "api_backend"),
      envKey: readString(entry, "envKey", "env_key"),
      contextWindow:
        typeof entry.contextWindow === "number" ? entry.contextWindow : undefined,
      hasApiKey: entry.hasApiKey === true || entry.has_api_key === true,
    });
  }
  return {
    grokHome: readString(raw, "grokHome", "grok_home") ?? "",
    configPath: readString(raw, "configPath", "config_path") ?? "",
    configExists: raw.configExists === true || raw.config_exists === true,
    parseError: readString(raw, "parseError", "parse_error"),
    authJson: raw.authJson === true || raw.auth_json === true,
    defaultModel: readString(raw, "defaultModel", "default_model"),
    models,
    lastWorkspace: readString(raw, "lastWorkspace", "last_workspace"),
    processCwd: readString(raw, "processCwd", "process_cwd"),
    version: readString(raw, "version"),
  };
}

/** Tolerant reader for `x.ai/sessions/list` rows (camelCase on the wire). */
export function normalizeSessionRows(raw: unknown): SessionRow[] {
  const list = Array.isArray(raw) ? raw : [];
  const rows: SessionRow[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) {
      continue;
    }
    const sessionId = readString(entry, "sessionId", "session_id");
    if (sessionId === undefined) {
      continue;
    }
    rows.push({
      sessionId,
      title: readString(entry, "title"),
      cwd: readString(entry, "cwd") ?? "",
      activity: readString(entry, "activity"),
      lastTurnSummary: readString(entry, "lastTurnSummary", "last_turn_summary"),
      lastChangeUnixMs:
        typeof entry.lastChangeUnixMs === "number"
          ? entry.lastChangeUnixMs
          : typeof entry.last_change_unix_ms === "number"
            ? (entry.last_change_unix_ms as number)
            : undefined,
      modelId: readString(entry, "modelId", "model_id"),
      resident: entry.resident === true,
    });
  }
  return rows;
}

/**
 * Normalise `search_files` output. The command already emits camelCase, but the
 * picker also runs against hand-written fixtures, so both spellings and a bare
 * string list are accepted.
 */
export function normalizeFileHits(raw: unknown): FileHit[] {
  const list = Array.isArray(raw) ? raw : [];
  const hits: FileHit[] = [];
  for (const entry of list) {
    if (typeof entry === "string") {
      const path = entry.replace(/\\/g, "/");
      hits.push({ path, name: path.split("/").pop() ?? path });
      continue;
    }
    if (!isRecord(entry)) {
      continue;
    }
    const rawPath = readString(entry, "path");
    if (rawPath === undefined) {
      continue;
    }
    const path = rawPath.replace(/\\/g, "/");
    hits.push({
      path,
      name: readString(entry, "name") ?? path.split("/").pop() ?? path,
    });
  }
  return hits;
}

function createTauriBridge(): Bridge {
  return {
    async newSession(cwd) {
      const result = await invokeCommand<unknown>("new_session", { cwd });
      if (isRecord(result) && typeof result.sessionId === "string") {
        return { sessionId: result.sessionId };
      }
      return {};
    },

    async listSessions() {
      const raw = await invokeCommand<unknown>("list_sessions");
      return normalizeSessionRows(raw);
    },

    async loadSession(sessionId, cwd) {
      await invokeCommand("load_session", { sessionId, cwd });
    },

    async renameSession(sessionId, title, cwd) {
      await invokeCommand("rename_session", { sessionId, title, cwd });
    },

    async deleteSession(sessionId, cwd) {
      await invokeCommand("delete_session", { sessionId, cwd });
    },

    async setModel(sessionId, modelId) {
      await invokeCommand("set_model", { sessionId, modelId });
    },

    async setMode(sessionId, modeId) {
      await invokeCommand("set_mode", { sessionId, modeId });
    },

    async setConfigOption(sessionId, configId, value) {
      await invokeCommand("set_config_option", { sessionId, configId, value });
    },

    async prompt(sessionId, text, images) {
      await invokeCommand("prompt", { sessionId, text, images: images ?? [] });
    },

    async answer(id, result) {
      await invokeCommand("answer", { id, result });
    },

    async cancel(sessionId) {
      await invokeCommand("cancel", { sessionId });
    },

    async windowControl(action) {
      await invokeCommand("window_control", { action });
    },

    async readSettings() {
      const raw = await invokeCommand<unknown>("read_settings");
      return normalizeSettings(raw);
    },

    async setWorkspace(path) {
      const raw = await invokeCommand<unknown>("set_workspace", { path });
      if (isRecord(raw) && typeof raw.workspace === "string") {
        return raw.workspace;
      }
      return path;
    },

    async pickWorkspace() {
      const raw = await invokeCommand<unknown>("pick_workspace");
      if (isRecord(raw) && typeof raw.workspace === "string") {
        return raw.workspace;
      }
      return null;
    },

    async openConfig() {
      await invokeCommand("open_config");
    },

    async reconnect() {
      await invokeCommand("reconnect");
    },

    async searchFiles(query) {
      const raw = await invokeCommand<unknown>("search_files", {
        query,
        limit: 40,
      });
      return normalizeFileHits(raw);
    },

    subscribe(listener: BridgeEventListener) {
      const internals = window.__TAURI_INTERNALS__;
      if (internals === undefined) {
        return () => undefined;
      }

      let disposed = false;
      const unlisteners: Array<() => void> = [];

      for (const name of EVENT_NAMES) {
        const handler = internals.transformCallback((raw: unknown) => {
          if (disposed) {
            return;
          }
          let payload: unknown = raw;
          let eventName: string | undefined;
          if (isRecord(raw)) {
            if (typeof raw.event === "string") {
              eventName = raw.event;
            }
            if ("payload" in raw) {
              payload = raw.payload;
            }
          }
          if (eventName !== undefined && eventName !== name) {
            return;
          }
          listener({ type: name, payload } as BridgeEvent);
        });

        void invokeCommand<number>("plugin:event|listen", {
          event: name,
          target: { kind: "Any" },
          handler,
        })
          .then((eventId) => {
            const unlisten = () => {
              void invokeCommand("plugin:event|unlisten", {
                event: name,
                target: { kind: "Any" },
                eventId,
              }).catch(() => undefined);
            };
            if (disposed) {
              unlisten();
            } else {
              unlisteners.push(unlisten);
            }
          })
          .catch((error: unknown) => {
            console.warn(`[bridge] unable to listen for ${name}`, error);
          });
      }

      return () => {
        disposed = true;
        for (const unlisten of unlisteners.splice(0)) {
          unlisten();
        }
      };
    },
  };
}

let singleton: Bridge | null = null;

export function getBridge(): Bridge {
  if (singleton === null) {
    singleton =
      !isTauriEnvironment() || isMockMode()
        ? createMockBridge()
        : createTauriBridge();
  }
  return singleton;
}

export type { AcpEventName };
