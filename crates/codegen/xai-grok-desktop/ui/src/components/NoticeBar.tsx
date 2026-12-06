import { useI18n } from "../hooks/useI18n";
import type { MessageKey } from "../lib/i18n";
import type { SessionNotice } from "../lib/session";
import { Alert, X } from "./Icons";

/**
 * Composer banner for failures the user can act on.
 *
 * The Rust side classifies every failed command (`src/errors.rs`) and ships the
 * offered actions with it, so this component never guesses what to render: it
 * shows the copy for the kind and the buttons the payload asked for.
 */
const KIND_TITLE: Record<string, MessageKey> = {
  auth: "notice.auth",
  "rate-limit": "notice.rateLimit",
  leader: "notice.leader",
  other: "notice.other",
};

const ACTION_LABEL: Record<string, MessageKey> = {
  retry: "notice.retry",
  "open-config": "notice.openConfig",
  "copy-login": "notice.copyLogin",
};

export interface NoticeBarProps {
  notice: SessionNotice;
  onAction: (action: string) => void;
  onDismiss: () => void;
}

export function NoticeBar({ notice, onAction, onDismiss }: NoticeBarProps) {
  const { t } = useI18n();
  const title = t(KIND_TITLE[notice.kind] ?? "notice.other");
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
              ? t("notice.retrying")
              : ACTION_LABEL[action] !== undefined
                ? t(ACTION_LABEL[action])
                : action}
          </button>
        ))}
        <button
          type="button"
          className="notice-close"
          aria-label={t("notice.dismiss")}
          onClick={onDismiss}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
