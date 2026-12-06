// Dependency-free Chrome DevTools Protocol client for the grok desktop e2e
// scenarios.
//
// The Tauri app must be launched with
//   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>
// so that http://127.0.0.1:<port>/json/list exposes the webview page.
//
// Requires Node 22+ (global fetch and global WebSocket). No npm dependencies.
//
// Usage:
//   import { connect, sleep } from "../lib/cdp.mjs";
//   const cdp = await connect();            // CDP_PORT or 9222
//   await cdp.click(".new-session");
//   const title = await cdp.text(".conversation-title");
//   await cdp.screenshot("out/example.png");
//   cdp.close();

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_CDP_PORT = 9222;

export function defaultPort() {
  const raw = process.env.CDP_PORT;
  if (raw === undefined || raw === "") {
    return DEFAULT_CDP_PORT;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(
      "CDP_PORT must be an integer between 1 and 65535, got " + JSON.stringify(raw),
    );
  }
  return port;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(err) {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function jsString(value) {
  return JSON.stringify(String(value));
}

function truncate(value, max) {
  const text = String(value);
  if (text.length <= max) {
    return text;
  }
  return text.slice(0, max) + "…";
}

function describeException(exceptionDetails) {
  if (!exceptionDetails) {
    return "unknown exception";
  }
  if (exceptionDetails.exception && exceptionDetails.exception.description) {
    return exceptionDetails.exception.description;
  }
  if (exceptionDetails.text) {
    return exceptionDetails.text;
  }
  return JSON.stringify(exceptionDetails);
}

function pageRank(target) {
  const url = String(target.url || "").toLowerCase();
  if (url.indexOf("localhost:5173") !== -1 || url.indexOf("127.0.0.1:5173") !== -1) {
    return 3;
  }
  if (url.indexOf("tauri://localhost") !== -1 || url.indexOf("http://tauri.localhost") !== -1) {
    return 2;
  }
  if (url.indexOf("index.html") !== -1) {
    return 1;
  }
  return 0;
}

async function fetchTargets(port) {
  const endpoint = "http://127.0.0.1:" + port + "/json/list";
  let response;
  try {
    response = await fetch(endpoint);
  } catch (err) {
    throw new Error(
      "cannot reach the CDP endpoint " + endpoint + " (" + errorMessage(err) + "). " +
        "Start the app with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=" +
        port + " and make sure it finished launching.",
    );
  }
  if (!response.ok) {
    throw new Error("CDP " + endpoint + " returned HTTP " + response.status);
  }
  const payload = await response.json();
  if (!Array.isArray(payload)) {
    throw new Error("CDP " + endpoint + " did not return an array of targets");
  }
  return payload;
}

// All targets reported by the DevTools endpoint (pages, service workers, ...).
export async function listPages(port = defaultPort()) {
  return await fetchTargets(port);
}

// Pick the webview page target. When several pages exist (devtools, about:blank)
// prefer the Vite dev URL, then the Tauri app URL, then the first page.
export async function findPage(port = defaultPort()) {
  const targets = await fetchTargets(port);
  const pages = targets.filter(
    (target) =>
      target &&
      target.type === "page" &&
      typeof target.webSocketDebuggerUrl === "string" &&
      target.webSocketDebuggerUrl.length > 0,
  );
  if (pages.length === 0) {
    const seen = targets
      .map((target) => String(target.type || "?") + ":" + String(target.url || target.title || "?"))
      .join(", ");
    throw new Error(
      "no debuggable page target on port " + port + " (targets: " + (seen || "none") + ")",
    );
  }
  pages.sort((a, b) => pageRank(b) - pageRank(a));
  return pages[0];
}

export async function connect(port = defaultPort()) {
  const target = await findPage(port);
  const client = await CdpClient.open(target.webSocketDebuggerUrl, port, {
    url: target.url,
    title: target.title,
    id: target.id,
  });
  return client;
}

export class CdpClient {
  constructor(ws, port, target) {
    this.ws = ws;
    this.port = port;
    this.target = target;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;

    ws.addEventListener("message", (event) => this.onMessage(event));
    ws.addEventListener("close", () => {
      this.closed = true;
      for (const [id, entry] of this.pending) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(new Error("CDP socket closed while waiting for " + entry.method));
      }
    });
  }

  static async open(webSocketUrl, port, target) {
    const ws = new WebSocket(webSocketUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = (event) => {
        cleanup();
        reject(
          new Error(
            "could not open the CDP websocket " + webSocketUrl + " (" +
              String((event && event.message) || "connection error") + ")",
          ),
        );
      };
      const onClose = () => {
        cleanup();
        reject(new Error("CDP websocket " + webSocketUrl + " closed before it opened"));
      };
      const cleanup = () => {
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("error", onError);
        ws.removeEventListener("close", onClose);
      };
      ws.addEventListener("open", onOpen);
      ws.addEventListener("error", onError);
      ws.addEventListener("close", onClose);
    });
    return new CdpClient(ws, port, target);
  }

  onMessage(event) {
    let raw = event.data;
    if (typeof raw !== "string") {
      if (raw instanceof ArrayBuffer) {
        raw = Buffer.from(raw).toString("utf8");
      } else {
        raw = String(raw);
      }
    }
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return; // ignore non-JSON frames
    }
    if (!message || typeof message.id !== "number") {
      return; // protocol event, no request id
    }
    const entry = this.pending.get(message.id);
    if (!entry) {
      return;
    }
    this.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) {
      entry.reject(
        new Error(entry.method + " failed: " + JSON.stringify(message.error)),
      );
    } else {
      entry.resolve(message.result === undefined ? {} : message.result);
    }
  }

  send(method, params = {}, timeoutMs = 120000) {
    if (this.closed) {
      return Promise.reject(new Error(method + ": CDP socket is closed"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(method + ": no CDP response after " + timeoutMs + "ms"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error(method + ": could not send CDP request (" + errorMessage(err) + ")"));
      }
    });
  }

  // Evaluate a JavaScript expression in the page. Throws when the expression
  // throws, otherwise returns the JSON value of the result.
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression: String(expression),
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        "page evaluate threw: " + describeException(result.exceptionDetails) +
          "\n  expression: " + truncate(expression, 300),
      );
    }
    const remote = result.result;
    if (!remote || remote.type === "undefined") {
      return undefined;
    }
    return remote.value;
  }

  async click(selector) {
    const clicked = await this.evaluate(
      "(function(){var el=document.querySelector(" + jsString(selector) + ");" +
        "if(!el) return false; el.click(); return true;})()",
    );
    if (!clicked) {
      throw new Error("click: no element matches selector " + JSON.stringify(selector));
    }
    return true;
  }

  // innerText of the first element matching selector, trimmed; null when absent.
  async text(selector) {
    const value = await this.evaluate(
      "(function(){var el=document.querySelector(" + jsString(selector) + ");" +
        "if(!el) return null;" +
        "var t=el.innerText; if(t===undefined||t===null) t=el.textContent;" +
        "return t===undefined||t===null?null:String(t).trim();})()",
    );
    if (value === undefined || value === null) {
      return null;
    }
    return String(value);
  }

  // Poll predicateExpr until it returns a truthy value or the timeout expires.
  // Navigation tears down the execution context; such errors are retried.
  async waitFor(predicateExpr, timeoutMs = 15000, intervalMs = 100) {
    const started = Date.now();
    let lastValue;
    let lastError = null;
    while (Date.now() - started <= timeoutMs) {
      try {
        lastValue = await this.evaluate(predicateExpr);
        if (lastValue) {
          return lastValue;
        }
      } catch (err) {
        lastError = err;
      }
      await sleep(intervalMs);
    }
    let detail = "";
    if (lastValue !== undefined) {
      detail += " (last value: " + truncate(JSON.stringify(lastValue), 200) + ")";
    }
    if (lastError) {
      detail += " (last error: " + truncate(errorMessage(lastError), 300) + ")";
    }
    throw new Error(
      "waitFor timed out after " + timeoutMs + "ms: " + truncate(predicateExpr, 220) + detail,
    );
  }

  async screenshot(filePath) {
    const result = await this.send("Page.captureScreenshot", { format: "png" });
    if (!result.data) {
      throw new Error("Page.captureScreenshot returned no data");
    }
    const absolute = path.resolve(filePath);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, Buffer.from(result.data, "base64"));
    return absolute;
  }

  async reload(options = {}) {
    await this.send("Page.reload", { ignoreCache: options.ignoreCache !== false });
  }

  async insertText(text) {
    await this.send("Input.insertText", { text: String(text) });
  }

  async pressKey(key, modifiers = 0) {
    const info = keyInfo(String(key));
    const base = {
      modifiers,
      key: String(key),
      code: info.code,
      windowsVirtualKeyCode: info.vk,
      nativeVirtualKeyCode: info.vk,
    };
    await this.send("Input.dispatchKeyEvent", { ...base, type: "rawKeyDown" });
    await this.send("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  }

  close() {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

// CDP modifier bitmask: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift.
export const MODIFIER = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

const NAMED_KEYS = {
  Enter: { code: "Enter", vk: 13 },
  Escape: { code: "Escape", vk: 27 },
  Tab: { code: "Tab", vk: 9 },
  Space: { code: "Space", vk: 32 },
  Backspace: { code: "Backspace", vk: 8 },
  Delete: { code: "Delete", vk: 46 },
  Home: { code: "Home", vk: 36 },
  End: { code: "End", vk: 35 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
};

function keyInfo(key) {
  if (NAMED_KEYS[key]) {
    return NAMED_KEYS[key];
  }
  if (/^[a-zA-Z]$/.test(key)) {
    const upper = key.toUpperCase();
    return { code: "Key" + upper, vk: upper.charCodeAt(0) };
  }
  if (/^[0-9]$/.test(key)) {
    return { code: "Digit" + key, vk: key.charCodeAt(0) };
  }
  throw new Error("pressKey: unsupported key " + JSON.stringify(key));
}
