# 设置面板与模型选择器

桌面端不做首启向导（m01025 的取舍）：默认读 `$GROK_HOME/config.toml`，没有登录态也能用；
登录只在真的需要内置 grok 模型时发生。所以设置面板的第一职责是「让用户看清现在用的是哪个模型、
从哪来、怎么改」，而不是逼用户过一遍登录流程。

## 1. 数据从哪来

| 需要的东西 | 来源 | 备注 |
| --- | --- | --- |
| 模型目录（当前 + 可用） | `session/new` 响应的 `models` 字段 | `AcpClient::new_session_info` 已返回 `NewSession { session_id, models }` |
| 全局默认模型 | `initialize` 响应 `result.meta.modelState.currentModelId` | leader 在 `server.rs:885-905` 打补丁 |
| 配置路径 | `xai_grok_shell::util::grok_home()` + `config.toml` | 跟随 `GROK_HOME` 环境变量 |
| 自定义模型定义 | `config.toml` 的 `[model.<id>]` 段 | `model/base_url/name/api_key/api_backend/context_window` |

模型条目形如 `{"modelId": "...", "name": "...", "description": "..."}`；内置模型在无登录时会 401，
所以列表里要能区分「内置需要登录」和「自定义 byok」。

## 2. 交互形态

- **Composer 的模型芯片可点**：现在 `MODEL_NAME` 是 `lib/demo.ts` 里的常量，改成读会话状态的
  `currentModelId`；点击弹出 popover，列出 `availableModels`，选中即调 `session/setModel`。
- **切换立即生效、且广播**：leader 会把 `session/setModel` 广播给所有订阅该会话的客户端，
  所以 TUI 和桌面窗口会同步；UI 不要自己乐观改状态后又等响应覆盖，直接以
  `session_info_update` / 响应为准。
- **设置面板（Ctrl+,）**只读 + 一个动作：
  - 只读：配置路径、当前模型、可用模型清单、每个模型是否有 api_key（只显示「已配置 / 未配置」，
    绝不回显密钥）。
  - 一个动作：`在资源管理器中显示 config.toml`（或直接打开默认编辑器）。
  - 不做：表单化的模型编辑。改模型定义是低频、结构化操作，config.toml 手写比 UI 表单更稳，
    也避免写坏用户文件。
- **未登录且选了内置模型**：面板要给出明确下一步（`grok login` 或填 api_key），而不是只报 401。

## 3. 命令契约（Tauri）

| JS invoke | Rust command | 返回 |
| --- | --- | --- |
| `read_settings()` | `read_settings` | `{ configPath, models: [{id, label, source, hasCredential}], defaultModel }` |
| `set_model({sessionId, modelId})` | `set_model` | ACP `session/setModel` 的响应 JSON |
| `open_config()` | `open_config` | `{ path }`，用系统默认程序打开 |

`source` 取值：`"builtin"`（grok 系列，需登录或 XAI_API_KEY）/ `"byok"`（config.toml 自定义）/
`"unknown"`。`hasCredential` 只看 api_key 是否非空、环境变量是否设置，值本身永不离开 Rust 进程。

## 4. 读配置的注意点

- 用 `toml::Value`（workspace 已有 `toml = "0.9"`）解析，**不要**用 `toml_edit` 除非要写回。
- `config.toml` 不存在是正常状态（全新安装），不是错误：返回空模型列表 + `exists: false`。
- 解析失败要原样带出错误行号（`toml::de::Error` 的 Display 已含），因为手写配置很容易漏引号。
- 密钥处理：只判断 `api_key` 是否为空、`env_key` 对应的环境变量是否存在；日志里绝不打印值。

## 5. 落地顺序

1. Rust：`read_settings` / `set_model` / `open_config` 三个命令 + `SettingsSnapshot` 结构体。
2. UI：`useSession` 存 `models`（来自 `acp:session` 事件），Composer 芯片接 popover。
3. UI：设置面板（`components/Settings.tsx`）+ Ctrl+, 快捷键。
4. mock：`?mock=1` 下给 3 个假模型，保证浏览器里能点。
## 6. 实现现状（已落地）

与上面草案的差异，以及最终形状：

- **模块**：`src/settings.rs` 负责读配置与本地状态，纯逻辑、无 tauri 依赖，`cargo test -p xai-grok-desktop --lib`
  覆盖解析（`parses_models_and_default` / `ignores_unknown_sections` / `reports_parse_errors`）、
  缺文件（`missing_config_is_not_an_error`）、状态文件（`workspace_round_trips` / `corrupt_state_file_is_ignored`）、
  以及 `snapshot_serializes_as_camel_case`——这一条是防回归的：webview 读的是 camelCase，Rust 结构体一改名
  面板就会静默变空白，所以用 `serde_json::to_value` 把键名钉死在测试里。
- **只读**：`config.toml` 一个字节都不写。密钥只判断 `api_key` 是否非空，值不进入 JSON、不进日志。
- **工作区也是设置的一部分**：`new_session` 在 `cwd` 为空时依次回退到「上次选择的工作区」和进程 CWD
  （`tauri_app.rs::resolve_cwd`）。选择写进 `$GROK_HOME/desktop-state.json` 的 `lastWorkspace`，
  和 TUI/leader 共用的 `config.toml` 分开，互不干扰。`SettingsSnapshot` 额外带一个 `processCwd`，
  面板在没选过工作区时显示「进程 CWD + PROCESS CWD 标签」，不会让 WORKSPACE 那一行变成死路。
- **文件夹选择器走 Rust**：`tauri-plugin-dialog` 的 `pick_folder` 在 Rust 侧调用，所以不需要
  `@tauri-apps/plugin-dialog` 这个前端包，也不需要额外的 capability。
- **打开配置**：文件存在时用 `notepad.exe`（macOS `open`、Linux `xdg-open`）；不存在时打开目录，
  避免用户存下一个只有注释的空文件。

最终命令契约：

| JS invoke | Rust command | 返回 |
| --- | --- | --- |
| `read_settings()` | `read_settings` | `SettingsSnapshot`（见下） |
| `set_workspace({ path })` | `set_workspace` | `{ workspace }`，路径不存在直接报错 |
| `pick_workspace()` | `pick_workspace` | `{ workspace: string \| null }`，取消为 null |
| `open_config()` | `open_config` | `{ path, exists }` |
| `set_model({ sessionId, modelId })` | `set_model` | ACP `session/setModel` 响应 |

`SettingsSnapshot`（Rust 侧两个结构体都标了 `#[serde(rename_all = "camelCase")]`，webview 直接按 camel 读，
前端仍保留 snake_case 兼容分支以防旧 payload）：

```json
{
  "grokHome": "C:\\Users\\you\\.grok",
  "configPath": "C:\\Users\\you\\.grok\\config.toml",
  "configExists": true,
  "parseError": "TOML parse error at line 3, column 1",
  "authJson": false,
  "defaultModel": "mock-local",
  "models": [
    { "modelId": "mock-local", "model": "mock-model", "baseUrl": "http://127.0.0.1:8899/v1",
      "apiBackend": "chat_completions", "contextWindow": 32768, "hasApiKey": true }
  ],
  "lastWorkspace": "D:\\Code\\grok-build",
  "processCwd": "D:\\Code\\grok-build"
}
```

UI 侧：`components/SettingsPanel.tsx` + `hooks/useSettings.ts`；Ctrl+, 或左栏底部的 Settings 行打开，
Esc 关闭，标题栏的书本图标重新读盘。面板分四段：WORKSPACE（路径 + Change folder…）、
MODELS（每条带 default 标记、backend、上下文窗口、凭据来源）、CONFIG（文件、状态、默认模型、
登录态、出错时的原始报错）、ABOUT。

实测（2026-12-05，真窗口 + CDP 驱动）：左栏 Settings 行与 `Ctrl+,` 都能打开，Esc 关闭；
面板读到的是磁盘上的真实数据（`mock-local` / `mock-model` / `chat_completions` / `32.8k ctx` /
`api_key in config` / `login token none`）；`set_workspace` 写入 `desktop-state.json` 后重启仍生效；
删掉状态文件重启则显示进程 CWD 并带 PROCESS CWD 标签，此时 New session 的 WORKSPACE 落到 `grok-build`。
截图：`D:\dshworkspace\grok-desktop\v3-0-settings.png`（已选工作区）、`v4-0-settings-cwd.png`（回退到进程 CWD）。

还没做：把「未登录却选了内置模型」的 401 直接翻译成面板里的下一步动作——需要先有模型事件里的
错误码透传，等权限/错误卡片统一处理时一起做。
