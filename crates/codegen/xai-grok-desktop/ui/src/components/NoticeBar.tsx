import type { SessionNotice } from "../lib/session";
import { Alert, X } from "./Icons";

/**
 * Composer banner for failures the user can act on.
 *
 * The Rust side classifies every failed command (`src/errors.rs`) and ships the
 * offered actions with it, so this component never guesses what to render: it
 * shows the copy for the kind and the buttons the payload asked for.
 */
const KIND_TITLE: Record<string, string> = {
  auth: "Sign-in required",
  "rate-limit": "Rate limited",
  leader: "Leader offline",
  other: "Request failed",
};

const ACTION_LABEL: Record<string, string> = {
  retry: "Retry",
  "open-config": "Open config.toml",
  "copy-login": "Copy login command",
};

export interface NoticeBarProps {
  notice: SessionNotice;
  onAction: (action: string) => void;
  onDismiss: () => void;
}

export function NoticeBar({ notice, onAction, onDismiss }: NoticeBarProps) {
  const title = KIND_TITLE[notice.kind] ?? KIND_TITLE.other;
  const actions = notice.actions.length > 0 ? notice.actions : ["retry"];

  return (
    <div className={"notice-bar notice-bar--" + notice.kind} role="status">
      <span className="notice-icon" aria-hidden="true">
        <Alert size={15} />
      </span>
      <div className="notice-body">
        <p className="notice-title">{title}</p>
        {notice.message ? <p className="notice-text">{notice.message}</p> : null}
        {notice.hint ? <p className="notice-hint">{notice.hint}</p> : null}
      </div>
      <div className="notice-actions">
        {actions.map((action, index) => (
          <button
            key={action}
            type="button"
            className={
              "notice-btn" + (index === 0 ? " notice-btn--primary" : "")
            }
            disabled={notice.retrying === true && action === "retry"}
            onClick={() => onAction(action)}
          >
            {notice.retrying === true && action === "retry"
              ? "Retrying..."
              : (ACTION_LABEL[action] ?? action)}
          </button>
        ))}
        <button
          type="button"
          className="notice-close"
          aria-label="Dismiss"
          onClick={onDismiss}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
