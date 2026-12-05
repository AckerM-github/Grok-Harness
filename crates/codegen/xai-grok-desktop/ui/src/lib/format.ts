export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 14:32 in the user's local clock. */
export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 00:42 — used by the "Waiting for approval" pill. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

/** 0.4s / 2.4s / 12s — tool durations. */
export function formatDuration(ms: number): string {
  if (ms < 1000) {
    return `${Math.max(1, Math.round(ms))}ms`;
  }
  const seconds = ms / 1000;
  return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
}

/** 12.4k / 32k — token counters. */
export function formatTokens(value: number): string {
  if (value < 1000) {
    return String(value);
  }
  const thousands = value / 1000;
  const rounded = thousands < 100 ? thousands.toFixed(1) : String(Math.round(thousands));
  return `${rounded.replace(/\.0$/, "")}k`;
}

export function basename(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const cut = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  return cut >= 0 ? normalized.slice(cut + 1) : normalized;
}

export function capitalize(value: string): string {
  return value.length === 0 ? value : value[0].toUpperCase() + value.slice(1);
}
