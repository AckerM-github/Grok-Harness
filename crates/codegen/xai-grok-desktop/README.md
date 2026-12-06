# grok desktop

与 `xai-grok-pager`（TUI）同级的桌面外壳：Tauri 2 + React 19 + WebView2。它不是终端的包装，
而是一个 ACP 客户端 —— 连的是 CLI 同一个 `grok agent leader`，所以会话、权限、模型都复用
CLI 已有的那套，桌面端只负责界面。

## 快速开始

```sh
pnpm --dir crates/codegen/xai-grok-desktop/ui install
pnpm --dir crates/codegen/xai-grok-desktop/ui build   # dist/ 不进版本库，必须先构建
# 开发（webview 加载 http://localhost:5173，配合 pnpm dev 才有热更新）
cargo build -p xai-grok-pager-bin --features desktop --bin grok-desktop
# 可分发产物（webview 加载编进 exe 的 ui/dist）
cargo build -p xai-grok-pager-bin --features desktop-bundle --release --bins
```

**`desktop` 与 `desktop-bundle` 的区别很关键**：Tauri 用 `tauri::is_dev()`（即 `tauri`
crate 有没有开 `custom-protocol`）在编译期决定去拉 devUrl 还是用内嵌资源。直接用
`--release --features desktop` 编出来的 exe 会去连 `localhost:5173`，没有 Vite 时是白屏 ——
这个坑真踩过（安装到机器上才发现在转圈）。现在 `run()` 里加了闸门：非 debug 构建若仍是
dev 模式，启动直接报错说明要换 `desktop-bundle`，不会再静默白屏。

产物是 `target/debug/grok-desktop.exe`。运行时需要一个 grok 可执行文件来拉起 leader，查找顺序：
`GROK_DESKTOP_GROK_BIN` → 自身名为 grok → 同级目录（`grok.exe` / `grok` /
`xai-grok-pager.exe`）→ `$GROK_HOME/bin/grok` → `PATH`。

只跑库的测试不需要 webview 依赖：`cargo test -p xai-grok-desktop`。

## Windows 本机构建踩过的六个坑

1. **GitHub 依赖解析**：根 `Cargo.toml:4` 的 `[patch.crates-io]` 把 `async-openai` 指到
   git fork，cargo 解析整个 workspace 必须取到那个 rev。本机代理只写在注册表
   （`HKCU\...\Internet Settings`，`127.0.0.1:7890`），没进环境变量，所以要显式注入：
   `$env:HTTP_PROXY='http://127.0.0.1:7890'; $env:HTTPS_PROXY=$env:HTTP_PROXY`。
2. **protoc**：`bin/protoc` 是 DotSlash 清单，platforms 里没有 windows。装 protoc 29.3
   （protobuf v29.3 win64）后把它的 `bin` 前置进 PATH 并设 `$env:PROTOC`。
3. **protoc 依赖报告路径**：`crates/build/xai-proto-build/src/lib.rs` 原来固定
   `--dependency_out=/dev/stdout`、`--descriptor_set_out=/dev/null`，Windows 上这两个
   设备不存在，protoc 直接失败。已加 `#[cfg(windows)]` 分支：改用
   `%TEMP%\xai-proto-build-<pid>.d` / `.pbbin` 临时文件并读回。这段是本地补丁，
   和上游同步时必须留意被覆盖。
4. **cc 1.2.48 编译失败**：锁里的 `find-msvc-tools 0.1.13` 把
   `FILE_ATTRIBUTE_TEMPORARY` 定成 `i32`，与 `cc` 要的 `u32` 冲突
   （`expected u32, found i32`，位置 `cc-1.2.48/src/tempfile.rs:33`）。
   修：`cargo +stable update -p find-msvc-tools --precise 0.1.16`。
5. **主线程栈溢出**：debug 构建的 `xai-grok-pager.exe` 在 Windows 上一启动就
   `thread 'main' has overflowed its stack`（默认主栈 1MB，命令行解析阶段就炸）。
   给 PE 头加大栈保留值即可，不用重编：

   ```powershell
   editbin /STACK:16777216 .\target\debug\xai-grok-pager.exe
   ```

   改完 `xai-grok-pager.exe --version` 输出 `grok 1.0.45 (2bdd1d6a6369)`。
   注意这是对产物的后处理，重新链接后会丢；写进构建脚本或改用
   `RUSTFLAGS="-C link-arg=/STACK:16777216"` 才能持久。

   顺带：这个 exe 能直接起隔离的 leader，不需要登录 ——
   `agent leader --leader-socket <path> --relay-on-demand --no-exit-on-disconnect`，
   Windows 上落成命名管道 `\\.\pipe\grok-leader-<hash>`。
6. **桌面二进制的 Win32 资源**：Tauri 依赖 `TaskDialogIndirect`（comctl32 v6），
   而没有 manifest 的 exe 会绑到 comctl32 v5，启动即「无法定位程序输入点」。
   `tauri-build` 生成的 `resource.lib` 只链进它自己的 crate target，
   `cargo:rustc-link-arg` 不会传给下游 bin，所以由
   `crates/codegen/xai-grok-pager-bin/build.rs` 在 `desktop` feature 下自己做：
   写一个 `.rc`（manifest + 图标），用 `rc.exe` 编成 `.res` 再作为 link-arg 传给
   `grok-desktop`。注意 rc 字符串里反斜杠要转义成 `\\\\`，否则 rc.exe 会把
   `\x` 当十六进制转义。

## 当前状态

- `src/frame.rs`：ACP stdio 分帧（半包、粘包、CRLF 跨块、多字节 UTF-8 被切断），6 个测试。
- `src/acp/`：ACP 客户端（`rpc.rs` 的 `RpcClient` + `client.rs` 的 `AcpClient`），
  `initialize` / `new_session` / `load_session` / `prompt` / `cancel` / `set_model` /
  `set_mode` / `set_config_option` / `answer` / `list_sessions` / `rename_session` /
  `delete_session`，
  事件抽象成 `AcpEvent::Update | Request | Resolved | Disconnected`。
- `src/settings.rs`：只读配置快照（`config.toml` 的模型表、`auth.json` 有无、
  工作区记忆），api_key 只判空不回显。
- `src/pty.rs`：右栏 Shell 页签的本地 PTY（`portable-pty` + ConPTY），
  `pty_open` / `pty_write` / `pty_resize` / `pty_close` 四个命令，
  事件 `pty:data` / `pty:exit`，读线程 8 KiB 一块，退出即回收会话。
  注意这是桌面端自己的 shell，与 ACP 无关：grok 还没实现 `terminal/*`。
- `src/tauri_app.rs`：Tauri 外壳与命令（`new_session` `prompt` `answer` `cancel`
  `set_model` `set_mode` `set_config_option` `list_sessions` `rename_session`
  `delete_session` `read_settings` `set_workspace` `pick_workspace` `open_config`
  `window_control`），
  事件 `acp:status` / `acp:session` /
  `acp:update` / `acp:request` / `acp:resolved`。
- `ui/`：Vite + React 19 + Tailwind 4 前端，三栏界面、命令面板（Ctrl K）、
  会话模式（Ctrl Shift P）、模型选择、reasoning effort 选择、权限卡、终端面板、
  会话搜索（`/`）/重命名/删除。终端面板分两页：Agent 是 agent 命令的只读镜像，
  Shell 是一个可交互的 PowerShell（xterm.js 6）。
- `ui/src/lib/i18n.ts`：界面文案的中英双语字典与 `t()`，语言选择存
  `localStorage["grok.desktop.lang"]`（默认跟随系统），设置面板里可切换。
  只译本仓的 chrome，agent 输出与会话标题原样显示，见 `design/i18n.md`。
- `icons/source.svg` + `ui/src/lib/brand.ts`：品牌标。图形是官方 @grok 头像的
  矢量描摹（黑底方块 + 白色 Ø），同一份坐标两处各存一份；网页里的 `<GrokMark>`
  与窗口/安装包图标都来自它，见 `design/packaging.md` 第 5 节。
- `design/`：设计稿与工程笔记。

## 文档索引

| 文件 | 内容 |
| --- | --- |
| `design/main-mock.html` | 静态设计稿（双栏截图 + 命令面板态） |
| `design/protocol-notes.md` | leader 帧格式、register 握手、session/new 各阶段、非 ACP 推送 |
| `design/byok-models.md` | 自定义模型（`config.toml`），无登录跑通的配置项与坑 |
| `design/settings-panel.md` | 设置面板的数据来源、命令契约、工作区持久化 |
| `design/shared-sessions.md` | 两个客户端共享会话与权限广播的实测结果 |
| `design/commands-and-modes.md` | slash 命令来源、session mode 与 PermissionMode 的区别、快捷键 |
| `design/permissions.md` | `session/request_permission` 的 option 语义、三个按钮的映射、卡片三态 |
| `design/sessions.md` | 会话 roster/attach、改名与删除的 wire 规则、reload 陷阱 |
| `design/i18n.md` | 中英双语的取值范围、语言解析与存储、键的组织、e2e 钉英文的原因 |
| `design/reasoning-effort.md` | `configOptions` 里的思考等级：wire 形态、自定义模型菜单、reload 缓存、Vite 旧模块坑 |
| `e2e/README.md` | CDP e2e harness：场景、启动方式、mock 模型配置、PASS/FAIL markers |
| `design/signing-and-updates.md` | Windows 签名三方案（Azure Artifact Signing / OV·EV / 自签名）、updater 链路与 latest.json、本地自签名测试、CI 轮廓与决策表（**updater 已决定不做**，仅作将来参考） |

## 下一步

1. 代码签名：证书到位后 `certificateThumbprint` 与 `signCommand` 二选一；
   Authenticode 必须在 bundle 步内完成。自动更新**已取消**（2026-12-06），
   不再接 `tauri-plugin-updater`，发版走手工分发 setup.exe + 绿色 zip。
2. 打包：MSI 提升权限真装冒烟；图标已换成 @grok 头像的描摹（`icons/source.svg`）。
3. 体验：界面已支持中英双语（见 `design/i18n.md`），剩余的是更多语言与文档站；
   401 / 限流 / leader 不可达已有分类提示与 `grok login` 动作，见 `src/errors.rs`
   与 `components/NoticeBar.tsx`。
