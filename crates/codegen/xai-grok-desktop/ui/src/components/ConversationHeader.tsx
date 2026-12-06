import { useEffect, useState } from "react";
import type { AcpStatus } from "../lib/events";
import type { ChangedFile } from "../lib/session";
import { fileTotals } from "../lib/session";
import { formatElapsed } from "../lib/format";
import { useI18n } from "../hooks/useI18n";
import { Branch, Stop } from "./Icons";

export function ConversationHeader({
  title,
  changedFiles,
  connection,
  running,
  pendingPermissions,
  waitingSince,
  attempt,
  onStop,
}: {
  title: string;
  changedFiles: ChangedFile[];
  connection: AcpStatus;
  running: boolean;
  pendingPermissions: number;
  waitingSince?: number;
  attempt?: number;
  onStop: () => void;
}) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  const waiting = pendingPermissions > 0;

  useEffect(() => {
    if (!waiting) {
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waiting]);

  const totals = fileTotals(changedFiles);
  const failed = connection === "error" || connection === "disconnected";
  let pillClass = "status-idle";
  // Machine-readable twin of the pill label: the e2e harness asserts on this,
  // so translating the header cannot break the tests.
  let pillStatus = "idle";
  let pillText = t("header.ready");
  let showStop = running || waiting;

  if (failed) {
    pillClass = "status-error";
    pillStatus = "error";
    pillText = connection === "error" ? t("header.connectionError") : t("header.disconnected");
    showStop = false;
  } else if (connection === "connecting") {
    pillClass = "status-connecting";
    pillStatus = "connecting";
    pillText = t("header.connecting");
    showStop = false;
  } else if (connection === "reconnecting") {
    pillStatus = "reconnecting";
    // The supervisor retries a few times; say which attempt it is on so the
    // pill does not look stuck while the leader restarts.
    pillClass = "status-connecting";
    pillText =
      attempt !== undefined && attempt > 0
        ? t("header.reconnectingAttempt", { n: attempt })
        : t("header.reconnecting");
    showStop = false;
  } else if (waiting) {
    pillClass = "status-waiting";
    pillStatus = "waiting";
    const elapsed =
      waitingSince !== undefined ? formatElapsed(now - waitingSince) : "00:00";
    pillText = t("header.waiting", { elapsed });
  } else if (running) {
    pillClass = "status-running";
    pillStatus = "running";
    pillText = t("header.running");
  }

  return (
    <header className="conversation-header">
      <div className="conversation-title-block">
        <h1 className="conversation-title" title={title}>
          {title}
        </h1>
        <div className="conversation-meta">
          <span className="meta-branch">
            <Branch size={11} />
            main
          </span>
          <span className="meta-sep">·</span>
          <span>{t("header.files", { count: totals.files })}</span>
          <span className="meta-sep">·</span>
          <span className="meta-add">+{totals.added}</span>
          <span className="meta-del">−{totals.removed}</span>
        </div>
      </div>

      <div className="conversation-actions">
        <span className={"status-pill " + pillClass} data-status={pillStatus}>
          <span className="status-dot" />
          {pillText}
        </span>
        {showStop ? (
          <button
            type="button"
            className="stop-button"
            onClick={onStop}
            title={t("header.stopTitle")}
          >
            <Stop size={9} />
            {t("header.stop")}
          </button>
        ) : null}
      </div>
    </header>
  );
}
