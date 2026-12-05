# 共享会话与权限仲裁（实测）

TUI 和桌面端连的是同一个 leader 进程里的同一个会话。本文记录「两个客户端同时订阅一个会话」时协议到底做了什么——结论来自 2026-12-05 的双 Node 客户端实验，原始记录在 .tmp/shared-session-report.md（不入库）。

## 结论

| 问题 | 实测 |
| --- | --- |
| 两个客户端都收到 session/request_permission 吗 | 是，payload 字节级相同，request id 也相同 |
| 两端 event id 会互相改写吗 | 不会。反向请求 id 由 leader 进程级计数器分配，跨 session 连续，leader 重启归零 |
| 先答的赢还是后答的赢 | 先到先赢，与是否会话创建者无关；后到的那个被 PendingInteractionGuard 静默丢弃，0 帧回包 |
| 后答的客户端会收到错误吗 | 不会。没有 error、没有 ack、没有任何通知 |
| 后答的是 deny 呢 | 同样静默丢弃（但先答的 deny 会取消整个 turn，stopReason=cancelled，_meta.cancellationCategory=PermissionRejected） |
| 事件广播范围 | 全量：pending_interaction、request_permission、interaction_resolved、tool_call(_update)、agent_message_chunk、turn_completed；三阶段 A/B 序列逐项一致，时差 ≤3ms |
| interaction_resolved 带什么 | 只有 sessionUpdate 与 tool_call_id。没有 optionId、没有 outcome、没有 client_id |
| 挂起中新客户端加入 | session/load 后 2ms 内收到同一个挂起请求，可直接作答；已 resolved 的不重放 |

## 对桌面端 UI 的约束

1. 收到 interaction_resolved 必须立刻把本地权限卡置为已处理，并写明「已在另一个窗口处理」。实测里另一个窗口的卡片在 resolved 后还开着 1.2s，用户点击完全没反应。
2. 不要乐观提交本地点击。等 interaction_resolved 或该 toolCallId 的 tool_call_update 落地再改状态；只点一下就把卡片关掉会出现「本地显示已允许、实际被别处先拒」的错位。
3. 迟到的点击没有错误可显示，只能本地兜底（当前实现：卡片停在 Sending 状态，8s 后显示 Submitted - the agent did not confirm）。
4. 无法归因到具体客户端或具体选项。要显示「由某窗口允许」得扩展协议，让 resolved 带上 optionId / client_id。
5. 去重键用 (sessionId, toolCallId, kind)，不要用 request id——多窗口会拿到同一个 id，且 id 跨 session 复用。
6. 任何窗口都能控制共享会话。UI 不能假设「只有发起窗口能操作」。

## 实现落点

- ui/src/lib/session.ts：PermissionBlock.gate 三态 open / submitting / handled；acp:resolved 与 tool_call_update 都会把卡片推进到 handled 并写入 note；syncPermissions 只统计 open 的卡片。
- ui/src/hooks/useSession.ts：answerPermission 先派发 permission-submitting，失败回滚成 open 并带 error，成功则启动 8s 确认兜底。
- ui/src/components/PermissionCard.tsx：非 open 状态禁用按钮，handled 显示 RESOLVED 与结果说明，卡片留在会话里作为记录。
- Rust 侧需要把 session/update 里的 interaction_resolved 转成 acp:resolved{sessionId, toolCallId}。

## 复现要点

- 工具参数必须带 description，否则 run_terminal_command 直接 failed，权限请求根本不出现。
- echo 在 always-safe 列表里会自动放行，触发不了权限框；用 node -e "console.log(1)" 这类命令。
- 一个 leader、两个 stdio 客户端，第二个用 session/load 订阅同一 sessionId。
