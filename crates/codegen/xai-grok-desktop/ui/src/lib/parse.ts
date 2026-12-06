import type { SessionUpdate } from "./events";
import type {
  ChangedFile,
  DiffLine,
  PermissionOption,
  PlanItem,
  ToolLocationInfo,
  ToolStatus,
} from "./session";

/* ------------------------------------------------------------------ */
/* Generic helpers                                                     */
/* ------------------------------------------------------------------ */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// Command output arrives with the child's own colour codes (Node and npm are
// the loudest offenders). The mirror is plain text, so drop the escapes
// instead of rendering them as boxes.
const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/** ACP content can be a string, one block, or an array of blocks. */
export function contentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((block) => contentText(block))
      .filter((text) => text.length > 0)
      .join("\n");
  }
  if (isRecord(content)) {
    if (typeof content.text === "string") {
      return content.text;
    }
    if (content.content !== undefined) {
      return contentText(content.content);
    }
  }
  return "";
}

function recordOrParsed(value: unknown): Record<string, unknown> {
  if (isRecord(value)) {
    return value;
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const text = asString(value);
    if (text !== undefined) {
      return text;
    }
  }
  return undefined;
}

function firstNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    const number = asNumber(value);
    if (number !== undefined) {
      return number;
    }
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

export type DiffKind = DiffLine["kind"];

export interface ParsedTool {
  id: string;
  title?: string;
  /**
   * Normalised tool family. `undefined` when the update carried no `kind` and
   * nothing in the title/input identified it: a follow-up `tool_call_update`
   * usually omits `kind`, and guessing "other" there would wipe the family the
   * first `tool_call` established.
   */
  toolKind?: string;
  status?: ToolStatus;
  filePath?: string;
  command?: string;
  locations: ToolLocationInfo[];
  diff: DiffLine[];
  changedFiles: ChangedFile[];
  /** True when this update carried per-file +/- stats. */
  hasStats: boolean;
  added: number;
  removed: number;
  output: string[];
}

export function normalizeToolStatus(value: unknown): ToolStatus | undefined {
  const status = asString(value)?.toLowerCase();
  switch (status) {
    case "pending":
    case "queued":
      return "pending";
    case "in_progress":
    case "in-progress":
    case "running":
      return "in_progress";
    case "completed":
    case "complete":
    case "done":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
    case "canceled":
      return "failed";
    default:
      return undefined;
  }
}

function inferToolKind(
  kind: string | undefined,
  title: string | undefined,
  rawInput: Record<string, unknown>,
): string | undefined {
  const normalized = kind?.toLowerCase();
  if (normalized === "execute" || normalized === "bash" || normalized === "terminal") {
    return "execute";
  }
  if (normalized === "write" || normalized === "patch") {
    return "edit";
  }
  if (normalized !== undefined) {
    return normalized;
  }
  if (rawInput.command !== undefined) {
    return "execute";
  }
  const label = title?.toLowerCase() ?? "";
  if (label.includes("bash") || label.includes("terminal") || label.startsWith("run ")) {
    return "execute";
  }
  if (label.startsWith("read")) {
    return "read";
  }
  if (label.includes("edit") || label.includes("write") || label.includes("patch")) {
    return "edit";
  }
  if (label.startsWith("search")) {
    return "search";
  }
  if (label.startsWith("fetch")) {
    return "fetch";
  }
  return undefined;
}

function parseLocations(
  update: SessionUpdate,
  rawInput: Record<string, unknown>,
): ToolLocationInfo[] {
  const locations: ToolLocationInfo[] = [];
  const seen = new Set<string>();
  const push = (path: string | undefined, line: number | undefined) => {
    if (path === undefined || path.length === 0) {
      return;
    }
    const key = `${path}:${line ?? ""}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    locations.push(line === undefined ? { path } : { path, line });
  };

  if (Array.isArray(update.locations)) {
    for (const item of update.locations) {
      if (typeof item === "string") {
        push(item, undefined);
      } else if (isRecord(item)) {
        push(
          firstString(item.path, item.file, item.uri, item.location),
          firstNumber(item.line, item.lineNumber, item.line_number, item.startLine),
        );
      }
    }
  }

  if (Array.isArray(rawInput.locations)) {
    for (const item of rawInput.locations) {
      if (isRecord(item)) {
        push(
          firstString(item.path, item.file, item.uri),
          firstNumber(item.line, item.lineNumber, item.line_number),
        );
      }
    }
  }

  if (Array.isArray(rawInput.paths)) {
    for (const item of rawInput.paths) {
      if (typeof item === "string") {
        push(item, undefined);
      }
    }
  }

  push(
    firstString(rawInput.file_path, rawInput.filePath, rawInput.path),
    firstNumber(rawInput.line, rawInput.start_line, rawInput.startLine),
  );

  return locations;
}

function diffKindFromType(type: string | undefined): DiffKind | undefined {
  const normalized = type?.toLowerCase();
  switch (normalized) {
    case "add":
    case "additions":
    case "insert":
    case "plus":
      return "add";
    case "del":
    case "delete":
    case "deletion":
    case "remove":
    case "minus":
      return "del";
    case "context":
    case "unchanged":
    case "same":
      return "context";
    default:
      return undefined;
  }
}

function inferDiffKind(text: string): DiffKind {
  if (text.startsWith("+")) {
    return "add";
  }
  if (text.startsWith("-")) {
    return "del";
  }
  return "context";
}

function parseDiffItems(items: unknown[]): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      if (item.startsWith("@@")) {
        continue;
      }
      lines.push({ kind: inferDiffKind(item), text: item });
      continue;
    }
    if (!isRecord(item)) {
      continue;
    }
    const text = firstString(item.text, item.content, item.value);
    if (text === undefined) {
      continue;
    }
    const kind = diffKindFromType(firstString(item.type, item.kind)) ?? inferDiffKind(text);
    const line = firstNumber(item.line, item.lineNumber, item.line_number);
    lines.push(line === undefined ? { kind, text } : { kind, text, line });
  }
  return lines;
}

/** Parse a raw unified diff, used only when the backend sends a diff string. */
function parseUnifiedDiff(text: string, fallbackLine: number): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldLine = fallbackLine;
  let newLine = fallbackLine;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
      }
      continue;
    }
    if (raw.startsWith("\\ No newline")) {
      continue;
    }
    if (raw.startsWith("+")) {
      lines.push({ kind: "add", line: newLine, text: raw });
      newLine += 1;
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", line: oldLine, text: raw });
      oldLine += 1;
    } else if (raw.startsWith(" ")) {
      lines.push({ kind: "context", line: newLine, text: raw });
      oldLine += 1;
      newLine += 1;
    }
  }
  return lines;
}

function naiveDiff(oldText: string, newText: string, startLine: number): DiffLine[] {
  const oldLines = oldText.length > 0 ? oldText.split(/\r?\n/) : [];
  const newLines = newText.length > 0 ? newText.split(/\r?\n/) : [];
  const lines: DiffLine[] = [];
  oldLines.forEach((text, index) => {
    lines.push({ kind: "del", line: startLine + index, text: `-${text}` });
  });
  newLines.forEach((text, index) => {
    lines.push({ kind: "add", line: startLine + index, text: `+${text}` });
  });
  return lines;
}

interface ContentDiff {
  path?: string;
  oldText: string;
  newText: string;
}

function diffsFromContent(content: unknown): ContentDiff[] {
  if (!Array.isArray(content)) {
    return [];
  }
  const diffs: ContentDiff[] = [];
  for (const block of content) {
    if (!isRecord(block)) {
      continue;
    }
    if (asString(block.type)?.toLowerCase() !== "diff") {
      continue;
    }
    diffs.push({
      path: firstString(block.path, block.file, block.file_path),
      oldText: firstString(block.oldText, block.old_text) ?? "",
      newText: firstString(block.newText, block.new_text) ?? "",
    });
  }
  return diffs;
}

function parseDiff(
  update: SessionUpdate,
  rawInput: Record<string, unknown>,
  filePath: string | undefined,
): DiffLine[] {
  if (Array.isArray(rawInput.diff)) {
    const lines = parseDiffItems(rawInput.diff);
    if (lines.length > 0) {
      return lines;
    }
  }

  const contentDiffs = diffsFromContent(update.content);
  if (contentDiffs.length > 0) {
    const match =
      contentDiffs.find((diff) => diff.path !== undefined && diff.path === filePath) ??
      contentDiffs[0];
    const line = firstNumber(rawInput.start_line, rawInput.line) ?? 1;
    const lines = naiveDiff(match.oldText, match.newText, line);
    if (lines.length > 0) {
      return lines;
    }
  }

  const oldText = firstString(
    rawInput.old_string,
    rawInput.oldText,
    rawInput.old_text,
    rawInput.before,
  );
  const newText = firstString(
    rawInput.new_string,
    rawInput.newText,
    rawInput.new_text,
    rawInput.after,
  );
  if (oldText !== undefined || newText !== undefined) {
    return naiveDiff(
      oldText ?? "",
      newText ?? "",
      firstNumber(rawInput.start_line, rawInput.line) ?? 1,
    );
  }

  if (typeof rawInput.diff === "string") {
    return parseUnifiedDiff(
      rawInput.diff,
      firstNumber(rawInput.start_line, rawInput.line) ?? 1,
    );
  }

  return [];
}

function diffCounts(diff: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff) {
    if (line.kind === "add") {
      added += 1;
    } else if (line.kind === "del") {
      removed += 1;
    }
  }
  return { added, removed };
}

function collectFileEntries(value: unknown): ChangedFile[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const files: ChangedFile[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      files.push({ path: item, added: 0, removed: 0 });
      continue;
    }
    if (!isRecord(item)) {
      continue;
    }
    const path = firstString(item.path, item.file, item.filePath, item.file_path, item.name);
    if (path === undefined) {
      continue;
    }
    files.push({
      path,
      added: firstNumber(item.added, item.additions, item.add) ?? 0,
      removed: firstNumber(item.removed, item.deletions, item.del) ?? 0,
    });
  }
  return files;
}

function parseChangedFiles(
  rawInput: Record<string, unknown>,
  filePath: string | undefined,
  diff: DiffLine[],
  contentDiffs: ContentDiff[],
): ChangedFile[] {
  const collected = [
    ...collectFileEntries(rawInput.files),
    ...collectFileEntries(rawInput.changes),
    ...collectFileEntries(rawInput.edits),
  ];
  if (collected.length === 0) {
    const counts = diffCounts(diff);
    if (filePath !== undefined) {
      collected.push({
        path: filePath,
        added: firstNumber(rawInput.added, rawInput.additions) ?? counts.added,
        removed: firstNumber(rawInput.removed, rawInput.deletions) ?? counts.removed,
      });
    } else {
      for (const contentDiff of contentDiffs) {
        if (contentDiff.path !== undefined) {
          collected.push({
            path: contentDiff.path,
            added: contentDiff.newText.length > 0 ? contentDiff.newText.split(/\r?\n/).length : 0,
            removed:
              contentDiff.oldText.length > 0 ? contentDiff.oldText.split(/\r?\n/).length : 0,
          });
        }
      }
    }
  }

  const byPath = new Map<string, ChangedFile>();
  for (const file of collected) {
    const existing = byPath.get(file.path);
    if (existing === undefined) {
      byPath.set(file.path, file);
    } else {
      byPath.set(file.path, {
        path: file.path,
        added: file.added > 0 ? file.added : existing.added,
        removed: file.removed > 0 ? file.removed : existing.removed,
      });
    }
  }
  return [...byPath.values()];
}

/**
 * Text a tool update carries, as lines.
 *
 * For `execute` the leader sends two different payloads through the same
 * `content` field: the first update echoes the tool description, later ones
 * carry the command output. Only the ones that also report a `status` are
 * output; ignoring the rest keeps the terminal panel from printing the prompt.
 */
function parseOutput(update: SessionUpdate, toolKind: string | undefined): string[] {
  const parts: string[] = [];
  const executing = toolKind === "execute";
  if (executing && update.status === undefined) {
    return [];
  }
  if (Array.isArray(update.content)) {
    for (const block of update.content) {
      if (isRecord(block) && asString(block.type)?.toLowerCase() === "diff") {
        continue;
      }
      const text = contentText(block);
      if (text.length > 0) {
        parts.push(text);
      }
    }
  } else if (typeof update.content === "string" && update.content.length > 0) {
    parts.push(update.content);
  }

  if (parts.length === 0) {
    const rawOutput = update.rawOutput;
    if (typeof rawOutput === "string") {
      parts.push(rawOutput);
    } else if (isRecord(rawOutput)) {
      for (const key of ["stdout", "stderr", "output", "text"]) {
        const text = asString(rawOutput[key]);
        if (text !== undefined) {
          parts.push(text);
        }
      }
    }
  }

  const text = stripAnsi(parts.join("\n"));
  if (text.length === 0) {
    return [];
  }
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

export function parseToolUpdate(update: SessionUpdate): ParsedTool {
  const rawInput = recordOrParsed(update.rawInput);
  const id =
    firstString(update.toolCallId, update.tool_call_id) ??
    `tool-${Date.now().toString(36)}`;
  const title = firstString(update.title);
  const toolKind = inferToolKind(firstString(update.kind), title, rawInput);
  const filePath = firstString(rawInput.file_path, rawInput.filePath, rawInput.path);
  const command = firstString(rawInput.command, rawInput.cmd, rawInput.script);
  const locations = parseLocations(update, rawInput);
  const contentDiffs = diffsFromContent(update.content);
  const diff = parseDiff(update, rawInput, filePath);
  const changedFiles = parseChangedFiles(rawInput, filePath, diff, contentDiffs);
  const diffTotals = diffCounts(diff);
  const currentFile =
    changedFiles.find((file) => file.path === filePath) ??
    (changedFiles.length === 1 ? changedFiles[0] : undefined);
  const added =
    currentFile?.added ??
    firstNumber(rawInput.added, rawInput.additions) ??
    diffTotals.added;
  const removed =
    currentFile?.removed ??
    firstNumber(rawInput.removed, rawInput.deletions) ??
    diffTotals.removed;

  return {
    id,
    title,
    toolKind,
    status: normalizeToolStatus(update.status),
    filePath,
    command,
    locations,
    diff,
    changedFiles,
    hasStats:
      changedFiles.length > 0 ||
      firstNumber(rawInput.added, rawInput.additions, rawInput.removed, rawInput.deletions) !==
        undefined,
    added,
    removed,
    output: parseOutput(update, toolKind),
  };
}

/* ------------------------------------------------------------------ */
/* Plan / title / permission                                           */
/* ------------------------------------------------------------------ */

function normalizePlanStatus(value: unknown): PlanItem["status"] {
  const status = asString(value)?.toLowerCase();
  if (status === "completed" || status === "complete" || status === "done") {
    return "completed";
  }
  if (status === "in_progress" || status === "in-progress" || status === "running") {
    return "in_progress";
  }
  return "pending";
}

export function parsePlan(update: SessionUpdate): PlanItem[] | null {
  const raw = Array.isArray(update.entries)
    ? update.entries
    : Array.isArray(update.plan)
      ? update.plan
      : null;
  if (raw === null) {
    return null;
  }
  const plan: PlanItem[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const content = firstString(item.content, item.text, item.title);
    if (content === undefined) {
      continue;
    }
    plan.push({
      content,
      status: normalizePlanStatus(item.status),
      priority: asString(item.priority),
    });
  }
  return plan;
}

export function parseSessionTitle(update: SessionUpdate): string | undefined {
  const sessionInfo = isRecord(update.sessionInfo) ? update.sessionInfo : {};
  return firstString(update.title, sessionInfo.title);
}

export interface ParsedPermission {
  toolCallId?: string;
  toolName: string;
  title: string;
  description?: string;
  command?: string;
  options: PermissionOption[];
}

function parsePermissionOptions(value: unknown): PermissionOption[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const options: PermissionOption[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const optionId = firstString(item.optionId, item.option_id, item.id);
    if (optionId === undefined) {
      continue;
    }
    options.push({
      optionId,
      name: firstString(item.name, item.label, item.title) ?? optionId,
      kind: asString(item.kind),
    });
  }
  return options;
}

const FALLBACK_OPTIONS: PermissionOption[] = [
  { optionId: "deny", name: "Deny", kind: "reject_once" },
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
];

export function parsePermission(payload: unknown): ParsedPermission {
  const request = recordOrParsed(payload);
  const toolCall = recordOrParsed(request.toolCall);
  const rawInput = recordOrParsed(toolCall.rawInput);
  const toolCallId = firstString(
    request.toolCallId,
    request.tool_call_id,
    toolCall.toolCallId,
    toolCall.tool_call_id,
  );
  const toolName =
    firstString(request.toolName, request.tool_name, toolCall.kind, request.tool) ??
    "terminal";
  const title =
    firstString(request.title, toolCall.title) ?? "Allow this action?";
  const description = firstString(
    request.description,
    request.reason,
    request.message,
  );
  const command = firstString(
    request.command,
    rawInput.command,
    rawInput.cmd,
  );
  const parsedOptions = parsePermissionOptions(
    request.options ?? request.permissionOptions,
  );

  return {
    toolCallId,
    toolName,
    title,
    description,
    command,
    options: parsedOptions.length > 0 ? parsedOptions : FALLBACK_OPTIONS,
  };
}

/**
 * Pick the ACP option id matching a UI decision.
 *
 * The leader's option list cannot be indexed by `kind`: for a terminal call it
 * sends `enable-always-approve` ("Yes, and don't ask again for anything") and
 * `allow-once` ("Yes, proceed") with the *same* kind, `allow_once`. Taking the
 * first match would quietly turn the "Allow once" button into session-wide
 * always-approve, so the options are classified by name and id as well, and the
 * plain allow is preferred over the escalation.
 */
export function permissionOptionId(
  options: PermissionOption[],
  decision: "deny" | "always_allow" | "allow_once",
): string {
  const always = (option: PermissionOption) =>
    option.kind === "allow_always" ||
    /always|don'?t ask again|never ask/i.test(option.name) ||
    /always/i.test(option.optionId);
  const allow = (option: PermissionOption) =>
    option.kind === "allow_once" ||
    option.kind === "allow_always" ||
    /^(yes|allow|approve|accept)/i.test(option.name) ||
    /allow|approve/i.test(option.optionId);
  const deny = (option: PermissionOption) =>
    option.kind === "reject_once" ||
    option.kind === "reject_always" ||
    /^(no|deny|reject|never)/i.test(option.name) ||
    /reject|deny/i.test(option.optionId);

  if (decision === "deny") {
    const plain =
      options.find((option) => option.kind === "reject_once" && !/never/i.test(option.name)) ??
      options.find((option) => deny(option) && !/never/i.test(option.name)) ??
      options.find(deny);
    return plain?.optionId ?? "deny";
  }

  const allows = options.filter(allow);
  if (decision === "always_allow") {
    const escalation = allows.find(always) ?? allows[0];
    return escalation?.optionId ?? "allow_once";
  }

  const plain = allows.find((option) => !always(option));
  return plain?.optionId ?? allows[0]?.optionId ?? "allow_once";
}
