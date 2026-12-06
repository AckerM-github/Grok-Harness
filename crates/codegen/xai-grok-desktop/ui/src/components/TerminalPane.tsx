import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  closePty,
  openPty,
  resizePty,
  subscribePty,
  writePty,
} from "../lib/pty";

/** Resize hints are coalesced: dragging the window fires many observer events. */
const FIT_DEBOUNCE_MS = 120;

const FONT_FAMILY =
  '"JetBrains Mono", "Cascadia Code", ui-monospace, Consolas, monospace';

/**
 * A real shell rendered with xterm.js.
 *
 * The shell is the desktop process's own PowerShell in a portable-pty session
 * (grok does not implement ACP `terminal/*`); this component only shuttles bytes
 * between xterm and the Tauri commands in `lib/pty.ts`.
 */
export function TerminalPane({ cwd }: { cwd: string | null }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) {
      return;
    }

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: FONT_FAMILY,
      fontSize: 12,
      lineHeight: 1.35,
      scrollback: 5000,
      theme: {
        background: "#0b0d14",
        foreground: "#dfe3ee",
        cursor: "#a99df0",
        selectionBackground: "rgba(153, 140, 255, 0.28)",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    term.focus();

    let disposed = false;
    let ptyId: string | null = null;
    let resizeTimer: number | undefined;
    /** Output can beat the `pty_open` response; hold it until the id exists. */
    const pendingOutput: string[] = [];

    const fitNow = (): void => {
      if (host.clientWidth === 0 || host.clientHeight === 0) {
        return;
      }
      try {
        fit.fit();
      } catch {
        // The host can be torn down mid-frame; the terminal is going away.
      }
    };

    const sendResize = (): void => {
      if (disposed || ptyId === null || term.cols <= 0 || term.rows <= 0) {
        return;
      }
      void resizePty(ptyId, term.cols, term.rows).catch(() => undefined);
    };

    const fitAndResize = (): void => {
      fitNow();
      sendResize();
    };

    const scheduleFit = (): void => {
      if (resizeTimer !== undefined) {
        window.clearTimeout(resizeTimer);
      }
      resizeTimer = window.setTimeout(fitAndResize, FIT_DEBOUNCE_MS);
    };

    const unsubscribe = subscribePty((event) => {
      if (disposed) {
        return;
      }
      if (event.type === "data") {
        if (ptyId === null) {
          pendingOutput.push(event.data);
        } else if (event.id === ptyId) {
          term.write(event.data);
        }
        return;
      }
      if (ptyId !== null && event.id === ptyId) {
        const reason = event.code === 0 ? "" : ` (exit code ${event.code})`;
        term.write(`\r\n\x1b[2m[shell exited${reason}]\x1b[0m\r\n`);
      }
    });

    const dataSubscription = term.onData((data) => {
      if (disposed || ptyId === null) {
        return;
      }
      void writePty(ptyId, data).catch(() => undefined);
    });

    const observer = new ResizeObserver(scheduleFit);
    observer.observe(host);

    // Size the new PTY from the rendered terminal instead of guessing.
    fitNow();
    void openPty({ cwd, cols: term.cols, rows: term.rows })
      .then((id) => {
        if (disposed) {
          void closePty(id).catch(() => undefined);
          return;
        }
        ptyId = id;
        for (const chunk of pendingOutput.splice(0)) {
          term.write(chunk);
        }
        sendResize();
      })
      .catch((error: unknown) => {
        if (disposed) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        term.write(`\r\n\x1b[31mfailed to start the shell: ${message}\x1b[0m\r\n`);
      });

    return () => {
      disposed = true;
      if (resizeTimer !== undefined) {
        window.clearTimeout(resizeTimer);
      }
      observer.disconnect();
      unsubscribe();
      dataSubscription.dispose();
      if (ptyId !== null) {
        void closePty(ptyId).catch(() => undefined);
      }
      term.dispose();
    };
  }, [cwd]);

  return <div className="terminal-pane" ref={hostRef} />;
}
