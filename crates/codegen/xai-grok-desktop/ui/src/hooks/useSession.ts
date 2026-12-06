import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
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

/** Reopen whatever session the window was last attached to. */
const LAST_SESSION_STORAGE_KEY = "grok.desktop.lastSessionId";

export interface SessionController {
  state: SessionState;
  newSession: (cwd: string) => Promise<void>;
  /** Re-read the leader's roster (left rail). */
  refreshSessions: () => Promise<void>;
  /** Attach this window to an existing session; the leader replays history. */
  openSession: (row: SessionRow) => Promise<boolean>;
  /** Persist a new title for a session; resolves to an error message or null. */
  renameSession: (
    sessionId: string,
    title: string,
    cwd?: string,
  ) => Promise<string | null>;
  /** Delete a session and its transcript; resolves to an error message or null. */
  deleteSession: (row: SessionRow) => Promise<string | null>;
  sendPrompt: (text: string, images?: PromptImage[]) => Promise<void>;
  /** Switch the session's model; followers pick it up via `model_changed`. */
  setModel: (modelId: string) => Promise<void>;
  /** Switch the ACP session mode; the leader echoes `current_mode_update`. */
  setMode: (modeId: string) => Promise<void>;
  /** Switch the model's reasoning effort; the leader echoes `config_option_update`. */
  setEffort: (value: string) => Promise<void>;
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

  // Every open/new bumps this. A load_session that started earlier and only
  // resolves later must not paint its transcript over the newer choice.
  const openSeqRef = useRef(0);

  const newSession = useCallback(
    async (cwd: string) => {
      openSeqRef.current += 1;
      dispatch({ type: "reset" });
      try {
        await bridge.newSession(cwd);
      } catch (error) {
        console.warn("[bridge] new_session failed", error);
      }
    },
    [bridge],
  );

  // One restore attempt per window: a remembered session that is no longer in
  // the roster is simply forgotten, and a later "New session" wins.
  const restoredRef = useRef(false);
  // Sessions deleted from this window must never be written back to the restore
  // pointer by a late render effect, and must never be reopened on reload.
  const deletedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (state.sessionId === null || deletedRef.current.has(state.sessionId)) {
      return;
    }
    try {
      window.localStorage.setItem(LAST_SESSION_STORAGE_KEY, state.sessionId);
    } catch {
      // Private mode or a full quota; remembering is a nicety, not a feature.
    }
  }, [state.sessionId]);

  const openSession = useCallback(
    async (row: SessionRow): Promise<boolean> => {
      if (row.sessionId === state.sessionId) {
        return true;
      }
      // A click always outranks the automatic restore: on a reload both can
      // fire in the same tick (the roster lands while the user is already
      // clicking), and two racing `load_session` calls resolve in either order.
      // Burning the restore slot here keeps the user's choice.
      restoredRef.current = true;
      // Announce the switch immediately; `load_session` replays the transcript
      // before it returns, and those updates must land on the new session. The
      // roster title is seeded here because a replay does not resend
      // `session_info_update` when the session was already titled.
      const seq = openSeqRef.current + 1;
      openSeqRef.current = seq;
      dispatch({ type: "reset", title: row.title ?? "New session" });
      try {
        await bridge.loadSession(row.sessionId, row.cwd || undefined);
      } catch (error) {
        console.warn("[bridge] load_session failed", error);
        return false;
      }
      if (seq !== openSeqRef.current) {
        // A newer session was opened (or started) while this replay was in
        // flight; its transcript already owns the screen.
        return true;
      }
      dispatch({
        type: "session-opened",
        sessionId: row.sessionId,
        title: row.title ?? "New session",
      });
      return true;
    },
    [bridge, state.sessionId],
  );

  const renameSession = useCallback(
    async (sessionId: string, title: string, cwd?: string) => {
      const trimmed = title.trim();
      if (trimmed.length === 0) {
        return null;
      }
      try {
        await bridge.renameSession(sessionId, trimmed, cwd);
      } catch (error) {
        console.warn("[bridge] rename_session failed", error);
        return error instanceof Error ? error.message : String(error);
      }
      dispatch({ type: "session-renamed", sessionId, title: trimmed });
      void refreshSessions();
      return null;
    },
    [bridge, refreshSessions],
  );

  const deleteSession = useCallback(
    async (row: SessionRow) => {
      try {
        await bridge.deleteSession(row.sessionId, row.cwd || undefined);
      } catch (error) {
        console.warn("[bridge] delete_session failed", error);
        return error instanceof Error ? error.message : String(error);
      }
      deletedRef.current.add(row.sessionId);
      dispatch({ type: "session-deleted", sessionId: row.sessionId });
      if (row.sessionId === state.sessionId) {
        // Forget the restore pointer, otherwise the next launch would try to
        // reopen a session the leader no longer has.
        try {
          window.localStorage.removeItem(LAST_SESSION_STORAGE_KEY);
        } catch {
          // Ignore: the roster lookup would drop the stale id anyway.
        }
      }
      void refreshSessions();
      return null;
    },
    [bridge, refreshSessions, state.sessionId],
  );

  useEffect(() => {
    if (
      restoredRef.current ||
      state.connection !== "ready" ||
      state.sessionId !== null ||
      state.sessions.length === 0
    ) {
      return;
    }
    restoredRef.current = true;
    let remembered: string | null = null;
    try {
      remembered = window.localStorage.getItem(LAST_SESSION_STORAGE_KEY);
    } catch {
      remembered = null;
    }
    if (remembered === null) {
      return;
    }
    if (deletedRef.current.has(remembered)) {
      try {
        window.localStorage.removeItem(LAST_SESSION_STORAGE_KEY);
      } catch {
        // Ignore: the id is dead for this window either way.
      }
      return;
    }
    const row = state.sessions.find((item) => item.sessionId === remembered);
    if (row === undefined) {
      try {
        window.localStorage.removeItem(LAST_SESSION_STORAGE_KEY);
      } catch {
        // Ignore: the next launch will try once more.
      }
      return;
    }
    void openSession(row).then((ok) => {
      // A leader that is still tearing down the previous client can refuse the
      // load; keep the attempt armed so the next roster refresh retries.
      if (!ok) {
        restoredRef.current = false;
      }
    });
  }, [state.connection, state.sessionId, state.sessions, openSession]);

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

  const setEffort = useCallback(
    async (value: string) => {
      if (state.sessionId === null || value === state.currentEffort) {
        return;
      }
      try {
        await bridge.setConfigOption(state.sessionId, "reasoning_effort", value);
      } catch (error) {
        console.warn("[bridge] set_config_option failed", error);
      }
    },
    [bridge, state.sessionId, state.currentEffort],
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
    renameSession,
    deleteSession,
    sendPrompt,
    setModel,
    setMode,
    setEffort,
    answerPermission,
    cancel,
    runNoticeAction,
    dismissNotice,
  };
}
