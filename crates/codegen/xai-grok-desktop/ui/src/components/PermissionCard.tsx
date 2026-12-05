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
      aria-label="Permission required"
      aria-busy={block.gate === "submitting"}
      aria-live="polite"
    >
      <div className="permission-kicker">
        {handled ? <Check size={11} /> : <Lock size={11} />}
        <span>{handled ? "RESOLVED" : "PERMISSION REQUIRED"}</span>
        <span className="permission-sep">·</span>
        <span className="permission-tool">
          {(block.toolName || "terminal").toUpperCase()}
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
        <p className="permission-note">{block.note ?? "Answered"}</p>
      ) : null}
      {block.error !== undefined ? (
        <p className="permission-error">{block.error}</p>
      ) : null}
      <div className="permission-actions">
        <button
          type="button"
          className="btn btn-deny"
          disabled={!open}
          onClick={() => answer("deny")}
        >
          Deny
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={!open}
          onClick={() => answer("always_allow")}
        >
          Always allow
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!open}
          onClick={() => answer("allow_once")}
        >
          {block.gate === "submitting" ? "Sending…" : "Allow once"}
        </button>
      </div>
    </section>
  );
}
