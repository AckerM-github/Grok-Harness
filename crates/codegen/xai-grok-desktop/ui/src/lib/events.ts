/**
 * ACP <-> desktop event contract.
 *
 * These names and payloads are the contract with the Rust side. The frontend
 * consumes them through src/lib/bridge.ts; in the browser they are replayed by
 * the mock bridge so the UI can be developed without a Tauri shell.
 */

export type AcpStatus =
  | "connecting"
  | "ready"
  | "error"
  | "disconnected"
  /** The supervisor lost the leader and is retrying with backoff. */
  | "reconnecting";

export interface AcpStatusEvent {
  status: AcpStatus;
  detail?: string;
  /** 1-based retry counter, present on `reconnecting`. */
  attempt?: number;
  /** Total retries before the supervisor gives up. */
  of?: number;
}

/** One row of the session's model catalogue (ACP `models.availableModels`). */
export interface AcpModelOption {
  modelId: string;
  name?: string;
  description?: string;
  [key: string]: unknown;
}

/** The `models` object `session/new` returns; the composer's picker reads it. */
export interface AcpModels {
  currentModelId?: string;
  availableModels?: AcpModelOption[];
}

/** One row of the session's mode catalogue (ACP `modes.availableModes`). */
export interface AcpModeOption {
  id?: string;
  modeId?: string;
  name?: string;
  description?: string;
  [key: string]: unknown;
}

/** The `modes` object `session/new` returns: `default`, `plan`, `ask`. */
export interface AcpModes {
  currentModeId?: string;
  availableModes?: AcpModeOption[];
}

export interface AcpSessionEvent {
  sessionId: string;
  /** Absolute working directory the session runs in. */
  cwd?: string;
  /** Present on the first `session/new`; absent from page-load replays. */
  models?: AcpModels;
  /** Same rule as `models`: the leader's mode catalogue. */
  modes?: AcpModes;
  /** The leader's config options (model and reasoning effort selects). */
  configOptions?: unknown;
  /** True while session/load attaches an existing session: the leader
   * replays the transcript as ordinary updates right after this event. */
  replay?: boolean;
}

export type SessionUpdateKind =
  | "user_message_chunk"
  | "agent_message_chunk"
  | "agent_thought_chunk"
  | "tool_call"
  | "tool_call_update"
  | "plan"
  | "available_commands_update"
  | "current_mode_update"
  | "config_option_update"
  | "session_info_update"
  /** x.ai extension: the session's model changed (own switch or another client's). */
  | "model_changed"
  /** x.ai extension: another client answered a permission request. */
  | "interaction_resolved"
  /** x.ai extension: per-turn token usage. */
  | "turn_completed"
  | "response_completed"
  | "session_summary_generated";

/**
 * ACP session/update payload, kept deliberately loose: Rust forwards the raw
 * ACP JSON and the UI only reads the fields it understands.
 */
export interface SessionUpdate {
  sessionUpdate: SessionUpdateKind;
  content?: unknown;
  messageId?: string;
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  locations?: unknown;
  entries?: unknown;
  options?: unknown;
  [key: string]: unknown;
}

export interface AcpUpdateEvent {
  sessionId: string;
  update: SessionUpdate;
}

export type AcpRequestKind = "permission" | "question" | "plan" | "elicit";

/**
 * JSON-RPC request ids are opaque; the leader numbers reverse requests itself,
 * so the desktop must echo back whatever it was given.
 */
export type AcpRequestId = number | string;

export interface AcpRequestEvent {
  id: AcpRequestId;
  kind: AcpRequestKind;
  sessionId?: string;
  payload: unknown;
}

/**
 * A failure worth acting on, classified by `src/errors.rs`.
 *
 * `kind` picks the copy and the buttons; `message` is the raw text for the
 * details row. `actions` lists what the banner should offer: `retry`,
 * `open-config` (config.toml) and `copy-login` (the `grok login` command).
 */
export interface AcpNoticeEvent {
  kind: "auth" | "rate-limit" | "leader" | "other" | string;
  message: string;
  detail?: string;
  hint?: string;
  actions?: string[];
}

/** Another client answered first; drop the matching permission card. */
export interface AcpResolvedEvent {
  toolCallId: string;
}

export interface AcpEventMap {
  "acp:status": AcpStatusEvent;
  "acp:session": AcpSessionEvent;
  "acp:update": AcpUpdateEvent;
  "acp:request": AcpRequestEvent;
  "acp:resolved": AcpResolvedEvent;
  "acp:notice": AcpNoticeEvent;
}

export type AcpEventName = keyof AcpEventMap;

export type BridgeEvent = {
  [K in AcpEventName]: { type: K; payload: AcpEventMap[K] };
}[AcpEventName];

export type BridgeEventListener = (event: BridgeEvent) => void;

export const EVENT_NAMES: readonly AcpEventName[] = [
  "acp:status",
  "acp:session",
  "acp:update",
  "acp:request",
  "acp:resolved",
  "acp:notice",
];
