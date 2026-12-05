import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  ListChecks,
  Sparkles,
} from "./Icons";
import type { ModeOption, ModelOption } from "../lib/session";

/**
 * The composer's model chip. It reads the catalogue `session/new` returned and
 * switches through `session/setModel`; the leader broadcasts the change, so the
 * TUI and any other window stay in sync (see design/settings-panel.md).
 */
function ModelPicker({
  models,
  currentModelId,
  onSelect,
}: {
  models: ModelOption[];
  currentModelId: string | null;
  onSelect: (modelId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (
        rootRef.current !== null &&
        !rootRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const current =
    models.find((model) => model.modelId === currentModelId) ??
    (currentModelId === null
      ? undefined
      : { modelId: currentModelId, label: currentModelId });
  const label = current?.label ?? "model";

  return (
    <span className="model-picker" ref={rootRef}>
      <button
        type="button"
        className={"chip chip-model chip-button" + (open ? " chip-active" : "")}
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Switch model"
        disabled={models.length === 0}
      >
        <Sparkles size={10} />
        {label}
      </button>
      {open && models.length > 0 ? (
        <div className="model-menu" role="listbox" aria-label="Models">
          {models.map((model) => {
            const selected = model.modelId === currentModelId;
            return (
              <button
                key={model.modelId}
                type="button"
                role="option"
                aria-selected={selected}
                className={"model-row" + (selected ? " model-row--active" : "")}
                onClick={() => {
                  setOpen(false);
                  onSelect(model.modelId);
                }}
              >
                <span className="model-row-name">{model.label}</span>
                {model.description !== undefined ? (
                  <span className="model-row-note">{model.description}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </span>
  );
}

/**
 * The session-mode chip. `session/new` advertises `default`, `plan` and `ask`;
 * switching goes through `session/setMode` and comes back as
 * `current_mode_update`, so the chip always mirrors the leader's state.
 */
function ModePicker({
  modes,
  currentModeId,
  onSelect,
}: {
  modes: ModeOption[];
  currentModeId: string | null;
  onSelect: (modeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (
        rootRef.current !== null &&
        !rootRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const current = modes.find((mode) => mode.modeId === currentModeId);
  const label = current?.label ?? (currentModeId ?? "mode");
  const selected = currentModeId === "plan" || currentModeId === "ask";

  return (
    <span className="model-picker" ref={rootRef}>
      <button
        type="button"
        className={
          "chip chip-button" +
          (selected ? " chip-active" : "") +
          (open ? " chip-open" : "")
        }
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-pressed={selected}
        title="Session mode (Ctrl Shift P)"
        disabled={modes.length === 0}
      >
        <ListChecks size={10} />
        {label}
      </button>
      {open && modes.length > 0 ? (
        <div className="model-menu" role="listbox" aria-label="Session mode">
          {modes.map((mode) => {
            const active = mode.modeId === currentModeId;
            return (
              <button
                key={mode.modeId}
                type="button"
                role="option"
                aria-selected={active}
                className={"model-row" + (active ? " model-row--active" : "")}
                onClick={() => {
                  setOpen(false);
                  onSelect(mode.modeId);
                }}
              >
                <span className="model-row-name">{mode.label}</span>
                {mode.description !== undefined ? (
                  <span className="model-row-note">{mode.description}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </span>
  );
}

export function Composer({
  onSend,
  models = [],
  currentModelId = null,
  onSelectModel,
  modes = [],
  currentModeId = null,
  onSelectMode,
}: {
  onSend: (text: string) => Promise<void> | void;
  models?: ModelOption[];
  currentModelId?: string | null;
  onSelectModel?: (modelId: string) => void;
  modes?: ModeOption[];
  currentModeId?: string | null;
  onSelectMode?: (modeId: string) => void;
}) {
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const node = textareaRef.current;
    if (node === null) {
      return;
    }
    node.style.height = "0px";
    node.style.height = Math.min(140, Math.max(24, node.scrollHeight)) + "px";
  }, [text]);

  const send = () => {
    const value = text.trim();
    if (value.length === 0) {
      return;
    }
    setText("");
    void onSend(value);
  };

  const insertAt = () => {
    setText((previous) => previous + (previous.endsWith(" ") || previous.length === 0 ? "" : " ") + "@");
    textareaRef.current?.focus();
  };

  return (
    <div className="composer-area">
      <div className="composer">
        <textarea
          ref={textareaRef}
          className="composer-input"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              send();
            }
          }}
          placeholder="继续输入，或用 @ 引用文件…"
          rows={1}
          aria-label="Message"
        />

        <div className="composer-chips">
          <ModelPicker
            models={models}
            currentModelId={currentModelId}
            onSelect={(modelId) => onSelectModel?.(modelId)}
          />
          <button type="button" className="chip chip-button" onClick={insertAt}>
            <AtSign size={10} />
            files
          </button>
          <ModePicker
            modes={modes}
            currentModeId={currentModeId}
            onSelect={(modeId) => onSelectMode?.(modeId)}
          />
          <button
            type="button"
            className="send-button"
            onClick={send}
            disabled={text.trim().length === 0}
            aria-label="Send message"
            title="Send · Enter"
          >
            <ArrowUp size={14} />
          </button>
        </div>
      </div>
      <div className="composer-hint">
        Enter 发送 · Shift+Enter 换行 · Ctrl K 命令面板 · Ctrl Shift P 会话模式
      </div>
    </div>
  );
}
