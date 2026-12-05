import { useEffect, useMemo, useRef, useState } from "react";
import {
  ListChecks,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Stop,
} from "./Icons";
import type { CommandOption, ModeOption } from "../lib/session";

/**
 * Ctrl K command palette.
 *
 * Every row is real: the slash commands come from the leader's
 * available_commands_update, the modes from session/new (default / plan / ask),
 * and the actions map onto commands the shell already exposes. Nothing here is
 * a placeholder from the design mock.
 */
export interface PaletteItem {
  id: string;
  group: "commands" | "modes" | "actions";
  label: string;
  detail?: string;
  hint?: string;
  icon: "command" | "mode" | "action";
  run: () => void;
}

export function CommandPalette({
  open,
  focus,
  commands,
  modes,
  currentModeId,
  hasSession,
  running,
  onRunCommand,
  onSelectMode,
  onNewSession,
  onOpenSettings,
  onStop,
  onClose,
}: {
  open: boolean;
  focus: "all" | "modes";
  commands: CommandOption[];
  modes: ModeOption[];
  currentModeId: string | null;
  hasSession: boolean;
  running: boolean;
  onRunCommand: (name: string) => void;
  onSelectMode: (modeId: string) => void;
  onNewSession: () => void;
  onOpenSettings: () => void;
  onStop: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setQuery("");
    setIndex(0);
    // Focus after the overlay paints so the caret lands in the input.
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, focus]);

  const items = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      {
        id: "action:new-session",
        group: "actions",
        label: "New session",
        detail: "Start a fresh ACP session in the current workspace",
        hint: "Enter",
        icon: "action",
        run: onNewSession,
      },
      {
        id: "action:settings",
        group: "actions",
        label: "Settings",
        detail: "Workspace, models and config.toml",
        hint: "Ctrl ,",
        icon: "action",
        run: onOpenSettings,
      },
    ];
    if (running) {
      actions.push({
        id: "action:stop",
        group: "actions",
        label: "Stop the running turn",
        detail: "Send session/cancel",
        hint: "Esc",
        icon: "action",
        run: onStop,
      });
    }
    const modeRows: PaletteItem[] = modes.map((mode) => ({
      id: "mode:" + mode.modeId,
      group: "modes" as const,
      label: mode.label,
      detail:
        mode.description ??
        (mode.modeId === currentModeId ? "current session mode" : undefined),
      hint: mode.modeId === currentModeId ? "current" : undefined,
      icon: "mode" as const,
      run: () => onSelectMode(mode.modeId),
    }));
    const commandRows: PaletteItem[] = commands.map((command) => ({
      id: "command:" + command.name,
      group: "commands" as const,
      label: command.label,
      detail: command.description,
      hint: command.hint,
      icon: "command" as const,
      run: () => onRunCommand(command.name),
    }));
    return [...commandRows, ...modeRows, ...actions];
  }, [
    commands,
    modes,
    currentModeId,
    running,
    onRunCommand,
    onSelectMode,
    onNewSession,
    onOpenSettings,
    onStop,
  ]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase().replace(/^\//, "");
    const scoped =
      focus === "modes" ? items.filter((item) => item.group === "modes") : items;
    if (needle.length === 0) {
      return scoped;
    }
    return scoped.filter((item) => {
      const haystack =
        item.label + " " + (item.detail ?? "") + " " + item.group;
      return haystack.toLowerCase().includes(needle);
    });
  }, [items, query, focus]);

  useEffect(() => {
    setIndex((value) => (value >= visible.length ? 0 : value));
  }, [visible.length]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const node = listRef.current?.querySelector<HTMLElement>(
      '[data-active="true"]',
    );
    node?.scrollIntoView({ block: "nearest" });
  }, [index, open, visible.length]);

  if (!open) {
    return null;
  }

  const groups: Array<{ key: PaletteItem["group"]; title: string }> = [
    { key: "commands", title: "COMMANDS" },
    { key: "modes", title: "SESSION MODE" },
    { key: "actions", title: "ACTIONS" },
  ];

  let rowIndex = -1;

  return (
    <div
      className="palette-overlay"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
      >
        <div className="palette-search">
          <Search size={13} />
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={
              hasSession
                ? "Search commands, modes and actions…"
                : "Start a session to load slash commands…"
            }
            aria-label="Search commands"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
                return;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setIndex((value) =>
                  visible.length === 0 ? 0 : (value + 1) % visible.length,
                );
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setIndex((value) =>
                  visible.length === 0
                    ? 0
                    : (value - 1 + visible.length) % visible.length,
                );
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                const item = visible[index];
                if (item !== undefined) {
                  onClose();
                  item.run();
                }
              }
            }}
          />
          <kbd className="palette-esc">ESC</kbd>
        </div>

        <div className="palette-list" ref={listRef} role="listbox">
          {visible.length === 0 ? (
            <p className="palette-empty">No matching command.</p>
          ) : (
            groups.map((group) => {
              const rows = visible.filter((item) => item.group === group.key);
              if (rows.length === 0) {
                return null;
              }
              return (
                <div className="palette-group" key={group.key}>
                  <p className="palette-group-label">{group.title}</p>
                  {rows.map((item) => {
                    rowIndex += 1;
                    const active = rowIndex === index;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        data-active={active ? "true" : "false"}
                        className={
                          "palette-row" + (active ? " palette-row--active" : "")
                        }
                        onPointerEnter={() => setIndex(rowIndex)}
                        onClick={() => {
                          onClose();
                          item.run();
                        }}
                      >
                        <span className="palette-row-icon" aria-hidden="true">
                          {item.icon === "command" ? (
                            <Sparkles size={11} />
                          ) : item.icon === "mode" ? (
                            <ListChecks size={11} />
                          ) : item.label === "New session" ? (
                            <Plus size={11} />
                          ) : item.label === "Settings" ? (
                            <SettingsIcon size={11} />
                          ) : (
                            <Stop size={11} />
                          )}
                        </span>
                        <span className="palette-row-label">{item.label}</span>
                        {item.detail !== undefined ? (
                          <span className="palette-row-detail">
                            — {item.detail}
                          </span>
                        ) : null}
                        {item.hint !== undefined ? (
                          <span className="palette-row-hint">{item.hint}</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="palette-footer">
          <span>Up / Down 导航</span>
          <span>Enter 执行</span>
          <span>Esc 关闭</span>
          <span className="palette-footer-brand">Ctrl K</span>
        </div>
      </div>
    </div>
  );
}
