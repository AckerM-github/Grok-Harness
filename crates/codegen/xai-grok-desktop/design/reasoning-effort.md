# Reasoning effort（思考等级）

桌面端把模型的推理等级做成 composer 里的一个 chip：有菜单才出现，没菜单就不占位。
数据全部来自 leader，桌面端不维护任何"哪些模型支持 effort"的本地表。

## 1. 协议

`session/new` 与 `session/load` 的响应带 `configOptions` 数组，由
`crates/codegen/xai-grok-shell/src/agent/session_config.rs:111` 的
`build_acp_config_options` 生成。最多两个 `select`：

| id | name | category | 说明 |
| --- | --- | --- | --- |
| `model` | Model | `model` | 与 `models.availableModels` 同源 |
| `reasoning_effort` | Reasoning Effort | `thought_level` | 模型没有 effort 菜单时整项不发布 |

effort 菜单项的形态（实测 mock-local）：

```json
{"id":"reasoning_effort","name":"Reasoning Effort","category":"thought_level","type":"select",
 "currentValue":"high",
 "options":[{"value":"high","name":"High"},{"value":"medium","name":"Medium"},{"value":"low","name":"Low"}]}
```

### 切换

方法 `session/set_config_option`（`agent-client-protocol-schema-0.11.4` 的
`SetSessionConfigOptionRequest`）：

```json
{"sessionId":"01a2...","configId":"reasoning_effort","value":"low"}
```

`value` 是从 `SessionConfigOptionValue` **flatten** 出来的，select 的 ValueId 变体序列化成裸字符串。
写成 `{"value":"low"}` 会被 leader 判成 `-32602 Invalid params`（这个坑真实踩过，见 §4）。

服务端分派在 `crates/codegen/xai-grok-shell/src/agent/handlers/config_option.rs:7-51`：
`reasoning_effort` 走 `model_switch::apply_reasoning_effort`，未知 id 回
`invalid_params "unknown config option: …"`。

### 广播

变更后 leader 发 `config_option_update`，payload 带**完整**的 `configOptions`（不是增量）。
切模型也会重新发布，因为 effort 菜单属于模型。桌面端因此只需在每次收到该 update 时整体替换，
不需要自己推断哪些值在新模型上还有效。

## 2. 自定义模型怎么拿到菜单

`config.toml` 里两把键（`crates/codegen/xai-grok-shell/src/agent/config.rs:3509` 起）：

```toml
[model.mock-local]
reasoning_efforts = ["high", "medium", "low"]   # 裸字符串即可，反序列化成 ReasoningEffortOption
# supports_reasoning_effort = true              # 非空 reasoning_efforts 会自动置 true
```

`derive_reasoning_effort_fields`（`config.rs:3890`）在非空菜单时把
`supports_reasoning_effort` 置 true，并把菜单首项（或标记 `default` 的项）当作默认值。
没有菜单时整项不发布，桌面端 chip 自动消失。

## 3. 桌面端实现

| 位置 | 作用 |
| --- | --- |
| `src/acp/client.rs` `set_config_option(session_id, config_id, value_id)` | 发 `session/set_config_option`，`value` 是裸字符串 |
| `src/acp/client.rs` `NewSession.config_options` | `session/new`、`session/load` 的 `configOptions` 原样带出 |
| `src/tauri_app.rs` `new_session` / `load_session` | 把 `configOptions` 塞进 `acp:session` payload |
| `src/tauri_app.rs` `set_config_option` 命令 | 前端调用口，错误前缀 `session/set_config_option failed` |
| `src/tauri_app.rs` `remember_config_options` | 收到 `config_option_update` 时刷新 `SessionSlot.payload` 缓存（reload 用） |
| `ui/src/lib/session.ts` `parseConfigOptions` | 找 id/category 命中的 select，扁平或分组 options 都展平 |
| `ui/src/lib/session.ts` reducer | `config_option_update` 整体替换 `effortOptions` / `currentEffort` |
| `ui/src/components/Composer.tsx` `EffortPicker` | 菜单为空时 `return null`，有菜单才渲染 chip |
| `ui/src/hooks/useSession.ts` `setEffort` | 与当前值相同则跳过，失败只 `console.warn` |

### reload 为什么需要刷新缓存

刷新后 leader 不会因为窗口重连而重发 `config_option_update`，页面只能拿到
`SessionSlot.payload` 里 `session/new` 那一刻的 `currentValue`。用户在页面上切到 low、
刷新、又看到 high 会很怪，所以 `remember_config_options` 在每次 update 时把缓存里的
`configOptions` 替换成最新值，`emit_snapshot` 回放的就是最后状态。

## 4. 坑

1. **`value` 不能包一层**。`{"value":{"value":"low"}}` → `-32602 Invalid params`，
   桌面端表现为 chip 点了没反应（错误只进了 console.warn）。正确形态是 `"value":"low"`。
2. **Vite dev server 会发旧的模块**。改完 `App.tsx`/`Composer.tsx` 后如果 chip 还是不出现，
   先在浏览器里确认 `/src/App.tsx` 的响应是不是新代码；watcher 偶尔漏事件，重启
   `pnpm dev --port 5173 --strictPort` 并 `Page.reload({ignoreCache:true})` 即可。
   这次 e2e 的"chip 不出现"完全是 dev server 旧模块，不是代码问题。
3. **菜单属于模型**。切到不支持 effort 的模型后 chip 消失是预期行为，不要保留旧值假装可用。
4. **LAN 模型可能忽略 effort**。qwen/vLLM 端不认 `reasoning_effort` 参数时，协议仍然通，
   只是推理深度不变；验证时要分清"链路通"和"模型真的用了这个参数"。

## 5. 验证

单测：`cd crates/codegen/xai-grok-desktop/ui && pnpm test` 覆盖
`parseConfigOptions` 的扁平/分组/未发布/空菜单，以及 reducer 的保留语义。

真窗口 e2e 脚本 `D:\dshworkspace\grok-desktop\cdp-effort.mjs` 的期望输出：

```text
EFFORT0 High
MENU ["High","Medium","Low"]
PICK_LOW true
EFFORT1 Low
EFFORT2 Low        # reload 之后仍然是 Low
```

前置条件：`GROK_HOME` 指向带 `reasoning_efforts` 的配置；debug 版要跑
`pnpm dev --port 5173 --strictPort`；`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`。
