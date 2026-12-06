import { isMockMode, isTauriEnvironment } from "./bridge";

// The rest of the UI talks to Tauri through `window.__TAURI_INTERNALS__`
// (bridge.ts does the same) so the bundle carries no @tauri-apps/api copy and
// the browser preview keeps working. These are the two pieces the shell needs.
interface TauriInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  transformCallback(callback: (payload: unknown) => void, once?: boolean): number;
}

function tauriInternals(): TauriInternals | undefined {
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternals })
    .__TAURI_INTERNALS__;
}

function invokePty<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const internals = tauriInternals();
  if (internals === undefined) {
    return Promise.reject(new Error("Tauri is not available in this context"));
  }
  return internals.invoke<T>(command, args);
}

/** Geometry the terminal hands to the Rust side. */
export interface OpenPtyOptions {
  cwd: string | null;
  cols: number;
  rows: number;
}

/** One chunk of shell output. */
export interface PtyDataEvent {
  type: "data";
  id: string;
  data: string;
}

/** The shell process ended; `code` is -1 when the exit status is unknown. */
export interface PtyExitEvent {
  type: "exit";
  id: string;
  code: number;
}

export type PtyEvent = PtyDataEvent | PtyExitEvent;
export type PtyListener = (event: PtyEvent) => void;

/**
 * The local shell is a desktop-only feature. In a plain browser (and in the
 * mock build) there is no Tauri IPC, so the bridge falls back to an echo fake:
 * `pnpm dev` still renders a working-looking terminal instead of an error.
 */
export function isMockPty(): boolean {
  return !isTauriEnvironment() || isMockMode();
}

const mockListeners = new Set<PtyListener>();
let mockSequence = 0;

function emitMock(event: PtyEvent): void {
  for (const listener of mockListeners) {
    listener(event);
  }
}

function mockOpen(options: OpenPtyOptions): string {
  const id = `mock-pty-${++mockSequence}`;
  const cwd = options.cwd ?? "C:\\";
  window.setTimeout(() => {
    emitMock({
      type: "data",
      id,
      data: `Windows PowerShell (mock shell, input is echoed)\r\nPS ${cwd}> `,
    });
  }, 0);
  return id;
}

function mockWrite(id: string, data: string): void {
  if (data.length === 0) {
    return;
  }
  // The echo fake proves the browser data path end to end: keystrokes reach the
  // shell bridge and come back as PTY output, exactly like the real session.
  window.setTimeout(() => {
    emitMock({ type: "data", id, data: data.replace(/\r/g, "\r\n") });
  }, 0);
}

/** Start a shell in a real pseudoterminal and resolve with its session id. */
export async function openPty(options: OpenPtyOptions): Promise<string> {
  const cwd = options.cwd ?? null;
  const cols = Math.max(0, Math.round(options.cols));
  const rows = Math.max(0, Math.round(options.rows));
  if (isMockPty()) {
    return mockOpen({ cwd, cols, rows });
  }
  return invokePty<string>("pty_open", { cwd, cols, rows });
}

/** Forward terminal input to the shell. */
export async function writePty(id: string, data: string): Promise<void> {
  if (isMockPty()) {
    mockWrite(id, data);
    return;
  }
  await invokePty("pty_write", { id, data });
}

/** Tell the shell that its viewport changed. */
export async function resizePty(
  id: string,
  cols: number,
  rows: number,
): Promise<void> {
  if (isMockPty()) {
    return;
  }
  await invokePty("pty_resize", { id, cols, rows });
}

/** Kill the shell (used when the terminal component unmounts). */
export async function closePty(id: string): Promise<void> {
  if (isMockPty()) {
    return;
  }
  await invokePty("pty_close", { id });
}

/**
 * Subscribe to `pty:data` / `pty:exit`. Listeners are installed asynchronously
 * by the Tauri event plugin; the returned function is safe to call at any time,
 * including before the listeners finished registering.
 */
export function subscribePty(listener: PtyListener): () => void {
  if (isMockPty()) {
    mockListeners.add(listener);
    return () => {
      mockListeners.delete(listener);
    };
  }

  let disposed = false;
  const unlisteners: Array<() => void> = [];
  const register = (name: string, deliver: (payload: unknown) => void): void => {
    const internals = tauriInternals();
    if (internals === undefined) {
      return;
    }
    // The event plugin wraps payloads as {event, id, payload}; unwrap before
    // handing them to the caller.
    const handler = internals.transformCallback((raw: unknown) => {
      if (disposed) {
        return;
      }
      const payload =
        typeof raw === "object" && raw !== null && "payload" in raw
          ? (raw as { payload: unknown }).payload
          : raw;
      deliver(payload);
    });
    void invokePty<number>("plugin:event|listen", {
      event: name,
      target: { kind: "Any" },
      handler,
    })
      .then((eventId) => {
        const unlisten = () => {
          void invokePty("plugin:event|unlisten", {
            event: name,
            target: { kind: "Any" },
            eventId,
          }).catch(() => undefined);
        };
        if (disposed) {
          unlisten();
        } else {
          unlisteners.push(unlisten);
        }
      })
      .catch((error: unknown) => {
        console.warn("[pty] unable to subscribe to a shell event", error);
      });
  };

  register("pty:data", (payload) => {
    const chunk = payload as { id?: unknown; data?: unknown } | null;
    if (typeof chunk?.id === "string" && typeof chunk.data === "string") {
      listener({ type: "data", id: chunk.id, data: chunk.data });
    }
  });
  register("pty:exit", (payload) => {
    const exit = payload as { id?: unknown; code?: unknown } | null;
    if (typeof exit?.id === "string") {
      listener({
        type: "exit",
        id: exit.id,
        code: typeof exit.code === "number" ? exit.code : -1,
      });
    }
  });

  return () => {
    disposed = true;
    for (const unlisten of unlisteners.splice(0)) {
      unlisten();
    }
  };
}