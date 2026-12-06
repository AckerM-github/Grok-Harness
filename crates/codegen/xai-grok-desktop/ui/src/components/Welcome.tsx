import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../hooks/useI18n";
import type { Translate } from "../lib/i18n";
import { Rocket, Sparkles } from "./Icons";

// Total length of the launch: ignition morph, ascent, then the cover fades and
// the workspace shows through.
const LAUNCH_MS = 1320;

type Phase = "idle" | "launch";

function shortPath(path: string | null, t: Translate): string {
  if (path === null || path.length === 0) {
    return t("welcome.noWorkspace");
  }
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

// A branding cover over the workspace, opened from the titlebar mark. It owns
// no session state: dismissing it returns to exactly the screen underneath, and
// the key handler runs in the capture phase so Ctrl K cannot open the palette
// behind the cover.
export function Welcome({
  open,
  workspace,
  model,
  hasSession,
  onDismiss,
}: {
  open: boolean;
  workspace: string | null;
  model: string | null;
  hasSession: boolean;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  const [phase, setPhase] = useState<Phase>("idle");
  const launching = useRef(false);
  const timer = useRef<number | null>(null);

  const launch = useCallback(() => {
    if (launching.current) {
      return;
    }
    launching.current = true;
    setPhase("launch");
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    timer.current = window.setTimeout(
      () => {
        timer.current = null;
        onDismiss();
      },
      reduced ? 0 : LAUNCH_MS,
    );
  }, [onDismiss]);

  // Re-arm whenever the cover is closed from the outside (or reopened later).
  useEffect(() => {
    if (open) {
      return;
    }
    launching.current = false;
    setPhase("idle");
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Shift" ||
        event.key === "Control" ||
        event.key === "Alt" ||
        event.key === "Meta"
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      launch();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, launch]);

  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );

  if (!open) {
    return null;
  }

  return (
    <div
      className={phase === "launch" ? "welcome welcome--launch" : "welcome"}
      role="dialog"
      aria-label={t("welcome.aria")}
      onPointerDown={launch}
    >
      <span className="welcome-ghost" aria-hidden="true">
        Grok
      </span>
      <div className="welcome-inner">
        <div className="welcome-craft" aria-hidden="true">
          <div className="welcome-orb">
            <Sparkles size={44} strokeWidth={1.25} />
          </div>
          <div className="welcome-rocket">
            <Rocket size={104} strokeWidth={1.15} />
          </div>
          <div className="welcome-flame" />
          <span className="welcome-spark welcome-spark--a" />
          <span className="welcome-spark welcome-spark--b" />
          <span className="welcome-spark welcome-spark--c" />
          <span className="welcome-spark welcome-spark--d" />
        </div>
        <h1 className="welcome-word">Grok</h1>
        <p className="welcome-sub">Desktop · 0.1.0</p>
        <p className="welcome-tagline">
          {hasSession ? t("welcome.taglineReturn") : t("welcome.taglineFresh")}
        </p>
        <div className="welcome-hint">
          <span className="welcome-caret" aria-hidden="true" />
          {hasSession ? t("welcome.return") : t("welcome.begin")}
        </div>
      </div>
      <div className="welcome-meta">
        <span>{shortPath(workspace, t)}</span>
        <span className="welcome-dot">·</span>
        <span>{model ?? t("welcome.noModel")}</span>
        <span className="welcome-dot">·</span>
        <span>ACP over leader IPC</span>
      </div>
    </div>
  );
}
