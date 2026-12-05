# Commands, session modes and the terminal panel

How the desktop shell gets each of the three surfaces the mock drew, and what the
leader actually publishes for them. Verified against `main @ 2bdd1d6a` on
2026-12-05.

## 1. Slash commands come from the session, not from the UI

`session/new` starts a turn of `_x.ai/session/setup` phases; once the session is
up the leader pushes a standard `available_commands_update`:

```
{ "sessionUpdate": "available_commands_update",
  "availableCommands": [ { "name": "compact", "description": "Compress ...",
                           "input": null, "_meta": { ... } }, ... ],
  "_meta": { "tools": [ 24 entries ] } }
```

The nine commands the live LAN session advertised were `/compact`,
`/always-approve`, `/context`, `/session-info`, `/feedback`,
`/deep-research`, `/workflow`, `/goal`, `/loop`. They are the TUI's own
command table, so the desktop palette must not keep a copy: `ui/src/lib/session.ts`
parses the update (`parseCommands`) and the palette renders whatever arrived.

Submitting one is an ordinary `session/prompt` whose text is `"/" + name`; the
leader expands it, so no extra RPC is needed.

`_meta.tools` is the 24-entry tool catalogue. The UI ignores it today; it is the
natural source for a `@`-mention or tool-picker surface later.

## 2. Session modes: the leader never publishes a set

ACP puts `modes: { currentModeId, availableModes }` on `NewSessionResponse`, but
`xai-grok-shell/src/agent/mvp_agent/session_setup.rs:918` builds the response with
`.models(...)` and `.config_options(...)` only. `config_options` carries the model
and reasoning-effort selectors — not the mode.

The TUI therefore does not read modes from the wire either:
`xai-grok-pager/src/app/dispatch/modes.rs:903` `mode_choices` falls back to a
built-in `Normal` / `Plan` pair whenever `available_modes` is empty, and Shift+Tab
cycles that list.

`ui/src/lib/session.ts` mirrors the fallback (`BUILTIN_MODES`: `default`,
`plan`, `ask`), so the picker and `Ctrl Shift P` work on the first session
without waiting for a catalogue that never comes. A published set, if a future
leader starts sending one, still wins.

Switching is a standard client request:

```json
{ "method": "session/set_mode",
  "params": { "sessionId": "...", "modeId": "plan" } }
```

The agent applies it (`xai-grok-shell/src/session/acp_session_impl/session_mode.rs:44`)
and broadcasts `current_mode_update` with `currentModeId`, which is the only
confirmation the UI gets — so the chip is optimistic-free: it changes when the
update lands, not when the click happens.

Wire ids are `default` / `plan` / `ask`
(`xai-grok-tools/src/types/session_mode.rs:11`); an unknown id silently degrades
to `default`, so a typo shows up as "the mode did not change".

Not to be confused with `PermissionMode`
(`xai-grok-agent/src/config.rs:918`: `default | acceptEdits | auto | dontAsk |
bypassPermissions | plan`). That is a launch-time policy; only
`bypassPermissions` is wired at spawn, and `/always-approve` is the in-session
equivalent. The desktop shell does not expose it as a setting.

## 3. Terminal panel reads tool output, it does not own a PTY

The leader runs commands itself (`terminal/create` never reaches the desktop
client for agent-initiated calls) and reports the result on the tool call:

```
tool_call              { toolCallId, kind: "execute", title, rawInput: { command } }
tool_call_update       { toolCallId, status: "completed",
                         content: [ { type: "content", content: { type: "text", text } } ],
                         rawOutput: { ... } }
```

`latestCommandRun` (`ui/src/lib/session.ts`) walks the thread backwards to the
most recent `kind: "execute"` block and returns its command, captured output
lines and status; the inspector renders exactly that. Nothing is buffered in a
hidden PTY, so the panel cannot drift from what the agent saw.

## 4. Keybindings

| Keys | Surface |
| --- | --- |
| `Ctrl K` | Command palette (commands, then actions) |
| `Ctrl Shift P` | Palette filtered to session modes |
| `Ctrl ,` | Settings panel |
| `Enter` / `Shift Enter` | Send / newline in the composer |
| `Esc` | Close palette, mode menu or settings |

Arrow keys move the palette selection, `Enter` runs it. Rows are filtered by a
case-insensitive substring over label and description; a leading `/` is stripped
so `/comp` and `comp` behave the same.

## 5. Related

- `design/permissions.md` — the `session/request_permission` option table, the
  Allow once / Always allow mapping, and the card's three-state gate.
- `design/byok-models.md` — where the model list comes from.
- `design/settings-panel.md` — workspace, config path and the read-only settings panel.

The terminal panel reads the last `execute` tool call from the thread instead of
owning a PTY: `latestCommandRun(items)` in `ui/src/lib/session.ts` returns the
command, its streamed output and the tool status, so the panel and the thread card
never disagree.
