import { useEffect, useRef, useState } from "react";
import { useI18n } from "../hooks/useI18n";
import { formatTokens } from "../lib/format";
import type { Translate } from "../lib/i18n";
import type { SessionRow } from "../lib/session";
import {
  Cpu,
  Folder,
  Gauge,
  GrokMark,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash,
} from "./Icons";

function shortPath(path: string | null, t: Translate): string {
  if (path === null || path.length === 0) {
    return t("rail.notSet");
  }
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Compact age, in the same voice as the mock: now / 5m / 3h / Tue / Dec 3. */
function ageLabel(ms: number | undefined, now: number, t: Translate): string {
  if (ms === undefined) {
    return "";
  }
  const delta = Math.max(0, now - ms);
  if (delta < MINUTE) {
    return t("rail.now");
  }
  if (delta < HOUR) {
    return `${Math.floor(delta / MINUTE)}m`;
  }
  if (delta < DAY) {
    return `${Math.floor(delta / HOUR)}h`;
  }
  const at = new Date(ms);
  if (delta < 7 * DAY) {
    return at.toLocaleDateString(undefined, { weekday: "short" });
  }
  return at.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type Group = { label: string; rows: SessionRow[] };

/** Bucket the roster into Today / Yesterday / Older, preserving leader order. */
function groupRows(rows: SessionRow[], now: number, t: Translate): Group[] {
  const today: SessionRow[] = [];
  const yesterday: SessionRow[] = [];
  const older: SessionRow[] = [];
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  for (const row of rows) {
    const at = row.lastChangeUnixMs;
    if (at === undefined) {
      older.push(row);
    } else if (at >= startOfToday.getTime()) {
      today.push(row);
    } else if (at >= startOfToday.getTime() - DAY) {
      yesterday.push(row);
    } else {
      older.push(row);
    }
  }
  return [
    { label: t("rail.today"), rows: today },
    { label: t("rail.yesterday"), rows: yesterday },
    { label: t("rail.older"), rows: older },
  ].filter((group) => group.rows.length > 0);
}

export function LeftRail({
  activeTitle,
  hasSession,
  currentSessionId,
  sessions,
  workspace,
  modelLabel,
  tokensUsed,
  onNewSession,
  onOpenSession,
  onRenameSession,
  onDeleteSession,
  onOpenSettings,
  onOpenWelcome,
}: {
  activeTitle: string;
  hasSession: boolean;
  currentSessionId: string | null;
  sessions: SessionRow[];
  workspace: string | null;
  modelLabel: string | null;
  tokensUsed: number | null;
  onNewSession: () => void;
  onOpenSession: (row: SessionRow) => void;
  onRenameSession: (
    sessionId: string,
    title: string,
    cwd?: string,
  ) => Promise<string | null>;
  onDeleteSession: (row: SessionRow) => Promise<string | null>;
  onOpenSettings: () => void;
  onOpenWelcome: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Escape unmounts the input, which also fires blur: remember that the
  // pending blur must not turn into a commit.
  const cancelledRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        target?.isContentEditable === true
      ) {
        return;
      }
      // Ctrl K belongs to the command palette; "/" is the quick filter.
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const beginRename = (row: SessionRow) => {
    setError(null);
    setConfirmingId(null);
    setEditingId(row.sessionId);
    setDraft(row.title ?? "");
    cancelledRef.current = false;
  };

  const commitRename = async (row: SessionRow) => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    const next = draft.trim();
    setEditingId(null);
    if (next.length === 0 || next === (row.title ?? "")) {
      return;
    }
    setBusyId(row.sessionId);
    const failure = await onRenameSession(
      row.sessionId,
      next,
      row.cwd.length > 0 ? row.cwd : undefined,
    );
    setBusyId(null);
    if (failure !== null) {
      setError(failure);
    }
  };

  const confirmDelete = async (row: SessionRow) => {
    setConfirmingId(null);
    setBusyId(row.sessionId);
    const failure = await onDeleteSession(row);
    setBusyId(null);
    if (failure !== null) {
      setError(failure);
    }
  };

  const now = Date.now();
  const normalized = query.trim().toLowerCase();
  // A session created seconds ago may not be in the roster snapshot yet, so the
  // active one is always rendered even when the leader has not listed it.
  const roster = [...sessions];
  if (
    hasSession &&
    currentSessionId !== null &&
    !roster.some((row) => row.sessionId === currentSessionId)
  ) {
    roster.unshift({
      sessionId: currentSessionId,
      title: activeTitle,
      cwd: workspace ?? "",
      activity: "working",
      lastChangeUnixMs: now,
      resident: true,
    });
  }
  const visible = roster.filter((row) => {
    if (normalized.length === 0) {
      return true;
    }
    const haystack = `${row.title ?? ""} ${row.cwd}`.toLowerCase();
    return haystack.includes(normalized);
  });
  const groups = groupRows(visible, now, t);

  return (
    <aside className="left-rail">
      <button
        type="button"
        className="rail-brand"
        onClick={onOpenWelcome}
        aria-label={t("titlebar.openWelcome")}
        title="grok desktop"
      >
        <span className="rail-logo" aria-hidden="true">
          <GrokMark size={22} />
        </span>
        <span className="rail-brand-text">
          <span className="rail-brand-name">grok build</span>
          <span className="rail-brand-sub">DESKTOP · 0.1.0</span>
        </span>
      </button>

      <button type="button" className="new-session" onClick={onNewSession}>
        <Plus size={13} />
        {t("rail.newSession")}
      </button>

      <div className="search-box">
        <Search size={12} />
        <input
          ref={searchRef}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("rail.search")}
          aria-label={t("rail.search")}
        />
        <kbd>/</kbd>
      </div>

      <div className="session-list">
        {groups.map((group) => (
          <div className="session-group" key={group.label}>
            <div className="session-group-label">{group.label}</div>
            {group.rows.map((row) => {
              const active = row.sessionId === currentSessionId;
              const editing = editingId === row.sessionId;
              const confirming = confirmingId === row.sessionId;
              const busy = busyId === row.sessionId;
              return (
                <div
                  key={row.sessionId}
                  data-session-id={row.sessionId}
                  className={`session-row${active ? " session-active" : ""}${busy ? " session-row-busy" : ""}`}
                >
                  {editing ? (
                    <input
                      className="session-rename"
                      value={draft}
                      autoFocus
                      onChange={(event) => setDraft(event.target.value)}
                      onBlur={() => void commitRename(row)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          event.currentTarget.blur();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          cancelledRef.current = true;
                          setEditingId(null);
                        }
                      }}
                      aria-label={t("rail.sessionTitle")}
                    />
                  ) : confirming ? (
                    <div className="session-confirm">
                      <span className="session-confirm-text">
                        {t("rail.deleteConfirm")}
                      </span>
                      <button
                        type="button"
                        className="session-confirm-yes"
                        onClick={() => void confirmDelete(row)}
                      >
                        {t("rail.delete")}
                      </button>
                      <button
                        type="button"
                        className="session-confirm-no"
                        onClick={() => setConfirmingId(null)}
                      >
                        {t("rail.cancel")}
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="session-open"
                        onClick={() => onOpenSession(row)}
                        onDoubleClick={() => beginRename(row)}
                        title={`${row.title ?? row.sessionId}\n${row.cwd}`}
                      >
                        <span
                          className={`session-dot${row.activity === "working" ? " session-dot-busy" : ""}`}
                        />
                        <span className="session-title">
                          {row.title ?? row.sessionId}
                        </span>
                        <span className="session-time">
                          {busy ? "…" : active ? t("rail.now") : ageLabel(row.lastChangeUnixMs, now, t)}
                        </span>
                      </button>
                      <span className="session-actions">
                        <button
                          type="button"
                          className="session-action"
                          onClick={() => beginRename(row)}
                          title={t("rail.rename")}
                          aria-label={`${t("rail.rename")}: ${row.title ?? row.sessionId}`}
                        >
                          <Pencil size={11} />
                        </button>
                        <button
                          type="button"
                          className="session-action session-action-danger"
                          onClick={() => {
                            setError(null);
                            setEditingId(null);
                            setConfirmingId(row.sessionId);
                          }}
                          title={t("rail.deleteSession")}
                          aria-label={`${t("rail.deleteSession")}: ${row.title ?? row.sessionId}`}
                        >
                          <Trash size={11} />
                        </button>
                      </span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {groups.length === 0 && normalized.length > 0 ? (
          <div className="session-empty">{t("rail.noMatch", { query })}</div>
        ) : null}
        {groups.length === 0 && normalized.length === 0 ? (
          <div className="session-empty">{t("rail.empty")}</div>
        ) : null}
        {error !== null ? (
          <div className="session-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>

      <div className="rail-footer">
        <div className="rail-stat">
          <Folder size={12} />
          <span className="rail-stat-label">{t("rail.workspace")}</span>
          <span className="rail-stat-value" title={workspace ?? undefined}>
            {shortPath(workspace, t)}
          </span>
        </div>
        <div className="rail-stat">
          <Cpu size={12} />
          <span className="rail-stat-label">{t("rail.model")}</span>
          <span className="rail-stat-value rail-stat-accent">
            {modelLabel ?? "-"}
          </span>
        </div>
        <div className="rail-stat">
          <Gauge size={12} />
          <span className="rail-stat-label">{t("rail.tokens")}</span>
          <span className="rail-stat-value">
            {tokensUsed === null ? "-" : formatTokens(tokensUsed)}
          </span>
        </div>
        <button
          type="button"
          className="rail-settings"
          onClick={onOpenSettings}
          title={`${t("rail.settings")} (Ctrl+,)`}
        >
          <Settings size={12} />
          <span>{t("rail.settings")}</span>
          <kbd>Ctrl ,</kbd>
        </button>
      </div>
    </aside>
  );
}
