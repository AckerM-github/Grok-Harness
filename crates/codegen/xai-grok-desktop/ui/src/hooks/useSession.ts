import { useCallback, useEffect, useMemo, useReducer } from "react";
import { getBridge } from "../lib/bridge";
import type { PromptImage } from "../lib/bridge";
import {
  PERMISSION_DECISION_LABEL,
  createInitialState,
  findPermission,
  resolvePermissionOption,
  sessionReducer,
} from "../lib/session";
import type {
  PermissionDecision,
  RequestId,
  SessionRow,
  SessionState,
} from "../lib/session";

/**
 * The leader never acknowledges a reverse request, so confirmation arrives as
 * `interaction_resolved` or a tool update. This only guards against losing it.
 */
const PERMISSION_CONFIRM_TIMEOUT_MS = 8000;

export interface SessionController {
  state: SessionState;
  newSession: (cwd: string) => Promise<void>;
  /** Re-read the leader's roster (left rail). */
  refreshSessions: () => Promise<void>;
  /** Attach this window to an existing session; the leader replays history. */
  openSession: (row: SessionRow) => Promise<void>;
  sendPrompt: (text: string, images?: PromptImage[]) => Promise<void>;
  /** Switch the session's model; followers pick it up via `model_changed`. */
  setModel: (modelId: string) => Promise<void>;
  /** Switch the ACP session mode; the leader echoes `current_mode_update`. */
  setMode: (modeId: string) => Promise<void>;
  answerPermission: (
    requestId: RequestId,
    decision: PermissionDecision,
  ) => Promise<void>;
  cancel: () => Promise<void>;
  /** Run one action offered by the failure banner (`retry` / `open-config` / `copy-login`). */
  runNoticeAction: (action: string) => void;
  dismissNotice: () => void;
}

export function useSession(): SessionController {
  const bridge = useMemo(() => getBridge(), []);
  const [state, dispatch] = useReducer(
    sessionReducer,
    undefined,
    () => createInitialState(),
  );

  useEffect(() => {
    return bridge.subscribe((event) => {
      dispatch({ type: "event", event });
    });
  }, [bridge]);

  useEffect(() => {
    if (!state.running || state.pendingPermissions > 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      dispatch({ type: "settle" });
    }, 1100);
    return () => window.clearTimeout(timer);
  }, [state.running, state.pendingPermissions, state.lastActivity]);

  const refreshSessions = useCallback(async () => {
    try {
      const rows = await bridge.listSessions();
      dispatch({ type: "sessions", rows });
    } catch (error) {
      console.warn("[bridge] list_sessions failed", error);
    }
  }, [bridge]);

  // The roster only changes when a session starts or a turn ends, so poll it at
  // those two edges instead of streaming `x.ai/sessions/changed`.
  useEffect(() => {
    if (state.connection === "ready") {
      void refreshSessions();
    }
  }, [state.connection, refreshSessions]);

  useEffect(() => {
    if (!state.running && state.sessionId !== null) {
      void refreshSessions();
    }
  }, [state.running, state.sessionId, refreshSessions]);

  const newSession = useCallback(
    async (cwd: string) => {
      dispatch({ type: "reset" });
      try {
        await bridge.newSession(cwd);
      } catch (error) {
        console.warn("[bridge] new_session failed", error);
      }
    },
    [bridge],
  );

  const openSession = useCallback(
    async (row: SessionRow) => {
      if (row.sessionId === state.sessionId) {
        return;
      }
      // Announce the switch immediately; `load_session` replays the transcript
      // before it returns, and those updates must land on the new session. The
      // roster title is seeded here because a replay does not resend
      // `session_info_update` when the session was already titled.
      dispatch({ type: "reset", title: row.title ?? "New session" });
      try {
        await bridge.loadSession(row.sessionId, row.cwd || undefined);
      } catch (error) {
        console.warn("[bridge] load_session failed", error);
      }
    },
    [bridge, state.sessionId],
  );

  const dismissNotice = useCallback(() => {
    dispatch({ type: "notice-dismissed" });
  }, []);

  const runNoticeAction = useCallback(
    (action: string) => {
      switch (action) {
        case "retry":
          dispatch({ type: "notice-retrying" });
          void bridge.reconnect().catch((error: unknown) => {
            console.warn("[bridge] reconnect failed", error);
          });
          return;
        case "open-config":
          void bridge.openConfig().catch((error: unknown) => {
            console.warn("[bridge] open_config failed", error);
          });
          return;
        case "copy-login":
          // The clipboard API needs a secure context; the Tauri webview
          // qualifies, and a plain browser preview simply logs the failure.
          void navigator.clipboard
            ?.writeText("grok login")
            .catch((error: unknown) => {
              console.warn("[bridge] clipboard write failed", error);
            });
          return;
        default:
          console.warn("[bridge] unknown notice action", action);
      }
    },
    [bridge],
  );

  const sendPrompt = useCallback(
    async (text: string, images?: PromptImage[]) => {
      if (state.sessionId === null) {
        return;
      }
      try {
        await bridge.prompt(state.sessionId, text, images);
      } catch (error) {
        console.warn("[bridge] prompt failed", error);
      }
    },
    [bridge, state.sessionId],
  );

  const setModel = useCallback(
    async (modelId: string) => {
      if (state.sessionId === null || modelId === state.currentModelId) {
        return;
      }
      try {
        await bridge.setModel(state.sessionId, modelId);
      } catch (error) {
        console.warn("[bridge] set_model failed", error);
      }
    },
    [bridge, state.sessionId, state.currentModelId],
  );

  const setMode = useCallback(
    async (modeId: string) => {
      if (state.sessionId === null || modeId === state.currentModeId) {
        return;
      }
      try {
        await bridge.setMode(state.sessionId, modeId);
      } catch (error) {
        console.warn("[bridge] set_mode failed", error);
      }
    },
    [bridge, state.sessionId, state.currentModeId],
  );

  const answerPermission = useCallback(
    async (requestId: RequestId, decision: PermissionDecision) => {
      const block = findPermission(state.items, requestId);
      if (block === undefined || block.gate !== "open") {
        return;
      }
      const optionId = resolvePermissionOption(block, decision);
      // Do not close the card optimistically: another window may have answered
      // first, in which case the leader silently drops this answer and the
      // request was already resolved elsewhere.
      const option = block.options.find((item) => item.optionId === optionId);
      dispatch({
        type: "permission-submitting",
        requestId,
        note: option?.name ?? PERMISSION_DECISION_LABEL[decision],
      });
      try {
        await bridge.answer(requestId, { optionId });
      } catch (error) {
        console.warn("[bridge] answer failed", error);
        dispatch({
          type: "permission-failed",
          requestId,
          message:
            error instanceof Error ? error.message : String(error),
        });
        return;
      }
      window.setTimeout(
        () => dispatch({ type: "permission-timeout", requestId }),
        PERMISSION_CONFIRM_TIMEOUT_MS,
      );
    },
    [bridge, state.items],
  );

  const cancel = useCallback(async () => {
    dispatch({ type: "cancel" });
    if (state.sessionId === null) {
      return;
    }
    try {
      await bridge.cancel(state.sessionId);
    } catch (error) {
      console.warn("[bridge] cancel failed", error);
    }
  }, [bridge, state.sessionId]);

  return {
    state,
    newSession,
    refreshSessions,
    openSession,
    sendPrompt,
    setModel,
    setMode,
    answerPermission,
    cancel,
    runNoticeAction,
    dismissNotice,
  };
}
