import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DiffFile } from "../lib/diffs";
import { FileIcon, X } from "./Icons";
import "../styles/diff-panel.css";

const STATUS_LABEL: Record<DiffFile["status"], string> = {
  added: "added",
  modified: "modified",
  deleted: "deleted",
};

function clampIndex(index: number, length: number): number {
  if (length === 0) {
    return 0;
  }
  if (index < 0) {
    return 0;
  }
  if (index >= length) {
    return length - 1;
  }
  return index;
}

/**
 * Full-screen unified-diff viewer shared by the Inspector list and the tool
 * cards. It renders through a portal so the fixed overlay is not clipped by
 * the scrolling panels, and it owns keyboard navigation (Esc / j / k).
 */
export function DiffPanel({
  files,
  initialIndex = 0,
  onClose,
}: {
  files: DiffFile[];
  initialIndex?: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(() =>
    clampIndex(initialIndex, files.length),
  );
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // The session keeps streaming while the panel is open; keep the cursor in
  // range when files are appended or the list is replaced.
  useEffect(() => {
    setIndex((current) => clampIndex(current, files.length));
  }, [files.length]);

  const go = useCallback(
    (step: number) => {
      setIndex((current) => {
        if (files.length === 0) {
          return 0;
        }
        return (current + step + files.length) % files.length;
      });
    },
    [files.length],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (files.length < 2) {
        return;
      }
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        go(1);
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        go(-1);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [files.length, go, onClose]);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    if (bodyRef.current !== null) {
      bodyRef.current.scrollTop = 0;
    }
  }, [index]);

  const file = files[clampIndex(index, files.length)];
  if (file === undefined) {
    return null;
  }
  const empty = file.lines.length === 0;
  const hunks = file.lines.filter((row) => row.kind === "hunk").length;

  return createPortal(
    <div
      className="diff-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="diff-panel"
        role="dialog"
        aria-modal="true"
        aria-label={"Diff for " + file.path}
        tabIndex={-1}
        ref={panelRef}
      >
        <header className="diff-head">
          <div className="diff-head-file">
            <FileIcon size={12} />
            <span className="diff-path" title={file.path}>
              {file.path}
            </span>
            <span className={"diff-badge diff-badge-" + file.status}>
              {STATUS_LABEL[file.status]}
            </span>
            <span className="diff-stats">
              {file.added > 0 ? (
                <span className="stat-add">+{file.added}</span>
              ) : null}
              {file.removed > 0 ? (
                <span className="stat-del">-{file.removed}</span>
              ) : null}
            </span>
          </div>
          <div className="diff-head-nav">
            <span className="diff-position">
              {index + 1} / {files.length}
            </span>
            <button
              type="button"
              className="diff-nav"
              onClick={() => go(-1)}
              disabled={files.length < 2}
              title="Previous file (k)"
              aria-label="Previous file"
            >
              ↑
            </button>
            <button
              type="button"
              className="diff-nav"
              onClick={() => go(1)}
              disabled={files.length < 2}
              title="Next file (j)"
              aria-label="Next file"
            >
              ↓
            </button>
            <button
              type="button"
              className="diff-close"
              onClick={onClose}
              title="Close (Esc)"
              aria-label="Close diff"
            >
              <X size={13} />
            </button>
          </div>
        </header>

        <div className="diff-body" ref={bodyRef}>
          {empty ? (
            <div className="diff-empty">
              {file.missing
                ? "No diff payload was captured for this file. The session reported it as changed, but the tool update that touched it carried no diff lines."
                : "This diff is empty."}
            </div>
          ) : (
            <div className="diff-lines">
              {file.lines.map((row, rowIndex) =>
                row.kind === "hunk" ? (
                  <div className="diff-line diff-line-hunk" key={rowIndex}>
                    {row.text}
                  </div>
                ) : (
                  <div
                    className={"diff-line diff-line-" + row.kind}
                    key={rowIndex}
                  >
                    <span className="diff-no">{row.oldNo ?? ""}</span>
                    <span className="diff-no">{row.newNo ?? ""}</span>
                    <span className="diff-marker" aria-hidden="true">
                      {row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
                    </span>
                    <span className="diff-code">
                      {row.text.length > 0 ? row.text : " "}
                    </span>
                  </div>
                ),
              )}
            </div>
          )}
        </div>

        <footer className="diff-foot">
          <span>
            {files.length > 1
              ? "j / k or ↑ / ↓ switch files · Esc closes"
              : "Esc closes"}
          </span>
          <span>{empty ? "no payload" : hunks + (hunks === 1 ? " hunk" : " hunks")}</span>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
