import { useState } from "react";
import { useI18n } from "../hooks/useI18n";
import type { ToolBlock } from "../lib/session";
import { diffFileFromTool } from "../lib/diffs";
import { formatDuration } from "../lib/format";
import { DiffPanel } from "./DiffPanel";
import {
  BookOpen,
  ChevronRight,
  FileIcon,
  Pencil,
  Terminal,
} from "./Icons";

function toolIcon(toolKind: string) {
  if (toolKind === "read" || toolKind === "search") {
    return <BookOpen size={12} />;
  }
  if (toolKind === "edit" || toolKind === "move" || toolKind === "delete") {
    return <Pencil size={12} />;
  }
  if (toolKind === "execute") {
    return <Terminal size={12} />;
  }
  return <FileIcon size={12} />;
}

function outputClass(line: string): string {
  if (/^\s*(ok\b|test result: ok|Finished\b)/i.test(line)) {
    return "term-line term-ok";
  }
  if (/^\s*(Checking|running\b|Compiling|Downloading)/i.test(line)) {
    return "term-line term-dim";
  }
  return "term-line";
}

export function ToolCard({ block }: { block: ToolBlock }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const running = block.status === "in_progress" || block.status === "pending";
  const failed = block.status === "failed";
  const duration =
    block.endedAt !== undefined
      ? formatDuration(block.endedAt - block.startedAt)
      : undefined;
  const hasStats = block.added > 0 || block.removed > 0;

  return (
    <div className={"tool-card" + (failed ? " tool-failed" : "")}>
      <div className="tool-header">
        <span className="tool-icon">{toolIcon(block.toolKind)}</span>
        <span className="tool-verb">{block.verb}</span>
        {block.target.length > 0 ? (
          <span className="tool-target">{block.target}</span>
        ) : null}
        <span className="tool-spacer" />
        {block.toolKind === "edit" && block.diff.length > 0 ? (
          <button
            type="button"
            className="tool-diff-toggle"
            onClick={() => setExpanded(true)}
            title={t("tool.openDiff")}
          >
            {t("tool.expand")}
          </button>
        ) : null}
        {hasStats ? (
          <span className="tool-stats">
            {block.added > 0 ? (
              <span className="stat-add">+{block.added}</span>
            ) : null}
            {block.removed > 0 ? (
              <span className="stat-del">-{block.removed}</span>
            ) : null}
          </span>
        ) : null}
        {running ? (
          <span className="spinner" aria-label={t("tool.running")} />
        ) : null}
        {failed ? <span className="tool-failed-dot" /> : null}
        {!running && duration !== undefined ? (
          <span className="tool-duration">{duration}</span>
        ) : null}
      </div>

      {block.toolKind === "read" || block.toolKind === "search" ? (
        <div className="tool-body tool-read">
          {block.locations.length > 0 ? (
            block.locations.map((location) => (
              <div className="read-row" key={location.path + ":" + (location.line ?? "")}>
                <FileIcon size={11} />
                <span className="read-path">{location.path}</span>
                {location.line !== undefined ? (
                  <span className="read-line">:{location.line}</span>
                ) : null}
              </div>
            ))
          ) : (
            <div className="read-row">
              <FileIcon size={11} />
              <span className="read-path">{block.filePath ?? block.target}</span>
            </div>
          )}
        </div>
      ) : null}

      {block.toolKind === "edit" && block.diff.length > 0 ? (
        <div className="tool-diff">
          {block.diff.map((line, index) => (
            <div className={"diff-row diff-" + line.kind} key={index}>
              <span className="diff-gutter">{line.line ?? ""}</span>
              <span className="diff-text">{line.text}</span>
            </div>
          ))}
        </div>
      ) : null}

      {block.toolKind === "execute" ? (
        <div className="tool-terminal">
          {block.output.map((line, index) => (
            <div className={outputClass(line)} key={index}>
              {line.length > 0 ? line : " "}
            </div>
          ))}
        </div>
      ) : null}

      {block.toolKind === "edit" && block.diff.length === 0 ? (
        <div className="tool-body tool-empty">
          <ChevronRight size={11} />
          <span>{block.filePath ?? t("tool.noDiff")}</span>
        </div>
      ) : null}

      {expanded ? (
        <DiffPanel
          files={[diffFileFromTool(block)]}
          onClose={() => setExpanded(false)}
        />
      ) : null}
    </div>
  );
}
