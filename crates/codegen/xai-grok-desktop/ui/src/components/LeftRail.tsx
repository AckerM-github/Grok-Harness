import { useEffect, useRef, useState } from "react";
import { formatTokens } from "../lib/format";
import { Cpu, Folder, Gauge, Plus, Search, Settings, Sparkles } from "./Icons";

function shortPath(path: string | null): string {
  if (path === null || path.length === 0) {
    return "not set";
  }
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

export function LeftRail({
  activeTitle,
  hasSession,
  workspace,
  modelLabel,
  tokensUsed,
  onNewSession,
  onOpenSettings,
  onOpenWelcome,
}: {
  activeTitle: string;
  hasSession: boolean;
  workspace: string | null;
  modelLabel: string | null;
  tokensUsed: number | null;
  onNewSession: () => void;
  onOpenSettings: () => void;
  onOpenWelcome: () => void;
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Only the active session is known to the desktop today: the leader keeps the
  // full list, but listing it needs a new ACP call. Showing invented history
  // would be worse than showing one real row.
  const normalized = query.trim().toLowerCase();
  const matches =
    hasSession && activeTitle.toLowerCase().includes(normalized);

  return (
    <aside className="left-rail">
      <button
        type="button"
        className="rail-brand"
        onClick={onOpenWelcome}
        aria-label="Open the grok welcome screen"
        title="grok desktop"
      >
        <span className="rail-logo" aria-hidden="true">
          <Sparkles size={16} />
        </span>
        <span className="rail-brand-text">
          <span className="rail-brand-name">grok build</span>
          <span className="rail-brand-sub">DESKTOP · 0.1.0</span>
        </span>
      </button>

      <button type="button" className="new-session" onClick={onNewSession}>
        <Plus size={13} />
        New session
      </button>

      <div className="search-box">
        <Search size={12} />
        <input
          ref={searchRef}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search sessions"
          aria-label="Search sessions"
        />
        <kbd>Ctrl K</kbd>
      </div>

      <div className="session-list">
        {matches ? (
          <div className="session-group">
            <div className="session-group-label">Current</div>
            <div className="session-row session-active">
              <span className="session-dot" />
              <span className="session-title" title={activeTitle}>
                {activeTitle}
              </span>
              <span className="session-time">now</span>
            </div>
          </div>
        ) : null}
        {hasSession && !matches ? (
          <div className="session-empty">No sessions match “{query}”.</div>
        ) : null}
        {!hasSession ? (
          <div className="session-empty">No session yet - start one above.</div>
        ) : null}
      </div>

      <div className="rail-footer">
        <div className="rail-stat">
          <Folder size={12} />
          <span className="rail-stat-label">WORKSPACE</span>
          <span className="rail-stat-value" title={workspace ?? undefined}>
            {shortPath(workspace)}
          </span>
        </div>
        <div className="rail-stat">
          <Cpu size={12} />
          <span className="rail-stat-label">MODEL</span>
          <span className="rail-stat-value rail-stat-accent">
            {modelLabel ?? "-"}
          </span>
        </div>
        <div className="rail-stat">
          <Gauge size={12} />
          <span className="rail-stat-label">TOKENS</span>
          <span className="rail-stat-value">
            {tokensUsed === null ? "-" : formatTokens(tokensUsed)}
          </span>
        </div>
        <button
          type="button"
          className="rail-settings"
          onClick={onOpenSettings}
          title="Settings (Ctrl+,)"
        >
          <Settings size={12} />
          <span>Settings</span>
          <kbd>Ctrl ,</kbd>
        </button>
      </div>
    </aside>
  );
}
