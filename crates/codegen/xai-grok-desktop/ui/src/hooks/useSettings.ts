import { useCallback, useEffect, useRef, useState } from "react";
import type { SettingsSnapshot } from "../lib/bridge";
import { getBridge } from "../lib/bridge";

export interface SettingsController {
  open: boolean;
  snapshot: SettingsSnapshot | null;
  /** Directory new sessions are created against; null until known. */
  workspace: string | null;
  loading: boolean;
  error: string | null;
  openPanel(): void;
  closePanel(): void;
  refresh(): void;
  pickWorkspace(): Promise<void>;
  openConfig(): Promise<void>;
}

/**
 * Settings are read from the Rust side on demand rather than cached in the
 * store: `config.toml` is shared with the TUI and the leader, so a copy taken at
 * startup goes stale as soon as the user edits it.
 */
export function useSettings(): SettingsController {
  const bridge = getBridge();
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
  const [workspace, setWorkspace] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(() => {
    setLoading(true);
    bridge
      .readSettings()
      .then((next) => {
        if (!mounted.current) {
          return;
        }
        setSnapshot(next);
        setWorkspace((current) => current ?? next.lastWorkspace ?? null);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (mounted.current) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      })
      .finally(() => {
        if (mounted.current) {
          setLoading(false);
        }
      });
  }, [bridge]);

  // One read at startup gives the rail a real workspace label and lets the
  // first "New session" start in the folder the user used last time.
  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === ",") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  // Opening the panel re-reads the config so an external edit is visible.
  const openPanel = useCallback(() => {
    setOpen(true);
    refresh();
  }, [refresh]);

  const closePanel = useCallback(() => {
    setOpen(false);
  }, []);

  const pickWorkspace = useCallback(async () => {
    try {
      const picked = await bridge.pickWorkspace();
      if (picked !== null) {
        setWorkspace(picked);
        setSnapshot((current) =>
          current === null ? current : { ...current, lastWorkspace: picked },
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [bridge]);

  const openConfig = useCallback(async () => {
    try {
      await bridge.openConfig();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [bridge]);

  return {
    open,
    snapshot,
    workspace,
    loading,
    error,
    openPanel,
    closePanel,
    refresh,
    pickWorkspace,
    openConfig,
  };
}
