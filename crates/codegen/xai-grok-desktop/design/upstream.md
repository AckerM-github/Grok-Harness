# Upstream 同步手册

本仓库是 [xai-org/grok-build](https://github.com/xai-org/grok-build) 的 fork，桌面端代码与本地构建补丁都叠在上游历史之上。上游不接受外部 PR（见 `CONTRIBUTING.md`），所以同步方式是 rebase，不是 merge。

## 1. 远端布局

| 远端 | 地址 | 用途 |
| --- | --- | --- |
| `origin` | `https://github.com/AckerM-github/Grok-Harness.git` | 自己的 fork，fetch + push |
| `upstream` | `https://github.com/xai-org/grok-build.git` | 只读，`pushurl` 已设为 `DISABLED-NO-PUSH` |

配套设置：

```bash
git config remote.pushDefault origin
git branch --set-upstream-to=origin/main main
```

`.git/hooks/pre-push` 会拒绝任何目标不是自己 fork 的推送。钩子不在版本库里，重新 clone 后需要重装（见第 5 节）。钩子在网络握手之后才执行，所以它能拦住误更新 ref，但拦不住"已经向别人仓库发过请求"——上游 `pushurl` 置空才是第一道锁。

## 2. 本地改动清单

相对上游，仓库里只有三类改动，同步时按这个顺序看：

| 类别 | 文件 | 说明 |
| --- | --- | --- |
| 构建补丁 | `crates/build/xai-proto-build/src/lib.rs` | 让 protoc 依赖报告在 Windows 上能找到 |
| 工作区登记 | `Cargo.toml`（`members` 里的一行） | 加入 `crates/codegen/xai-grok-desktop` |
| 桌面端 | `crates/codegen/xai-grok-desktop/**`、`crates/codegen/xai-grok-pager-bin/{Cargo.toml,build.rs,src/desktop.rs}`、`README.md`、`Cargo.lock` | 整个 Tauri 客户端与它的 `grok-desktop` bin |

注意 `Cargo.toml` 首行写着 `# Auto-generated workspace root.`——上游每次同步都会覆盖它。rebase 冲突时**保留两边的 members**：上游新增的 crate 和自己那一行 `crates/codegen/xai-grok-desktop` 都要在。

`Cargo.lock` 是唯一需要手动重建心态的文件：它能自动 rebase 就别动；出现冲突时不要手改，直接 `git checkout --theirs Cargo.lock` 后跑一次构建让 cargo 重写。

## 3. 常规同步流程

```bash
cd D:/Code/grok-build
git fetch upstream
git status                      # 工作树必须是干净的
git switch main
git rebase upstream/main        # 按提示解决冲突
```

冲突解决原则：

1. `Cargo.toml`：保留上游 members 全集，再追加桌面端那一行。
2. `crates/build/xai-proto-build/src/lib.rs`：上游改了同函数就重新套用补丁逻辑（找到 protoc 探测处，把 Windows 下缺失的依赖报告路径补回去），不要整段回退成旧版本。
3. `crates/codegen/xai-grok-pager-bin/build.rs`：桌面端资源（manifest + 图标）那段是纯新增函数，冲突时保留上游主体、把新增函数和调用点重新接上。
4. `README.md`：上游的 "## Desktop app" 若是新增就并入，若与本地同名段落冲突，以上游正文为底、把桌面端三行构建命令接在后面。

rebase 完成后：

```bash
cargo +stable metadata --no-deps > $null   # 确认 workspace 清单可解析
cd crates/codegen/xai-grok-desktop/ui; pnpm typecheck; pnpm build
cd D:/Code/grok-build; cargo build -p xai-grok-pager-bin --features desktop --bin grok-desktop
git push origin main
```

## 4. 版本钉死项

以下依赖不是"能用最新就用最新"，升级前先读这一节：

| 依赖 | 版本 | 原因 |
| --- | --- | --- |
| `tauri` / `tauri-runtime` / `tauri-runtime-wry` | 2.13.0 | 首次解析出的 2.10.x 混搭版会报 `missing: eval_script_with_callback` 与 `dyn Fn(...) cannot be shared between threads safely` |
| `find-msvc-tools` | 0.1.16 | 0.1.13 与 `cc` 1.2.48 有 i32/u32 不匹配 |
| `protoc` | 29.3 | `bin/protoc` 是 DotSlash 清单，没有 Windows 条目，需要本机提供 |
| `agent-client-protocol` | 上游 workspace 版本 | ACP schema 变化会直接影响 `src/acp/*`，升级时先跑 `design/protocol-notes.md` 里的探针 |

## 5. re-clone 后的恢复清单

钩子与远端配置都不在 Git 里：

```bash
git remote rename origin upstream
git remote add origin https://github.com/AckerM-github/Grok-Harness.git
git remote set-url --push upstream DISABLED-NO-PUSH
git config remote.pushDefault origin
git branch --set-upstream-to=origin/main main
# 重新安装 pre-push（内容见第 1 节描述：只放行 AckerM-github/Grok-Harness）
```

Windows 构建还需要：

- `D:\tools\protoc-29.3\bin` 在 `PATH` 前置，并设 `PROTOC`；
- `HTTP(S)_PROXY=http://127.0.0.1:7890`（根 `Cargo.toml` 的 `[patch.crates-io]` 指向 GitHub 上的 async-openai fork，没有代理解析不了）；
- `RUSTFLAGS=-C link-arg=/STACK:16777216`（debug 下 pager 的 `main` 会 1MB 栈溢出）。
