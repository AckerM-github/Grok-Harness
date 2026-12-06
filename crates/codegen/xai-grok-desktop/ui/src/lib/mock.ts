import type {
  AcpEventMap,
  AcpEventName,
  BridgeEvent,
  BridgeEventListener,
} from "./events";
import type { Bridge, FileHit, NewSessionResult } from "./bridge";
import type { SessionRow } from "./session";
const MODEL_NAME = "grok-4.6";

/** Mirrors the leader's `reasoning_effort` config option, for the mock picker. */
const MOCK_EFFORTS = [
  { value: "high", name: "High" },
  { value: "medium", name: "Medium" },
  { value: "low", name: "Low" },
];

/** Fixture tree for the `@` picker; matches the mock diff/read files. */
const MOCK_FILES: FileHit[] = [
  { path: "src/transport.rs", name: "transport.rs" },
  { path: "src/stdin_reader.rs", name: "stdin_reader.rs" },
  { path: "src/channel.rs", name: "channel.rs" },
  { path: "src/main.rs", name: "main.rs" },
  { path: "crates/codegen/xai-grok-desktop/src/tauri_app.rs", name: "tauri_app.rs" },
  {
    path: "crates/codegen/xai-grok-desktop/ui/src/components/Composer.tsx",
    name: "Composer.tsx",
  },
  {
    path: "crates/codegen/xai-grok-desktop/design/protocol-notes.md",
    name: "protocol-notes.md",
  },
];

let TITLE = "Refactor ACP transport layer";
const USER_TEXT =
  "把 stdio 的分帧抽成独立 transport，别再用 BufReader 逐行拼 buffer，Windows 上会有半包。顺便补一个半包场景的测试。";
const THOUGHT_TEXT =
  "先确认 stdin_reader 的现有读取路径，再把分帧拆到 transport::line_frame。";
const AGENT_TEXT =
  "现在的读取在 `stdin_reader.rs` 里直接把 BufReader::read_line 的结果当完整 JSON 用，遇到 Windows 管道半包就会解析失败。我已把 `stdin_reader.rs` 改为调用 `transport::line_frame`，由它负责字节流到完整帧，再做一层协议分发。\n\n接下来补一个 Windows 半包测试，确认 CRLF 和跨 chunk 的 JSON 都能正确拼回。";

const READ_FILES = [
  { path: "src/stdin_reader.rs", line: 1 },
  { path: "src/transport.rs", line: 1 },
  { path: "src/channel.rs", line: 1 },
];

const CHANGED_FILES = [
  { path: "src/transport.rs", added: 42, removed: 0 },
  { path: "src/stdin_reader.rs", added: 18, removed: 7 },
  { path: "src/channel.rs", added: 6, removed: 9 },
];

const DIFF = [
  { type: "del", line: 41, text: "-    let mut line = String::new();" },
  { type: "del", line: 42, text: "-    reader.read_line(&mut line)?;" },
  { type: "add", line: 41, text: "+    let frame = transport::line_frame(&mut reader)?;" },
  {
    type: "add",
    line: 42,
    text: "+    let msg: AcpRequest = serde_json::from_slice(&frame)?;",
  },
];

/*
 * Diff-panel fixtures: every CHANGED FILES row needs a structured diff, and
 * the session only keeps diffs that arrived on a tool update - so replay a
 * few extra Edit calls (including a whole-file delete). parse.ts drops the
 * @@ hunk headers; diffs.ts rebuilds them from the parsed line numbers.
 */
const TRANSPORT_DIFF = [
  "@@ -1,8 +1,8 @@",
  " use std::io::{self, BufRead, Read};",
  "-use xai_acp_lib::framing::LineReader;",
  "+use xai_acp_lib::transport::{self, LineFrame};",
  " ",
  " pub fn read_frame<R: BufRead>(reader: &mut R) -> io::Result<String> {",
  "-    let mut line = String::new();",
  "-    reader.read_line(&mut line)?;",
  "-    Ok(line)",
  "+    let mut frame = LineFrame::new();",
  "+    transport::copy_frames(reader, &mut frame)?;",
  "+    Ok(frame.into_string())",
  " }",
  "@@ -41,4 +41,7 @@ fn flush_pending(reader: &mut impl Read) -> io::Result<()> {",
  "     let mut buf = vec![0; 4096];",
  "-    let n = reader.read(&mut buf)?;",
  "-    pending.extend_from_slice(&buf[..n]);",
  "+    loop {",
  "+        let n = reader.read(&mut buf)?;",
  "+        pending.extend_from_slice(&buf[..n]);",
  "+        if n == 0 { break; }",
  "+    }",
  "     Ok(())",
].join("\n");

const CHANNEL_DIFF = [
  "@@ -12,5 +12,5 @@",
  " impl AcpChannel {",
  "-    pub fn read(&mut self) -> io::Result<Vec<u8>> {",
  "-        let mut buffer = Vec::new();",
  "+    pub fn read_frame(&mut self) -> io::Result<LineFrame> {",
  "+        let mut buffer = LineFrame::new();",
  "         self.reader.read_to_end(&mut buffer)?;",
  "     Ok(buffer)",
].join("\n");

const LEGACY_DIFF = [
  "@@ -1,13 +0,0 @@",
  "-fn legacy_pump() {",
  "-    let mut buffer = Vec::new();",
  "-    let mut out = String::new();",
  "-    loop {",
  "-        let n = stdin().read(&mut buffer)?;",
  "-        if n == 0 {",
  "-            break;",
  "-        }",
  "-        out.push_str(std::str::from_utf8(&buffer[..n])?);",
  "-    }",
  "-    process(&out);",
  "-    Ok(())",
  "-}",
].join("\n");

const PLAN = [
  { content: "读 stdin_reader.rs 现有实现", status: "completed", priority: "high" },
  { content: "抽出 transport::line_frame()", status: "completed", priority: "high" },
  { content: "改 AcpChannel::read 走新 transport", status: "in_progress", priority: "high" },
  { content: "补 Windows 半包测试", status: "pending", priority: "medium" },
];

const BASH_OUTPUT =
  "    Checking xai-acp-lib v0.1.0 (crates/codegen/xai-acp-lib)\n    Finished dev profile [unoptimized + debuginfo] target(s) in 2.4s";

const PERMISSION_COMMAND = "cargo test -p xai-acp-lib -- transport";

export function createMockBridge(): Bridge {
  const listeners = new Set<BridgeEventListener>();
  const timers = new Set<number>();
  let started = false;
  let generation = 0;
  let streamToken = 0;
  let sessionCounter = 0;
  let sessionId = "";
  let permissionTimer: number | null = null;
  let pendingPermission: { requestId: number; toolCallId: string } | null = null;

  const emit = <K extends AcpEventName>(
    type: K,
    payload: AcpEventMap[K],
  ): void => {
    for (const listener of listeners) {
      listener({ type, payload } as BridgeEvent);
    }
  };

  const schedule = (delay: number, callback: () => void): number => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      callback();
    }, delay);
    timers.add(id);
    return id;
  };

  const clearTimers = (): void => {
    for (const id of timers) {
      window.clearTimeout(id);
    }
    timers.clear();
    if (permissionTimer !== null) {
      window.clearTimeout(permissionTimer);
      permissionTimer = null;
    }
    pendingPermission = null;
    generation += 1;
    streamToken += 1;
  };

  const beginStream = (gen: number, text: string, delay = 0): void => {
    const token = ++streamToken;
    const chars = Array.from(text);
    chars.forEach((char, index) => {
      schedule(delay + index * 22, () => {
        if (gen !== generation || token !== streamToken) {
          return;
        }
        emit("acp:update", {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "mock-agent",
            content: { type: "text", text: char },
          },
        });
      });
    });
    schedule(delay + chars.length * 22 + 90, () => {
      if (gen !== generation || token !== streamToken) {
        return;
      }
      emit("acp:status", { status: "ready" });
    });
  };

  const startReplay = (): void => {
    clearTimers();
    const gen = generation;
    sessionCounter += 1;
    sessionId = `mock-session-${sessionCounter}`;
    const at = (delay: number, callback: () => void) => {
      schedule(delay, () => {
        if (gen === generation) {
          callback();
        }
      });
    };

    at(0, () => emit("acp:status", { status: "connecting" }));
    at(90, () => emit("acp:status", { status: "ready" }));
    at(160, () =>
      emit("acp:session", {
        sessionId,
        cwd: "D:\\Code\\grok-build",
        models: {
          currentModelId: MODEL_NAME,
          availableModels: [
            { modelId: "grok-4.6", name: "grok-4.6", description: "default" },
            { modelId: "mock-local", name: "mock-local", description: "local mock" },
            { modelId: "gpt-5.5", name: "gpt-5.5", description: "byok · openai" },
          ],
        },
        configOptions: [
          {
            id: "reasoning_effort",
            name: "Reasoning Effort",
            category: "thought_level",
            type: "select",
            currentValue: "high",
            options: MOCK_EFFORTS,
          },
        ],
      }),
    );
    at(210, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "session_info_update",
          title: TITLE,
        },
      }),
    );

    at(340, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "user_message_chunk",
          messageId: "mock-user-1",
          content: { type: "text", text: USER_TEXT },
        },
      }),
    );

    at(560, () =>
      emit("acp:update", {
        sessionId,
        update: { sessionUpdate: "plan", entries: PLAN },
      }),
    );

    at(760, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          messageId: "mock-thought-1",
          content: { type: "text", text: THOUGHT_TEXT },
        },
      }),
    );

    at(1320, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-read-1",
          title: "Read",
          kind: "read",
          status: "in_progress",
          locations: READ_FILES,
        },
      }),
    );
    at(1720, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "call-read-1",
          title: "Read",
          kind: "read",
          status: "completed",
        },
      }),
    );

    at(1980, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-edit-1",
          title: "Edit",
          kind: "edit",
          status: "in_progress",
          rawInput: {
            file_path: "src/stdin_reader.rs",
            start_line: 41,
            old_string:
              "    let mut line = String::new();\n    reader.read_line(&mut line)?;",
            new_string:
              "    let frame = transport::line_frame(&mut reader)?;\n    let msg: AcpRequest = serde_json::from_slice(&frame)?;",
            diff: DIFF,
            files: CHANGED_FILES,
          },
        },
      }),
    );
    at(2700, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "call-edit-1",
          title: "Edit",
          kind: "edit",
          status: "completed",
        },
      }),
    );

    at(2780, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-edit-2",
          title: "Edit",
          kind: "edit",
          status: "completed",
          rawInput: {
            file_path: "src/transport.rs",
            added: 42,
            removed: 0,
            diff: TRANSPORT_DIFF,
            files: [{ path: "src/transport.rs", added: 42, removed: 0 }],
          },
        },
      }),
    );
    at(2830, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-edit-3",
          title: "Edit",
          kind: "edit",
          status: "completed",
          rawInput: {
            file_path: "src/channel.rs",
            added: 6,
            removed: 9,
            diff: CHANNEL_DIFF,
            files: [{ path: "src/channel.rs", added: 6, removed: 9 }],
          },
        },
      }),
    );
    at(2880, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-edit-4",
          title: "Edit",
          kind: "edit",
          status: "completed",
          rawInput: {
            file_path: "src/legacy.rs",
            added: 0,
            removed: 12,
            diff: LEGACY_DIFF,
            files: [{ path: "src/legacy.rs", added: 0, removed: 12 }],
          },
        },
      }),
    );

    at(2950, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-bash-1",
          title: "Bash",
          kind: "execute",
          status: "in_progress",
          rawInput: { command: "cargo check -p xai-acp-lib" },
        },
      }),
    );
    at(5350, () =>
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "call-bash-1",
          title: "Bash",
          kind: "execute",
          status: "completed",
          rawOutput: { stdout: BASH_OUTPUT },
        },
      }),
    );

    at(5550, () => {
      const requestId = 77;
      const toolCallId = "call-permission-1";
      pendingPermission = { requestId, toolCallId };
      emit("acp:request", {
        id: requestId,
        kind: "permission",
        sessionId,
        payload: {
          toolCallId,
          toolName: "terminal",
          title: "Run tests in a new terminal?",
          description: "将创建 PTY 运行，最长 30 秒，输出实时回传到会话。",
          command: PERMISSION_COMMAND,
          options: [
            { optionId: "deny", name: "Deny", kind: "reject_once" },
            { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
            { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          ],
        },
      });

      permissionTimer = schedule(3000, () => {
        permissionTimer = null;
        if (gen !== generation || pendingPermission === null) {
          return;
        }
        const resolvedToolCallId = pendingPermission.toolCallId;
        pendingPermission = null;
        emit("acp:resolved", { toolCallId: resolvedToolCallId });
        beginStream(gen, AGENT_TEXT, 200);
      });
    });
  };

  return {
    newSession(_cwd) {
      startReplay();
      const result: NewSessionResult = { sessionId };
      return Promise.resolve(result);
    },

    listSessions() {
      const rows: SessionRow[] =
        sessionId === ""
          ? []
          : [
              {
                sessionId,
                title: TITLE,
                cwd: "D:\\Code\\grok-build",
                activity: "idle",
                lastChangeUnixMs: Date.now(),
                resident: true,
              },
            ];
      return Promise.resolve(rows);
    },

    renameSession(targetSessionId, title) {
      if (targetSessionId === sessionId) {
        TITLE = title;
        emit("acp:update", {
          sessionId,
          update: { sessionUpdate: "session_info_update", title },
        });
      }
      return Promise.resolve();
    },

    deleteSession(targetSessionId) {
      if (targetSessionId === sessionId) {
        sessionId = "";
      }
      return Promise.resolve();
    },

    loadSession(targetSessionId, cwd) {
      emit("acp:session", {
        sessionId: targetSessionId,
        cwd: cwd ?? "D:\\Code\\grok-build",
        replay: true,
      });
      return Promise.resolve();
    },

    prompt(targetSessionId, text, images) {
      if (targetSessionId.length === 0 || (text.length === 0 && !images?.length)) {
        return Promise.resolve();
      }
      const gen = generation;
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "user_message_chunk",
          messageId: `mock-user-followup-${Date.now()}`,
          content: { type: "text", text },
        },
      });
      schedule(360, () => {
        if (gen === generation) {
          beginStream(
            gen,
            "（mock）收到。接入 Rust 后，这条 prompt 会真正转发给 ACP agent；现在输入链路和流式渲染已经可以验证。",
          );
        }
      });
      return Promise.resolve();
    },

    setModel(_sessionId, modelId) {
      emit("acp:update", {
        sessionId,
        update: { sessionUpdate: "model_changed", model_id: modelId },
      });
      return Promise.resolve();
    },

    setMode(_sessionId, modeId) {
      emit("acp:update", {
        sessionId,
        update: { sessionUpdate: "current_mode_update", currentModeId: modeId },
      });
      return Promise.resolve();
    },

    setConfigOption(_sessionId, configId, value) {
      if (configId !== "reasoning_effort") {
        return Promise.resolve();
      }
      emit("acp:update", {
        sessionId,
        update: {
          sessionUpdate: "config_option_update",
          configOptions: [
            {
              id: "reasoning_effort",
              name: "Reasoning Effort",
              category: "thought_level",
              type: "select",
              currentValue: value,
              options: MOCK_EFFORTS,
            },
          ],
        },
      });
      return Promise.resolve();
    },

    answer(id, _result) {
      if (pendingPermission === null || pendingPermission.requestId !== id) {
        return Promise.resolve();
      }
      const gen = generation;
      pendingPermission = null;
      if (permissionTimer !== null) {
        window.clearTimeout(permissionTimer);
        timers.delete(permissionTimer);
        permissionTimer = null;
      }
      schedule(180, () => {
        if (gen === generation) {
          beginStream(gen, AGENT_TEXT);
        }
      });
      return Promise.resolve();
    },

    cancel(_sessionId) {
      clearTimers();
      emit("acp:status", { status: "ready" });
      return Promise.resolve();
    },

    windowControl(_action) {
      return Promise.resolve();
    },

    readSettings() {
      return Promise.resolve({
        grokHome: "C:\\Users\\you\\.grok",
        configPath: "C:\\Users\\you\\.grok\\config.toml",
        configExists: true,
        authJson: false,
        defaultModel: "mock-local",
        models: [
          {
            modelId: "mock-local",
            model: "mock-model",
            baseUrl: "http://127.0.0.1:8899/v1",
            apiBackend: "chat_completions",
            contextWindow: 32768,
            hasApiKey: true,
          },
          { modelId: "remote", model: "gpt-5.5", envKey: "OPENAI_API_KEY" },
        ],
        lastWorkspace: "D:\\Code\\grok-build",
      });
    },

    setWorkspace(path) {
      return Promise.resolve(path);
    },

    pickWorkspace() {
      return Promise.resolve("D:\\Code\\grok-build");
    },

    openConfig() {
      return Promise.resolve();
    },

    reconnect() {
      emit("acp:status", { status: "ready" });
      return Promise.resolve();
    },

    searchFiles(query) {
      const needle = query.trim().toLowerCase();
      return Promise.resolve(
        MOCK_FILES.filter(
          (hit) =>
            needle.length === 0 ||
            hit.path.toLowerCase().includes(needle) ||
            hit.name.toLowerCase().includes(needle),
        ),
      );
    },

    subscribe(listener) {
      listeners.add(listener);
      if (!started) {
        started = true;
        startReplay();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          started = false;
          clearTimers();
        }
      };
    },
  };
}
