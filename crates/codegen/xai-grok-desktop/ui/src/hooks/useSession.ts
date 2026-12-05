import { useCallback, useEffect, useMemo, useReducer } from "react";
import { getBridge } from "../lib/bridge";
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
  sendPrompt: (text: string) => Promise<void>;
  /** Switch the session's model; followers pick it up via `model_changed`. */
  setModel: (modelId: string) => Promise<void>;
  /** Switch the ACP session mode; the leader echoes `current_mode_update`. */
  setMode: (modeId: string) => Promise<void>;
  answerPermission: (
    requestId: RequestId,
    decision: PermissionDecision,
  ) => Promise<void>;
  cancel: () => Promise<void>;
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

  const sendPrompt = useCallback(
    async (text: string) => {
      if (state.sessionId === null) {
        return;
      }
      try {
        await bridge.prompt(state.sessionId, text);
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
    sendPrompt,
    setModel,
    setMode,
    answerPermission,
    cancel,
  };
}
