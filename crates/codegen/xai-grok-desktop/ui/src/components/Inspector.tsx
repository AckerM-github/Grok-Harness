import type { ChangedFile, PlanItem, ThreadItem } from "../lib/session";
import { fileTotals, latestCommandRun, planProgress } from "../lib/session";
import { formatTokens } from "../lib/format";
import { Check, FileIcon } from "./Icons";

function PlanRow({ item }: { item: PlanItem }) {
  return (
    <div className={"plan-row plan-" + item.status}>
      {item.status === "completed" ? (
        <span className="plan-check">
          <Check size={9} />
        </span>
      ) : null}
      {item.status === "in_progress" ? (
        <span className="plan-spinner" aria-label="in progress" />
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
}: {
  plan: PlanItem[];
  changedFiles: ChangedFile[];
  tokensUsed: number | null;
  items: ThreadItem[];
}) {
  const progress = planProgress(plan);
  const run = latestCommandRun(items);
  const totals = fileTotals(changedFiles);
  const changedTotal = totals.added + totals.removed;
  const addWidth = changedTotal > 0 ? (totals.added / changedTotal) * 100 : 0;
  const delWidth = changedTotal > 0 ? (totals.removed / changedTotal) * 100 : 0;

  return (
    <aside className="inspector">
      <section className="inspector-section">
        <div className="inspector-head">
          <span className="inspector-label">PLAN</span>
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
            <div className="inspector-empty">No plan yet.</div>
          )}
        </div>
      </section>

      <section className="inspector-section">
        <div className="inspector-head">
          <span className="inspector-label">CHANGED FILES</span>
          <span className="inspector-count">{totals.files}</span>
        </div>
        <div className="ratio-bar" aria-hidden="true">
          <span className="ratio-add" style={{ width: addWidth + "%" }} />
          <span className="ratio-del" style={{ width: delWidth + "%" }} />
        </div>
        <div className="changed-list">
          {changedFiles.length > 0 ? (
            changedFiles.map((file) => (
              <div className="changed-row" key={file.path}>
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
              </div>
            ))
          ) : (
            <div className="inspector-empty">No files changed yet.</div>
          )}
        </div>
      </section>

      <section className="inspector-section">
        <div className="inspector-head">
          <span className="inspector-label">TOKENS</span>
          <span className="inspector-count">
            {tokensUsed === null ? "-" : formatTokens(tokensUsed)}
          </span>
        </div>
        <div className="context-line">
          <span className="context-used">
            {tokensUsed === null ? "no usage yet" : formatTokens(tokensUsed)}
          </span>
          <span className="context-total">
            {tokensUsed === null
              ? "reported per turn by the leader"
              : "input + output this session"}
          </span>
        </div>
      </section>

      <section className="inspector-section inspector-terminal-section">
        <div className="inspector-head">
          <span className="inspector-label">TERMINAL</span>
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
        <div className="inspector-terminal">
          {run === null ? (
            <div className="it-dim">
              Terminal output will stream here once the agent runs a command.
            </div>
          ) : (
            <>
              <div className="inspector-term-line it-command">
                <span className="it-prompt">$</span> {run.command}
              </div>
              {run.lines.length === 0 ? (
                <div className="inspector-term-line it-dim">
                  {run.status === "in_progress"
                    ? "Running…"
                    : "No output."}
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
      </section>
    </aside>
  );
}
