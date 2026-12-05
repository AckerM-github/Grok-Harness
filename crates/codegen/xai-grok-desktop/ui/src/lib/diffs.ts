import type {
  ChangedFile,
  DiffLine,
  ThreadItem,
  ToolBlock,
} from "./session";

/* ------------------------------------------------------------------ */
/* A diff the panel can render                                         */
/* ------------------------------------------------------------------ */

/**
 * What the panel needs to know about one changed file.
 *
 * The ACP payload does not carry a file status: the session only keeps
 * `added`/`removed` counts per changed file and a flat `DiffLine[]` per tool
 * call. Both are reconstructed here instead of changing the session model:
 *
 * - status is inferred from the counters (only-additions -> added,
 *   only-deletions -> deleted, both -> modified);
 * - the unified-diff hunk headers, which `parse.ts` drops, are rebuilt from
 *   the per-line numbers (`DiffLine.line`). When the backend sends no numbers
 *   the rows still render, under a single `@@ diff @@` header.
 */
export type DiffFileStatus = "added" | "modified" | "deleted";

export interface DiffRow {
  kind: "add" | "del" | "ctx" | "hunk";
  text: string;
  /** Old-file line number, undefined on added lines. */
  oldNo?: number;
  /** New-file line number, undefined on deleted lines. */
  newNo?: number;
}

export interface DiffFile {
  path: string;
  status: DiffFileStatus;
  added: number;
  removed: number;
  lines: DiffRow[];
  /** True when the session had no structured diff payload for this path. */
  missing: boolean;
  /** Tool call the rows came from, when one could be matched. */
  toolId?: string;
}

/* ------------------------------------------------------------------ */
/* Line normalisation                                                  */
/* ------------------------------------------------------------------ */

/**
 * Drop the unified-diff marker from the text so the panel can draw its own
 * gutter: parse.ts keeps it for the inline tool card, which renders raw lines.
 */
function stripMarker(kind: DiffRow["kind"], text: string): string {
  if (kind === "add" && text.startsWith("+")) {
    return text.slice(1);
  }
  if (kind === "del" && text.startsWith("-")) {
    return text.slice(1);
  }
  if (kind === "ctx" && text.startsWith(" ")) {
    return text.slice(1);
  }
  return text;
}

function hunkLabel(hunk: {
  oldStart?: number;
  newStart?: number;
  rows: DiffRow[];
}): string {
  let oldCount = 0;
  let newCount = 0;
  for (const row of hunk.rows) {
    if (row.kind !== "add") {
      oldCount += 1;
    }
    if (row.kind !== "del") {
      newCount += 1;
    }
  }
  let oldStart = hunk.oldStart;
  let newStart = hunk.newStart;
  // Standard unified-diff spelling for whole-file additions/deletions.
  if (oldCount === 0 && newStart !== undefined && oldStart === newStart) {
    oldStart = 0;
  }
  if (newCount === 0 && oldStart !== undefined && newStart === oldStart) {
    newStart = 0;
  }
  if (oldStart === undefined && newStart === undefined) {
    return "@@ diff @@";
  }
  const range = (start: number | undefined, count: number) =>
    `${start === undefined ? "?" : start},${count}`;
  return `@@ -${range(oldStart, oldCount)} +${range(newStart, newCount)} @@`;
}

/**
 * Expand a flat `DiffLine[]` into panel rows, re-creating hunk headers.
 *
 * The line numbers that survived parsing are used as anchors: a jump in the
 * expected number starts a new hunk, and the old/new cursors reconstruct the
 * offsets well enough to label it. Text without numbers stays in one hunk.
 */
export function normalizeDiffLines(diff: DiffLine[]): DiffRow[] {
  interface Hunk {
    oldStart?: number;
    newStart?: number;
    rows: DiffRow[];
  }

  const hunks: Hunk[] = [];
  // Always allocated: flushing a hunk pushes it and starts a fresh one, which
  // keeps the row path non-nullable inside the loop.
  let current: Hunk = { rows: [] };
  let oldCursor: number | undefined;
  let newCursor: number | undefined;
  /** new - old offset at the previous hunk boundary. */
  let offset: number | undefined;

  const flush = () => {
    if (current.rows.length === 0) {
      return;
    }
    hunks.push(current);
    if (oldCursor !== undefined && newCursor !== undefined) {
      offset = newCursor - oldCursor;
    }
    current = { rows: [] };
  };

  const begin = (hint: number | undefined, kind: DiffRow["kind"]) => {
    let oldStart: number | undefined;
    let newStart: number | undefined;
    if (hint !== undefined) {
      if (kind === "del") {
        oldStart = hint;
        newStart = offset === undefined ? hint : hint + offset;
      } else {
        newStart = hint;
        oldStart = offset === undefined ? hint : hint - offset;
      }
    }
    current = { oldStart, newStart, rows: [] };
    oldCursor = oldStart;
    newCursor = newStart;
  };

  for (const line of diff) {
    const kind: DiffRow["kind"] = line.kind === "context" ? "ctx" : line.kind;
    const hint = line.line;
    const expected = kind === "del" ? oldCursor : newCursor;
    const split =
      current !== null &&
      expected !== undefined &&
      hint !== undefined &&
      hint !== expected;

    if (current.rows.length === 0 || split) {
      flush();
      begin(hint, kind);
    }

    const row: DiffRow = { kind, text: stripMarker(kind, line.text) };
    if (kind === "del") {
      const number = hint ?? oldCursor;
      row.oldNo = number;
      if (number !== undefined) {
        oldCursor = number + 1;
        if (newCursor === undefined) {
          newCursor = number;
        }
      }
    } else if (kind === "add") {
      const number = hint ?? newCursor;
      row.newNo = number;
      if (number !== undefined) {
        newCursor = number + 1;
        if (oldCursor === undefined) {
          oldCursor = number;
        }
      }
    } else {
      const newNumber = hint ?? newCursor;
      if (newNumber !== undefined) {
        const delta =
          oldCursor !== undefined && newCursor !== undefined
            ? newCursor - oldCursor
            : 0;
        row.newNo = newNumber;
        row.oldNo = newNumber - delta;
        oldCursor = row.oldNo + 1;
        newCursor = newNumber + 1;
      }
    }
    current.rows.push(row);
  }
  flush();

  const rows: DiffRow[] = [];
  for (const hunk of hunks) {
    rows.push({ kind: "hunk", text: hunkLabel(hunk) });
    rows.push(...hunk.rows);
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* File collection                                                     */
/* ------------------------------------------------------------------ */

export function diffStatusOf(added: number, removed: number): DiffFileStatus {
  if (added > 0 && removed === 0) {
    return "added";
  }
  if (removed > 0 && added === 0) {
    return "deleted";
  }
  return "modified";
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Best-known path of a tool call: raw input file first, then a location. */
function toolBlockPath(block: ToolBlock): string | undefined {
  return block.filePath ?? block.locations[0]?.path;
}

function collectToolBlocks(items: ThreadItem[]): ToolBlock[] {
  const blocks: ToolBlock[] = [];
  for (const item of items) {
    if (item.kind !== "assistant") {
      continue;
    }
    for (const block of item.blocks) {
      if (block.kind === "tool" && block.diff.length > 0) {
        blocks.push(block);
      }
    }
  }
  return blocks;
}

/** Find the latest tool call whose diff belongs to `path`. */
function matchDiffBlock(
  path: string,
  blocks: ToolBlock[],
): ToolBlock | undefined {
  const target = normalizePath(path);
  const buildPath = (block: ToolBlock): string | undefined => {
    const raw = toolBlockPath(block);
    return raw === undefined ? undefined : normalizePath(raw);
  };
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (buildPath(blocks[index]) === target) {
      return blocks[index];
    }
  }
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const candidate = buildPath(blocks[index]);
    if (candidate === undefined) {
      continue;
    }
    if (target.endsWith("/" + candidate) || candidate.endsWith("/" + target)) {
      return blocks[index];
    }
  }
  const base = target.slice(target.lastIndexOf("/") + 1);
  const byBase = blocks.filter((block) => {
    const candidate = buildPath(block);
    return (
      candidate !== undefined &&
      candidate.slice(candidate.lastIndexOf("/") + 1) === base
    );
  });
  return byBase.length === 1 ? byBase[0] : undefined;
}

/** One file view for a single tool card (the inline "expand diff" entry). */
export function diffFileFromTool(block: ToolBlock): DiffFile {
  const location = toolBlockPath(block);
  const path =
    location !== undefined && location.length > 0
      ? location
      : block.target.length > 0
        ? block.target
        : "diff";
  const lines = normalizeDiffLines(block.diff);
  return {
    path,
    status: diffStatusOf(block.added, block.removed),
    added: block.added,
    removed: block.removed,
    lines,
    missing: lines.length === 0,
    toolId: block.id,
  };
}

/**
 * Turn the session's changed-file list plus the per-tool diffs into the exact
 * list the panel navigates. Every changed file is kept - a file whose diff
 * payload never reached this window still gets an entry, flagged `missing`.
 */
export function collectDiffFiles(
  changedFiles: ChangedFile[],
  items: ThreadItem[],
): DiffFile[] {
  const blocks = collectToolBlocks(items);
  const files: DiffFile[] = [];
  const seen = new Set<string>();

  for (const changed of changedFiles) {
    const block = matchDiffBlock(changed.path, blocks);
    const lines = block === undefined ? [] : normalizeDiffLines(block.diff);
    const hasCounts = changed.added > 0 || changed.removed > 0;
    const added = hasCounts ? changed.added : (block?.added ?? 0);
    const removed = hasCounts ? changed.removed : (block?.removed ?? 0);
    files.push({
      path: changed.path,
      status: diffStatusOf(added, removed),
      added,
      removed,
      lines,
      missing: lines.length === 0,
      toolId: block?.id,
    });
    seen.add(normalizePath(changed.path));
  }

  for (const block of blocks) {
    const path = toolBlockPath(block);
    if (path === undefined || seen.has(normalizePath(path))) {
      continue;
    }
    files.push(diffFileFromTool(block));
    seen.add(normalizePath(path));
  }

  return files;
}
