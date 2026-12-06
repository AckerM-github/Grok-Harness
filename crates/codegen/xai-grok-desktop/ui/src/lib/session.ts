import type {
  AcpRequestId,
  AcpStatus,
  BridgeEvent,
  SessionUpdate,
} from "./events";
import { DEFAULT_TITLE } from "./demo";
import { basename, capitalize } from "./format";
import {
  contentText,
  parsePermission,
  parsePlan,
  parseSessionTitle,
  parseToolUpdate,
  permissionOptionId,
} from "./parse";
import type { ParsedTool } from "./parse";

/* ------------------------------------------------------------------ */
/* Domain model                                                       */
/* ------------------------------------------------------------------ */

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export interface ToolLocationInfo {
  path: string;
  line?: number;
}

export interface DiffLine {
  kind: "add" | "del" | "context";
  line?: number;
  text: string;
}

export interface ChangedFile {
  path: string;
  added: number;
  removed: number;
}

export interface PlanItem {
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority?: string;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind?: string;
}

export type PermissionDecision = "deny" | "always_allow" | "allow_once";

/**
 * Button labels for each decision, shared by the card and the resolved note so
 * a settled card says what was actually chosen instead of a generic "Answered".
 */
export const PERMISSION_DECISION_LABEL: Record<PermissionDecision, string> = {
  deny: "Deny",
  always_allow: "Always allow",
  allow_once: "Allow once",
};

export interface ThoughtBlock {
  kind: "thought";
  id: string;
  text: string;
  startedAt: number;
  endedAt?: number;
}

export interface MessageBlock {
  kind: "message";
  id: string;
  text: string;
}

export interface ToolBlock {
  kind: "tool";
  id: string;
  verb: string;
  toolKind: string;
  target: string;
  title?: string;
  status: ToolStatus;
  startedAt: number;
  endedAt?: number;
  filePath?: string;
  command?: string;
  locations: ToolLocationInfo[];
  diff: DiffLine[];
  added: number;
  removed: number;
  output: string[];
}

/**
 * ACP request ids are opaque: the leader hands out its own numbering and a JSON
 * number is not guaranteed. Keep the raw value and echo it back untouched.
 */
export type RequestId = AcpRequestId;

export type { AcpRequestId };

/**
 * Where a permission card stands locally.
 *
 * `open` accepts clicks, `submitting` is waiting for the leader to confirm,
 * and `handled` records the outcome - including the case where another client
 * answered first, which the protocol reports only through
 * `interaction_resolved` (see design/shared-sessions.md).
 */
export type PermissionGate = "open" | "submitting" | "handled";

export interface PermissionBlock {
  kind: "permission";
  requestId: RequestId;
  gate: PermissionGate;
  toolCallId?: string;
  toolName: string;
  title: string;
  description?: string;
  command?: string;
  options: PermissionOption[];
  createdAt: number;
  /** Human readable outcome, shown once the card leaves the open state. */
  note?: string;
  /** Set when the answer could not be delivered. */
  error?: string;
}

export type AssistantBlock =
  | ThoughtBlock
  | MessageBlock
  | ToolBlock
  | PermissionBlock;

export interface UserItem {
  kind: "user";
  id: string;
  text: string;
  at: number;
}

export interface AssistantItem {
  kind: "assistant";
  id: string;
  blocks: AssistantBlock[];
}

export type ThreadItem = UserItem | AssistantItem;

/** One row of the composer's model picker. */
export interface ModelOption {
  modelId: string;
  label: string;
  description?: string;
}

/**
 * One ACP session mode. The leader only ever advertises `default`, `plan` and
 * `ask` (xai-grok-tools/src/types/session_mode.rs), but the rows are read from
 * the wire so a future mode shows up without a UI change.
 */
export interface ModeOption {
  modeId: string;
  label: string;
  description?: string;
}

/**
 * One row of the composer's reasoning-effort picker. The leader publishes this
 * through the `reasoning_effort` config option; values are effort ids such as
 * `high` or `medium` (see design/reasoning-effort.md).
 */
export interface EffortOption {
  value: string;
  label: string;
  description?: string;
}

/**
 * The modes the pager falls back to when the leader does not publish a set:
 * xai-grok-pager/src/app/dispatch/modes.rs:907 `mode_choices` synthesizes
 * "Normal" and "Plan" rather than leaving Shift+Tab with no targets, and
 * `session/new` never fills `modes` (session_setup.rs:918 only sets models and
 * config options). `set_mode` still round-trips, so the picker stays usable.
 */
export const BUILTIN_MODES: ModeOption[] = [
  { modeId: "default", label: "Normal", description: "Ask before tool calls" },
  { modeId: "plan", label: "Plan", description: "Read-only planning before edits" },
  { modeId: "ask", label: "Ask", description: "Shell-injection only" },
];

/** One slash command from `available_commands_update`. */
export interface CommandOption {
  name: string;
  label: string;
  description?: string;
  hint?: string;
}

/** Latest terminal tool run, surfaced by the inspector's terminal panel. */
export interface CommandRun {
  command: string;
  lines: string[];
  status: ToolStatus;
}

/** One row of the leader's session roster, as the left rail lists it. */
export interface SessionRow {
  sessionId: string;
  title?: string;
  cwd: string;
  /** `working` | `idle` | `needs_input` | `dormant` | `completed` | `dead`. */
  activity?: string;
  lastTurnSummary?: string;
  lastChangeUnixMs?: number;
  modelId?: string;
  resident?: boolean;
}

/**
 * A failure the composer's banner offers to act on; mirrors the `acp:notice`
 * payload from `src/errors.rs`.
 */
export interface SessionNotice {
  kind: string;
  message: string;
  detail?: string;
  hint?: string;
  actions: string[];
  /** Set once the user retries: keeps the banner from looking inert. */
  retrying?: boolean;
}

export interface SessionState {
  connection: AcpStatus;
  connectionDetail?: string;
  /** 1-based supervisor retry counter, present while reconnecting. */
  connectionAttempt?: number;
  /** Last actionable failure, cleared by dismiss or a successful turn. */
  notice: SessionNotice | null;
  sessionId: string | null;
  title: string;
  /** Everything `session/new` advertised, for the picker. */
  models: ModelOption[];
  /** The session's current model id (null until session/new answers). */
  currentModelId: string | null;
  /** Everything `session/new` advertised about session modes, for the palette. */
  modes: ModeOption[];
  /** The session's current ACP mode id (`default` / `plan` / `ask`). */
  currentModeId: string | null;
  /** Reasoning-effort rows the leader published, for the effort chip. */
  effortOptions: EffortOption[];
  /** The session's current effort id (null when the model has no menu). */
  currentEffort: string | null;
  /** Slash commands the leader advertises for this session. */
  commands: CommandOption[];
  /** Absolute working directory of the active session, from `acp:session`. */
  cwd: string | null;
  /** The leader's roster: resident sessions plus recently-touched dormant ones. */
  sessions: SessionRow[];
  /** Tokens billed in this session so far; null until a turn completes. */
  tokensUsed: number | null;
  items: ThreadItem[];
  plan: PlanItem[];
  changedFiles: ChangedFile[];
  running: boolean;
  lastActivity: number;
  pendingPermissions: number;
  waitingSince?: number;
}

let idSequence = 0;

function nextId(prefix: string): string {
  idSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSequence}`;
}

export function createInitialState(title: string = DEFAULT_TITLE): SessionState {
  return {
    connection: "connecting",
    notice: null,
    sessionId: null,
    title,
    models: [],
    currentModelId: null,
    modes: BUILTIN_MODES,
    currentModeId: "default",
    effortOptions: [],
    currentEffort: null,
    commands: [],
    cwd: null,
    sessions: [],
    tokensUsed: null,
    items: [],
    plan: [],
    changedFiles: [],
    running: false,
    lastActivity: Date.now(),
    pendingPermissions: 0,
  };
}

/* ------------------------------------------------------------------ */
/* Display helpers                                                    */
/* ------------------------------------------------------------------ */

export function toolVerb(toolKind: string, title?: string): string {
  switch (toolKind) {
    case "read":
      return "Read";
    case "edit":
      return "Edit";
    case "execute":
      return "Bash";
    case "search":
      return "Search";
    case "fetch":
      return "Fetch";
    case "think":
      return "Think";
    case "delete":
      return "Delete";
    case "move":
      return "Move";
    default:
      return title !== undefined ? capitalize(title) : "Tool";
  }
}

function toolTarget(
  toolKind: string,
  title: string | undefined,
  filePath: string | undefined,
  locations: ToolLocationInfo[],
  command: string | undefined,
): string {
  if (toolKind === "execute" && command !== undefined) {
    return command;
  }
  if (
    (toolKind === "read" || toolKind === "search") &&
    locations.length > 1
  ) {
    return `${locations.length} files`;
  }
  const path = filePath ?? locations[0]?.path;
  if (path !== undefined) {
    return basename(path);
  }
  if (command !== undefined) {
    return command;
  }
  return title ?? toolKind;
}

export function countReadFiles(blocks: AssistantBlock[]): number {
  let count = 0;
  for (const block of blocks) {
    if (block.kind === "tool" && block.toolKind === "read") {
      count += Math.max(1, block.locations.length);
    }
  }
  return count;
}

/**
 * The most recent `execute` tool call, which is what the inspector's terminal
 * panel shows. The leader runs commands itself and reports the output through
 * `tool_call_update`, so this is the same bytes the TUI prints.
 */
export function latestCommandRun(items: ThreadItem[]): CommandRun | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind !== "assistant") {
      continue;
    }
    for (let j = item.blocks.length - 1; j >= 0; j -= 1) {
      const block = item.blocks[j];
      if (block.kind === "tool" && block.toolKind === "execute") {
        return {
          command: block.command ?? block.target,
          lines: block.output,
          status: block.status,
        };
      }
    }
  }
  return null;
}

export function planProgress(plan: PlanItem[]): { done: number; total: number } {
  let done = 0;
  for (const item of plan) {
    if (item.status === "completed") {
      done += 1;
    }
  }
  return { done, total: plan.length };
}

export function fileTotals(files: ChangedFile[]): {
  files: number;
  added: number;
  removed: number;
} {
  let added = 0;
  let removed = 0;
  for (const file of files) {
    added += file.added;
    removed += file.removed;
  }
  return { files: files.length, added, removed };
}

export interface TerminalSnapshot {
  command: string;
  lines: string[];
  running: boolean;
}

export function terminalSnapshot(items: ThreadItem[]): TerminalSnapshot | null {
  let latest: ToolBlock | undefined;
  for (const item of items) {
    if (item.kind !== "assistant") {
      continue;
    }
    for (const block of item.blocks) {
      if (block.kind === "tool" && block.toolKind === "execute" && block.command) {
        latest = block;
      }
    }
  }
  if (latest === undefined) {
    return null;
  }
  return {
    command: latest.command ?? "",
    lines: latest.output,
    running: latest.status !== "completed" && latest.status !== "failed",
  };
}

export function findPermission(
  items: ThreadItem[],
  requestId: RequestId,
): PermissionBlock | undefined {
  for (const item of items) {
    if (item.kind !== "assistant") {
      continue;
    }
    for (const block of item.blocks) {
      if (block.kind === "permission" && block.requestId === requestId) {
        return block;
      }
    }
  }
  return undefined;
}

export function resolvePermissionOption(
  block: PermissionBlock,
  decision: PermissionDecision,
): string {
  return permissionOptionId(block.options, decision);
}

/* ------------------------------------------------------------------ */
/* Reducer helpers                                                    */
/* ------------------------------------------------------------------ */

function closeThoughts(blocks: AssistantBlock[], at: number): AssistantBlock[] {
  return blocks.map((block) =>
    block.kind === "thought" && block.endedAt === undefined
      ? { ...block, endedAt: at }
      : block,
  );
}

function closeAllThoughts(items: ThreadItem[], at: number): ThreadItem[] {
  return items.map((item) =>
    item.kind === "assistant"
      ? { ...item, blocks: closeThoughts(item.blocks, at) }
      : item,
  );
}

function appendAssistant(
  items: ThreadItem[],
  make: (blocks: AssistantBlock[]) => AssistantBlock[],
): ThreadItem[] {
  const last = items[items.length - 1];
  if (last !== undefined && last.kind === "assistant") {
    return [...items.slice(0, -1), { ...last, blocks: make(last.blocks) }];
  }
  return [...items, { kind: "assistant", id: nextId("assistant"), blocks: make([]) }];
}

function appendUser(
  items: ThreadItem[],
  text: string,
  messageId: string | undefined,
  at: number,
): ThreadItem[] {
  const last = items[items.length - 1];
  if (last !== undefined && last.kind === "user") {
    const sameMessage =
      messageId === undefined || last.id === `user-${messageId}`;
    if (sameMessage) {
      return [
        ...items.slice(0, -1),
        { ...last, text: last.text + text },
      ];
    }
  }
  const preferredId =
    messageId !== undefined ? `user-${messageId}` : nextId("user");
  const item: UserItem = {
    kind: "user",
    id: items.some((candidate) => candidate.id === preferredId)
      ? nextId("user")
      : preferredId,
    text,
    at,
  };
  return [...items, item];
}

function appendMessage(
  blocks: AssistantBlock[],
  text: string,
  messageId: string | undefined,
): AssistantBlock[] {
  const last = blocks[blocks.length - 1];
  if (last !== undefined && last.kind === "message") {
    return [
      ...blocks.slice(0, -1),
      { ...last, text: last.text + text },
    ];
  }
  const preferredId =
    messageId !== undefined ? `message-${messageId}` : nextId("message");
  const block: MessageBlock = {
    kind: "message",
    id: blocks.some(
      (block) => block.kind !== "permission" && block.id === preferredId,
    )
      ? nextId("message")
      : preferredId,
    text,
  };
  return [...blocks, block];
}

function appendThought(
  blocks: AssistantBlock[],
  text: string,
  messageId: string | undefined,
  at: number,
): AssistantBlock[] {
  const last = blocks[blocks.length - 1];
  if (last !== undefined && last.kind === "thought" && last.endedAt === undefined) {
    return [
      ...blocks.slice(0, -1),
      { ...last, text: last.text + text },
    ];
  }
  const preferredId =
    messageId !== undefined ? `thought-${messageId}` : nextId("thought");
  const block: ThoughtBlock = {
    kind: "thought",
    id: blocks.some(
      (block) => block.kind !== "permission" && block.id === preferredId,
    )
      ? nextId("thought")
      : preferredId,
    text,
    startedAt: at,
  };
  return [...blocks, block];
}

function findTool(
  items: ThreadItem[],
  toolCallId: string,
): ToolBlock | undefined {
  for (const item of items) {
    if (item.kind !== "assistant") {
      continue;
    }
    for (const block of item.blocks) {
      if (block.kind === "tool" && block.id === toolCallId) {
        return block;
      }
    }
  }
  return undefined;
}

function replaceTool(
  items: ThreadItem[],
  toolCallId: string,
  next: ToolBlock,
): ThreadItem[] {
  return items.map((item) => {
    if (item.kind !== "assistant") {
      return item;
    }
    const index = item.blocks.findIndex(
      (block) => block.kind === "tool" && block.id === toolCallId,
    );
    if (index < 0) {
      return item;
    }
    const blocks = [...item.blocks];
    blocks[index] = next;
    return { ...item, blocks };
  });
}

function createToolBlock(parsed: ParsedTool, at: number): ToolBlock {
  const status = parsed.status ?? "in_progress";
  const toolKind = parsed.toolKind ?? "other";
  const target = toolTarget(
    toolKind,
    parsed.title,
    parsed.filePath,
    parsed.locations,
    parsed.command,
  );
  return {
    kind: "tool",
    id: parsed.id,
    verb: toolVerb(toolKind, parsed.title),
    toolKind,
    target,
    title: parsed.title,
    status,
    startedAt: at,
    filePath: parsed.filePath,
    command: parsed.command,
    locations: parsed.locations,
    diff: parsed.diff,
    added: parsed.added,
    removed: parsed.removed,
    output: parsed.output,
  };
}

function mergeTool(existing: ToolBlock, parsed: ParsedTool, at: number): ToolBlock {
  // Follow-up updates carry only the fields that changed; keep what the
  // `tool_call` established when the update says nothing about the family.
  const toolKind = parsed.toolKind ?? existing.toolKind;
  const locations =
    parsed.locations.length > 0 ? parsed.locations : existing.locations;
  const filePath = parsed.filePath ?? existing.filePath;
  const command = parsed.command ?? existing.command;
  const title = parsed.title ?? existing.title;
  const status = parsed.status ?? existing.status;
  const endedAt =
    status === "completed" || status === "failed"
      ? existing.endedAt ?? at
      : existing.endedAt;
  return {
    ...existing,
    verb: toolVerb(toolKind, title),
    toolKind,
    target: toolTarget(toolKind, title, filePath, locations, command),
    title,
    filePath,
    command,
    status,
    endedAt,
    locations,
    diff: parsed.diff.length > 0 ? parsed.diff : existing.diff,
    added: parsed.hasStats ? parsed.added : existing.added,
    removed: parsed.hasStats ? parsed.removed : existing.removed,
    output: parsed.output.length > 0 ? parsed.output : existing.output,
  };
}

function mergeChangedFiles(
  existing: ChangedFile[],
  incoming: ChangedFile[],
): ChangedFile[] {
  const byPath = new Map(existing.map((file) => [file.path, file]));
  for (const file of incoming) {
    const previous = byPath.get(file.path);
    byPath.set(file.path, {
      path: file.path,
      added: file.added > 0 ? file.added : previous?.added ?? 0,
      removed: file.removed > 0 ? file.removed : previous?.removed ?? 0,
    });
  }
  return [...byPath.values()];
}

function removePermission(
  items: ThreadItem[],
  predicate: (block: PermissionBlock) => boolean,
): ThreadItem[] {
  return items
    .map((item) => {
      if (item.kind !== "assistant") {
        return item;
      }
      return {
        ...item,
        blocks: item.blocks.filter(
          (block) => block.kind !== "permission" || !predicate(block),
        ),
      };
    })
    .filter((item) => item.kind === "user" || item.blocks.length > 0);
}

function updatePermission(
  items: ThreadItem[],
  predicate: (block: PermissionBlock) => boolean,
  patch: (block: PermissionBlock) => PermissionBlock,
): ThreadItem[] {
  let changed = false;
  const next = items.map((item) => {
    if (item.kind !== "assistant") {
      return item;
    }
    let touched = false;
    const blocks = item.blocks.map((block) => {
      if (block.kind !== "permission" || !predicate(block)) {
        return block;
      }
      touched = true;
      return patch(block);
    });
    if (!touched) {
      return item;
    }
    changed = true;
    return { ...item, blocks };
  });
  return changed ? next : items;
}

/**
 * Close permission cards that a tool update has made moot.
 *
 * The agent emits `tool_call_update` as soon as it proceeds, which is the
 * earliest trustworthy signal that the request was answered - by this window or
 * by another client.
 */
function settlePermissionsForTool(
  items: ThreadItem[],
  toolCallId: string | undefined,
): ThreadItem[] {
  if (toolCallId === undefined) {
    return items;
  }
  return updatePermission(
    items,
    (block) => block.gate !== "handled" && block.toolCallId === toolCallId,
    (block) => ({
      ...block,
      gate: "handled",
      note:
        block.note ??
        (block.gate === "submitting"
          ? "Answer accepted"
          : "Answered in another window"),
    }),
  );
}

function syncPermissions(state: SessionState): SessionState {
  let count = 0;
  let since: number | undefined;
  for (const item of state.items) {
    if (item.kind !== "assistant") {
      continue;
    }
    for (const block of item.blocks) {
      if (block.kind === "permission" && block.gate === "open") {
        count += 1;
        since = since === undefined ? block.createdAt : Math.min(since, block.createdAt);
      }
    }
  }
  return {
    ...state,
    pendingPermissions: count,
    waitingSince: count > 0 ? since : undefined,
  };
}

function activeAssistant(state: SessionState): AssistantBlock[] | undefined {
  const last = state.items[state.items.length - 1];
  return last !== undefined && last.kind === "assistant" ? last.blocks : undefined;
}

/* ------------------------------------------------------------------ */
/* Update reducer                                                     */
/* ------------------------------------------------------------------ */

/**
 * Normalize the ACP `models` object into picker rows. The leader may ship rows
 * with only a `modelId`, so the label falls back to the id.
 */
export function parseModels(value: unknown): {
  models: ModelOption[];
  currentModelId: string | null;
} | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const rows = Array.isArray(record.availableModels)
    ? record.availableModels
    : Array.isArray(record.available_models)
      ? record.available_models
      : [];
  const models: ModelOption[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const item = row as Record<string, unknown>;
    const modelId = item.modelId ?? item.model_id ?? item.id;
    if (typeof modelId !== "string" || modelId.length === 0) {
      continue;
    }
    const name = item.name ?? item.label;
    const description = item.description;
    models.push({
      modelId,
      label: typeof name === "string" && name.length > 0 ? name : modelId,
      description: typeof description === "string" ? description : undefined,
    });
  }
  const current = record.currentModelId ?? record.current_model_id;
  return {
    models,
    currentModelId:
      typeof current === "string" && current.length > 0
        ? current
        : (models[0]?.modelId ?? null),
  };
}

/**
 * Normalize the ACP `modes` object from `session/new` into palette rows. Ids are
 * opaque strings, so unknown modes pass through with the id as their label.
 */
export function parseModes(value: unknown): {
  modes: ModeOption[];
  currentModeId: string | null;
} | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const rows = Array.isArray(record.availableModes)
    ? record.availableModes
    : Array.isArray(record.available_modes)
      ? record.available_modes
      : [];
  const modes: ModeOption[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const item = row as Record<string, unknown>;
    const modeId = item.id ?? item.modeId ?? item.mode_id;
    if (typeof modeId !== "string" || modeId.length === 0) {
      continue;
    }
    const name = item.name ?? item.label;
    const description = item.description;
    modes.push({
      modeId,
      label: typeof name === "string" && name.length > 0 ? name : modeId,
      description: typeof description === "string" ? description : undefined,
    });
  }
  const current = record.currentModeId ?? record.current_mode_id;
  return {
    modes,
    currentModeId:
      typeof current === "string" && current.length > 0
        ? current
        : (modes[0]?.modeId ?? null),
  };
}

/**
 * Normalize the ACP `configOptions` array into effort rows.
 *
 * The leader publishes at most two selects (session_config.rs:111): `model`
 * and `reasoning_effort`. The model list already travels through
 * `session/new.models`, so only the effort select matters here. Options may be
 * flat rows or grouped ones; both are flattened.
 *
 * Returns null when the payload carries no array at all, which means "not
 * published" rather than "empty": callers then keep what they had.
 */
export function parseConfigOptions(value: unknown): {
  efforts: EffortOption[];
  currentEffort: string | null;
} | null {
  let rows: unknown[] | null = null;
  if (Array.isArray(value)) {
    rows = value;
  } else if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.options)) {
      rows = record.options;
    }
  }
  if (rows === null) {
    return null;
  }

  const select = rows.find((row) => {
    if (typeof row !== "object" || row === null) {
      return false;
    }
    const item = row as Record<string, unknown>;
    return item.id === "reasoning_effort" || item.category === "thought_level";
  });
  if (typeof select !== "object" || select === null) {
    return { efforts: [], currentEffort: null };
  }

  const option = select as Record<string, unknown>;
  const raw = Array.isArray(option.options) ? option.options : [];
  const efforts: EffortOption[] = [];
  const push = (row: unknown) => {
    if (typeof row !== "object" || row === null) {
      return;
    }
    const item = row as Record<string, unknown>;
    const value = item.value ?? item.id;
    if (typeof value !== "string" || value.length === 0) {
      return;
    }
    const name = item.name ?? item.label;
    const description = item.description;
    efforts.push({
      value,
      label: typeof name === "string" && name.length > 0 ? name : value,
      description: typeof description === "string" ? description : undefined,
    });
  };
  for (const row of raw) {
    if (typeof row === "object" && row !== null && Array.isArray((row as Record<string, unknown>).options)) {
      // Grouped select: { name, options: [...] }.
      for (const inner of (row as Record<string, unknown>).options as unknown[]) {
        push(inner);
      }
    } else {
      push(row);
    }
  }

  const current = option.currentValue ?? option.current_value;
  return {
    efforts,
    currentEffort:
      typeof current === "string" && current.length > 0
        ? current
        : (efforts[0]?.value ?? null),
  };
}

/** Read the config options carried by a `config_option_update`. */
export function readConfigValue(update: SessionUpdate): unknown {
  const record = update as Record<string, unknown>;
  return record.configOptions ?? record.config_options;
}

/** Read the mode id out of a `current_mode_update` payload. */
export function readModeId(update: SessionUpdate): string | null {
  const id = update.currentModeId ?? update.current_mode_id ?? update.modeId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * Normalize `available_commands_update`. The leader ships the TUI's slash
 * commands, so the palette lists exactly what the session accepts.
 */
export function parseCommands(update: SessionUpdate): CommandOption[] {
  const rows = Array.isArray(update.availableCommands)
    ? update.availableCommands
    : Array.isArray(update.available_commands)
      ? update.available_commands
      : [];
  const commands: CommandOption[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const item = row as Record<string, unknown>;
    const name = item.name;
    if (typeof name !== "string" || name.length === 0) {
      continue;
    }
    const description = item.description;
    // ACP models the argument as `input: { hint }`; the TUI sometimes ships a
    // bare string, so both shapes are accepted.
    const rawInput = item.input;
    const hint =
      typeof rawInput === "object" && rawInput !== null
        ? (rawInput as Record<string, unknown>).hint
        : (rawInput ?? item.argumentHint ?? item.argument_hint);
    commands.push({
      name,
      label: "/" + name,
      description: typeof description === "string" ? description : undefined,
      hint: typeof hint === "string" && hint.length > 0 ? hint : undefined,
    });
  }
  return commands;
}

/**
 * Tokens billed by one completed turn. The leader reports usage twice (as
 * `turn_completed.usage` with camelCase fields and `response_completed.usage`
 * with snake_case ones), so only `turn_completed` is counted to avoid billing
 * a turn twice.
 */
function readTurnTokens(update: SessionUpdate): number | null {
  const usage = update.usage;
  if (typeof usage !== "object" || usage === null) {
    return null;
  }
  const record = usage as Record<string, unknown>;
  const total = record.totalTokens ?? record.total_tokens;
  if (typeof total === "number" && Number.isFinite(total)) {
    return Math.max(0, Math.round(total));
  }
  const input = record.inputTokens ?? record.input_tokens;
  const output = record.outputTokens ?? record.output_tokens;
  if (typeof input !== "number" || typeof output !== "number") {
    return null;
  }
  return Math.max(0, Math.round(input + output));
}

function applyUpdate(
  state: SessionState,
  update: SessionUpdate,
  at: number,
): SessionState {
  switch (update.sessionUpdate) {
    case "user_message_chunk": {
      const text = contentText(update.content);
      if (text.length === 0) {
        return state;
      }
      const items = closeAllThoughts(
        appendUser(
          state.items,
          text,
          typeof update.messageId === "string" ? update.messageId : undefined,
          at,
        ),
        at,
      );
      return {
        ...state,
        items,
        running: true,
        lastActivity: at,
      };
    }

    case "agent_message_chunk": {
      const text = contentText(update.content);
      if (text.length === 0) {
        return state;
      }
      const items = appendAssistant(state.items, (blocks) =>
        appendMessage(
          closeThoughts(blocks, at),
          text,
          typeof update.messageId === "string" ? update.messageId : undefined,
        ),
      );
      return { ...state, items, running: true, lastActivity: at };
    }

    case "agent_thought_chunk": {
      const text = contentText(update.content);
      if (text.length === 0) {
        return state;
      }
      const items = appendAssistant(state.items, (blocks) =>
        appendThought(
          blocks,
          text,
          typeof update.messageId === "string" ? update.messageId : undefined,
          at,
        ),
      );
      return { ...state, items, running: true, lastActivity: at };
    }

    case "tool_call":
    case "tool_call_update": {
      const parsed = parseToolUpdate(update);
      const existing = findTool(state.items, parsed.id);
      let items: ThreadItem[];
      if (existing !== undefined) {
        const merged = mergeTool(existing, parsed, at);
        items = replaceTool(state.items, parsed.id, merged);
      } else {
        const block = createToolBlock(parsed, at);
        items = appendAssistant(state.items, (blocks) => [
          ...closeThoughts(blocks, at),
          block,
        ]);
      }
      const changedFiles =
        parsed.changedFiles.length > 0
          ? mergeChangedFiles(state.changedFiles, parsed.changedFiles)
          : state.changedFiles;
      // A tool that has left `pending` proves the request was answered, which
      // closes a card that this window never got an explicit resolution for.
      const settled =
        parsed.status !== undefined && parsed.status !== "pending"
          ? settlePermissionsForTool(items, parsed.id)
          : items;
      return syncPermissions({
        ...state,
        items: settled,
        changedFiles,
        running: true,
        lastActivity: at,
      });
    }

    case "plan": {
      const plan = parsePlan(update);
      if (plan === null) {
        return state;
      }
      return { ...state, plan, lastActivity: at };
    }

    case "session_info_update": {
      const title = parseSessionTitle(update);
      if (title === undefined) {
        return state;
      }
      return { ...state, title, lastActivity: at };
    }

    case "model_changed": {
      // x.ai extension, snake_case fields, broadcast to every client of the
      // session - including the one that asked, which treats the response as
      // authoritative and just ignores this duplicate.
      const modelId = update.model_id ?? update.modelId;
      if (typeof modelId !== "string" || modelId === state.currentModelId) {
        return { ...state, lastActivity: at };
      }
      return { ...state, currentModelId: modelId, lastActivity: at };
    }

    case "turn_completed": {
      const tokens = readTurnTokens(update);
      if (tokens === null) {
        return { ...state, lastActivity: at };
      }
      return {
        ...state,
        tokensUsed: (state.tokensUsed ?? 0) + tokens,
        lastActivity: at,
      };
    }

    case "response_completed":
      // Usage arrives here too; `turn_completed` is the billing source.
      return { ...state, lastActivity: at };

    case "available_commands_update":
      return {
        ...state,
        commands: parseCommands(update),
        lastActivity: at,
      };

    case "current_mode_update": {
      const modeId = readModeId(update);
      if (modeId === null || modeId === state.currentModeId) {
        return { ...state, lastActivity: at };
      }
      return { ...state, currentModeId: modeId, lastActivity: at };
    }

    case "config_option_update": {
      // The leader republishes the full option list after set_config_option,
      // and also after a model switch, because the effort menu depends on the
      // model. A payload without the array keeps the previous rows.
      const parsedEffort = parseConfigOptions(readConfigValue(update));
      if (parsedEffort === null) {
        return { ...state, lastActivity: at };
      }
      return {
        ...state,
        effortOptions: parsedEffort.efforts,
        currentEffort: parsedEffort.currentEffort,
        lastActivity: at,
      };
    }

    default:
      return state;
  }
}

/* ------------------------------------------------------------------ */
/* Public reducer                                                     */
/* ------------------------------------------------------------------ */

export type SessionAction =
  | { type: "event"; event: BridgeEvent }
  | { type: "settle" }
  | { type: "permission-submitting"; requestId: RequestId; note?: string }
  | { type: "permission-failed"; requestId: RequestId; message: string }
  | { type: "permission-timeout"; requestId: RequestId }
  | { type: "permission-dismissed"; requestId: RequestId }
  | { type: "cancel" }
  | { type: "sessions"; rows: SessionRow[] }
  | { type: "session-renamed"; sessionId: string; title: string }
  | { type: "session-deleted"; sessionId: string }
  | { type: "notice"; notice: SessionNotice }
  | { type: "notice-dismissed" }
  | { type: "notice-retrying" }
  | { type: "reset"; title?: string }
  | { type: "session-opened"; sessionId: string; title: string };

export function sessionReducer(
  state: SessionState,
  action: SessionAction,
): SessionState {
  switch (action.type) {
    case "reset":
      // Creating a session must not knock the connection pill back to
      // "connecting": the ACP connection is process-wide and stays open, and
      // no further acp:status event would arrive to fix the pill.
      return {
        ...createInitialState(action.title ?? "New session"),
        connection: state.connection,
        connectionDetail: state.connectionDetail,
        sessions: state.sessions,
      };

    case "session-opened":
      // The load's own events can race an older replay; the roster title is
      // the only authoritative name until the leader sends session_info_update.
      if (state.sessionId !== action.sessionId) {
        return state;
      }
      return state.title === action.title
        ? state
        : { ...state, title: action.title };

    case "sessions": {
      // The roster is the persisted truth: after a reload the slot replay sets
      // the session id without resending its title, so adopt the row's name.
      const current =
        state.sessionId === null
          ? undefined
          : action.rows.find((row) => row.sessionId === state.sessionId);
      const title =
        current !== undefined && current.title !== undefined && current.title.length > 0
          ? current.title
          : state.title;
      return { ...state, sessions: action.rows, title };
    }

    case "session-renamed":
      // Patch the row optimistically; the roster refresh the caller schedules
      // afterwards is what makes the new title survive a reload.
      return {
        ...state,
        title: state.sessionId === action.sessionId ? action.title : state.title,
        sessions: state.sessions.map((row) =>
          row.sessionId === action.sessionId
            ? { ...row, title: action.title }
            : row,
        ),
      };

    case "session-deleted": {
      const sessions = state.sessions.filter(
        (row) => row.sessionId !== action.sessionId,
      );
      if (state.sessionId !== action.sessionId) {
        return { ...state, sessions };
      }
      // Deleting the open session leaves the window on an empty workspace;
      // the connection is process-wide and stays ready.
      return {
        ...createInitialState(),
        connection: state.connection,
        connectionDetail: state.connectionDetail,
        sessions,
      };
    }

    case "notice":
      // A new failure supersedes the previous banner: stacking them would push
      // the composer off screen during a reconnect storm.
      return { ...state, notice: action.notice };

    case "notice-dismissed":
      return state.notice === null ? state : { ...state, notice: null };

    case "notice-retrying":
      return state.notice === null
        ? state
        : { ...state, notice: { ...state.notice, retrying: true } };

    case "permission-submitting": {
      const items = updatePermission(
        state.items,
        (block) => block.requestId === action.requestId && block.gate === "open",
        (block) => ({
          ...block,
          gate: "submitting",
          error: undefined,
          note: action.note ?? block.note,
        }),
      );
      if (items === state.items) {
        return state;
      }
      return syncPermissions({
        ...state,
        items,
        lastActivity: Date.now(),
      });
    }

    case "permission-failed": {
      const items = updatePermission(
        state.items,
        (block) =>
          block.requestId === action.requestId && block.gate === "submitting",
        (block) => ({ ...block, gate: "open", error: action.message }),
      );
      if (items === state.items) {
        return state;
      }
      return syncPermissions({
        ...state,
        items,
        lastActivity: Date.now(),
      });
    }

    case "permission-timeout": {
      // Safety net: the leader answers reverse requests silently, so a lost
      // resolution would otherwise leave the card disabled forever.
      const items = updatePermission(
        state.items,
        (block) =>
          block.requestId === action.requestId && block.gate === "submitting",
        (block) => ({
          ...block,
          gate: "handled",
          note: `${block.note ?? "Answer"} - the agent did not confirm`,
        }),
      );
      if (items === state.items) {
        return state;
      }
      return syncPermissions({
        ...state,
        items,
        lastActivity: Date.now(),
      });
    }

    case "permission-dismissed": {
      const items = removePermission(
        state.items,
        (block) => block.requestId === action.requestId,
      );
      if (items === state.items) {
        return state;
      }
      return syncPermissions({
        ...state,
        items,
        lastActivity: Date.now(),
      });
    }

    case "cancel": {
      const at = Date.now();
      return syncPermissions({
        ...state,
        running: false,
        items: closeAllThoughts(
          removePermission(state.items, () => true),
          at,
        ),
        lastActivity: at,
      });
    }

    case "settle": {
      if (!state.running && state.pendingPermissions === 0) {
        return state;
      }
      return {
        ...state,
        running: false,
        items: closeAllThoughts(state.items, Date.now()),
      };
    }

    case "event": {
      const event = action.event;
      const at = Date.now();

      switch (event.type) {
        case "acp:status": {
          const isActive =
            event.payload.status === "ready" ||
            event.payload.status === "connecting" ||
            event.payload.status === "reconnecting";
          const running = isActive ? state.running : false;
          // Back online: the banner has served its purpose.
          const notice =
            event.payload.status === "ready" ? null : state.notice;
          return {
            ...state,
            connection: event.payload.status,
            connectionDetail: event.payload.detail,
            connectionAttempt: event.payload.attempt,
            notice,
            running,
            items: isActive
              ? state.items
              : closeAllThoughts(state.items, at),
            lastActivity: at,
          };
        }

        case "acp:notice": {
          const payload = event.payload;
          return {
            ...state,
            notice: {
              kind: typeof payload.kind === "string" ? payload.kind : "other",
              message: typeof payload.message === "string" ? payload.message : "",
              detail: payload.detail,
              hint: payload.hint,
              actions: Array.isArray(payload.actions)
                ? payload.actions.filter((action): action is string => typeof action === "string")
                : [],
            },
            lastActivity: at,
          };
        }

        case "acp:session": {
          const parsed = parseModels(event.payload.models);
          const parsedModes = parseModes(event.payload.modes);
          const parsedEffort = parseConfigOptions(event.payload.configOptions);
          const cwd = event.payload.cwd ?? state.cwd;
          if (event.payload.sessionId === state.sessionId) {
            // A replay after a page reload re-sends the cached payload; keep
            // whatever the live updates already moved forward. The title is
            // the exception: a replay does not resend session_info_update, so
            // the roster entry fills the gap left by the fresh page.
            const row = state.sessions.find(
              (item) => item.sessionId === event.payload.sessionId,
            );
            return {
              ...state,
              title:
                state.title === "New session" && row?.title
                  ? row.title
                  : state.title,
              sessions: state.sessions,
              models: parsed === null ? state.models : parsed.models,
              currentModelId:
                parsed === null ? state.currentModelId : parsed.currentModelId,
              modes: parsedModes === null ? state.modes : parsedModes.modes,
              currentModeId:
                parsedModes === null
                  ? state.currentModeId
                  : parsedModes.currentModeId,
              ...(parsedEffort === null
                ? {}
                : {
                    effortOptions: parsedEffort.efforts,
                    currentEffort: parsedEffort.currentEffort,
                  }),
              lastActivity: at,
            };
          }
          return {
            ...createInitialState(state.title),
            connection: state.connection,
            sessionId: event.payload.sessionId,
            cwd,
            sessions: state.sessions,
            models: parsed?.models ?? [],
            currentModelId: parsed?.currentModelId ?? null,
            // No published set means the leader expects the client to fall
            // back, exactly like the pager's own mode_choices.
            modes:
              parsedModes !== null && parsedModes.modes.length > 0
                ? parsedModes.modes
                : BUILTIN_MODES,
            currentModeId: parsedModes?.currentModeId ?? "default",
            effortOptions: parsedEffort?.efforts ?? [],
            currentEffort: parsedEffort?.currentEffort ?? null,
            lastActivity: at,
          };
        }

        case "acp:update": {
          if (
            state.sessionId !== null &&
            event.payload.sessionId !== state.sessionId
          ) {
            return state;
          }
          return applyUpdate(state, event.payload.update, at);
        }

        case "acp:request": {
          if (
            event.payload.sessionId !== undefined &&
            state.sessionId !== null &&
            event.payload.sessionId !== state.sessionId
          ) {
            return state;
          }
          if (event.payload.kind !== "permission") {
            return state;
          }
          for (const item of state.items) {
            if (
              item.kind === "assistant" &&
              item.blocks.some(
                (block) =>
                  block.kind === "permission" &&
                  block.requestId === event.payload.id,
              )
            ) {
              return state;
            }
          }
          const parsed = parsePermission(event.payload.payload);
          const block: PermissionBlock = {
            kind: "permission",
            requestId: event.payload.id,
            gate: "open",
            toolCallId: parsed.toolCallId,
            toolName: parsed.toolName,
            title: parsed.title,
            description: parsed.description,
            command: parsed.command,
            options: parsed.options,
            createdAt: at,
          };
          const items = appendAssistant(state.items, (blocks) => [
            ...closeThoughts(blocks, at),
            block,
          ]);
          return syncPermissions({
            ...state,
            items,
            running: true,
            lastActivity: at,
          });
        }

        case "acp:resolved": {
          // The leader broadcasts `interaction_resolved` even when another
          // window answered first; it carries no client id and no option, so
          // the best we can say locally is that the request is no longer ours.
          const toolCallId = event.payload.toolCallId;
          const items = updatePermission(
            state.items,
            (block) =>
              block.gate !== "handled" && block.toolCallId === toolCallId,
            (block) => ({
              ...block,
              gate: "handled",
              note:
                block.gate === "submitting"
                  ? block.note ?? "Answer accepted"
                  : "Answered in another window",
            }),
          );
          if (items === state.items) {
            return state;
          }
          return syncPermissions({
            ...state,
            items,
            lastActivity: at,
          });
        }

        default:
          return state;
      }
    }

    default:
      return state;
  }
}

/* Kept for consumers that want the active assistant block list. */
export function currentAssistantBlocks(state: SessionState): AssistantBlock[] | undefined {
  return activeAssistant(state);
}
