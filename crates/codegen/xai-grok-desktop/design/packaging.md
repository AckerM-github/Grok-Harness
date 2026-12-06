# Windows 安装包（NSIS / MSI）构建说明

本文记录 grok-desktop 桌面端在 Windows 上打出可分发安装包的完整流程、关键决策与已知限制。
最后更新时间：2026-12-06（Tauri 2 / tauri-cli 2.13.0 / NSIS 3.13 / WiX 3.14.1）。

## 1. 结论与产物

最近一次成功构建（本机，2026-12-06 01:28:22，已包含最新前端 dist 快照）：

| 项 | 值 |
| --- | --- |
| 安装包 | `D:\Code\grok-build\target\release\bundle\nsis\grok-desktop_0.1.0_x64-setup.exe` |
| 大小 | 4,133,377 字节（约 3.94 MiB；重新打包前端后字节数会变化，NSIS 每次构建也有几十到几百字节的差异） |
| SHA256 | `F4DCB5F1469A31607A1DBEAD2D46E3E7FA355F5DD7FA1D30066DB89E22061F67`（按构建记录，非可复现哈希） |
| FileVersion / ProductVersion | 0.1.0 |
| 安装方式 | NSIS，`installMode: currentUser`（装到当前用户目录，无需管理员） |
| 安装内容 | `grok-desktop.exe`（含嵌入的前端 dist）+ `grok.exe`（sidecar CLI，157,832,704 字节）+ `LICENSE-grok-build.txt` + `uninstall.exe` |

冒烟测试：`setup.exe /S /D=<临时目录>` 静默安装 exit 0，目录内出现上述两个文件；
`uninstall.exe /S` 静默卸载 exit 0，HKCU 卸载项（`grok-desktop`）被移除、安装目录被清空。

MSI 也已实测可构建（任务允许、非默认目标）：

| 项 | 值 |
| --- | --- |
| 安装包 | `D:\Code\grok-build\target\release\bundle\msi\grok-desktop_0.1.0_x64_en-US.msi` |
| 大小 | 5,820,416 字节（约 5.55 MiB，2026-12-06 01:29:18） |
| 工具链 | 首次构建自动下载 WiX 3.14.1（`wix314-binaries.zip`），缓存后离线可复现 |
| 限制 | 默认 `installMode` 语义为 per-machine，安装需要管理员提升；本次只验证了「能产出 msi」，未做静默安装冒烟（NSIS 已做） |

注意：本仓库是 Cargo workspace，**产物在仓库根的 `target/` 下**，不是
`crates/codegen/xai-grok-desktop/target/`。

`bundle.targets` 默认仍只配 `["nsis"]`，避免每次构建都去下载/校验 WiX；需要 MSI 时显式加 `--bundles msi`（见第 3 节）。

## 2. 前置条件

- Windows 10/11 x64，已安装 **WebView2 Evergreen 运行时**（本机 158.0.4370.45）。
  未安装时安装器会联网下载 bootstrapper，见第 8 节。
- Rust stable 工具链（本机 rustc 1.99.1）：cargo/rustc 在 PATH，或用 `cargo +stable`。
- Node.js + pnpm（本机 pnpm 12.16.1），`@tauri-apps/cli@2` 已作为 ui 的 devDependency
  （`ui/package.json` 中为 `"@tauri-apps/cli": "^2.13.0"`）。
- protoc 29.3：`D:\tools\protoc-29.3\bin\protoc.exe`，需要 PATH + `PROTOC` 环境变量
  （仓库 README「Windows 本机构建踩过的六个坑」第 2 条）。
- 网络代理：cargo 取 git 依赖与 NSIS 工具链下载都需要显式 `HTTP_PROXY/HTTPS_PROXY`
  （本机 `http://127.0.0.1:7890`）。tauri-bundler 的下载器（ureq）会读取这两个环境变量。
- Python + Pillow 仅用于重新生成图标，不参与构建。

## 3. 一次成功构建的完整命令序列（PowerShell）

```powershell
$ErrorActionPreference = 'Continue'
$env:PATH = 'D:\tools\protoc-29.3\bin;' + $env:PATH
$env:PROTOC = 'D:\tools\protoc-29.3\bin\protoc.exe'
$env:HTTP_PROXY = 'http://127.0.0.1:7890'
$env:HTTPS_PROXY = 'http://127.0.0.1:7890'
$env:RUSTUP_TOOLCHAIN = 'stable'

# 0) sidecar：把 release 版 CLI 复制成 bundler 认的名字（bin/ 不进版本库）
#    externalBin 配置的是 "bin/grok"，bundler 会自动追加 -x86_64-pc-windows-msvc 后缀
New-Item -ItemType Directory -Force -Path crates/codegen/xai-grok-desktop/bin | Out-Null
Copy-Item target/release/xai-grok-pager.exe crates/codegen/xai-grok-desktop/bin/grok-x86_64-pc-windows-msvc.exe -Force

# 1) 前端：安装依赖并产出 ui/dist（dist 不进版本库，必须每次先构建）
cd D:/Code/grok-build
pnpm --dir crates/codegen/xai-grok-desktop/ui install
pnpm --dir crates/codegen/xai-grok-desktop/ui build

# 2) 真正的桌面 exe：来自 xai-grok-pager-bin 的 grok-desktop bin（不是桌面 crate）
Get-Process grok-desktop -ErrorAction SilentlyContinue | Stop-Process -Force  # 避免 exe 被占用
# desktop-bundle = desktop + tauri/custom-protocol（没有它 exe 会去连 localhost:5173）
cargo +stable build -p xai-grok-pager-bin --features desktop-bundle --bin grok-desktop --release

# 3) 只打包、不编译：tauri bundle 生成 NSIS 安装包
cd crates/codegen/xai-grok-desktop
node ui/node_modules/@tauri-apps/cli/tauri.js bundle --bundles nsis
```

产物：`D:\Code\grok-build\target\release\bundle\nsis\grok-desktop_0.1.0_x64-setup.exe`。

可选（同时出 MSI，首次会下载 WiX）：

```powershell
cd crates/codegen/xai-grok-desktop
node ui/node_modules/@tauri-apps/cli/tauri.js bundle --bundles msi
# 或一次出两种：--bundles nsis,msi
```

实测耗时（本机增量环境）：`cargo build --release` 约 20 分 12 秒（依赖需要重编时），
UI `vite build` < 1 秒，`tauri bundle` 约 10 秒（NSIS 工具链已缓存时）。

### 日常增量重建

改 UI 后：重跑 `pnpm --dir .../ui build` 再 `cargo build ... --features desktop-bundle --release`
（dist 在编译期嵌进 exe），
然后跑一次 `tauri bundle` 即可。**只重跑 bundle 不会更新 exe 里的前端**。

改 tauri.conf.json / 图标后：也要重新 `cargo build ... --release`（图标会经 rc.exe 链进 exe，
见第 5 节）再 bundle。

## 4. 关键设计决策与为什么

### 4.1 为什么不用 `tauri build`，而用 `tauri bundle`

本仓库布局特殊：`crates/codegen/xai-grok-desktop` 是**纯 lib crate**（唯一显式
`[[bin]]` 是 `grok-desktop-probe`），真正的桌面可执行文件 `grok-desktop` 定义在
`crates/codegen/xai-grok-pager-bin/Cargo.toml`（`required-features = ["desktop"]`）。

tauri-cli 2.13 的 `tauri build` 会：

1. 在桌面 crate 目录跑 `cargo build --bins --features tauri/custom-protocol`；
2. 用 `get_binaries` 猜测 main bin：显式 `[[bin]]` 只有一个时它会成为 main
   （即 `grok-desktop-probe.exe`）；
3. 用 `rename_app` 把该 exe 改名成 `mainBinaryName`，再打包。

结果是打包到 probe 二进制，而且改名会把 `target/release/grok-desktop.exe`
（真正的 app）覆盖掉。所以**不要在本仓库跑 `tauri build` 出安装包**。

改用 tauri-cli 2.13 提供的 `tauri bundle` 子命令：它不编译，只对已存在的
`target/release/{mainBinaryName}.exe` 做打包（启动 NSIS 前可跑 `beforeBundleCommand`）。

### 4.2 `mainBinaryName` 是必须的

`tauri.conf.json` 顶层设置了：

```json
"productName": "grok-desktop",
"mainBinaryName": "grok-desktop",
```

bundler 通过 `mainBinaryName` 决定找哪个 exe。若不设置，它会沿用 cargo bin 名
`grok-desktop-probe`，直接报（实测）：

```
failed to bundle project: can't open main binary D:\Code\grok-build\target\release\grok-desktop-probe.exe:
系统找不到指定的文件。 (os error 2)
```

### 4.3 CLI 必须在桌面 crate 目录里调用

tauri-cli 从当前目录向上/向下查找 `tauri.conf.json`。在 `ui/` 里调用会报：

```
Couldn't recognize the current folder as a Tauri project. It must contain a tauri.conf.json ...
```

因此用 `node ui/node_modules/@tauri-apps/cli/tauri.js bundle` 并 `cd` 到
`crates/codegen/xai-grok-desktop`；不要用 `pnpm --dir ui exec tauri`（cwd 会变成 ui/）。

### 4.4 NSIS 工具链缓存

首次 `tauri bundle` 会下载并缓存：

- `https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.13/nsis-3.13.zip`
- `https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.6.1/nsis_tauri_utils.zip`

缓存位置 `C:\Users\<user>\AppData\Local\tauri\`（本机 `NSIS-3.13\makensis.exe`），
之后构建离线可用。下载走 `HTTP_PROXY/HTTPS_PROXY`。

### 4.5 默认 NSIS，MSI 也可选

任务以 NSIS 为准（免管理员、安装包小），因此 `bundle.targets = ["nsis"]`。
MSI 路径也实测跑通：`tauri bundle --bundles msi` 在首次构建时自动从 GitHub
下载并校验 WiX 3.14.1（`wix314-binaries.zip`），产物
`target/release/bundle/msi/grok-desktop_0.1.0_x64_en-US.msi`（63.48 MiB，含 150 MiB sidecar 压缩后）。

**MSI 冒烟（2026-12-06）**：非提升用户执行 `msiexec /i ... /qn` 会在 InstallFinalize
报 `Error 1925: You do not have sufficient privileges ... for all users`（退出码 1603）——
这是 Tauri WiX 模板把文件装到 `ProgramFilesFolder`、注册表写 HKLM 的必然结果，不是包坏了。
改为管理安装 `msiexec /a <msi> /qn TARGETDIR=<dir>`（只解包不注册）验证负载：
退出码 0，解出 `grok-desktop.exe`(16,183,296 B)、`grok.exe`(157,832,704 B)、
`LICENSE-grok-build.txt`(11,592 B)，直接启动解包后的 exe 窗口标题 `grok`、Responding=True。
限制：MSI 是 per-machine 安装，需要管理员提升，且 WiX 属额外工具链；所以默认不配 MSI。
后续要默认出 MSI：把 `targets` 改成 `["nsis", "msi"]`，并在发布检查表里保留一次
**提升权限**的 `msiexec /i ... /qn` 真实安装 + 卸载冒烟（本机没有提升会话，未能执行）。

### 4.6 bundle 配置（tauri.conf.json）

| 字段 | 值 | 说明 |
| --- | --- | --- |
| `productName` | grok-desktop | 安装器显示名 / 安装目录名 |
| `version` | 0.1.0 | 安装包版本；与 pager-bin 的 1.0.45 无关，发布前需统一 |
| `identifier` | io.xai.grokdesktop | **保持仓库实际值**（任务书写的是 io.xai.grok.desktop，改动会影响 WebView2/应用数据目录 `%LOCALAPPDATA%\io.xai.grokdesktop`） |
| `build.devUrl` | http://localhost:5173 | 与 `ui/vite.config.ts` 的 server.port 一致 |
| `build.frontendDist` | ui/dist | 相对 tauri.conf.json 所在目录；任务书里的 `../ui/dist` 是错的 |
| `bundle.targets` | ["nsis"] | 只要 NSIS 安装包 |
| `bundle.publisher` | xAI | 安装器「发布者」 |
| `bundle.shortDescription` | Grok Build desktop client | 控制面板显示 |
| `bundle.longDescription` | 中文一句话 | 安装器描述 |
| `bundle.copyright` | Copyright © 2026 xAI | |
| `bundle.category` | DeveloperTool | |
| `bundle.createUpdaterArtifacts` | false | 未接入 updater |
| `bundle.externalBin` | ["bin/grok"] | 把 CLI 作为 sidecar 打进安装包；bundler 从 `bin/grok-<target-triple>.exe` 取文件，安装后重命名为 `grok.exe`，与桌面 exe 同目录（正好命中 `src/leader.rs` 的同目录查找） |
| `bundle.resources` | ../../../LICENSE → LICENSE-grok-build.txt | Apache-2.0 要求随分发附带许可证文本；安装到与 exe 同目录 |
| `bundle.windows.webviewInstallMode` | downloadBootstrapper + silent | 见第 8 节 |
| `bundle.windows.nsis.installMode` | currentUser | 当前用户安装，无需管理员 |

## 5. 图标

源文件是 `crates/codegen/xai-grok-desktop/icons/source.svg`：黑底方块 + 白色图形，
图形是官方 @grok 头像（x.com/grok）的矢量描摹（potrace，2 条曲线，坐标 400×400）。
同一份坐标也复制在 `ui/src/lib/brand.ts` 给 webview 的 `<GrokMark>` 用 —— 改图形要同时改两处。

整套 PNG/ICO 由 Tauri CLI 生成（不需要自己写脚本）：

```powershell
cd D:/Code/grok-build/crates/codegen/xai-grok-desktop
node ui/node_modules/@tauri-apps/cli/tauri.js icon icons/source.svg -o icons
```

会写出 Windows/macOS/iOS/Android 全套；本仓只提交用到的这几个：

| 文件 | 用途 |
| --- | --- |
| `icons/source.svg` | 源图（改图标从这里开始） |
| `icons/icon.png` | 1024×1024，Linux / 源图 |
| `icons/128x128@2x.png` | 256×256，macOS 高分屏 |
| `icons/128x128.png` | 128×128 |
| `icons/64x64.png` | 64×64 |
| `icons/32x32.png` | 32×32（窗口/任务栏小图标） |
| `icons/icon.ico` | 16/32/48/64/128/256 多尺寸，Windows：安装器 + exe 资源 |

`icon.ico` 经 `crates/codegen/xai-grok-pager-bin/build.rs`（`desktop` feature 下用 rc.exe
写 manifest + 图标）链进 `grok-desktop.exe`；`bundle.icon` 列表供 bundler 生成
安装器/卸载器图标。改图标后必须重编 exe，否则 exe 里还是旧图标。
浏览器标签页图标是 `ui/public/favicon.svg`（同一份描摹），注入 logo 时记得一起改。

## 6. 前端 dist 如何嵌入

- `ui/vite.config.ts` 输出到 `ui/dist`（`build.outDir = "dist"`），`dist/` 已被
  `ui/.gitignore` 忽略，所以每次构建前必须 `pnpm --dir ui build`。
- `tauri.conf.json > build.frontendDist = "ui/dist"`：相对配置文件所在目录解析，
  即 `crates/codegen/xai-grok-desktop/ui/dist`。
- 编译 `grok-desktop` 时 `xai-grok-desktop/build.rs` 在 `webview` feature 下调用
  `tauri_build::build()`，随后 `src/tauri_app.rs` 的 `tauri::generate_context!()`
  在**编译期**把 dist 全部资源嵌进二进制（tauri-codegen 生成资产表）。
  因此安装后不需要额外资源目录，也不存在 `dist` 路径问题；反过来，**不重编 exe
  只重打安装包不会带上新前端**。
- 开发模式用 `build.devUrl`（http://localhost:5173）：`pnpm --dir ui dev` 起 Vite，
  再跑 debug 版 `grok-desktop.exe`，此时从 Vite dev server 加载，不走 dist。

## 7. grok CLI 的运行时解析顺序（sidecar 已捆绑）

安装包现在**捆绑了 `grok.exe`（sidecar）**，装完即用，不要求目标机预装 CLI。
桌面端是 ACP 客户端，运行时必须能拉起 CLI 的 `grok agent leader`，查找顺序（`src/leader.rs`）：

1. 环境变量 `GROK_DESKTOP_GROK_BIN`（完整 exe 路径）；
2. 当前 exe 自身名为 `grok`；
3. 桌面 exe 同目录的 `grok.exe` / `grok` / `xai-grok-pager.exe`（开发构建名）；
4. 托管安装 `$GROK_HOME/bin/grok`；
5. `PATH` 里的 `grok.exe` / `grok`。

都找不到时报错：

```
could not find the grok CLI (checked GROK_DESKTOP_GROK_BIN, the directory of the desktop executable,
<GROK_HOME>\bin and PATH); set GROK_DESKTOP_GROK_BIN to the grok executable
```

因为 sidecar 装在与 `grok-desktop.exe` 同目录且名为 `grok.exe`，第 3 条直接命中，
所以默认情况下不需要任何环境变量。`GROK_DESKTOP_GROK_BIN` 仍可覆盖（开发时指向
`target\debug\xai-grok-pager.exe`）。

sidecar 的代价：

- 安装包体积从约 3.9 MiB 涨到约 55–60 MiB（LZMA 压缩后），安装目录多 ~150 MiB；
- CLI 版本随安装包冻结，升级桌面端 = 升级 CLI；将来接自动更新时要一起更新；
- CLI 是 Apache-2.0，必须随包分发 LICENSE（已通过 `bundle.resources` 放同目录）。

开发调试仍建议用 `GROK_DESKTOP_GROK_BIN` 指向 `target\debug\xai-grok-pager.exe`，
避免每次改 Rust 都要重新复制 sidecar 并重打安装包。

## 8. WebView2 运行时要求

- 需要 **Microsoft Edge WebView2 Runtime（Evergreen）**，Windows 11 自带，Windows 10
  多数随 Edge 安装；本机为 158.0.4370.45。
- 配置 `bundle.windows.webviewInstallMode = { type: "downloadBootstrapper", silent: true }`：
  安装器运行时先查注册表 `Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}\pv`
  （HKLM/HKCU），版本缺失才从 `https://go.microsoft.com/fwlink/p/?LinkId=2124703`
  下载 bootstrapper 并静默安装。**因此目标机首次安装时需要联网**。
- 若要离线安装包：改成 `embedBootstrapper`（构建时下载 bootstrapper 并嵌入，约 1.8 MB）
  或 `offlineInstaller`（嵌入完整运行时，安装包会大 ~150 MB）。
- 当前没有设置 `minimumWebview2Version`，即不强制最低版本。

## 9. 代码签名与自动更新（未做）

**代码签名**：未做。安装包与 exe 均未签名，用户首次运行时 Windows SmartScreen 会提示
「未知发布者」，企业环境可能直接拦截。后续步骤：
1. 申请代码签名证书（OV/EV），在 CI 的签名机/HSM 里执行；
2. `tauri.conf.json > bundle.windows.certificateThumbprint`（证书指纹）或
   `signCommand`（自定义签名命令），也可用 `--no-sign` 控制本地构建跳过签名；
3. 用 `signtool` 配时间戳；签名要在 bundle 打包前对 `grok-desktop.exe` 完成
   （bundler 默认会 patch 主 exe 写入 bundle 信息，可用 `--no-binary-patching` 保留签名）。

**自动更新（updater）**：**已决定不做**（2026-12-06）。插件曾接线并跑通本地回环，但需要长期维护一对 minisign 密钥、一个始终在线的 latest.json 端点，以及第二条 NSIS 安装路径；项目要自己控制发布节奏，因此整套撤除：`plugins.updater`、`createUpdaterArtifacts`、`tauri-plugin-updater` 依赖、`.keys/` 与设置面板的检查按钮都已删除，配置回到 Tauri 默认（`createUpdaterArtifacts = false`）。设计细节保留在 `design/signing-and-updates.md` 供将来重启该功能时参考。
发版改为手工分发：构建 → 可选 `signtool` 签名 → 上传 setup.exe 与绿色 zip，版本号在 `tauri.conf.json` 的 `version` 与安装器元数据里同步。

## 10. 校验与冒烟测试命令

```powershell
# 产物与哈希
Get-Item D:/Code/grok-build/target/release/bundle/nsis/grok-desktop_0.1.0_x64-setup.exe |
  Select-Object FullName,Length,LastWriteTime
(Get-FileHash D:/Code/grok-build/target/release/bundle/nsis/grok-desktop_0.1.0_x64-setup.exe -Algorithm SHA256).Hash

# 静默安装到临时目录（/D= 必须放最后且不带引号）
$dir = 'C:\Users\<user>\AppData\Local\Temp\grok-desktop-smoke'
Start-Process -FilePath 'D:\Code\grok-build\target\release\bundle\nsis\grok-desktop_0.1.0_x64-setup.exe' -ArgumentList '/S', "/D=$dir" -Wait

# 静默卸载并清理
Start-Process -FilePath "$dir\uninstall.exe" -ArgumentList '/S' -Wait
```

## 11. 常见问题

| 报错 / 现象 | 原因与处理 |
| --- | --- |
| `can't open main binary ...\grok-desktop-probe.exe: 系统找不到指定的文件。 (os error 2)` | `mainBinaryName` 丢失或被改；确认 tauri.conf.json 顶层有 `"mainBinaryName": "grok-desktop"`，且已先 `cargo build -p xai-grok-pager-bin --features desktop-bundle --bin grok-desktop --release` |
| `Couldn't recognize the current folder as a Tauri project` | 在 `ui/` 里跑了 CLI；cd 到 `crates/codegen/xai-grok-desktop` 再跑 `node ui/node_modules/@tauri-apps/cli/tauri.js bundle` |
| NSIS 下载失败 / 卡住 | 首次 bundle 需取 GitHub release；设置 `HTTP_PROXY/HTTPS_PROXY` 后重试，缓存目录 `%LOCALAPPDATA%\tauri` |
| 安装后双击无反应/白屏 | 目标机缺 WebView2 运行时，或 exe 被 SmartScreen 拦；先确认 WebView2 版本 |
| 应用启动报找不到 grok CLI | 安装包应自带同目录 `grok.exe`；若手工解压 zip，确认 `grok.exe` 与 `grok-desktop.exe` 同级，或用 `GROK_DESKTOP_GROK_BIN`（第 7 节） |
| `tauri bundle` 报 external binary not found | 没复制 sidecar：确认 `crates/codegen/xai-grok-desktop/bin/grok-x86_64-pc-windows-msvc.exe` 存在（第 3 节第 0 步） |
| UI 还是旧界面 | 只重打了 bundle 没重编 exe；dist 在编译期嵌入，必须重新 cargo build release |
| MSI 构建失败 / WiX 下载超时 | 首次 MSI 需从 GitHub 下载 WiX 3.14.1；设置 `HTTP_PROXY/HTTPS_PROXY` 后重试，缓存目录 `%LOCALAPPDATA%\tauri` |
| `Blocking waiting for file lock on build directory` | 有别的 cargo 构建（如 debug）占着 target 锁，等它结束即可，不要 kill 别人的进程 |
