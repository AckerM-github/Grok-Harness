import { useMemo, useState } from "react";
import { useI18n } from "../hooks/useI18n";
import type { ChangedFile, PlanItem, ThreadItem } from "../lib/session";
import { fileTotals, latestCommandRun, planProgress } from "../lib/session";
import { collectDiffFiles } from "../lib/diffs";
import { formatTokens } from "../lib/format";
import { DiffPanel } from "./DiffPanel";
import { TerminalPane } from "./TerminalPane";
import { Check, FileIcon } from "./Icons";

type TerminalTab = "agent" | "shell";

function PlanRow({ item }: { item: PlanItem }) {
  const { t } = useI18n();
  return (
    <div className={"plan-row plan-" + item.status}>
      {item.status === "completed" ? (
        <span className="plan-check">
          <Check size={9} />
        </span>
      ) : null}
      {item.status === "in_progress" ? (
        <span className="plan-spinner" aria-label={t("inspector.inProgress")} />
      ) : null}
      {item.status === "pending" ? <span className="plan-circle" /> : null}
      <span className="plan-text">{item.content}</span>
    </div>
  );
}

export function Inspector({
  plan,
  changedFiles,
  tokensUsed,
  items,
  workspace,
}: {
  plan: PlanItem[];
  changedFiles: ChangedFile[];
  tokensUsed: number | null;
  items: ThreadItem[];
  workspace: string | null;
}) {
  const { t } = useI18n();
  const progress = planProgress(plan);
  const run = latestCommandRun(items);
  const totals = fileTotals(changedFiles);
  const changedTotal = totals.added + totals.removed;
  const addWidth = changedTotal > 0 ? (totals.added / changedTotal) * 100 : 0;
  const delWidth = changedTotal > 0 ? (totals.removed / changedTotal) * 100 : 0;
  const diffFiles = useMemo(
    () => collectDiffFiles(changedFiles, items),
    [changedFiles, items],
  );
  const [selected, setSelected] = useState<number | null>(null);
  // The agent mirror is the default view; the local shell is only created when
  // the user asks for it, and then stays mounted so switching back keeps the
  // scrollback and the live process.
  const [terminalTab, setTerminalTab] = useState<TerminalTab>("agent");
  const [shellOpened, setShellOpened] = useState(false);

  const selectTerminalTab = (next: TerminalTab) => {
    setTerminalTab(next);
    if (next === "shell") {
      setShellOpened(true);
    }
  };

  const openDiff = (path: string) => {
    const index = diffFiles.findIndex((file) => file.path === path);
    if (index >= 0) {
      setSelected(index);
    }
  };

  return (
    <>
      <aside className="inspector">
      <section className="inspector-section">
        <div className="inspector-head">
          <span className="inspector-label">{t("inspector.plan")}</span>
          <span className="inspector-count">
            {progress.done} / {progress.total}
          </span>
        </div>
        <div className="plan-list">
          {plan.length > 0 ? (
            plan.map((item, index) => (
              <PlanRow item={item} key={item.content + index} />
            ))
          ) : (
            <div className="inspector-empty">{t("inspector.emptyPlan")}</div>
          )}
        </div>
      </section>

      <section className="inspector-section">
        <div className="inspector-head">
          <span className="inspector-label">{t("inspector.changedFiles")}</span>
          <span className="inspector-count">{totals.files}</span>
        </div>
        <div className="ratio-bar" aria-hidden="true">
          <span className="ratio-add" style={{ width: addWidth + "%" }} />
          <span className="ratio-del" style={{ width: delWidth + "%" }} />
        </div>
        <div className="changed-list">
          {changedFiles.length > 0 ? (
            changedFiles.map((file) => (
              <button
                type="button"
                className="changed-row changed-row-button"
                key={file.path}
                title={t("inspector.openDiff", { path: file.path })}
                onClick={() => openDiff(file.path)}
              >
                <FileIcon size={11} />
                <span className="changed-path" title={file.path}>
                  {file.path}
                </span>
                <span className="changed-stats">
                  {file.added > 0 ? (
                    <span className="stat-add">+{file.added}</span>
                  ) : null}
                  {file.removed > 0 ? (
                    <span className="stat-del">−{file.removed}</span>
                  ) : null}
                </span>
              </button>
            ))
          ) : (
            <div className="inspector-empty">{t("inspector.emptyFiles")}</div>
          )}
        </div>
      </section>

      <section className="inspector-section">
        <div className="inspector-head">
          <span className="inspector-label">{t("inspector.tokens")}</span>
          <span className="inspector-count">
            {tokensUsed === null ? "-" : formatTokens(tokensUsed)}
          </span>
        </div>
        <div className="context-line">
          <span className="context-used">
            {tokensUsed === null ? t("inspector.noUsage") : formatTokens(tokensUsed)}
          </span>
          <span className="context-total">
            {tokensUsed === null
              ? t("inspector.noUsageHint")
              : t("inspector.usageHint")}
          </span>
        </div>
      </section>

      <section className="inspector-section inspector-terminal-section">
        <div className="inspector-head">
          <span className="inspector-label">{t("inspector.terminal")}</span>
          <span className="inspector-count">
            {run === null
              ? 0
              : run.lines.length > 0
                ? run.lines.length
                : run.status === "in_progress"
                  ? "…"
                  : 0}
          </span>
        </div>
        <div className="inspector-term-tabs" role="tablist" aria-label={t("inspector.terminalView")}>
          <button
            type="button"
            role="tab"
            aria-selected={terminalTab === "agent"}
            className={
              "inspector-term-tab" +
              (terminalTab === "agent" ? " is-active" : "")
            }
            onClick={() => selectTerminalTab("agent")}
          >
            {t("inspector.agentTab")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={terminalTab === "shell"}
            className={
              "inspector-term-tab" +
              (terminalTab === "shell" ? " is-active" : "")
            }
            onClick={() => selectTerminalTab("shell")}
          >
            {t("inspector.shellTab")}
          </button>
          <span
            className="inspector-term-cwd"
            title={workspace ?? t("inspector.noWorkspaceTitle")}
          >
            {workspace ?? t("inspector.noWorkspace")}
          </span>
        </div>
        <div
          className={
            "inspector-terminal" +
            (terminalTab === "agent" ? "" : " inspector-term-hidden")
          }
        >
          {run === null ? (
            <div className="it-dim">{t("inspector.emptyTerminal")}</div>
          ) : (
            <>
              <div className="inspector-term-line it-command">
                <span className="it-prompt">$</span> {run.command}
              </div>
              {run.lines.length === 0 ? (
                <div className="inspector-term-line it-dim">
                  {run.status === "in_progress"
                    ? t("inspector.running")
                    : t("inspector.noOutput")}
                </div>
              ) : (
                run.lines.map((line, index) => (
                  <div className="inspector-term-line" key={index}>
                    {line}
                  </div>
                ))
              )}
            </>
          )}
        </div>
        {shellOpened ? (
          <div
            className={
              "inspector-shell" +
              (terminalTab === "shell" ? "" : " inspector-term-hidden")
            }
          >
            <TerminalPane cwd={workspace} />
          </div>
        ) : null}
      </section>
    </aside>
    {selected !== null && diffFiles[selected] !== undefined ? (
      <DiffPanel
        files={diffFiles}
        initialIndex={selected}
        onClose={() => setSelected(null)}
      />
    ) : null}
    </>
  );
}
