import { describe, expect, it } from "vitest";

import type { BridgeEvent, SessionUpdate } from "../events";
import {
  BUILTIN_MODES,
  createInitialState,
  findPermission,
  parseConfigOptions,
  planProgress,
  sessionReducer,
} from "../session";
import type { SessionRow, SessionState, ToolBlock } from "../session";

const CWD = "D:\\Code\\grok-build";
const SESSION_ID = "session-1";

/** The permission request the mock leader emits for a terminal call. */
const PERMISSION_REQUEST: BridgeEvent = {
  type: "acp:request",
  payload: {
    id: 77,
    kind: "permission",
    sessionId: SESSION_ID,
    payload: {
      toolCallId: "call-permission-1",
      toolName: "terminal",
      title: "Run tests in a new terminal?",
      description: "Starts a PTY for up to 30 seconds.",
      command: "cargo test -p xai-acp-lib -- transport",
      options: [
        { optionId: "deny", name: "Deny", kind: "reject_once" },
        { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
      ],
    },
  },
};

const SESSION_CATALOGUE = {
  sessionId: SESSION_ID,
  cwd: CWD,
  models: {
    currentModelId: "grok-4.6",
    availableModels: [
      { modelId: "grok-4.6", name: "grok-4.6", description: "default" },
      { modelId: "gpt-5.5", name: "gpt-5.5", description: "byok - openai" },
    ],
  },
  modes: {
    currentModeId: "plan",
    availableModes: [
      { id: "default", name: "Normal" },
      { id: "plan", name: "Plan" },
    ],
  },
  configOptions: [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "grok-4.6",
      options: [{ value: "grok-4.6", name: "grok-4.6" }],
    },
    {
      id: "reasoning_effort",
      name: "Reasoning Effort",
      category: "thought_level",
      type: "select",
      currentValue: "high",
      options: [
        { value: "high", name: "High" },
        { value: "medium", name: "Medium" },
        { value: "low", name: "Low" },
      ],
    },
  ],
};

function applyEvents(
  state: SessionState,
  ...events: BridgeEvent[]
): SessionState {
  return events.reduce<SessionState>(
    (current, event) => sessionReducer(current, { type: "event", event }),
    state,
  );
}

function updateEvent(update: SessionUpdate): BridgeEvent {
  return { type: "acp:update", payload: { sessionId: SESSION_ID, update } };
}

/** State right after ACP attached to session-1. */
function bootstrapped(): SessionState {
  return applyEvents(
    createInitialState(),
    { type: "acp:status", payload: { status: "ready" } },
    { type: "acp:session", payload: { sessionId: SESSION_ID, cwd: CWD } },
  );
}

function toolBlocks(state: SessionState): ToolBlock[] {
  const tools: ToolBlock[] = [];
  for (const item of state.items) {
    if (item.kind !== "assistant") {
      continue;
    }
    for (const block of item.blocks) {
      if (block.kind === "tool") {
        tools.push(block);
      }
    }
  }
  return tools;
}

describe("sessionReducer tool merge", () => {
  it("keeps toolKind, title and locations when tool_call_update omits them", () => {
    let state = bootstrapped();
    state = applyEvents(
      state,
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-read-1",
        title: "Read",
        kind: "read",
        status: "in_progress",
        locations: [
          { path: "src/stdin_reader.rs", line: 1 },
          { path: "src/transport.rs", line: 1 },
        ],
      }),
      // Follow-ups only report what changed: no kind, title or locations here.
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-read-1",
        status: "completed",
      }),
    );

    const tool = toolBlocks(state)[0];
    expect(tool.toolKind).toBe("read");
    expect(tool.title).toBe("Read");
    expect(tool.status).toBe("completed");
    expect(tool.locations).toHaveLength(2);
    expect(tool.endedAt).toBeTypeOf("number");
    expect(state.running).toBe(true);
  });
});

describe("sessionReducer permission gates", () => {
  function withPermission(): SessionState {
    return applyEvents(bootstrapped(), PERMISSION_REQUEST);
  }

  it("walks open -> submitting -> handled and keeps the chosen note", () => {
    let state = withPermission();
    expect(findPermission(state.items, 77)?.gate).toBe("open");
    expect(state.pendingPermissions).toBe(1);
    expect(state.running).toBe(true);

    state = sessionReducer(state, {
      type: "permission-submitting",
      requestId: 77,
      note: "Allow once",
    });
    expect(findPermission(state.items, 77)?.gate).toBe("submitting");
    expect(findPermission(state.items, 77)?.note).toBe("Allow once");
    expect(state.pendingPermissions).toBe(0);

    state = applyEvents(state, {
      type: "acp:resolved",
      payload: { toolCallId: "call-permission-1" },
    });
    expect(findPermission(state.items, 77)?.gate).toBe("handled");
    expect(findPermission(state.items, 77)?.note).toBe("Allow once");
    expect(state.pendingPermissions).toBe(0);
  });

  it("settles a submitting card once the tool starts moving", () => {
    let state = withPermission();
    state = sessionReducer(state, {
      type: "permission-submitting",
      requestId: 77,
      note: "Always allow",
    });
    state = applyEvents(
      state,
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-permission-1",
        status: "in_progress",
      }),
    );

    expect(findPermission(state.items, 77)?.gate).toBe("handled");
    expect(findPermission(state.items, 77)?.note).toBe("Always allow");
    expect(state.pendingPermissions).toBe(0);
  });

  it("returns a failed submission to open, then times out to handled", () => {
    let state = withPermission();
    state = sessionReducer(state, {
      type: "permission-submitting",
      requestId: 77,
      note: "Allow once",
    });
    state = sessionReducer(state, {
      type: "permission-failed",
      requestId: 77,
      message: "IPC closed",
    });
    expect(findPermission(state.items, 77)?.gate).toBe("open");
    expect(findPermission(state.items, 77)?.error).toBe("IPC closed");
    expect(state.pendingPermissions).toBe(1);

    state = sessionReducer(state, {
      type: "permission-submitting",
      requestId: 77,
      note: "Allow once",
    });
    state = sessionReducer(state, {
      type: "permission-timeout",
      requestId: 77,
    });
    expect(findPermission(state.items, 77)?.gate).toBe("handled");
    expect(findPermission(state.items, 77)?.note).toBe(
      "Allow once - the agent did not confirm",
    );
    expect(state.pendingPermissions).toBe(0);
  });

  it("marks an untouched card as handled when another window answers", () => {
    let state = withPermission();
    state = applyEvents(state, {
      type: "acp:resolved",
      payload: { toolCallId: "call-permission-1" },
    });
    expect(findPermission(state.items, 77)?.gate).toBe("handled");
    expect(findPermission(state.items, 77)?.note).toBe(
      "Answered in another window",
    );
    expect(state.pendingPermissions).toBe(0);
  });
});

describe("sessionReducer token accounting", () => {
  it("adds turn_completed usage and ignores the duplicate response_completed", () => {
    let state = bootstrapped();
    expect(state.tokensUsed).toBeNull();

    state = applyEvents(
      state,
      updateEvent({
        sessionUpdate: "turn_completed",
        usage: { totalTokens: 120 },
      }),
      updateEvent({
        sessionUpdate: "turn_completed",
        usage: { inputTokens: 30, outputTokens: 12 },
      }),
      // The leader repeats usage on response_completed; it must not be billed twice.
      updateEvent({
        sessionUpdate: "response_completed",
        usage: { totalTokens: 999 },
      }),
      updateEvent({
        sessionUpdate: "turn_completed",
        usage: { total_tokens: 8 },
      }),
    );

    expect(state.tokensUsed).toBe(170);
  });
});

describe("sessionReducer acp:session catalogue", () => {
  it("parses models and modes from the first acp:session", () => {
    const state = applyEvents(createInitialState(), {
      type: "acp:session",
      payload: SESSION_CATALOGUE,
    });

    expect(state.sessionId).toBe(SESSION_ID);
    expect(state.cwd).toBe(CWD);
    expect(state.models.map((model) => model.modelId)).toEqual([
      "grok-4.6",
      "gpt-5.5",
    ]);
    expect(state.models[1].label).toBe("gpt-5.5");
    expect(state.currentModelId).toBe("grok-4.6");
    expect(state.modes.map((mode) => mode.modeId)).toEqual(["default", "plan"]);
    expect(state.modes[1].label).toBe("Plan");
    expect(state.currentModeId).toBe("plan");
    expect(state.effortOptions.map((effort) => effort.value)).toEqual([
      "high",
      "medium",
      "low",
    ]);
    expect(state.currentEffort).toBe("high");
  });

  it("keeps the previous catalogue on a same-session replay without payload fields", () => {
    let state = applyEvents(createInitialState(), {
      type: "acp:session",
      payload: SESSION_CATALOGUE,
    });
    const models = state.models;
    const modes = state.modes;
    const efforts = state.effortOptions;

    state = applyEvents(state, {
      type: "acp:session",
      payload: { sessionId: SESSION_ID, replay: true },
    });

    expect(state.models).toEqual(models);
    expect(state.modes).toEqual(modes);
    expect(state.currentModelId).toBe("grok-4.6");
    expect(state.currentModeId).toBe("plan");
    expect(state.effortOptions).toEqual(efforts);
    expect(state.currentEffort).toBe("high");
    expect(state.cwd).toBe(CWD);
  });

  it("falls back to the builtin modes when the leader publishes none", () => {
    const state = applyEvents(createInitialState(), {
      type: "acp:session",
      payload: { sessionId: "session-2" },
    });

    expect(state.models).toEqual([]);
    expect(state.currentModelId).toBeNull();
    expect(state.modes).toEqual(BUILTIN_MODES);
    expect(state.currentModeId).toBe("default");
  });
});

describe("sessionReducer reasoning effort", () => {
  it("reads the effort select out of a config_option_update", () => {
    const state = applyEvents(createInitialState(), {
      type: "acp:update",
      payload: {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: "config_option_update",
          configOptions: [
            {
              id: "reasoning_effort",
              name: "Reasoning Effort",
              category: "thought_level",
              type: "select",
              currentValue: "medium",
              options: [
                { value: "medium", name: "Medium", description: "Balanced" },
                { value: "low", name: "Low" },
              ],
            },
          ],
        },
      },
    });

    expect(state.effortOptions.map((effort) => effort.value)).toEqual([
      "medium",
      "low",
    ]);
    expect(state.effortOptions[0].description).toBe("Balanced");
    expect(state.currentEffort).toBe("medium");
  });

  it("flattens a grouped select and ignores the model select", () => {
    const parsed = parseConfigOptions([
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "grok-4.6",
        options: [{ value: "grok-4.6", name: "grok-4.6" }],
      },
      {
        id: "reasoning_effort",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: [
          {
            name: "Faster",
            options: [
              { value: "low", name: "Low" },
              { value: "minimal" },
            ],
          },
        ],
      },
    ]);

    expect(parsed?.efforts.map((effort) => effort.value)).toEqual([
      "low",
      "minimal",
    ]);
    expect(parsed?.efforts[1].label).toBe("minimal");
    expect(parsed?.currentEffort).toBe("high");
  });

  it("reports an empty menu when the payload has no effort select", () => {
    const parsed = parseConfigOptions([
      { id: "model", category: "model", type: "select", options: [] },
    ]);

    expect(parsed).toEqual({ efforts: [], currentEffort: null });
  });

  it("returns null when the payload carries no array at all", () => {
    expect(parseConfigOptions(undefined)).toBeNull();
    expect(parseConfigOptions({ availableModels: [] })).toBeNull();
  });

  it("keeps the previous menu on a config_option_update without options", () => {
    let state = applyEvents(createInitialState(), {
      type: "acp:session",
      payload: SESSION_CATALOGUE,
    });
    const efforts = state.effortOptions;

    state = applyEvents(state, {
      type: "acp:update",
      payload: {
        sessionId: SESSION_ID,
        update: { sessionUpdate: "config_option_update" },
      },
    });

    expect(state.effortOptions).toEqual(efforts);
    expect(state.currentEffort).toBe("high");
  });
});

describe("sessionReducer reset and roster", () => {
  it("reset keeps the process-wide connection and the roster", () => {
    let state = bootstrapped();
    state = applyEvents(
      state,
      {
        type: "acp:status",
        payload: { status: "ready", detail: "leader pid 42" },
      },
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        messageId: "mock-agent",
        content: { type: "text", text: "hello" },
      }),
    );
    const rows: SessionRow[] = [
      {
        sessionId: SESSION_ID,
        title: "Refactor ACP transport layer",
        cwd: CWD,
        activity: "idle",
        resident: true,
      },
    ];
    state = sessionReducer(state, { type: "sessions", rows });
    expect(state.sessions).toEqual(rows);
    expect(state.items.length).toBeGreaterThan(0);

    const reset = sessionReducer(state, { type: "reset" });
    expect(reset.connection).toBe("ready");
    expect(reset.connectionDetail).toBe("leader pid 42");
    expect(reset.sessions).toEqual(rows);
    expect(reset.sessionId).toBeNull();
    expect(reset.items).toEqual([]);
    expect(reset.tokensUsed).toBeNull();
    expect(reset.title).toBe("New session");
  });

  it("adopts the roster title for the attached session", () => {
    let state = bootstrapped();
    expect(state.title).toBe("New session");

    state = sessionReducer(state, {
      type: "sessions",
      rows: [
        {
          sessionId: SESSION_ID,
          title: "Renamed in the rail",
          cwd: CWD,
          activity: "idle",
        },
      ],
    });

    expect(state.title).toBe("Renamed in the rail");
  });

  it("keeps a live title when the roster row has none yet", () => {
    let state = applyEvents(
      bootstrapped(),
      updateEvent({ sessionUpdate: "session_info_update", title: "Live title" }),
    );
    state = sessionReducer(state, {
      type: "sessions",
      rows: [{ sessionId: SESSION_ID, cwd: CWD, activity: "working" }],
    });

    expect(state.title).toBe("Live title");
  });
});

describe("sessionReducer plan and command catalogue", () => {
  it("maps a plan update into inspector items with progress", () => {
    let state = bootstrapped();
    state = applyEvents(
      state,
      updateEvent({
        sessionUpdate: "plan",
        entries: [
          { content: "inspect the repo", status: "completed" },
          { content: "apply the change", status: "in_progress" },
          { content: "run the tests" },
        ],
      }),
    );

    expect(state.plan.map((item) => item.content)).toEqual([
      "inspect the repo",
      "apply the change",
      "run the tests",
    ]);
    expect(state.plan.map((item) => item.status)).toEqual([
      "completed",
      "in_progress",
      "pending",
    ]);
    expect(planProgress(state.plan)).toEqual({ done: 1, total: 3 });
  });

  it("reads the slash command catalogue published by the leader", () => {
    let state = bootstrapped();
    state = applyEvents(
      state,
      updateEvent({
        sessionUpdate: "available_commands_update",
        availableCommands: [
          {
            name: "compact",
            description: "Compress conversation history",
            input: { hint: "[instructions]" },
          },
          { name: "context", description: "Show context usage" },
        ],
      }),
    );

    expect(state.commands.map((command) => command.name)).toEqual([
      "compact",
      "context",
    ]);
    expect(state.commands[0].label).toBe("/compact");
    expect(state.commands[0].hint).toBe("[instructions]");
    expect(state.commands[1].hint).toBeUndefined();
  });
});

describe("sessionReducer rename and delete", () => {
  const rows: SessionRow[] = [
    { sessionId: SESSION_ID, title: "First", cwd: CWD, activity: "idle", resident: true },
    { sessionId: "session-2", title: "Second", cwd: CWD, activity: "idle", resident: true },
  ];

  it("renames the current session and its roster row", () => {
    let state = sessionReducer(bootstrapped(), { type: "sessions", rows });
    state = sessionReducer(state, {
      type: "session-renamed",
      sessionId: SESSION_ID,
      title: "  Renamed  ",
    });

    expect(state.title).toBe("  Renamed  ");
    expect(state.sessions.find((row) => row.sessionId === SESSION_ID)?.title).toBe(
      "  Renamed  ",
    );
    expect(state.sessions.find((row) => row.sessionId === "session-2")?.title).toBe(
      "Second",
    );
  });

  it("removes a deleted row and keeps the attached session", () => {
    let state = sessionReducer(bootstrapped(), { type: "sessions", rows });
    state = sessionReducer(state, {
      type: "session-deleted",
      sessionId: "session-2",
    });

    expect(state.sessions.map((row) => row.sessionId)).toEqual([SESSION_ID]);
    expect(state.sessionId).toBe(SESSION_ID);
    expect(state.connection).toBe("ready");
  });

  it("detaches and clears the transcript when the current session is deleted", () => {
    let state = applyEvents(
      sessionReducer(bootstrapped(), { type: "sessions", rows }),
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        messageId: "mock-agent",
        content: { type: "text", text: "hello" },
      }),
    );
    expect(state.items.length).toBeGreaterThan(0);

    state = sessionReducer(state, {
      type: "session-deleted",
      sessionId: SESSION_ID,
    });

    expect(state.sessionId).toBeNull();
    expect(state.title).toBe("New session");
    expect(state.items).toEqual([]);
    expect(state.tokensUsed).toBeNull();
    expect(state.sessions.map((row) => row.sessionId)).toEqual(["session-2"]);
    // The process-wide connection survives a session teardown.
    expect(state.connection).toBe("ready");
  });
});

