import { useEffect, useRef } from "react";
import { useI18n } from "../hooks/useI18n";
import type {
  PermissionDecision,
  RequestId,
  SessionState,
} from "../lib/session";
import { AssistantGroup } from "./AssistantGroup";
import { Sparkles } from "./Icons";
import { UserMessage } from "./UserMessage";

export function Thread({
  state,
  onPermission,
}: {
  state: SessionState;
  onPermission: (requestId: RequestId, decision: PermissionDecision) => void;
}) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = scrollRef.current;
    if (node !== null) {
      node.scrollTop = node.scrollHeight;
    }
  }, [state.items, state.connection]);

  const showError =
    state.connection === "error" || state.connection === "disconnected";

  return (
    <div className="thread-scroll" ref={scrollRef}>
      <div className="thread-inner">
        {showError ? (
          <div className="connection-banner" role="status">
            <span className="connection-banner-dot" />
            <span>
              {state.connection === "error"
                ? t("thread.connectionError")
                : t("thread.disconnected")}
              {state.connectionDetail !== undefined
                ? " · " + state.connectionDetail
                : ""}
            </span>
          </div>
        ) : null}

        {state.items.length === 0 ? (
          <div className="thread-empty">
            <div className="thread-empty-mark">
              <Sparkles size={18} />
            </div>
            <p>
              {state.connection === "connecting"
                ? t("thread.connecting")
                : t("thread.start")}
            </p>
            <span>{t("thread.streamHint")}</span>
          </div>
        ) : null}

        {state.items.map((item) =>
          item.kind === "user" ? (
            <UserMessage key={item.id} item={item} />
          ) : (
            <AssistantGroup
              key={item.id}
              item={item}
              onPermission={onPermission}
            />
          ),
        )}
        <div className="thread-end" />
      </div>
    </div>
  );
}
