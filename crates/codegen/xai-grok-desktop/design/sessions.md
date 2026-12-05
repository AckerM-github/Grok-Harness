# Sessions: roster, attach and replay

The desktop window is one ACP client attached to the shared leader. Two calls
turn that into a usable left rail.

## Roster — `x.ai/sessions/list`

An ACP **extension method** (leading underscore on the wire, unprefixed on the
agent side). No params. The leader answers with every resident session plus
recently-touched `dormant` sessions read from disk:

```json
{ "sessions": [{
  "sessionId": "sess-…", "title": "Refactor ACP transport layer",
  "cwd": "D:\\Code\\grok-build", "isWorktree": false, "modelId": "lan",
  "yolo": false, "activity": "idle", "resident": true,
  "lastChangeUnixMs": 1796480000000, "origin": {"kind": "local"}
}]}
```

- `activity`: `working` | `idle` | `needs_input` | `dormant` | `completed` | `dead`
  (`xai-grok-shell/src/agent/roster.rs:19-34`).
- `title` is absent until the first turn ends; the rail falls back to the id.
- The leader also broadcasts `x.ai/sessions/changed` (`upserted`/`removed`).
  The desktop does **not** subscribe: it polls the list when the connection
  becomes ready and after each turn, which is the only two edges that matter
  for a single-window client.

Rust: `AcpClient::list_sessions()` → `Vec<SessionSummary>`
(`src/acp/client.rs`), Tauri command `list_sessions`, bridge
`listSessions()` → `normalizeSessionRows()`.

## Attach — `session/load`

```json
{ "sessionId": "sess-…", "cwd": "D:\\Code\\grok-build", "mcpServers": [] }
```

The leader replays the transcript as ordinary `session/update` notifications
**while the call is still in flight** (`mvp_agent/session_setup.rs` builds an
`AttachOperation::Load`; replay can be suppressed with `_meta.no_replay`, which
the desktop never sends).

That ordering is the one trap: the UI must already be on the target session when
the first replayed update lands. `load_session` therefore emits `acp:session`
(early, `replay: true`, cwd only) **before** awaiting the ACP call, then emits it
again with the model and mode catalogues once the response arrives.

`session/load` does not republish `models`/`modes` reliably, so after a load the
composer falls back to `null` model until a `model_changed` arrives. Titles come
from the roster row, not from `session_info_update`.

## UI state

`SessionState.sessions` holds the roster; `createInitialState` empties it, so the
`reset`, `acp:session` branches explicitly carry `sessions: state.sessions` over.
`useSession().openSession(row)` dispatches `reset` then calls the bridge. Rows
are bucketed Today / Yesterday / Older by `lastChangeUnixMs`; the active row is
always rendered even when the leader has not listed it yet.

## Verification

```powershell
# with the app running and CDP on :9222
node D:\dshworkspace\grok-desktop\cdp-sessions.mjs
```

Expected: the rail lists at least the current session; clicking another row
switches the title, replays the transcript (user bubbles, tool cards) and keeps
the connection pill on Ready.
