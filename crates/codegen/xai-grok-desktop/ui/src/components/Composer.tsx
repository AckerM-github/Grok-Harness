import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  FileIcon,
  Gauge,
  ListChecks,
  Sparkles,
  X,
} from "./Icons";
import { useI18n } from "../hooks/useI18n";
import { getBridge } from "../lib/bridge";
import type { FileHit, PromptImage } from "../lib/bridge";
import type {
  CommandOption,
  EffortOption,
  ModeOption,
  ModelOption,
} from "../lib/session";

/** Delay before asking the backend for matches; keystrokes are cheap, walks are not. */
const FILE_SEARCH_DEBOUNCE_MS = 130;

/** Pasted screenshots are usually small; anything larger is a mistake. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

interface Attachment extends PromptImage {
  id: string;
  name: string;
  /** Object URL / data URL used for the thumbnail only. */
  preview: string;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

interface PickerState {
  /** Index of the `@` that opened the picker. */
  at: number;
  /** Caret position when the picker opened; the query is `text[at+1..caret]`. */
  caret: number;
  query: string;
}

/**
 * Find the `@` token that should open the file picker.
 *
 * Only an unbroken run of non-space characters counts, so "mail me @ home"
 * never triggers a search and a completed reference ("@src/main.rs ") closes
 * the picker on the trailing space.
 */
function detectPicker(value: string, caret: number): PickerState | null {
  const at = value.lastIndexOf("@", Math.max(0, caret - 1));
  if (at < 0) {
    return null;
  }
  const query = value.slice(at + 1, caret);
  if (/[\s\n]/.test(query)) {
    return null;
  }
  return { at, caret, query };
}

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
  const { t } = useI18n();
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
  const label = current?.label ?? t("composer.modelFallback");

  return (
    <span className="model-picker" ref={rootRef}>
      <button
        type="button"
        className={"chip chip-model chip-button" + (open ? " chip-active" : "")}
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={t("composer.switchModel")}
        disabled={models.length === 0}
      >
        <Sparkles size={10} />
        {label}
      </button>
      {open && models.length > 0 ? (
        <div className="model-menu" role="listbox" aria-label={t("composer.models")}>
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

  const { t } = useI18n();
  const current = modes.find((mode) => mode.modeId === currentModeId);
  const label = current?.label ?? (currentModeId ?? t("composer.sessionModeList"));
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
        title={t("composer.sessionMode")}
        disabled={modes.length === 0}
      >
        <ListChecks size={10} />
        {label}
      </button>
      {open && modes.length > 0 ? (
        <div className="model-menu" role="listbox" aria-label={t("composer.sessionModeList")}>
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

/**
 * The reasoning-effort chip. The leader publishes the menu as the
 * `reasoning_effort` config option and republishes the whole list through
 * `config_option_update` after every change (and after a model switch, because
 * the menu depends on the model). Models without effort support publish no
 * select at all, so the chip simply stays out of the composer.
 */
function EffortPicker({
  efforts,
  currentEffort,
  onSelect,
}: {
  efforts: EffortOption[];
  currentEffort: string | null;
  onSelect: (value: string) => void;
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

  const { t } = useI18n();
  if (efforts.length === 0) {
    return null;
  }

  const current = efforts.find((effort) => effort.value === currentEffort);
  const label = current?.label ?? (currentEffort ?? t("composer.effort"));

  return (
    <span className="model-picker" ref={rootRef}>
      <button
        type="button"
        className={"chip chip-button" + (open ? " chip-open" : "")}
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={t("composer.effort")}
      >
        <Gauge size={10} />
        {label}
      </button>
      {open ? (
        <div className="model-menu" role="listbox" aria-label={t("composer.effort")}>
          {efforts.map((effort) => {
            const active = effort.value === currentEffort;
            return (
              <button
                key={effort.value}
                type="button"
                role="option"
                aria-selected={active}
                className={"model-row" + (active ? " model-row--active" : "")}
                onClick={() => {
                  setOpen(false);
                  onSelect(effort.value);
                }}
              >
                <span className="model-row-name">{effort.label}</span>
                {effort.description !== undefined ? (
                  <span className="model-row-note">{effort.description}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </span>
  );
}

/** Directory part of a workspace-relative path ("src/main.rs" → "src"). */
function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

export function Composer({
  onSend,
  models = [],
  currentModelId = null,
  onSelectModel,
  modes = [],
  currentModeId = null,
  onSelectMode,
  efforts = [],
  currentEffort = null,
  onSelectEffort,
  commands = [],
}: {
  onSend: (text: string, images?: PromptImage[]) => Promise<void> | void;
  models?: ModelOption[];
  currentModelId?: string | null;
  onSelectModel?: (modelId: string) => void;
  modes?: ModeOption[];
  currentModeId?: string | null;
  onSelectMode?: (modeId: string) => void;
  efforts?: EffortOption[];
  currentEffort?: string | null;
  onSelectEffort?: (value: string) => void;
  commands?: CommandOption[];
}) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [hits, setHits] = useState<FileHit[]>([]);
  const [active, setActive] = useState(0);
  const [searching, setSearching] = useState(false);
  const [slashActive, setSlashActive] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);

  // Slash commands: only while the draft is a single "/token", so a message
  // that merely starts with "/" and continues on the next line still sends.
  const slashQuery =
    text.startsWith("/") && !/\s/.test(text) ? text.slice(1) : null;
  const slashMatches =
    slashQuery === null
      ? []
      : commands.filter((command) =>
          command.name.toLowerCase().startsWith(slashQuery.toLowerCase()),
        );
  const showSlash =
    picker === null && slashQuery !== null && !slashDismissed && commands.length > 0;
  const slashIndex = Math.min(slashActive, Math.max(0, slashMatches.length - 1));

  useEffect(() => {
    const node = textareaRef.current;
    if (node === null) {
      return;
    }
    node.style.height = "0px";
    node.style.height = Math.min(140, Math.max(24, node.scrollHeight)) + "px";
  }, [text]);

  // Debounced workspace search; a stale response is discarded by comparing the
  // query that produced it with the one still on screen.
  useEffect(() => {
    if (picker === null) {
      return;
    }
    const query = picker.query;
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void getBridge()
        .searchFiles(query)
        .then((found) => {
          if (cancelled) {
            return;
          }
          setHits(found);
          setActive(0);
          setSearching(false);
        })
        .catch(() => {
          if (!cancelled) {
            setHits([]);
            setSearching(false);
          }
        });
    }, FILE_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [picker]);

  useEffect(() => {
    if (picker === null) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (
        composerRef.current !== null &&
        !composerRef.current.contains(event.target as Node)
      ) {
        setPicker(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [picker]);

  // A new prefix invalidates both the dismissal and the highlighted row.
  useEffect(() => {
    setSlashDismissed(false);
    setSlashActive(0);
  }, [slashQuery]);

  const addImages = async (files: File[]) => {
    setAttachError(null);
    for (const file of files) {
      if (!file.type.startsWith("image/")) {
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setAttachError(t("composer.imageTooLarge"));
        continue;
      }
      try {
        const dataUrl = await readAsDataUrl(file);
        const comma = dataUrl.indexOf(",");
        if (comma < 0) {
          continue;
        }
        const image: Attachment = {
          id: crypto.randomUUID(),
          name: file.name || "pasted image",
          mimeType: file.type,
          data: dataUrl.slice(comma + 1),
          preview: dataUrl,
        };
        setAttachments((current) => [...current, image]);
      } catch {
        setAttachError(t("composer.imageUnreadable"));
      }
    }
  };

  const send = () => {
    const value = text.trim();
    if (value.length === 0 && attachments.length === 0) {
      return;
    }
    const images =
      attachments.length === 0
        ? undefined
        : attachments.map(({ mimeType, data }) => ({ mimeType, data }));
    setPicker(null);
    setText("");
    setAttachments([]);
    setAttachError(null);
    void onSend(value, images);
  };

  const selectFile = (hit: FileHit) => {
    if (picker === null) {
      return;
    }
    const before = text.slice(0, picker.at);
    const after = text.slice(picker.caret);
    const next = before + "@" + hit.path + " " + after;
    const caret = before.length + hit.path.length + 2;
    setText(next);
    setPicker(null);
    // Restore focus and place the caret after the inserted reference on the
    // next frame, once React has written the new value into the textarea.
    window.requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (node !== null) {
        node.focus();
        node.setSelectionRange(caret, caret);
      }
    });
  };

  const selectCommand = (command: CommandOption) => {
    const next = "/" + command.name + " ";
    setText(next);
    setSlashDismissed(false);
    setSlashActive(0);
    window.requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (node !== null) {
        node.focus();
        node.setSelectionRange(next.length, next.length);
      }
    });
  };

  const insertAt = () => {
    const node = textareaRef.current;
    const value = text;
    const separator = value.endsWith(" ") || value.length === 0 ? "" : " ";
    const next = value + separator + "@";
    const at = value.length + separator.length;
    setText(next);
    window.requestAnimationFrame(() => {
      if (node !== null) {
        node.focus();
        const caret = next.length;
        node.setSelectionRange(caret, caret);
        setPicker({ at, caret, query: "" });
      }
    });
  };

  return (
    <div className="composer-area">
      <div className="composer" ref={composerRef}>
        {attachments.length > 0 || attachError !== null ? (
          <div className="attachment-strip">
            {attachments.map((attachment) => (
              <figure className="attachment" key={attachment.id}>
                <img src={attachment.preview} alt={attachment.name} />
                <button
                  type="button"
                  className="attachment-remove"
                  aria-label={t("composer.removeImage", { name: attachment.name })}
                  onClick={() =>
                    setAttachments((current) =>
                      current.filter((item) => item.id !== attachment.id),
                    )
                  }
                >
                  <X size={9} />
                </button>
              </figure>
            ))}
            {attachError !== null ? (
              <p className="attachment-error">{attachError}</p>
            ) : null}
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          className="composer-input"
          value={text}
          onChange={(event) => {
            const value = event.target.value;
            setText(value);
            setSlashDismissed(false);
            setPicker(detectPicker(value, event.target.selectionStart ?? value.length));
          }}
          onKeyUp={(event) => {
            if (
              event.key !== "ArrowLeft" &&
              event.key !== "ArrowRight" &&
              event.key !== "Home" &&
              event.key !== "End"
            ) {
              return;
            }
            const node = event.currentTarget;
            const caret = node.selectionStart ?? node.value.length;
            setPicker(detectPicker(node.value, caret));
          }}
          onKeyDown={(event) => {
            if (picker !== null) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                if (hits.length > 0) {
                  event.preventDefault();
                  const delta = event.key === "ArrowDown" ? 1 : -1;
                  setActive((current) => (current + delta + hits.length) % hits.length);
                }
                return;
              }
              if ((event.key === "Enter" || event.key === "Tab") && hits.length > 0) {
                event.preventDefault();
                selectFile(hits[Math.min(active, hits.length - 1)]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setPicker(null);
                return;
              }
            }
            if (showSlash) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                if (slashMatches.length > 0) {
                  event.preventDefault();
                  const delta = event.key === "ArrowDown" ? 1 : -1;
                  setSlashActive(
                    (current) =>
                      (current + delta + slashMatches.length) % slashMatches.length,
                  );
                }
                return;
              }
              if (
                (event.key === "Enter" || event.key === "Tab") &&
                slashMatches.length > 0
              ) {
                event.preventDefault();
                selectCommand(slashMatches[slashIndex]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setSlashDismissed(true);
                return;
              }
            }
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              send();
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files).filter((file) =>
              file.type.startsWith("image/"),
            );
            if (files.length === 0) {
              return;
            }
            // Keep the image out of the textarea and attach it instead.
            event.preventDefault();
            void addImages(files);
          }}
          placeholder={t("composer.placeholder")}
          rows={1}
          aria-label={t("composer.message")}
        />

        {showSlash ? (
          <div className="file-picker" role="listbox" aria-label={t("composer.slashCommands")}>
            {slashMatches.length === 0 ? (
              <p className="file-picker-empty">{t("composer.noMatchingCommand")}</p>
            ) : (
              slashMatches.map((command, index) => (
                <button
                  key={command.name}
                  type="button"
                  role="option"
                  aria-selected={index === slashIndex}
                  className={
                    "file-row" + (index === slashIndex ? " file-row--active" : "")
                  }
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectCommand(command)}
                  title={command.description}
                >
                  <span className="file-row-name">/{command.name}</span>
                  <span className="file-row-dir">
                    {command.hint ?? command.description ?? ""}
                  </span>
                </button>
              ))
            )}
          </div>
        ) : null}

        {picker !== null ? (
          <div className="file-picker" role="listbox" aria-label={t("composer.workspaceFiles")}>
            {hits.length === 0 ? (
              <p className="file-picker-empty">
                {searching ? t("composer.searching") : t("composer.noMatchingFile")}
              </p>
            ) : (
              hits.map((hit, index) => (
                <button
                  key={hit.path}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  className={"file-row" + (index === active ? " file-row--active" : "")}
                  // Keep focus in the textarea: without this the click blurs the
                  // composer and the inserted caret lands in the wrong place.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectFile(hit)}
                  title={hit.path}
                >
                  <FileIcon size={11} />
                  <span className="file-row-name">{hit.name}</span>
                  <span className="file-row-dir">{dirOf(hit.path)}</span>
                </button>
              ))
            )}
          </div>
        ) : null}

        <div className="composer-chips">
          <ModelPicker
            models={models}
            currentModelId={currentModelId}
            onSelect={(modelId) => onSelectModel?.(modelId)}
          />
          <EffortPicker
            efforts={efforts}
            currentEffort={currentEffort}
            onSelect={(value) => onSelectEffort?.(value)}
          />
          <button type="button" className="chip chip-button" onClick={insertAt}>
            <AtSign size={10} />
            {t("composer.files")}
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
            disabled={text.trim().length === 0 && attachments.length === 0}
            aria-label={t("composer.send")}
            title={t("composer.sendTitle")}
          >
            <ArrowUp size={14} />
          </button>
        </div>
      </div>
      <div className="composer-hint">{t("composer.hint")}</div>
    </div>
  );
}
