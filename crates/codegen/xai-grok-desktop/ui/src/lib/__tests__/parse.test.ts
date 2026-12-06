import { describe, expect, it } from "vitest";

import { parsePermission, parseToolUpdate, permissionOptionId } from "../parse";
import type { PermissionOption } from "../session";

/**
 * The option list the leader sends for run_terminal_command
 * (design/permissions.md section 1). Rows 1 and 2 both have kind "allow_once":
 * the name/id is the only thing that separates session-wide always-approve
 * from a single "proceed".
 */
const LEADER_TERMINAL_OPTIONS: PermissionOption[] = [
  {
    optionId: "enable-always-approve",
    name: "Yes, and don't ask again for anything (always-approve mode)",
    kind: "allow_once",
  },
  { optionId: "allow-once", name: "Yes, proceed", kind: "allow_once" },
  {
    optionId: "reject-once",
    name: "No, and tell Grok what to do differently",
    kind: "reject_once",
  },
  {
    optionId: "reject-always-command",
    name: "Never allow: New-Item ...",
    kind: "reject_always",
  },
];

/** The canonical ACP option shape, used when the leader speaks plain ACP. */
const CANONICAL_OPTIONS: PermissionOption[] = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" },
];

const LF = String.fromCharCode(10);

describe("permissionOptionId", () => {
  it("maps Always allow to the leader's always-approve escalation", () => {
    expect(permissionOptionId(LEADER_TERMINAL_OPTIONS, "always_allow")).toBe(
      "enable-always-approve",
    );
  });

  it("maps Allow once to the plain proceed row, not the escalation sharing its kind", () => {
    expect(permissionOptionId(LEADER_TERMINAL_OPTIONS, "allow_once")).toBe(
      "allow-once",
    );
  });

  it("maps Deny to reject-once rather than the per-command reject-always row", () => {
    expect(permissionOptionId(LEADER_TERMINAL_OPTIONS, "deny")).toBe(
      "reject-once",
    );
  });

  it("recognises the canonical ACP option kinds", () => {
    expect(permissionOptionId(CANONICAL_OPTIONS, "always_allow")).toBe(
      "allow_always",
    );
    expect(permissionOptionId(CANONICAL_OPTIONS, "allow_once")).toBe(
      "allow_once",
    );
    expect(permissionOptionId(CANONICAL_OPTIONS, "deny")).toBe("reject_once");
  });

  it("falls back to canonical ids when the request advertises no options", () => {
    expect(permissionOptionId([], "deny")).toBe("deny");
    expect(permissionOptionId([], "allow_once")).toBe("allow_once");
    // No always-allow row exists, so the plain allow id is the safe fallback.
    expect(permissionOptionId([], "always_allow")).toBe("allow_once");
  });
});

describe("parsePermission", () => {
  it("reads the leader's terminal permission request payload", () => {
    const parsed = parsePermission({
      toolCallId: "call-permission-1",
      toolName: "terminal",
      title: "Run tests in a new terminal?",
      description: "Starts a PTY for up to 30 seconds.",
      command: "cargo test -p xai-acp-lib -- transport",
      options: LEADER_TERMINAL_OPTIONS,
    });

    expect(parsed.toolCallId).toBe("call-permission-1");
    expect(parsed.toolName).toBe("terminal");
    expect(parsed.title).toBe("Run tests in a new terminal?");
    expect(parsed.description).toBe("Starts a PTY for up to 30 seconds.");
    expect(parsed.command).toBe("cargo test -p xai-acp-lib -- transport");
    expect(parsed.options).toHaveLength(4);
    expect(parsed.options[0].kind).toBe("allow_once");
  });

  it("falls back to canonical deny/always/once rows when the request has none", () => {
    const parsed = parsePermission({ title: "Allow this action?" });

    expect(parsed.options.map((option) => option.optionId)).toEqual([
      "deny",
      "allow_always",
      "allow_once",
    ]);
    expect(permissionOptionId(parsed.options, "deny")).toBe("deny");
    expect(permissionOptionId(parsed.options, "always_allow")).toBe(
      "allow_always",
    );
    expect(permissionOptionId(parsed.options, "allow_once")).toBe("allow_once");
  });
});

describe("inferToolKind via parseToolUpdate", () => {
  it("uses the kind the first tool_call reports", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-read-1",
      title: "Read",
      kind: "read",
      status: "in_progress",
    });

    expect(parsed.toolKind).toBe("read");
  });

  it("infers execute from a 'Bash ...' title when no kind is sent", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-bash-1",
      title: "Bash cargo check -p xai-acp-lib",
    });

    expect(parsed.toolKind).toBe("execute");
  });

  it("infers execute from rawInput.command when there is no title", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-bash-1",
      rawInput: { command: "cargo check -p xai-acp-lib" },
    });

    expect(parsed.toolKind).toBe("execute");
  });

  it("leaves the family undefined when nothing identifies it", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-unknown-1",
    });

    expect(parsed.toolKind).toBeUndefined();
  });
});

describe("parseOutput via parseToolUpdate", () => {
  it("treats the execute description frame without a status as no output", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-bash-1",
      title: "Bash",
      kind: "execute",
      content: { type: "text", text: "cargo check -p xai-acp-lib" },
      rawInput: { command: "cargo check -p xai-acp-lib" },
    });

    expect(parsed.status).toBeUndefined();
    expect(parsed.output).toEqual([]);
  });

  it("collects text content once a status is reported", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-bash-1",
      title: "Bash",
      kind: "execute",
      status: "in_progress",
      content: [{ type: "text", text: ["line one", "line two"].join(LF) }],
    });

    expect(parsed.output).toEqual(["line one", "line two"]);
  });

  it("reads stdout out of rawOutput when the update carries no content", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-bash-1",
      title: "Bash",
      kind: "execute",
      status: "completed",
      rawOutput: {
        stdout: [
          "    Checking xai-acp-lib v0.1.0 (crates/codegen/xai-acp-lib)",
          "    Finished dev profile [unoptimized + debuginfo] target(s) in 2.4s",
        ].join(LF),
      },
    });

    expect(parsed.output).toEqual([
      "    Checking xai-acp-lib v0.1.0 (crates/codegen/xai-acp-lib)",
      "    Finished dev profile [unoptimized + debuginfo] target(s) in 2.4s",
    ]);
  });
});

describe("parseChangedFiles and content diffs", () => {
  it("keeps the per-file +/- stats the leader puts in rawInput.files", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-edit-1",
      title: "Edit",
      kind: "edit",
      status: "in_progress",
      rawInput: {
        file_path: "src/stdin_reader.rs",
        start_line: 41,
        files: [
          { path: "src/transport.rs", added: 42, removed: 0 },
          { path: "src/stdin_reader.rs", added: 18, removed: 7 },
          { path: "src/channel.rs", added: 6, removed: 9 },
        ],
      },
    });

    expect(parsed.hasStats).toBe(true);
    expect(parsed.changedFiles).toEqual([
      { path: "src/transport.rs", added: 42, removed: 0 },
      { path: "src/stdin_reader.rs", added: 18, removed: 7 },
      { path: "src/channel.rs", added: 6, removed: 9 },
    ]);
    // The tool card shows the stats of the file the edit targets.
    expect(parsed.added).toBe(18);
    expect(parsed.removed).toBe(7);
  });

  it("derives a changed file from an ACP diff content block", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-edit-2",
      title: "Edit",
      kind: "edit",
      content: [
        {
          type: "diff",
          path: "src/transport.rs",
          oldText: "let mut line = String::new();",
          newText: "let frame = transport::line_frame(&mut reader)?;",
        },
      ],
    });

    expect(parsed.diff).toEqual([
      { kind: "del", line: 1, text: "-let mut line = String::new();" },
      {
        kind: "add",
        line: 1,
        text: "+let frame = transport::line_frame(&mut reader)?;",
      },
    ]);
    expect(parsed.changedFiles).toEqual([
      { path: "src/transport.rs", added: 1, removed: 1 },
    ]);
  });

  it("computes stats from an explicit diff array when no file list is sent", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-edit-1",
      title: "Edit",
      kind: "edit",
      rawInput: {
        file_path: "src/stdin_reader.rs",
        start_line: 41,
        diff: [
          { type: "del", line: 41, text: "-    let mut line = String::new();" },
          {
            type: "add",
            line: 41,
            text: "+    let frame = transport::line_frame(&mut reader)?;",
          },
        ],
      },
    });

    expect(parsed.diff).toHaveLength(2);
    expect(parsed.diff[0]).toEqual({
      kind: "del",
      line: 41,
      text: "-    let mut line = String::new();",
    });
    expect(parsed.changedFiles).toEqual([
      { path: "src/stdin_reader.rs", added: 1, removed: 1 },
    ]);
  });

  it("drops the child's colour codes from command output", () => {
    const parsed = parseToolUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-ansi",
      kind: "execute",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "\u001b[33m1\u001b[39m\nplain" } }],
    });

    expect(parsed.output).toEqual(["1", "plain"]);
  });
});
