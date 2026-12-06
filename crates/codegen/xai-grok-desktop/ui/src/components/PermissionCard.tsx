import { useI18n } from "../hooks/useI18n";
import type { PermissionBlock, PermissionDecision } from "../lib/session";
import { Check, Lock } from "./Icons";

/**
 * Permission card.
 *
 * The card is deliberately not optimistic: while the answer is in flight it
 * stays visible in a disabled "sending" state, and it only settles once the
 * leader reports the interaction as resolved or the tool starts moving. In a
 * shared session another window can win the race, and the protocol reports the
 * outcome without saying who answered.
 */
export function PermissionCard({
  block,
  onAnswer,
}: {
  block: PermissionBlock;
  onAnswer: (decision: PermissionDecision) => void;
}) {
  const { t } = useI18n();
  const open = block.gate === "open";
  const handled = block.gate === "handled";
  const className = [
    "permission-card",
    handled ? "permission-card--handled" : null,
    block.gate === "submitting" ? "permission-card--submitting" : null,
  ]
    .filter((value) => value !== null)
    .join(" ");

  const answer = (decision: PermissionDecision) => {
    if (!open) {
      return;
    }
    onAnswer(decision);
  };

  return (
    <section
      className={className}
      aria-label={t("permission.aria")}
      aria-busy={block.gate === "submitting"}
      aria-live="polite"
    >
      <div className="permission-kicker">
        {handled ? <Check size={11} /> : <Lock size={11} />}
        <span>{handled ? t("permission.resolved") : t("permission.required")}</span>
        <span className="permission-sep">·</span>
        <span className="permission-tool">
          {(block.toolName || t("permission.toolFallback")).toUpperCase()}
        </span>
      </div>
      <h3 className="permission-title">{block.title}</h3>
      {block.description !== undefined ? (
        <p className="permission-description">{block.description}</p>
      ) : null}
      {block.command !== undefined ? (
        <div className="permission-command">
          <span className="permission-prompt">$</span>
          <span>{block.command}</span>
        </div>
      ) : null}
      {handled ? (
        <p className="permission-note">{block.note ?? t("permission.answered")}</p>
      ) : null}
      {block.error !== undefined ? (
        <p className="permission-error">{block.error}</p>
      ) : null}
      <div className="permission-actions">
        <button
          type="button"
          className="btn btn-deny"
          data-decision="deny"
          disabled={!open}
          onClick={() => answer("deny")}
        >
          {t("permission.deny")}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          data-decision="always_allow"
          disabled={!open}
          onClick={() => answer("always_allow")}
        >
          {t("permission.alwaysAllow")}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-decision="allow_once"
          disabled={!open}
          onClick={() => answer("allow_once")}
        >
          {block.gate === "submitting"
            ? t("permission.sending")
            : t("permission.allowOnce")}
        </button>
      </div>
    </section>
  );
}
