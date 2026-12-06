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


## Manage — rename and delete

Both are extension methods and both need the **leading underscore on the wire**.
The ACP decoder only routes an unknown method to `ext_method` when the name is
underscore-prefixed; the leader strips it again (`leader/protocol.rs:601`,
`leader/server.rs:481-492`). Sending `x.ai/session/rename` is rejected; send
`_x.ai/session/rename`.

```jsonc
// _x.ai/session/rename  → {"success": true}
{ "sessionId": "sess-…", "title": "New title", "cwd": "D:\\Code\\grok-build" }

// _x.ai/session/delete  → {"success": true}
{ "sessionId": "sess-…", "cwd": "D:\\Code\\grok-build" }
```

- `cwd` is optional on the wire but always sent by the rail (it is what keys a
  session's on-disk directory); the roster row carries it.
- Rename of a resident session is persisted through the leader's persistence
  FIFO and broadcasts `session_summary_generated` (`session_admin.rs:354`).
- Delete tears the live session down first, then removes the history
  (`session_admin.rs:444-448`). A delete that races a still-finishing turn can
  therefore be followed by a late summary write; the UI treats the id as dead
  for the rest of the window either way.

### The reload trap

`SessionSlot` in `src/tauri_app.rs` caches the last `acp:session` payload and
replays it when the webview finishes loading (Ctrl+R). If the slot kept a
deleted session, every reload resurrected the id in the frontend, which wrote
it straight back into the `grok.desktop.lastSessionId` restore pointer. The
delete command now clears the slot when the deleted session is the one in it.

Frontend guard: `useSession` keeps a `deletedRef` set, the persist effect
refuses to store a deleted id, and the restore effect refuses to reopen one.

### Rail interactions

- Search: the box filters title + cwd (case-insensitive). `/` focuses it from
  anywhere outside an input; **Ctrl+K belongs to the command palette**.
- Rename: hover a row (or focus it) to reveal the pencil, or double-click the
  row. Enter commits, Esc cancels; the draft is trimmed and an unchanged or
  empty title is a no-op.
- Delete: the trash button swaps the row for an inline "Delete this session?"
  confirm (Delete / Cancel) — no modal. Deleting the current session also
  clears its transcript, returns the title to `New session` and removes the
  restore pointer.
- A failed call surfaces its text in `.session-error` under the list; the row
  stays busy (`…`) until the call settles.

## Verification

```powershell
# with the app running and CDP on :9222
node D:\dshworkspace\grok-desktop\cdp-sessions.mjs
```

Expected: the rail lists at least the current session; clicking another row
switches the title, replays the transcript (user bubbles, tool cards) and keeps
the connection pill on Ready.

Management flows (rename / delete / delete-current) are driven by
`cdp-manage.mjs` and `cdp-delete.mjs` in the same directory. Expected console
markers: `SEARCH_OK true`, `RENAMED_ROW` present, `RENAME_PERSISTED true`,
`DELETE_GONE true`, `DELETE_B` showing `"title":"New session"` and
`"stored":null`, and `RELOAD_B_GONE true` after a reload (no resurrection).
