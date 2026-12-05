# 真机协议笔记（2026-12-05 实测）

用 `target/debug/xai-grok-pager.exe agent leader --leader-socket <path> --relay-on-demand`
起一个隔离 leader，再用 Node 直接走命名管道抓的真实往返。不经过任何 Rust 代码，
所以这里记的就是线上字节。

## 1. 连接与分帧

Windows 上 `--leader-socket D:\...\x.sock` 不会产生文件，而是被哈希成命名管道
`\\.\pipe\grok-leader-<16 位十六进制>`（`transport.rs:217 pipe_leaf_name`，SipHash-1-3，
固定 key `0x67726f6b_6c656164` / `0x65725f70_69706521`；注释写明"一旦发布就不能改"）。

帧格式 **不是** 换行分隔，而是 4 字节大端长度 + JSON body（`protocol.rs:104 write_frame`、
`:86 take_frame`，MAX_MESSAGE_SIZE 有上限）。

## 2. 必须先注册

第一条消息不是 JSON-RPC，是 leader 自己的信封（`protocol.rs:485 ClientMessage`，
`#[serde(tag = "type", rename_all = "snake_case")]`）：

```json
{"type":"register","client_type":"grok-desktop-probe","mode":"stdio",
 "capabilities":{"terminal":false,"fs_read":false,"fs_write":false}}
```

`mode` 只有 `stdio` / `headless`。回应：

```json
{"type":"registered","client_id":1,"ready":true,"leader_protocol_version":1,"leader_binary_version":"1.0.45"}
```

`ready:false` 时要等 `{"type":"leader_ready"}` 才能发 ACP 流量。

之后每条 ACP 消息包在 `{"type":"acp","payload":"<JSON-RPC 字符串>"}` 里（双向）。

## 3. initialize 的真实回包（截断）

```json
{"protocolVersion":1,"agentCapabilities":{
  "loadSession":true,
  "promptCapabilities":{"image":false,"audio":false,"embeddedContext":true},
  "mcpCapabilities":{"http":true,"sse":true},
  "sessionCapabilities":{"list":{},"resume":{},"close":{}},
  "auth":{},
  "_meta":{"x.ai/fs_notify":true,
           "x.ai/hooks":{"blockingEvents":["pre_tool_use","stop","subagent_stop"],
                          "decisions":["deny","block"],
                          "stopSignals":["continue","stopReason","additionalContext"]},
           "x.ai/capabilities":{...}}}}
```

## 4. session/new 是先认证、后建会话

无凭证时：

```
<< _x.ai/session/setup {method:"session/new", phase:"auth", sessionId:null}
<< error {"code":-32000,"message":"Authentication required","data":"no auth method id provided"}
```

**只要进程环境里有 `XAI_API_KEY`（哪怕是假值）就能过**——它只检查存在性，
真正的鉴权失败发生在模型调用那一步。这条对离线开发很关键：不登录也能拿到 sessionId。

带 `XAI_API_KEY=sk-dummy-test-key` 时 session/new 成功：

```json
{"sessionId":"01a24633-...","models":{
  "currentModelId":"grok-4.6",
  "availableModels":[{"modelId":"grok-4.6","name":"Grok 4.6",
    "_meta":{"totalContextTokens":500000,"agentType":"grok-build-plan",
             "supportsReasoningEffort":true,"reasoningEffort":"high", ...}}]}}
```

### session/new 期间会推一串进度通知

顺序（`_x.ai/session/setup` 的 `phase` 字段）：

`auth → resolve_workspace → folder_trust → plugin_registry → mcp_merge →
(sessionId 出现) → git_discovery → finalize_response → tool_overrides → response_ready`

这些正好可以喂给 UI 的"正在准备工作区"状态，而不是干等一个 loading 圈。
另外还有 `_x.ai/mcp/servers_updated`、`_x.ai/mcp_initialized`。

## 5. session/prompt 之后的事件流

```
update: available_commands_update   （compact / always-approve / ...）
update: session_info_update         {"title":"say hi in three words"}
notif:  _x.ai/sessions/changed      （会话列表变了，侧栏刷新用）
notif:  _x.ai/queue/changed         （排队状态）
notif:  _x.ai/session_notification  （交互类反向请求的结果，见下）
```

用假 key 时模型调用不会在本机 30 秒内返回明确错误，进程会一直等——所以
**假 key 只能验到"事件通道打通"，验不了模型回话**。

## 6. 认证方式 id

`xai-grok-shell` 注册了四个（`auth/mod.rs`）：

| id | 含义 |
| --- | --- |
| `xai.api_key` | 直接给 API key |
| `cached_token` | 复用 `~/.grok/auth.json` 的 token |
| `grok.com` | 浏览器 OAuth（`grok login`） |
| `oidc` | OIDC |

桌面端要按这四种做登录入口，而不是只认一种。

## 7. 对实现的结论

1. 桌面端**必须**走 `LeaderClient`（Rust 侧）而不是自己拼管道：注册信封、命名管道哈希、
   长度前缀这些都属于内部协议，重写一遍只会跟着上游漂移。
2. UI 至少要处理三类"非 session/update"的推送：`_x.ai/session/setup`（进度）、
   `_x.ai/sessions/changed`（列表）、`_x.ai/session_notification`（交互已解决）。
3. 没有凭证时要在 `phase:"auth"` 就给出登录引导，不要等到 model 报错。
