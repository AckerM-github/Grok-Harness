# e2e: CDP end-to-end harness for grok desktop

Small, dependency-free end-to-end tests for the desktop app
(`crates/codegen/xai-grok-desktop`). They drive the real Tauri webview over the
Chrome DevTools Protocol (CDP), use a mock OpenAI-compatible model server instead
of a real network, and assert on the rendered DOM. There is **no npm install**:
plain Node ESM, no third-party packages.

The harness **never starts or stops the app**. Start the app yourself (see
[Starting the app](#starting-the-app)), then run the scenarios against it.

## Layout

```
e2e/
  README.md                 this file
  package.json              {"type":"module"} + `npm run e2e`
  run.mjs                   runs every scenario, prints a summary table
  lib/
    cdp.mjs                 generic CDP client (connect/evaluate/click/wait/screenshot/keys)
    app.mjs                 grok-desktop helpers (sessions, rail, permission card, terminal)
    report.mjs              PASS/FAIL/SKIP/INFO/RESULT marker reporter
  scenarios/
    sessions.mjs            new session, prompt -> reply, rail row, new session clears thread
    palette.mjs             Ctrl K opens/filters/Esc; Ctrl Shift P opens session modes
    permissions.mjs         permission card -> Allow once -> resolved note
    terminal.mjs            run_terminal_command output shows in the Inspector terminal
    effort.mjs              reasoning-effort chip appears, switches, persists across reload
    search-rename-delete.mjs  rail search, rename persists, delete-current clears thread
    reload-race.mjs         known-flaky: row click right after reload vs session restore
  out/                      screenshots (gitignored, created on demand)
```

Screenshots are written to `e2e/out/` when a scenario runs. The directory is
gitignored; it is never committed.

## Requirements

- Node.js 22 or newer (uses global `fetch` and `WebSocket`).
- A desktop build of the app running with the WebView2 remote debugging port
  enabled, plus its ACP leader and a mock model server (below).
- Windows + WebView2, because the app is a Tauri 2 Windows app.

## Starting the app

The harness expects a **debug desktop build**, a Vite dev server on port 5173,
a mock model server on port 8899 and CDP on port 9222. These are the exact
steps; run them from the repository root (`D:\Code\grok-build` assumed) in
separate terminals.

### 1. Mock model server (port 8899)

The harness ships its own mock: `e2e/mock/model.cjs`. It has no dependencies and
speaks just enough of the OpenAI chat-completions API:

- `GET /v1/models` -> `{"object":"list","data":[{"id":"mock-model"}]}`
- `POST /v1/chat/completions` -> SSE deltas, with three reply shapes:
  - the last user message contains `run_command` -> a **`run_terminal_command`
    tool call** (once; after the tool result it answers `done`). The
    `permissions` and `terminal` scenarios rely on this trigger.
  - the last user message contains `Reply with exactly: X` -> `X`.
  - anything else -> `done`.

```powershell
# from the repository root; leave it running in its own terminal
node crates/codegen/xai-grok-desktop/e2e/mock/model.cjs
# optional overrides
$env:MOCK_PORT = '8901'; $env:MOCK_LOG = 'D:\tmp\mock.log'
```

`MOCK_COMMAND` overrides the command the tool call asks for (default
`node -e "console.log(1)"`). Any other server with the same three behaviors works
too; the harness only cares that a turn completes, that permission cards appear
for `run_command` prompts, and that the terminal renders a command plus output.

Expected tool call shape (what the leader/UI needs to see):

```json
{
  "id": "call_1",
  "type": "function",
  "function": {
    "name": "run_terminal_command",
    "arguments": "{\"command\":\"node -e \\\"console.log(1)\\\"\",\"description\":\"Run node to verify the permission flow\"}"
  }
}
```

The harness does not care about the exact command, only that the Inspector
terminal renders a command line and at least one output line.

### 2. GROK_HOME with a mock model config

Create a scratch directory (for example `%USERPROFILE%\.grok-desktop-e2e`) and
write `config.toml`:

```toml
[models]
default = "mock-local"
session_summary = "mock-local"
image_description = "mock-local"

[model.mock-local]
model = "mock-model"
base_url = "http://127.0.0.1:8899/v1"
name = "Mock Local"
api_key = "sk-mock"
api_backend = "chat_completions"
context_window = 32768
max_completion_tokens = 1024
reasoning_efforts = ["high", "medium", "low"]
```

- `session_summary` / `image_description` must point at the mock too: unset, they
  default to a hosted `grok-4.6` and session-title calls fail without a login.
- `reasoning_efforts` (non-empty) makes the leader publish the
  `reasoning_effort` config option, which is what makes the effort chip appear.
  Omit the line to exercise the scenario's SKIP path.
- No login or credentials are needed: the mock model has a dummy API key.

### 3. Vite dev server + debug build

The debug build loads `http://localhost:5173` (`build.devUrl` in
`tauri.conf.json`), so the dev server must be running before you launch it.

```powershell
pnpm --dir crates/codegen/xai-grok-desktop/ui install   # once
pnpm --dir crates/codegen/xai-grok-desktop/ui dev --port 5173 --strictPort
# separate terminal:
cargo build -p xai-grok-pager-bin --features desktop --bin grok-desktop
```

The binary lands at `target/debug/grok-desktop.exe`.

### 4. Launch the app with CDP enabled

The desktop app spawns (or reuses) its ACP leader itself; point it at a grok
binary that supports `agent leader` (the debug `xai-grok-pager.exe` build is
fine) and at the scratch `GROK_HOME`:

```powershell
$env:GROK_HOME = "$env:USERPROFILE\.grok-desktop-e2e"
$env:GROK_DESKTOP_GROK_BIN = "D:\Code\grok-build\target\debug\xai-grok-pager.exe"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
# optional, logs the ACP wire traffic:
# $env:GROK_DESKTOP_LOG_ACP = "1"

.\target\debug\grok-desktop.exe
```

| Variable | Purpose |
| --- | --- |
| `GROK_HOME` | directory containing the e2e `config.toml` (leader + desktop reads it) |
| `GROK_DESKTOP_GROK_BIN` | grok/pager binary the desktop uses to spawn the leader |
| `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` | passes `--remote-debugging-port=9222` to WebView2 (required for CDP) |
| `GROK_LEADER_SOCKET` | optional; explicit leader socket path (must be a filesystem path) |
| `GROK_DESKTOP_LOG_ACP` | optional; `1` logs ACP wire messages (leader.log) |
| `CDP_PORT` | port the harness connects to; default `9222` |
| `E2E_*` knobs | scenario-specific overrides, see the table below |

Verify CDP is up before running the harness: `http://127.0.0.1:9222/json/list`
should list one page target (`tauri://localhost` or `http://localhost:5173`).

## Running the scenarios

From the repository root:

```powershell
node crates/codegen/xai-grok-desktop/e2e/run.mjs
node crates/codegen/xai-grok-desktop/e2e/run.mjs --only sessions,palette
$env:CDP_PORT = "9333"; node crates/codegen/xai-grok-desktop/e2e/run.mjs
```

Or from `crates/codegen/xai-grok-desktop/e2e` (no install needed):

```powershell
npm run e2e
npm run e2e -- --only effort,reload-race
```

`run.mjs` runs the scenarios sequentially in a fixed order, streams their
stdout, prints a summary table and exits non-zero if any scenario failed,
timed out or produced no `RESULT` marker. Each scenario is also runnable on its
own: `node e2e/scenarios/palette.mjs`.

Environment overrides read by individual scenarios:

| Variable | Scenario | Meaning |
| --- | --- | --- |
| `E2E_SESSIONS_PROMPT` | sessions | prompt to send (default `Reply with exactly: e2e sessions ok`) |
| `E2E_EXPECT_REPLY` | sessions | optional substring the assistant reply must contain |
| `E2E_PERMISSION_PROMPT` | permissions | first prompt; must trigger a tool call (default contains `run_command`) |
| `E2E_EXPECT_PERMISSION_NOTE` | permissions | optional exact resolved-note text (default: any non-empty note) |
| `E2E_SECOND_CARD=1` | permissions | also verify a second prompt opens a fresh card |
| `E2E_SECOND_PERMISSION_PROMPT` | permissions | second prompt (default contains `run_command`) |
| `E2E_TERMINAL_PROMPT` | terminal | prompt; must trigger a tool call (default contains `run_command`) |
| `E2E_EFFORT_TARGET` | effort | preferred effort label (default `Low`) |

## What the scenarios cover

Each scenario emits `PASS`/`FAIL`/`SKIP` checks (names below) and one
`RESULT <scenario> PASS|FAIL` line.

| Scenario | Checks |
| --- | --- |
| `sessions` | `ready`, `new-session`, `prompt-reply`, `session-row`, `new-session-clears-thread` |
| `palette` | `ready`, `ctrl-k-opens`, `palette-content`, `filter`, `escape-closes`, `ctrl-shift-p-modes`, `mode-pick-closes` |
| `permissions` | `ready`, `card-appears`, `allow-once-click`, `resolved-note`, `turn-complete` (+ optional `second-card`, `second-allow`, `second-resolved`, `second-turn-complete`) |
| `terminal` | `ready`, `command-rendered`, `output-rendered`, `turn-complete` |
| `effort` | `ready`, `chip-appears`, `menu-options`, `switch-updates-chip`, `persists-after-reload` |
| `search-rename-delete` | `ready`, `create-sessions`, `search-filters`, `search-clears`, `rename-persists-after-reload`, `delete-current-clears-thread`, `no-resurrection-after-reload` |
| `reload-race` | `ready`, `two-sessions`, `round-1`, `round-2`, `round-3`, `no-race`; always emits `INFO reload-race REPRO yes|no` |

Behaviour details:

- **sessions**: a new session becomes Ready, a prompt sent through the composer
  renders a user bubble and a non-empty assistant reply, the session appears as
  an active rail row, and starting another new session resets the header to
  `New session` with an empty thread.
- **palette**: `Ctrl K` opens the command palette with rows and group labels,
  typing filters the visible rows (every visible row matches), `Esc` closes it,
  and `Ctrl Shift P` opens the palette focused on session modes (the scenario
  picks a mode row when the session publishes any).
- **permissions**: a prompt that triggers a tool call opens a permission card;
  the scenario clicks its exact `Allow once` button, waits for the handled
  state, asserts a non-empty resolved note (for the reference leader this is
  `Yes, proceed`), and that the turn completes. With `E2E_SECOND_CARD=1` it also
  proves a second tool call needs a second decision.
- **terminal**: the Inspector terminal panel renders the command line
  (`.inspector-term-line.it-command`) and at least one output line after the
  permission is granted.
- **effort**: the `Reasoning effort` chip appears only when the model publishes a
  `reasoning_effort` config option. When present, opening the chip lists at least
  two options, selecting a different one updates the chip label and the choice
  survives a webview reload. When absent the scenario emits SKIP for the
  effort checks and still passes.
- **search-rename-delete**: creates two sessions, renames both, filters the rail
  by search (all visible rows match, the renamed row is present), clears the
  search, reloads and verifies the renames persisted, deletes the current
  session and verifies the thread is cleared (title `New session`, no bubbles,
  no active row, restore pointer removed) and that a reload does not resurrect
  it.
- **reload-race**: three rounds of: reload the webview, wait only ~250ms, click
  a rail row, then require within ~3s that the clicked row is the active session,
  the header shows its title and `localStorage["grok.desktop.lastSessionId"]`
  points at it. It prints `INFO reload-race ROUND_<n> {...}` and
  `INFO reload-race REPRO yes|no`, then a `no-race` check. This area is
  **known-flaky** (see below).

## Markers

Machine-readable, one per line, stable and greppable:

```
PASS <scenario> <check>
FAIL <scenario> <check> : <detail>
SKIP <scenario> <check> : <reason>
INFO <scenario> <key> <value>
RESULT <scenario> PASS|FAIL
```

Examples:

```
PASS sessions prompt-reply
FAIL permissions resolved-note : resolved permission note is empty
SKIP effort menu-options : no reasoning effort chip
INFO sessions session-id 0193a2...
RESULT sessions PASS
```

- A check that fails is reported as `FAIL`, then the scenario stops (the failure
  is rethrown) and `RESULT <scenario> FAIL` is printed; the process exits 1.
- `SKIP` never fails a scenario by itself (a scenario with only skips reports
  `RESULT ... PASS`); it means "this check could not be verified in this setup".
- `INFO` lines are diagnostics for humans and for `run.mjs` logs; they are not
  counted as checks.

## Screenshots

Scenarios write PNGs to `e2e/out/` via `Page.captureScreenshot`. The directory
is gitignored and created on demand. Typical files:
`sessions-reply.png`, `sessions-new-session.png`, `palette-open.png`,
`permissions-card.png`, `permissions-resolved.png`, `terminal-command.png`,
`terminal-output.png`, `effort-menu.png`, `effort-after-reload.png`,
`search-filtered.png`, `rename-persisted.png`, `after-delete.png`,
`reload-race-round-<n>.png` (only on a lost race), `reload-race-final.png`.

## Known caveats

- **`reload-race` is known-flaky.** It documents a real race between the
  automatic session restore after a webview reload and a user clicking a rail
  row. While the race exists the scenario can report
  `INFO reload-race REPRO yes` and fail `round-<n>` / `no-race`. Do not gate
  unrelated changes on it, and do not fix UI code from this harness.
- Screenshots go to `e2e/out` (gitignored); the folder is not committed.
- `permissions` and `terminal` need a **tool-capable** mock model. With a plain
  text mock they time out waiting for the card rather than failing fast.
- Session titles need `[models] session_summary` / `image_description` pointed at
  the mock, otherwise title calls fail without a login and the rail shows
  placeholder titles.
- The harness assumes a single page target. If several WebView2 targets exist,
  `lib/cdp.mjs` prefers `localhost:5173`, then `tauri://localhost`, then a page
  whose URL ends in `index.html`.
- `effort` skips when the model publishes no `reasoning_effort` option: that is
  the expected path for a mock config without `reasoning_efforts`.
- Scenarios assume they may create, rename and delete sessions in the shared
  leader. Only run them against a scratch `GROK_HOME`.

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| `connect: no CDP page target ...` | app not running, or `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` not set / wrong port; check `http://127.0.0.1:9222/json/list` |
| fail to bind / port 9222 in use | another WebView2/app is already listening; close it or set a different port in both the env var and `CDP_PORT` |
| status pill stays `Connection error` / `Disconnected` | leader failed to start: check `$GROK_HOME\leader.log`, `GROK_DESKTOP_GROK_BIN` and the mock server |
| `sessions` fails right after launch | Vite dev server on 5173 is not running, so the debug window has no UI |
| permission card never appears | mock is not tool-capable or the prompt does not contain `run_command` (see env overrides) |
| effort checks SKIP | model config has no `reasoning_efforts` / `supports_reasoning_effort` |
| rail titles look wrong / title calls fail | `[models] session_summary` and `image_description` not pointed at the mock |
| checks pass but the window is a browser fixture | you opened `?mock=1` in a browser instead of the Tauri debug build; the harness needs the real app |

The harness never modifies `ui/src`, Rust sources, `Cargo.toml` or
`tauri.conf.json`; it only drives the already-running app over CDP.
