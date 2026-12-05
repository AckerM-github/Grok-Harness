# 权限交互：option 语义与映射

桌面端把 ACP 的 `session/request_permission` 渲染成会话流里的一张卡片，三个按钮
（Deny / Always allow / Allow once）对应 leader 下发的四个 option。这个文件记录
真实的 payload、映射规则和踩过的坑。

## 1. leader 实际下发的 option（run_terminal_command，2026-12-05 实测）

```json
"options": [
  { "optionId": "enable-always-approve", "name": "Yes, and don't ask again for anything (always-approve mode)", "kind": "allow_once" },
  { "optionId": "allow-once",           "name": "Yes, proceed",                          "kind": "allow_once" },
  { "optionId": "reject-once",          "name": "No, and tell Grok what to do differently", "kind": "reject_once" },
  { "optionId": "reject-always-command","name": "Never allow: New-Item ...",              "kind": "reject_always" }
]
```

四个要点：

1. **两个 option 的 `kind` 都是 `allow_once`**，其中一个其实是会话级
   always-approve 开关。按 `kind` 取第一个匹配会静默把「Allow once」变成
   「以后都别再问我」。
2. `optionId` 不是 ACP 规范的 `allow_once` / `allow_always` / `reject_once`，
   而是 leader 自己的词表（`allow-once`、`enable-always-approve`）。
3. `reject_always` 这一项是「永久禁止这条命令」，UI 目前不提供按钮（会误伤），
   卡片只暴露一次性拒绝。
4. `name` 是给人看的完整句子，比 `optionId` 更适合作为「刚刚选了什么」的回执。

## 2. 映射规则（`ui/src/lib/parse.ts` 的 `permissionOptionId`）

先按语义分类，再按 decision 取：

- **always 判定**：`kind === "allow_always"` 或 name/id 命中 `/always|don't ask again|never ask/i`。
- **allow 判定**：`kind` 是 `allow_once`/`allow_always`，或 name 以
  `yes|allow|approve|accept` 开头，或 id 含 `allow|approve`。
- **deny 判定**：`kind` 是 `reject_once`/`reject_always`，或 name 以
  `no|deny|reject|never` 开头，或 id 含 `reject|deny`。

取法：

| 按钮 | 目标 | 实测结果 |
| --- | --- | --- |
| Allow once | 第一个「非 always」的 allow option | `allow-once` → `Yes, proceed` |
| Always allow | 第一个 always option | `enable-always-approve` |
| Deny | 优先 `reject_once` 且不含 `never` | `reject-once` → `No, and tell Grok what to do differently` |

没有匹配时回退到 ACP 规范 id（`allow_once` / `allow_always` / `deny`），
这样后端换成标准实现也能用。

## 3. 卡片状态与回执

`PermissionBlock.gate` 有 `open` / `submitting` / `handled` 三态
（`ui/src/lib/session.ts`）：

- 点击后立刻进 `submitting`，按钮禁用、主按钮文案变 `Sending…`。
- 不乐观关闭：leader 对反向请求不回 ack，等 `interaction_resolved` 或
  工具的 `tool_call_update` 状态离开 `pending` 才置 `handled`。
- 8 秒兜底（`PERMISSION_CONFIRM_TIMEOUT_MS`）防止回执丢失导致卡片永久禁用。
- `note` 在提交时就按选中的 option 名写死（`Yes, proceed` /
  `Yes, and don't ask again...` / `No, and tell Grok...`），
  `handled` 后直接显示，避免所有结果都写「Answer accepted」。
  被别的窗口抢先回答的卡片显示 `Answered in another window`。

## 4. 验证方法

`D:\dshworkspace\grok-desktop\cdp-perm-verify.mjs`（CDP 驱动真窗口）：

1. 新建会话，让模型跑一条需要权限的命令 → 卡片出现；
2. 点 `Allow once` → `permission-note` 应为 `Yes, proceed`；
3. 再让模型跑第二条命令 → **必须再次出现新卡片**（证明没有误开 always-approve）。

2026-12-05 实测输出：

```
CARD1 1
CLICK1 clicked
NOTE1 Yes, proceed
SECOND_CARD true
NOTES Yes, proceed
```

排查 wire 形状时用 `GROK_DESKTOP_LOG_ACP=1` 启动：`tauri_app.rs` 会把
`tool_call*` 更新和 `session/request_permission` 的完整 JSON 打到 stderr。
