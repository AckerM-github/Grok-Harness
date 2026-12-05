# BYOK：不登录，接第三方模型 API

本文记录桌面端「不登录、自带模型」方向的实现依据与坑，全部结论都在 2026-12-05 于 Windows 本机实测过。

## 1. 结论

grok 的认证只服务于「用 xAI 托管模型」这条路。只要在 config.toml 里定义了一个自带 api_key 的 [model.*] 条目，leader 就不再要求登录：session/new 直接成功，模型流量打到配置的 base_url。

实测：GROK_HOME 指向空目录，config.toml 只有下面这几行，进程环境里没有 XAI_API_KEY、没有 ~/.grok/auth.json：

```toml
[models]
default = "mock-local"

[model.mock-local]
model = "mock-model"
base_url = "http://127.0.0.1:8899/v1"
name = "Mock Local"
api_key = "sk-mock"
api_backend = "chat_completions"
context_window = 32768
max_completion_tokens = 1024
```

结果：session/new 返回 sessionId，currentModelId 就是 mock-local；session/prompt 的事件链是 user_message_chunk -> agent_message_chunk -> session_summary_generated -> turn_completed(end_turn)。同一份配置换成 DeepSeek 的 base_url 也成立（只差真 key）。

## 2. 官方支持面

用户手册：crates/codegen/xai-grok-pager/docs/user-guide/11-custom-models.md。

三种 api_backend：

| 值 | 实际请求 | 适用 |
| --- | --- | --- |
| chat_completions（默认） | {base_url}/chat/completions | DeepSeek、OpenRouter、vLLM、Ollama、LM Studio、one-api、LiteLLM |
| responses | {base_url}/responses | OpenAI Responses、xAI |
| messages | {base_url}/messages | Anthropic 原生（x-api-key 头走 extra_headers） |

常用字段：model、base_url、name、description、api_key、env_key（字符串或数组）、api_backend、context_window、max_completion_tokens、temperature、top_p、reasoning_summary、extra_headers、env_http_headers、query_params、max_request_bytes。

凭证解析顺序：模型级 api_key -> env_key 指向的环境变量（第一个非空生效）-> 登录态 token -> XAI_API_KEY 兜底。桌面端只需把 api_key 或 env_key 写进 config。

## 3. 坑

1. 辅助模型仍是内置 grok-4.6：会话标题、滚动摘要、图片描述这些旁路请求默认打 grok-4.6。不登录时它们会失败（实测标题生成请求的 model 字段就是 grok-4.6）。要么在 config 里把 session_summary_model / image_description_model 指到自定义模型，要么 UI 把这些能力降级显示。
2. context_window 必须显式写：自定义模型省略时默认 200000，自动压缩阈值会算错。
3. 内置 grok 系列仍会出现在模型选择器里，选中必然 401。桌面端应把「可用」限定为配置里定义过的模型，或者给出明确错误。
4. 模型切换用 ACP 的 session/setModel（leader 会广播给该会话的所有订阅者），不是重新 session/new。
5. 配置写在 $GROK_HOME/config.toml（默认 ~/.grok/config.toml）。桌面端与 TUI 共享同一个 leader 和同一份配置，改一边两边都变——这是特性不是 bug。

## 4. leader 进程归属

桌面端必须自己拉起 leader，不能用 xai-grok-shell 的 connect_or_spawn：它在需要拉起 leader 时执行 std::env::current_exe() 并加 agent leader 参数（crates/codegen/xai-grok-shell/src/leader/mod.rs:1626 spawn_leader_subprocess），桌面 exe 会被当成 grok 再启动一次。

正确做法（src/leader.rs）：

1. 解析 grok 可执行文件：GROK_DESKTOP_GROK_BIN -> 桌面 exe 同目录的 grok.exe / xai-grok-pager.exe -> $GROK_HOME/bin/grok -> PATH。
2. 若 listener_is_ready(socket) 为真，直接连。
3. 否则 spawn：grok agent leader --leader-socket <socket> --no-exit-on-disconnect --relay-on-demand --grok-ws-url <url> --grok-ws-origin <origin>，stderr 追加写 $GROK_HOME/leader.log，然后轮询 listener_is_ready 直到就绪（上限 30s）。
4. 用 LeaderClient::connect(socket, client_type, ClientMode::Stdio, capabilities) 注册为 grok-desktop。

注意 GROK_LEADER_SOCKET 只接受文件系统路径。传 \\.\pipe\grok-leader-xxx 会让派生出的 .lock 路径非法，报 failed to open lock file ... os error 2。

## 5. 桌面端要做的 UI

- 设置面板：读 $GROK_HOME/config.toml，列出 [model.*] 条目；新增/编辑时校验 base_url 与 backend，写入时用 toml_edit 保留注释与其它段落；保存后重启 leader 或开新会话使其生效。
- 模型选择器：数据来自 session/new 返回的 models.availableModels（自定义模型已包含在内），切换走 session/setModel。
- 首次启动：不阻断。没有可用模型时才引导填一份配置，而不是强制登录。
- key 存放：config.toml 明文最简单；或用 env_key 指向系统环境变量；Windows 可进凭据管理器再在启动 leader 时注入。

## 6. 离线测试台

不依赖任何外部 API 就能验证整条链路：起一个 OpenAI chat_completions 兼容的 mock（SSE 流，支持 delta.tool_calls 就能触发权限弹窗），把 base_url 指到它，api_key 随便填。本仓库 .tmp/mock-model.cjs 是最小样例。
