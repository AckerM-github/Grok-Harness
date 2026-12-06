# Windows 代码签名与自动更新设计（未实施）

本文把「Windows Authenticode 代码签名」与「Tauri 自动更新」拆成可执行的设计：现状、可选方案、精确配置键、可复制的命令与 patch，以及一套**今天在本地就能跑通**的测试配方。本文只新增文档与脚本（`scripts/` 下两个 .ps1），**不改** `tauri.conf.json`、`Cargo.toml`、`src/**`、`ui/**`；文中所有配置片段都标注为「待应用」，不是现状。

最后更新时间：2026-12-06（Tauri 2.13.0 / tauri-cli 2.13.0 / tauri-plugin-updater 2.14.1 / tauri-bundler 2.11.0 / NSIS 3.13 / WiX 3.14.1）。
> **现状（2026-12-06 决定）**：自动更新**不采用**。updater 插件曾完整接线并跑通本地回环，但项目要自己控制发布节奏，多一套 minisign 密钥、一个必须长期在线的 latest.json 端点、第二条 NSIS 安装路径（更新到一半失败）都不划算，因此整套撤除：tauri.conf.json 不再有 plugins.updater 与 createUpdaterArtifacts，Rust 侧不再依赖 tauri-plugin-updater，.keys/ 已删除，设置面板的「Check for updates」已移除。本文以下各节保留为**将来若重启该功能时的施工图**，其中 §8 的 patch 已不再适用于当前代码，需要按当时的文件重写。代码签名（Authenticode）同理未做，本节的设计与 scripts/sign-local.ps1 仍可直接用。

## 1. 结论先行

1. 不签名今天也能发：`design/packaging.md` 已实测产出 `target/release/bundle/nsis/grok-desktop_0.1.0_x64-setup.exe`（4,133,377 B），能装能跑。代价是 SmartScreen 警告；Windows 11 开启 Smart App Control 的机器会直接拦截未签名未知应用，且只能整体关闭 SAC 才能装。
2. 自动更新必须开 updater 签名（minisign，**独立于** Authenticode），且签名由 Tauri CLI 在打包完成后生成；这与「用 signtool 签安装包」是两条链，混用会把签名顺序做反（见 `3.6`）。
3. 个人 OSS 想做到「用户下载不报警」，最便宜路径是 **Azure Artifact Signing**（原 Azure Trusted Signing / Azure Code Signing，2026 年改名），但现行资格要求**个人开发者位于美国或加拿大**，中国大陆个人不可行。退路是 OV 证书（2023-06-01 之后签发的新证书私钥必须在 HSM，CI 要走 CA 云签名），或继续不签名 + 文档说明。

### 1.1 两套签名不要混淆

| 维度 | Authenticode（Windows 代码签名） | Tauri updater 签名（minisign） |
| --- | --- | --- |
| 目的 | SmartScreen 提示、发布者身份、UAC 展示名 | 更新包来源与完整性，防止更新通道被投毒 |
| 实现 | `signtool sign` 写 PE 证书表；Azure/CA HSM 证书 | `tauri signer sign` 生成 `<artifact>.sig`（base64 minisign） |
| 密钥 | X.509 代码签名证书 + 私钥（HSM/token/云） | minisign 密钥对（两个文件：`.key` / `.key.pub`） |
| 是否可省 | 可省（不签也能装，只影响信任提示） | **不可省**（插件强制校验，无开关关闭） |
| 验证命令 | `signtool verify /pa /v`、`Get-AuthenticodeSignature` | 插件 `check()` 内部验签；可用 `signer sign` 复验 |
| 配置位置 | `bundle.windows.certificateThumbprint` 或 `bundle.windows.signCommand` | `plugins.updater.pubkey` + `latest.json.platforms.*.signature` |

### 1.2 关键结论表

| 问题 | 结论 | 依据 |
| --- | --- | --- |
| 不签名能不能发 NSIS | 能，SmartScreen 警告；SAC 机器直接拦 | https://v2.tauri.app/distribute/sign/windows/ |
| 自签名能不能消除警告 | 不能，只用于本地验证流程 | 本文 `3.4` 实测 |
| 个人 OSS 最便宜可信签名 | Azure Artifact Signing Basic $9.99/月（含 5,000 次） | learn.microsoft.com Azure Artifact Signing SKU 页 |
| 中国大陆个人能否用 Azure | 不能（Public Trust 个人限 US/CA） | Azure Artifact Signing quickstart 资格段 |
| 新 OV 证书能否把 pfx 塞进 CI | 不能（2023-06-01 起私钥必须 FIPS 140-2 L2 HSM） | 本文 `3.3`；Tauri Windows 签名文档 |
| 自动更新最小闭环 | 一次 `signer generate` + 静态 `latest.json` + 任意 HTTPS 静态托管 | 本文 `4、`5 |
| 更新包用不用 zip | 不用。`createUpdaterArtifacts: true` 直接复用 `setup.exe` + `.sig` | plugin 2.14.1 / tauri-cli 2.13 源码 |
| 更新会不会让应用重启 | 默认会：NSIS 传 `/P`，并传 `/R` 重启应用；安装器被 `ShellExecuteW` 拉起后应用 `std::process::exit(0)` | plugin `updater.rs`:1001-1064 |

## 2. 现状（仓库实测）

| 项 | 现状 | 位置/证据 |
| --- | --- | --- |
| 安装包 | 已能构建，未签名，installMode currentUser | `design/packaging.md` 的 `1` |
| 版本号 | `0.1.0`（安装包与 updater 清单都用它） | `crates/codegen/xai-grok-desktop/tauri.conf.json:5` |
| 真实 exe 来源 | `xai-grok-pager-bin` 的 `desktop` feature → `src/desktop.rs` → `xai_grok_desktop::run()` | `crates/codegen/xai-grok-pager-bin/Cargo.toml`（`[[bin]] name = "grok-desktop"`） |
| crate 版本 | `xai-grok-pager-bin` 是 `1.0.45`，与安装包 `0.1.0` **无关** | `crates/codegen/xai-grok-pager-bin/Cargo.toml` |
| updater 产物 | 关闭：`createUpdaterArtifacts: false` → 无 `.sig`、无 updater bundle | `tauri.conf.json:41` |
| Authenticode | 未配置：`bundle.windows` 下只有 `webviewInstallMode`、`nsis.installMode` | `tauri.conf.json:55-63` |
| updater 插件 | 未接入：`tauri-plugin-updater` 不在 `Cargo.toml`、不在 `Cargo.lock`；`ui/package.json` 无 `@tauri-apps/plugin-updater` | 本机 `Cargo.lock` / `ui/package.json` |
| capability | 只有 `core:default` 与 `core:window:allow-start-dragging` | `capabilities/default.json` |
| Rust 插件初始化 | `tauri_app.rs`：`Builder::default().plugin(tauri_plugin_dialog::init())` | `src/tauri_app.rs:113-114` |
| 前端 API | `@tauri-apps/api ^2.13.0` **已在**，但 `plugin-updater` JS 包没有 | `ui/package.json` |
| 工具链 | 仓库根 `rust-toolchain.toml` 固定 `1.94.0`；打包实际用 `cargo +stable`（本机 1.99.1） | `rust-toolchain.toml`、`design/packaging.md` 的 `3` |
| 签名脚本 | 已有 `scripts/sign-local.ps1`、`scripts/make-latest-json.ps1` | 本文 `5` |

> 注意：**版本号只有一个源**。打包器与 updater 用的版本来自 `tauri.conf.json` 的 `version`（所以产物叫 `grok-desktop_0.1.0_x64-setup.exe`），不是 `xai-grok-pager-bin` 的 `1.0.45`，也不是 `xai-grok-desktop` crate 的 `0.1.0`（两者当前巧合相同）。发新版只改 `tauri.conf.json:5` 并重新编译；漏改会导致 updater 认为「已是最新」，或者永远升不上去。

## 3. Windows 签名方案

### 3.1 方案总览

| 方案 | 谁适用 | 资格/门槛 | 成本（2026-10 抓价，以 CA 报价为准） | CI 可行性 | tauri.conf 改动 | 对最终用户 |
| --- | --- | --- | --- | --- | --- | --- |
| Azure Artifact Signing | 有 Azure PayG/EA 的团队；个人限 US/CA | 注册 `Microsoft.CodeSigning`，门户做 identity validation | Basic $9.99/月（5,000 签名）、Premium $99.99/月（100,000）、超额 $0.005/次；36 个月 Basic ≈ $359.64 | ★★★★★（action 仅 windows runner，或 CLI） | `bundle.windows.signCommand` | 可信发布者，信誉随下载量累积 |
| OV 证书（2023-06-01 **前**签发） | 少数老证书持有者 | 有旧 pfx 与私钥 | 已沉没 | ★★☆（pfx 可进 GH secret） | `certificateThumbprint` + `digestAlgorithm` + `timestampUrl` | 可信发布者 |
| OV/EV 证书（新签发） | 企业/个人 | 2023-06-01 起私钥必须硬件 HSM；CI 用 CA 云 HSM | SSL.com OV $129/年；DigiCert OV $696/年；GlobalSign OV $529/年；Certum 本地 token 版起价 EUR 169/年；EV 约 $349–$1,272/年 | ★★☆（走 eSigner/KeyLocker/SimplySign 云签名，或 self-hosted runner 插 token） | `signCommand` | 可信发布者 |
| 自签名证书 | 本地测试/内网 | 无 | 0 | 可（但只对本地机器有意义） | `certificateThumbprint`（本机证书）或不走 bundle | 未知发布者，**通常比不签更差** |
| 不签名 | 现在 | 无 | 0 | ★★★★★ | 无 | SmartScreen 警告；SAC 拦截 |

### 3.2 Azure Artifact Signing（原 Azure Trusted Signing / Azure Code Signing）

Tauri 官方文档现称 **Azure Artifact Signing**（页面原文：previously called Azure Code Signing / Azure Trusted Signing），Microsoft 的产品页也叫 Artifact Signing，底层仍是 `codesigning.azure.net` 端点。本文统一叫 Azure Artifact Signing。

**资格（2026 现行）**

| 项 | 要求 |
| --- | --- |
| 订阅类型 | 必须 Pay-As-You-Go 或 Enterprise Agreement；免费试用、Visual Studio、Azure Student、credit/sponsored 订阅**都不行** |
| 组织地域（Public Trust） | 美国、加拿大、EU、英国、澳大利亚、新西兰、日本、韩国、新加坡、瑞士、挪威、以色列 |
| 个人地域（Public Trust） | **必须在美国或加拿大**；Azure 账单账户类型必须是 Individual，账单 legal name / sold-to address 与政府证件一致 |
| Private Trust | 不限地域，但只对自家客户端链有效，不能用于公网发布 |
| 结论 | **中国大陆个人或组织都不满足 Public Trust 资格** |

**价格（同 SKU 的 consumption 定价）**

| SKU | 月费 | 含签名次数 | 超额 | 证书配置数 |
| --- | --- | --- | --- | --- |
| Basic | $9.99 | 5,000 | $0.005/次 | 1 |
| Premium | $99.99 | 100,000 | $0.005/次 | 10 |

**用户要准备什么（一次性）**

1. Azure 订阅（PayG/EA）+ 注册资源提供程序：`az provider register --namespace Microsoft.CodeSigning`。
2. 创建 Artifact Signing Account（选区域；**endpoint 必须匹配账号区域**，否则签名报 `403 Forbidden` / `SignerSign() failed`）。
3. 做 Identity Validation（**只能在 Azure Portal 做，CLI 不支持**）：个人需要政府证件 + 地址；US/CA 个人走 Individual。
4. 创建 Certificate Profile（Public Trust + SKU）。
5. 授权：给签名身份 `Artifact Signing Certificate Profile Signer` 角色（Key Vault 方案则是 `Key Vault Certificate User` + `Key Vault Crypto User`）。
6. 工具：.NET 8 Runtime、Windows 11 SDK 10.0.26100+（signtool）、`artifact-signing-cli`（`cargo install artifact-signing-cli`）或 CI 用 `azure/artifact-signing-action@v2`。
7. 凭据：`AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET` / `AZURE_TENANT_ID`（或 OIDC）。

**接入 A：bundle 内签（推荐，顺序正确）**

`bundle.windows.signCommand` 指向 artifact-signing-cli，用 Tauri 文档原样参数：

```json
"bundle": {
  "windows": {
    "signCommand": "artifact-signing-cli -e https://wus2.codesigning.azure.net -a MyAccount -c MyProfile -d Grok Desktop %1"
  }
}
```

参数含义：`-e` endpoint（如 `https://wus2.codesigning.azure.net`）、`-a` account name、`-c` certificate profile、`-d` 描述（MSI 会显示在 UAC 里，不设是随机串）、`%1` 由 bundler 替换成待签名文件绝对路径（tauri-bundler `sign.rs:135-159`）。

参数里含空格时改用对象形式（tauri-utils `CustomSignCommandConfig`）：

```json
"signCommand": {
  "cmd": "artifact-signing-cli",
  "args": ["-e", "https://wus2.codesigning.azure.net", "-a", "MyAccount", "-c", "MyProfile", "-d", "Grok Desktop", "%1"]
}
```

**接入 B：CI 用 GitHub Action**

`azure/artifact-signing-action@v2`：只支持 `windows-2025` / `windows-2022` runner；推荐 OIDC（`permissions: id-token: write` + `azure/login@v3`），inputs 关键项 `endpoint`、`signing-account-name`、`certificate-profile-name`、`files` 或 `files-folder` + `files-folder-filter: exe,dll`、`file-digest: SHA256`、`timestamp-rfc3161: http://timestamp.acs.microsoft.com`、`timestamp-digest: SHA256`。

> 注意：**Action 是构建后置签名，会改字节 → 之前生成的 updater `.sig` 失效**。用 Action 就必须在签名后用 `tauri signer sign` 重新生成 `.sig`（见 `3.6`）。所以「bundle 内 signCommand」是更省事、不会错序的方案。

**验证**

```powershell
signtool verify /pa /v .\grok-desktop_0.1.0_x64-setup.exe
Get-AuthenticodeSignature .\grok-desktop_0.1.0_x64-setup.exe | Format-List Status, StatusMessage, SignerCertificate, TimeStamperCertificate
```

期望：`Status: Valid`、Signer 为证书主题、TimeStamperCertificate 存在（有时间戳才能在证书过期后继续有效）。

### 3.3 OV/EV 证书 + signtool

**先看三条硬规则**

| 规则 | 内容 | 影响 |
| --- | --- | --- |
| 私钥硬件化 | 2023-06-01 之后签发的 OV/EV 代码签名证书，私钥必须在 FIPS 140-2 Level 2 的 HSM/USB token 上 | GitHub 托管 runner 插不了 USB token → CI 必须用 CA 云 HSM（DigiCert KeyLocker / SSL.com eSigner / Certum SimplySign / Azure Key Vault）或 self-hosted runner 插 token |
| 有效期 | CA/Browser Forum CSC-31：2026-03-01 起签发的公开代码签名证书最长 459 天 | 约 15 个月续期一次；多年期采购不延长单张证书有效期 |
| 老流程兼容性 | Tauri 文档的 OV 指南**只适用于 2023-06-01 前签发的 OV** | 新证书的 pfx 导不进 CI，`certificateThumbprint` 流程不适用 |

价格参考（第三方比价 + CA 页面，逐项以 CA 实报为准）：

| CA | OV | EV | 形态 | CI 备注 |
| --- | --- | --- | --- | --- |
| SSL.com | $129 / $116.10 / $109.65（1/2/3 年） | $349 / $299 / $249 | YubiKey FIPS +$379 或 eSigner 订阅 | eSigner 云签名需账号会话；EV 年付 $900 含 120 次 |
| DigiCert | $696（自带 token/HSM）/ $840（USB token）/ $996（KeyLocker） | $972 / $1,116 / $1,272 | token 或 KeyLocker | KeyLocker 可 CI 调用 |
| GlobalSign | $529 含 token / $289 自带 HSM | $669 / $410 | token / HSM | 2025-12-26 起只卖 1 年期 |
| Certum | 本地 token 起价 EUR 169；Cloud 版 EUR 209/159.50/139.67 | 本地 EUR 359；Cloud EUR 379/299.50/275 | SimplySign 云端 HSM（邮箱 + 手机 App TOTP） | 无人值守 CI 需自测会话保持 |

**写法 A：老 OV pfx（仅老证书 / 本机自签名）**

步骤（Tauri 文档原样）：

```powershell
# 1) 把证书 + 私钥导出成 pfx
openssl pkcs12 -export -in certificate.cer -inkey private-key.key -out certificate.pfx

# 2) 导入当前用户证书存储（bundler 用 /sha1 <thumbprint> 从这里找证书）
Import-PfxCertificate -FilePath certificate.pfx -CertStoreLocation Cert:\CurrentUser\My -Password (ConvertTo-SecureString -String $env:WINDOWS_PFX_PASSWORD -Force -AsPlainText)

# 3) certmgr.msc → 个人 → 证书 → 双击，抄 Thumbprint（去掉空格）、签名哈希算法（通常 SHA-256）
```

```json
"bundle": {
  "windows": {
    "certificateThumbprint": "A1B1A2B2A3B3A4B4A5B5A6B6A7B7A8B8A9B9A0B0",
    "digestAlgorithm": "sha256",
    "timestampUrl": "http://timestamp.digicert.com"
  }
}
```

`certificateThumbprint` 是证书的 SHA-1 thumbprint（不是哈希算法）；bundler 内部执行 `signtool sign /fd sha256 /sha1 <thumbprint> /d <productName> ...`（tauri-bundler `bundle/windows/sign.rs:162-186`）。`digestAlgorithm` 缺省就是 `sha256`。

```powershell
# 构建（本仓沿用 packaging.md 的 bundle 命令，不要用 tauri build）
cd crates\codegen\xai-grok-desktop
node ui\node_modules\@tauri-apps\cli\tauri.js bundle --bundles nsis
```

成功日志（Tauri 文档列出；bundler 实际会打 `Signing <path> with identity "<thumbprint>"` 与 signtool 输出）：

```text
info: signing app
info: running signtool "C:\Program Files (x86)\Windows Kits\10\bin\10.0.19041.0\x64\signtool.exe"
Successfully signed: ...
```

**写法 B：新证书（云 HSM）+ signCommand**

Azure Key Vault + `relic`（Tauri 文档方案）：

```text
# crates/codegen/xai-grok-desktop/relic.conf
tokens:
  azure:
    type: azure
keys:
  azure:
    token: azure
    id: https://<KEY_VAULT_NAME>.vault.azure.net/certificates/<CERTIFICATE_NAME>
```

```json
"bundle": {
  "windows": {
    "signCommand": "relic sign --file %1 --key azure --config relic.conf"
  }
}
```

需要 App Registration 的 `AZURE_CLIENT_ID` / `AZURE_TENANT_ID` / `AZURE_CLIENT_SECRET`，以及 Key Vault 的 `Key Vault Certificate User` + `Key Vault Crypto User` 角色。

时间戳服务参考：

| CA | timestampUrl | 说明 |
| --- | --- | --- |
| DigiCert | `http://timestamp.digicert.com` | 最常用 |
| Sectigo | `http://timestamp.sectigo.com` | |
| Comodo | `http://timestamp.comodoca.com` | Tauri 文档示例 |
| GlobalSign | `http://timestamp.globalsign.com/tsa/r6advanced1` | |
| SSL.com | `http://ts.ssl.com` | |
| Microsoft（Azure） | `http://timestamp.acs.microsoft.com` | RFC3161，配 `/tr` + `/td SHA256` |

> 注意：`timestampUrl` 默认走旧式 `/t`；把 `bundle.windows.tsp` 设为 `true` 才用 RFC3161 `/tr <url> /td <digest>`（tauri-bundler `sign.rs:174-181`）。Azure 时间戳必须用 RFC3161，此时同时设 `tsp: true`。

### 3.4 自签名证书（只用于本地）

**边界**：自签名只证明「这个 exe 是本机某张证书签的」，对最终用户无信任价值；不要用于发布（未知发布者 + 证书不受信，通常比不签更劝退）。

**用法 1：直接签任意 exe（测试脚本）**

```powershell
# 幂等：同 Subject 的有效证书存在就复用；pfx 默认落在 %LOCALAPPDATA%\grok-desktop-signing
.\scripts\sign-local.ps1 -ExePath .\target\release\bundle\nsis\grok-desktop_0.1.0_x64-setup.exe

# 强制新建证书 / 指定 pfx 与时间戳 / 只签不验证
.\scripts\sign-local.ps1 -ExePath .\target\release\grok-desktop.exe -NewCertificate
.\scripts\sign-local.ps1 -ExePath .\a.exe -PfxPath D:\tmp\my.pfx -TimestampUrl http://timestamp.digicert.com
.\scripts\sign-local.ps1 -ExePath .\a.exe -SkipVerify
```

**用法 2：让 tauri bundle 用自签名证书**

证书导入 `Cert:\CurrentUser\My` 后，把 thumbprint 填进 `bundle.windows.certificateThumbprint` 即可走 bundler 默认签名路径（等价于老 OV 流程）。适合验证「签名后安装包还能装」。

**验证输出**（本机实测，`scripts/sign-local.ps1`）：

| 检查 | 自签名结果 | 说明 |
| --- | --- | --- |
| `signtool sign` | 退出码 0，`Successfully signed` | |
| `Get-AuthenticodeSignature` | `Status = UnknownError` | 自签名根不在受信根存储 |
| `signtool verify /pa /v` | 退出码 1，报 `A certificate chain processed, but terminated in a root certificate which is not trusted by the trust provider.` | 预期 |
| 把证书导入 `Cert:\CurrentUser\Root` 后重验 | `Status = Valid` | 只对本机生效 |

> 注意：给**已签名**的系统文件（如 `where.exe`）签名后，`Get-AuthenticodeSignature` 仍显示原签名者，不能用它做测试样本。用本仓 `target\release\build\**\build-script-build.exe` 之类未签名 PE 更可靠。

### 3.5 验证命令速查

| 命令 | 用途 | 期望 |
| --- | --- | --- |
| `signtool verify /pa /v <file>` | 校验 Authenticode + 时间戳链 | `Successfully verified: <file>` |
| `signtool verify /pa /v /tw <file>` | 带 timestamp 警告级别（0/1/2） | `/tw 2` 时时间戳问题会报错 |
| `Get-AuthenticodeSignature <file> \| fl *` | 看 `Status` / `SignerCertificate` / `TimeStamperCertificate` | `Status: Valid` |
| `Get-FileHash <file> -Algorithm SHA256` | 对照发布页哈希 | 与 latest.json 产物一致 |
| `node ui\node_modules\@tauri-apps\cli\tauri.js signer sign <file> --app-version <v>` | 重建 updater `.sig` | 生成 `<file>.sig` |

`Get-AuthenticodeSignature` 的 `Status` 取值：`Valid`（链可信且未篡改）、`NotSigned`、`HashMismatch`（签名后被改）、`NotTrusted`（根不受信，自签名常见）、`UnknownError`（其他错误）、`Incompatible`。

### 3.6 签名顺序约束（最容易做错的地方）

Tauri CLI 的 `bundle` 流程是（tauri-cli 2.13.0 `src/bundle.rs:199-232`、`237-325`；tauri-bundler 2.11.0 `src/bundle.rs:132-232`）：

1. 先给 sidecar/外部二进制做 Authenticode（bundler `bundle.rs:132` `sign_binaries_if_needed`）。
2. 备份未签名主 exe；对每个 bundle type **patch 主 exe 写入 bundle 类型**，然后**重签主 exe**（bundler `bundle.rs:158-174`；patch 会原地重写字节，所以签名必须在 patch 之后）。
3. 恢复主 exe；再对 `.exe/.msi` 安装器签名、NSIS 插件签名。
4. **全部打包完成后**，CLI 才调用 `sign_updaters()` 生成 `<artifact>.sig`（cli `bundle.rs:232`、`237-325`；`helpers/updater_signature.rs:127-182`：签名文件为 `<artifact>.sig`，签名内容里带 `timestamp/file/version` trusted comment）。

由此得到三条硬约束：

| 约束 | 原因 | 正确做法 |
| --- | --- | --- |
| Authenticode 必须在 bundle 内部完成 | updater `.sig` 覆盖的是**最终字节**；打包后再用外部工具签名会让 `.sig` 对不上 | 用 `certificateThumbprint` 或 `bundle.windows.signCommand`；不要把「tauri bundle 完再 signtool」当正式流程 |
| 若不得不用外部 Action 后置签名 | 同上 | 后置签名后必须重新跑 `tauri signer sign <artifact> --app-version <version>` 覆盖 `.sig` |
| `--no-binary-patching` 要慎用 | 它保留已有签名，但主 exe 不带 bundle 类型信息，updater 只能回退到 `windows-x86_64` 键 | 默认别开；只有在「主 exe 已被外部签名且必须保留」时才用它 |
| `--no-sign` | 跳过 Authenticode **且** 跳过 updater 签名（cli `bundle.rs:266-269` 打 `Updater signing is skipped due to --no-sign flag.`） | 不要用它来「暂时跳过签名」 |

补充：`TAURI_WINDOWS_SIGNTOOL_PATH` 可覆盖 signtool 路径（tauri-bundler `sign.rs:58`）；不设时读注册表 `SOFTWARE\Microsoft\Windows Kits\Installed Roots\KitsRoot10` 找最新 kit。本机命中 `C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe`。

## 4. Tauri 自动更新设计

### 4.1 组件清单

| 组件 | 版本/位置 | 作用 | 改动 |
| --- | --- | --- | --- |
| `tauri-plugin-updater`（Rust） | 2.14.1（crates.io 最新 stable） | 运行时：`check` / `download` / `install` / `download_and_install` 四个命令 + `UpdaterExt` | `crates/codegen/xai-grok-desktop/Cargo.toml` 加 optional 依赖，并挂进 `webview` feature |
| `tauri_plugin_updater::Builder` | 插件初始化 | 注册插件状态；可覆盖 `pubkey` | `src/tauri_app.rs` 加 `.plugin(...)` |
| `@tauri-apps/plugin-updater`（JS） | 2.14.1 | 前端 `check()` 调用（已有 `@tauri-apps/api ^2.13.0`） | `ui/package.json` + capability |
| `bundle.createUpdaterArtifacts` | `tauri.conf.json` | 让 bundler 产出 `.sig` | 改 `false → true` |
| `plugins.updater` | `tauri.conf.json` | 运行期 `pubkey` / `endpoints` / `windows.installMode` | 新增 |
| 静态清单 `latest.json` | 任意 HTTPS 托管 | 告诉客户端新版本地址与签名 | CI 生成 |
| 私钥 `TAURI_SIGNING_PRIVATE_KEY` | CI secret | 给产物签 minisign | 绝不入库 |

### 4.2 配置字段（精确键名）

| 键 | 类型/默认 | 含义 | 备注 |
| --- | --- | --- | --- |
| `bundle.createUpdaterArtifacts` | bool 或 `"v1Compatible"`，默认 `false` | `true`：Windows 直接产出 `setup.exe` + `setup.exe.sig`、`.msi` + `.msi.sig`；`"v1Compatible"`：额外打 `.nsis.zip(.sig)`（v3 会移除该选项） | tauri-utils `config.rs:1843-1886` |
| `plugins.updater.pubkey` | string | **`.key.pub` 文件全文**（单行长 base64），不是路径 | CLI 构建期允许传路径，但运行期插件只认内容，若编译进路径字符串会验签失败 |
| `plugins.updater.endpoints` | string[] | 更新清单 URL 列表，按顺序尝试 | 生产强制 HTTPS；**只有非 2XX 才继续下一个 URL** |
| `plugins.updater.dangerousInsecureTransportProtocol` | bool，默认 false | 允许 `http://` 端点 | release 构建必须开它才能用 http；debug 构建只打印警告 |
| `plugins.updater.windows.installMode` | `"passive"` / `"basicUi"` / `"quiet"`，默认 `passive` | 更新安装器 UI 模式 | 见 `4.6` |
| `plugins.updater.requireSignedVersion` | bool，默认 false | 要求 `.sig` trusted comment 里的 `version` 与清单 `version` 一致 | 防「旧签名 + 虚报版本」降级；开了以后必须用带 `--app-version` 的签名（`tauri build/bundle` 会自动带） |
| `plugins.updater.allowDowngrades` | bool，默认 false | 允许安装更低版本 | 2.12.0 起从 JS `check` 参数移到插件配置 |
| `capabilities` | `updater:default` | 前端调用 `check/download/install` 所需权限 | 纯 Rust 侧调用不需要 capability |

### 4.3 产物命名

| `createUpdaterArtifacts` | Windows 产物 | `latest.json` 的 `url` 指向 |
| --- | --- | --- |
| `false`（现状） | 只有 `grok-desktop_0.1.0_x64-setup.exe`，无 `.sig` | 不适用 |
| `true`（推荐） | `grok-desktop_0.1.1_x64-setup.exe` + `grok-desktop_0.1.1_x64-setup.exe.sig` | 安装器 exe 本身 |
| `"v1Compatible"` | 额外 `grok-desktop_0.1.1_x64-setup.nsis.zip` + `.sig` | zip（旧版插件兼容用） |

> 注意：v2 不需要再打一层 zip，`.sig` 直接放在安装器旁边；`url` 必须能在无认证的情况下直接下载到该 exe。

### 4.4 `latest.json` 精确 schema（NSIS）

客户端解析源码：tauri-plugin-updater 2.14.1 `src/updater.rs:1823-1869`（字段 `version` / `notes` / `pub_date` / `platforms` / `url` / `signature`；`version` 兼容 `name` 别名并去 `v` 前缀；`pub_date` 必须 RFC3339，否则报 `invalid value for pub_date`）。

| 字段 | 必需 | 类型 | 说明 |
| --- | --- | --- | --- |
| `version` | 是 | SemVer 字符串 | 可带 `v` 前缀；必须**大于**客户端版本才会更新，否则返回 `None` |
| `notes` | 否 | string | 更新说明，JS 侧 `update.body` |
| `pub_date` | 否 | RFC3339（如 `2026-12-06T10:00:00Z`） | 解析失败会让整个响应解析失败 |
| `platforms` | 是（静态清单） | object | 键为 `<os>-<arch>` 或 `<os>-<arch>-<installer>` |
| `platforms.windows-x86_64.url` | 是 | 绝对 URL | 更新包直链 |
| `platforms.windows-x86_64.signature` | 是 | string | **`.sig` 文件全文**（单行 base64），不是路径、不是 URL、不是再 base64 |
| `platforms.windows-x86_64-nsis.*` | 可选 | 同上 | 查找顺序：先 `windows-x86_64-nsis`，没有才回退 `windows-x86_64`（plugin `updater.rs:743-773`） |

完整示例（本地测试可用 http；生产必须 https）：

```json
{
  "version": "0.1.1",
  "notes": "修复终端面板在 Windows 上的回显延迟",
  "pub_date": "2026-12-06T10:00:00Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<grok-desktop_0.1.1_x64-setup.exe.sig 文件全文，单行 base64>",
      "url": "https://downloads.example.com/grok-desktop_0.1.1_x64-setup.exe"
    }
  }
}
```

> 注意：**Tauri 会先校验整个文件再比较版本**，任何平台条目的 `url` / `signature` 缺失或不合法都会让整份清单解析失败；所以不要写「只填了部分平台」的清单。错误原文：`the url field was not set on the updater response` / `the signature field was not set on the updater response`（plugin `updater.rs:1823-1869`）。

### 4.5 endpoint 协议与变量

| 模式 | 响应 | 字段 |
| --- | --- | --- |
| 静态 JSON（推荐起步） | `200` + 上述 `latest.json` 全文 | 整份清单 |
| 动态服务器 | 无更新：`204 No Content`；有更新：`200` + `{version, notes?, pub_date?, url, signature}` | 单版本响应，`url` / `version` / `signature` 必需 |
| 其他状态码 | 继续尝试下一个 endpoint | 最终无可用响应才报错 |

URL 变量（插件 `updater.rs:533-664` 替换后请求）：

| 变量 | 值示例 | 备注 |
| --- | --- | --- |
| `{{current_version}}` | `0.1.0` | 会 percent-encode，`+` → `%2B` |
| `{{target}}` | `windows` / `darwin` / `linux` | |
| `{{arch}}` | `x86_64` / `i686` / `aarch64` / `armv7` | |
| `{{bundle_type}}` | `nsis` / `msi` / `appimage` … | 源码支持（plugin `updater.rs:533-664`），官方文档未写 |

示例 endpoint：

```text
https://downloads.example.com/{{target}}/{{arch}}/{{current_version}}
https://github.com/<owner>/<repo>/releases/latest/download/latest.json
```

### 4.6 Windows 安装模式与 per-user / per-machine

**先看插件怎么装更新**（plugin `updater.rs:1001-1113`）：下载 → 验签 → 把安装器写进临时目录 → `ShellExecuteW` 拉起 → 应用 `std::process::exit(0)` 退出，由安装器接管。NSIS 参数顺序为：`<installMode 参数> /UPDATE [/R] /ARGS <原命令行参数> <installerArgs>`。

| `plugins.updater.windows.installMode` | NSIS 参数 | 重启参数 | UI | 适用 |
| --- | --- | --- | --- | --- |
| `passive`（默认） | `/P` | `/R` | 小进度条，无交互 | 推荐；per-user 与 per-machine 都能用（per-machine 会弹 UAC） |
| `basicUi` | 无 | 无 | 有交互界面与结束对话框 | 需要用户确认时 |
| `quiet` | `/S` | `/R` | 无反馈 | **安装器不能自行提权**，只适合 per-user 安装或应用已以管理员运行 |

**NSIS per-user vs per-machine（tauri-utils 2.11.0 `config.rs:1073-1096`；tauri-bundler `nsis/installer.nsi:157,161,341-351`）**

| 维度 | `currentUser`（本仓现状） | `perMachine` | `both` |
| --- | --- | --- | --- |
| 默认安装目录 | `$LOCALAPPDATA\grok-desktop` | `$PROGRAMFILES64\grok-desktop` | 安装时二选一 |
| 权限 | 不需要管理员（`RequestExecutionLevel user`） | 需要管理员（`RequestExecutionLevel admin`） | **始终需要管理员**（即使选 per-user） |
| 注册表 | `HKCU`（卸载项/协议） | `HKLM` | 按选择 |
| 多用户机器 | 每用户各装一份 | 全局一份 | 混合 |
| 更新时 UAC | 无 | 有（`/P` 仍会弹 UAC） | 有 |
| 适合 | 个人桌面工具、CLI sidecar 在用户目录 | 企业统一部署 | 想两者都支持 |
| 结论 | **保持 currentUser**：与应用当前形态（sidecar/用户目录、无管理员）一致；代价是多用户机器重复安装 | 需要企业部署时再切，并接受每次更新弹 UAC；`quiet` 不可用 | 不建议：始终要管理员，收益低 |

补充语义：`/UPDATE` 会让安装器复用注册表里记录的旧安装目录和卸载命令（`installer.nsi:321,536`；`includes/pages/reinstall.nsh:241-245`），所以升级不会装到新目录；`/ARGS` 把应用原命令行参数透传给重启后的应用。

### 4.7 版本语义与安全开关

| 场景 | 行为 |
| --- | --- |
| `release.version > current` | 返回 `Some(Update)` |
| `release.version <= current` | 返回 `None`（不算错；即使清单里没有当前平台条目也不报错） |
| `allowDowngrades: true` | 允许安装更低版本（回滚场景） |
| `requireSignedVersion: true` | `.sig` trusted comment 必须含 `version:<v>` 且与清单 `version` 一致，否则拒绝；缺该字段直接拒绝 |
| 自定义比较 | Rust 侧 `UpdaterBuilder::version_comparator` 可覆盖 semver 比较（例如灰度/通道） |
| 手动指定平台 | `UpdaterBuilder::target("...")`，清单键随之改变 |

### 4.8 Rust 接入（待应用 patch，见 `8.4`）

生产推荐「零代码」：把 `plugins.updater` 写进 `tauri.conf.json`（编译期嵌入），Rust 只调 `app.updater()`。本地测试推荐代码里覆盖 endpoint/pubkey（见 `5`），这样不用改配置、不用重新打包两次。

```rust
// src/tauri_app.rs
use tauri_plugin_updater::UpdaterExt;

async fn check_for_updates(app: &tauri::AppHandle) -> anyhow::Result<()> {
    let Some(update) = app.updater()?.check().await? else {
        return Ok(());
    };
    // Windows：安装器被拉起后应用会 exit(0)。生产应先弹 UI 让用户确认。
    update
        .download_and_install(|_chunk, _total| {}, || {})
        .await?;
    Ok(())
}
```

> 注意：`app.updater()?` 在插件未注册时会 panic（plugin `lib.rs:58-75` 内部取 `state::<UpdaterState>()`），所以必须先 `.plugin(tauri_plugin_updater::Builder::new().build())`。

### 4.9 JS 接入（可选）

```ts
import { check } from '@tauri-apps/plugin-updater';

export async function checkForUpdates() {
  const update = await check();
  if (!update) return null;
  return update; // 进度：await update.downloadAndInstall((event) => { ... })
}
```

需要 `pnpm --dir ui add @tauri-apps/plugin-updater@^2.14.1`，并在 `capabilities/default.json` 加 `"updater:default"`（该集合包含 `allow-check` / `allow-download` / `allow-install` / `allow-download-and-install`）。macOS/Linux 还需要 `@tauri-apps/plugin-process` 的 `relaunch()`，本仓只发 Windows，不需要。

### 4.10 密钥管理

| 事项 | 做法 |
| --- | --- |
| 生成 | 一次：`node ui\node_modules\@tauri-apps\cli\tauri.js signer generate -w .keys\grok-updater.key -p <password>` |
| 公钥 | `.key.pub` 全文 → `plugins.updater.pubkey`（可提交入库） |
| 私钥 | `.key` + 密码 → CI secret `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；**绝不入库** |
| 备份 | `.key` 与密码离线备份两份；**丢失后无法再给已安装用户发更新**（只能换 key，老客户端会验签失败） |
| 轮换 | 需要新老 pubkey 过渡（先内置新 pubkey 发一版，再从新版本开始用新 key 签名） |
| CI 传法 | `TAURI_SIGNING_PRIVATE_KEY` 可以是 key 内容字符串，也可以是文件路径（CLI 检测文件存在则读内容，cli `bundle.rs:288-300`）；`signer sign` 用 `TAURI_SIGNING_PRIVATE_KEY_PATH` |

## 5. 本地全链路测试（无证书、无公网、无域名）

### 5.1 测试拓扑

| 角色 | 地址/位置 | 说明 |
| --- | --- | --- |
| 客户端 | debug 构建的 `target\debug\grok-desktop.exe` | debug 构建里 `http://` endpoint 只打印黄色警告，不会失败（plugin `config.rs:198-221`） |
| 更新清单 | `http://127.0.0.1:8787/latest.json` | 用 `make-latest-json.ps1` 生成 |
| 更新包 + `.sig` | `http://127.0.0.1:8787/grok-desktop_0.1.1_x64-setup.exe(.sig)` | 本地 HTTP 静态目录 |
| HTTPS 要求 | debug 构建可绕过 | release 构建必须 https，或开 `dangerousInsecureTransportProtocol`（不建议进发布） |
| 信任 | 不需要 Authenticode | updater 只验 minisign `.sig`；安装时 SmartScreen 仍会警告（本地可接受） |

### 5.2 一次性准备：生成丢弃式密钥对

```powershell
$repo = 'D:\Code\grok-build'
$cli  = "$repo\crates\codegen\xai-grok-desktop\ui\node_modules\@tauri-apps\cli\tauri.js"

# 生成一次性密钥对（--ci 不交互；-p 密码，测试用 'localpass'）
node $cli signer generate -w "$repo\.keys\local-updater.key" -p 'localpass' --ci

# 产物：local-updater.key（私钥）、local-updater.key.pub（公钥，152 B 单行 base64）
Get-Content "$repo\.keys\local-updater.key.pub"
```

`signer generate` 等价于 `pnpm tauri signer generate`；本仓没装 `cargo-tauri`，用 `node .../tauri.js` 最稳。

### 5.3 构建带 updater 的 debug 客户端

前置与 `design/packaging.md` 的 `3` 相同（UI 构建 + sidecar 复制 + `cargo +stable`），只是去掉 `--release`：

```powershell
$env:PATH = 'D:\tools\protoc-29.3\bin;' + $env:PATH
$env:PROTOC = 'D:\tools\protoc-29.3\bin\protoc.exe'
$env:HTTP_PROXY = 'http://127.0.0.1:7890'
$env:HTTPS_PROXY = 'http://127.0.0.1:7890'

# 1) 前端
pnpm --dir crates\codegen\xai-grok-desktop\ui install
pnpm --dir crates\codegen\xai-grok-desktop\ui build

# 2) sidecar（debug）
Copy-Item target\debug\xai-grok-pager.exe crates\codegen\xai-grok-desktop\bin\grok-x86_64-pc-windows-msvc.exe -Force

# 3) 桌面 exe（debug）
cargo +stable build -p xai-grok-pager-bin --features desktop --bin grok-desktop
# → target\debug\grok-desktop.exe
```

> 注意：构建进程和另一 agent 的 release 构建会抢 `target` 锁（packaging.md 已记录 `Blocking waiting for file lock`），本地测更新时最好等对方构建结束。

### 5.4 造「新版本」产物 + 签名 + 清单

测试重点是链路，不必真出 0.1.1 安装器：

```powershell
$cli = 'D:\Code\grok-build\crates\codegen\xai-grok-desktop\ui\node_modules\@tauri-apps\cli\tauri.js'
$dir = "$env:TEMP\grok-updater-serve"
New-Item -ItemType Directory -Path $dir -Force | Out-Null

# 1) 拿现有安装器当「新版本」产物（内容仍是 0.1.0，只验证更新链路；正式测试应真重打 0.1.1）
Copy-Item 'D:\Code\grok-build\target\release\bundle\nsis\grok-desktop_0.1.0_x64-setup.exe' "$dir\grok-desktop_0.1.1_x64-setup.exe" -Force

# 2) 用一次性私钥签 updater .sig（--app-version 写进 trusted comment，供 requireSignedVersion 校验）
node $cli signer sign "$dir\grok-desktop_0.1.1_x64-setup.exe" -f 'D:\Code\grok-build\.keys\local-updater.key' -p 'localpass' --app-version 0.1.1

# 3) 生成 latest.json（url 指向同一目录的产物）
.\crates\codegen\xai-grok-desktop\scripts\make-latest-json.ps1 -Version 0.1.1 -SignaturePath "$dir\grok-desktop_0.1.1_x64-setup.exe.sig" -ArtifactUrl 'http://127.0.0.1:8787/grok-desktop_0.1.1_x64-setup.exe' -OutputPath "$dir\latest.json" -Notes 'local updater test' -Force
```

### 5.5 起本地 HTTP 静态服务器

```powershell
$dir = "$env:TEMP\grok-updater-serve"
python -m http.server 8787 --bind 127.0.0.1 --directory $dir
# 另一个窗口验证：
Invoke-WebRequest http://127.0.0.1:8787/latest.json | Select-Object -ExpandProperty Content
Invoke-WebRequest -Method Head http://127.0.0.1:8787/grok-desktop_0.1.1_x64-setup.exe
```

### 5.6 让客户端检查更新（三种方式，按侵入性排序）

**A. 代码里运行期覆盖（推荐，不改配置、不改打包参数）**

```rust
// 仅在本地测试分支里加；生产用 tauri.conf.json 的 plugins.updater
use tauri_plugin_updater::UpdaterExt;
use tauri::Url;

let updater = app
    .updater_builder()
    .endpoints(vec![Url::parse("http://127.0.0.1:8787/latest.json")?])?
    .pubkey(include_str!("../../.keys/local-updater.key.pub"))
    .build()?;

match updater.check().await? {
    Some(update) => {
        println!("found {} -> {}", update.current_version, update.version);
        update.download_and_install(|c, t| println!("{c}/{t:?}"), || println!("downloaded")).await?;
    }
    None => println!("already up to date"),
}
```

**B. 改 `tauri.conf.json` + debug 构建**：新增 `plugins.updater.endpoints`、`plugins.updater.pubkey`，`dangerousInsecureTransportProtocol: true`；debug 构建的 http 本来也只警告。

**C. release 构建**：必须 https，或者显式开 `dangerousInsecureTransportProtocol`；否则 `endpoints()` 直接返回 `InsecureTransportProtocol`。

### 5.7 测试矩阵

| 场景 | 期望 |
| --- | --- |
| 清单 `version 0.1.1` vs 客户端 `0.1.0` | `check()` 返回 `Some`，打印版本 |
| 清单 `version 0.1.0` | 返回 `None` |
| endpoint 返回 `204` | 返回 `None`（无更新） |
| 清单缺 `url` / `signature` | 解析错误（`the url field was not set ...`） |
| `pub_date` 不是 RFC3339 | 解析错误（`invalid value for pub_date`） |
| `.sig` 与产物字节不匹配 | 下载后验签失败，不安装 |
| `.sig` 内 version 与清单不一致且开了 `requireSignedVersion` | 拒绝（`SignedVersionMismatch`） |
| debug 构建 + http endpoint | 成功（仅黄色 WARNING） |
| release 构建 + http endpoint 未开危险开关 | 失败（`InsecureTransportProtocol`） |
| 安装器被拉起后 | 应用退出，NSIS 走 `/P /UPDATE /R` 安装并重启应用 |

### 5.8 故障排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `check` 报 `InsecureTransportProtocol` | release 构建 + http endpoint | 用 debug 构建，或临时开 `dangerousInsecureTransportProtocol` |
| 验签失败 | `pubkey` 填了文件路径；或 `.sig` 被再次 base64；或产物签名后被改 | `pubkey` 必须是 `.key.pub` 全文；`signature` 必须是 `.sig` 原样内容 |
| 一直 `None` | 清单 `version` 没大于客户端；或 `platforms` 里没有 `windows-x86_64` 键 | 提升 `version`；确认键名 |
| 解析失败 | `platforms` 里有不完整条目；`pub_date` 非法 | 整份清单严格合法 |
| 下载失败 | `url` 不是绝对 URL / 不是 http(s) / 服务器 404 | 用 `Invoke-WebRequest` 先验 URL |
| `app.updater()` panic | 插件没注册 | `.plugin(tauri_plugin_updater::Builder::new().build())` |
| JS `check` 被拒 | capability 缺 `updater:default` | 加权限 |
| 更新装完版本没变 | 安装包内容还是 0.1.0（`5.4` 的假产物） | 正式环境要真打新版安装包 |

## 6. GitHub Actions CI 轮廓（windows-latest）

### 6.1 前置条件

| 前置 | 现状/做法 | 原因 |
| --- | --- | --- |
| protoc | **必须显式安装**：下载 protoc 29.3 win64 zip，解压后把 `bin` 加 PATH 并设 `PROTOC` | 仓库 `bin/protoc` 是 DotSlash JSON，platforms 只有 macOS/Linux，**没有 windows**；`crates/build/xai-proto-build/src/find_protoc.rs:39-93` 在 `GITHUB_ACTIONS` 下找不到 protoc 会直接 `bail!("protoc not found (checked $PROTOC env, bin/protoc, and PATH)")` |
| Rust | `dtolnay/rust-toolchain@stable`，并设 `RUSTUP_TOOLCHAIN: stable` | 仓库根 `rust-toolchain.toml` 固定 `1.94.0`；本仓打包一直用 `cargo +stable`（本机 1.99.1）。Tauri updater 文档要求 Rust ≥ 1.94 |
| pnpm | `npm i -g pnpm@12.16.1`（本机版本） | 仓库有 `ui/pnpm-lock.yaml`；也可用 pnpm/action-setup |
| Node | `actions/setup-node@v6`，`node-version: lts/*` | Tauri CLI 跑在 node 上 |
| Tauri CLI | 装完 `ui` 依赖后直接用 `ui/node_modules/@tauri-apps/cli/tauri.js` | 版本由 lockfile 固定为 2.13.0 |
| NSIS 工具链 | 首次 bundle 时自动下载到 `%LOCALAPPDATA%\tauri` | packaging.md `4.4` |
| sidecar | 先构建 `xai-grok-pager.exe` 并复制成 `bin/grok-x86_64-pc-windows-msvc.exe` | packaging.md `3` |

### 6.2 workflow 草案（未应用）

```yaml
name: build-windows
on:
  push:
    tags: ['v*']
  workflow_dispatch:

permissions:
  contents: write        # 上传 Release 用；只读 token 会报 Resource not accessible by integration

jobs:
  build:
    runs-on: windows-latest
    env:
      RUSTUP_TOOLCHAIN: stable
      PROTOC: D:\protoc\bin\protoc.exe
    steps:
      - uses: actions/checkout@v7
      - uses: pnpm/action-setup@v4
        with:
          version: 12.16.1
      - uses: actions/setup-node@v6
        with:
          node-version: lts/*
          cache: pnpm
          cache-dependency-path: crates/codegen/xai-grok-desktop/ui/pnpm-lock.yaml
      - uses: dtolnay/rust-toolchain@stable
      - uses: swatinem/rust-cache@v2
        with:
          workspaces: '.'          # 默认是 ./src-tauri，本仓必须改

      # protoc 29.3（bin/protoc 的 DotSlash 段没有 windows 平台）
      - name: Install protoc 29.3
        shell: pwsh
        run: |
          Invoke-WebRequest -Uri https://github.com/protocolbuffers/protobuf/releases/download/v29.3/protoc-29.3-win64.zip -OutFile protoc.zip
          Expand-Archive protoc.zip -DestinationPath D:\protoc
          echo "D:\protoc\bin" >> $env:GITHUB_PATH

      - name: Install UI deps
        run: pnpm --dir crates/codegen/xai-grok-desktop/ui install --frozen-lockfile

      - name: Build UI
        run: pnpm --dir crates/codegen/xai-grok-desktop/ui build

      - name: Build CLI sidecar
        run: cargo build -p xai-grok-pager-bin --bin xai-grok-pager --release

      - name: Copy sidecar
        shell: pwsh
        run: Copy-Item target/release/xai-grok-pager.exe crates/codegen/xai-grok-desktop/bin/grok-x86_64-pc-windows-msvc.exe -Force

      - name: Build desktop binary
        run: cargo build -p xai-grok-pager-bin --features desktop-bundle --bin grok-desktop --release

      - name: Bundle NSIS (+ updater signature)
        working-directory: crates/codegen/xai-grok-desktop
        env:
          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
          # 可选：Azure Artifact Signing（bundle 内签名，顺序正确）
          AZURE_CLIENT_ID: ${{ secrets.AZURE_CLIENT_ID }}
          AZURE_TENANT_ID: ${{ secrets.AZURE_TENANT_ID }}
          AZURE_CLIENT_SECRET: ${{ secrets.AZURE_CLIENT_SECRET }}
        run: node ui/node_modules/@tauri-apps/cli/tauri.js bundle --bundles nsis

      - name: Upload artifacts
        uses: actions/upload-artifact@v4
        with:
          name: windows-nsis
          path: |
            target/release/bundle/nsis/*.exe
            target/release/bundle/nsis/*.sig
```

> 注意：CI 不写 `tauri build`，而是沿用 packaging.md `4.1` 的决定（`tauri build` 会误打包 `grok-desktop-probe` 并覆盖 `grok-desktop.exe`）。`bundle` 子命令只做打包，主 exe 已在上一步构建好。

### 6.3 secrets 清单

| Secret | 用途 | 备注 |
| --- | --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | updater minisign 私钥 | 内容或文件路径均可；推荐 base64 后放 secret |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 私钥密码 | `--ci` 且未设密码时 CLI 用空字符串（cli `bundle.rs:283-285`） |
| `AZURE_CLIENT_ID` / `AZURE_TENANT_ID` / `AZURE_CLIENT_SECRET` | Azure 签名 | 或个人用 OIDC（`id-token: write` + `azure/login@v3`） |
| `WINDOWS_CERTIFICATE` / `WINDOWS_CERTIFICATE_PASSWORD` | 仅老 OV pfx 方案 | Tauri 文档模板：certutil -encode → base64 secret → 解码后 `Import-PfxCertificate` |

### 6.4 签名选项（CI 内的两种正确形态）

| 形态 | 做法 | 顺序是否正确 |
| --- | --- | --- |
| A. bundle 内 `signCommand`（推荐） | `artifact-signing-cli` 或 `relic`/云 HSM CLI 写进 `bundle.windows.signCommand` | 是：Authenticode 在 updater `.sig` 之前 |
| B. 构建后 `azure/artifact-signing-action@v2` | 只支持 `windows-2025/2022`；OIDC；`files-folder-filter: exe,dll` | 否：会让 `.sig` 失效；必须随后重跑 `tauri signer sign <artifact> --app-version <version>` 覆盖 `.sig` |

### 6.5 发布与清单

| 方式 | 做法 | 成本 |
| --- | --- | --- |
| GitHub Releases（推荐起步） | `gh release create v0.1.1 --notes ... *.exe` 上传安装器与 `.sig`，`latest.json` 也作为 release asset | 免费（公开仓库）；endpoint `https://github.com/<owner>/<repo>/releases/latest/download/latest.json` |
| 对象存储/CDN | 上传到 S3/R2/OSS + HTTPS，`endpoints` 指自己的路径 | 低 |
| 私有仓库 | release 资产需认证头，插件默认不带 Authorization（可用 `UpdaterBuilder::header` 在代码里注入 token，但不适合分发给用户） | 不推荐 |

`latest.json` 由 `scripts/make-latest-json.ps1` 在 CI 里生成并上传：

```powershell
.\crates\codegen\xai-grok-desktop\scripts\make-latest-json.ps1 -Version 0.1.1 -SignaturePath target\release\bundle\nsis\grok-desktop_0.1.1_x64-setup.exe.sig -ArtifactUrl https://github.com/<owner>/<repo>/releases/download/v0.1.1/grok-desktop_0.1.1_x64-setup.exe -OutputPath latest.json -Notes '...' -Force
```

## 7. 决策表

| 能力 | 今天能否做到 | 需要什么 | 成本 | 备注 |
| --- | --- | --- | --- | --- |
| 产出未签名 NSIS 安装包 | 能（已实测） | packaging.md `3` 命令 | 0 | 会用的人能装；SmartScreen 警告 |
| 本地自签名一个 exe / 安装包 | 能 | `scripts/sign-local.ps1` + Windows SDK signtool | 0 | 只证明流程，不改变用户信任 |
| 让安装包不带 SmartScreen 警告 | 不能 | 可信 Authenticode 证书 + 声誉累积 | $9.99/月（Azure，符合资格）～$1,272/年（EV） | EV 2024 起也不再免警告，仍需累积 |
| Azure Artifact Signing Public Trust | 不能（中国大陆个人/组织） | US/CA 个人身份或指定地区组织 + Azure PayG/EA | Basic $9.99/月 | 资格不满足时花钱也开不了 |
| 本地全链路跑通自动更新 | 能 | debug 构建 + 本地 HTTP + 一次性密钥 | 0 | 本文 `5`，无需证书/域名 |
| release 构建检查 http endpoint | 不能 | 必须 HTTPS，或开 `dangerousInsecureTransportProtocol` | 0（但不建议发出去） | 安全开关 |
| 生产自动更新（公网） | 能 | HTTPS 静态托管 + 一次 `signer generate` 的私钥备份 | 0（GitHub Releases） | 与 Authenticode 解耦：没证书也能更新 |
| 生产自动更新 + 可信发布者 | 需要钱/资格 | 上面两条都要 | 见上 | |
| CI 构建安装包（不签名） | 能 | GitHub Actions + protoc 安装步骤 | 免费额度 | `6.2` |
| CI 内 Authenticode 签名 | 需要条件 | Azure 资格或云 HSM 证书 | 见 `3` | bundle 内 `signCommand` 最稳 |
| 更新可回滚/降级 | 能（可配置） | `allowDowngrades: true` 或自定义 `version_comparator` | 0 | 默认禁止降级 |
| NSIS 改 per-machine 安装 | 能（可改） | `bundle.windows.nsis.installMode: "perMachine"` + 接受 UAC | 0 | 见 `4.6` 取舍 |

## 8. 待应用 patch 汇总（文本，未应用）

### 8.1 `tauri.conf.json`

```jsonc
{
  "bundle": {
    "createUpdaterArtifacts": true,
    "windows": {
      // 二选一：
      // A) 老 OV pfx / 自签名证书（证书在 CurrentUser\My 里）
      "certificateThumbprint": "",
      "digestAlgorithm": "sha256",
      "timestampUrl": "http://timestamp.digicert.com",
      "tsp": true,
      // B) 云 HSM / Azure：改用 signCommand（不确定就只留一个）
      // "signCommand": "artifact-signing-cli -e https://wus2.codesigning.azure.net -a MyAccount -c MyProfile -d Grok Desktop %1"
      "nsis": {
        "installMode": "currentUser"
      }
    }
  },
  "plugins": {
    "updater": {
      "pubkey": "<signer generate 得到的 .key.pub 文件全文，单行 base64>",
      "endpoints": [
        "https://github.com/<owner>/<repo>/releases/latest/download/latest.json"
      ],
      "windows": {
        "installMode": "passive"
      },
      "requireSignedVersion": true
    }
  }
}
```

> 注意：`certificateThumbprint` 与 `signCommand` 同时存在时 bundler 优先用 `signCommand`（tauri-bundler `sign.rs:188-198`）；不确定就只留一个。`certificateThumbprint` 留空字符串等于「不签」，不会报错，所以千万别空着就发版。

### 8.2 `crates/codegen/xai-grok-desktop/Cargo.toml`

```diff
@@ [features]
-webview = ["dep:tauri", "dep:tauri-plugin-dialog"]
+webview = ["dep:tauri", "dep:tauri-plugin-dialog", "dep:tauri-plugin-updater"]

@@ [dependencies]
 tauri-plugin-dialog = { version = "2", optional = true }
+tauri-plugin-updater = { version = "2", optional = true }
```

### 8.3 `crates/codegen/xai-grok-desktop/capabilities/default.json`（仅 JS 调用需要）

```diff
-    "core:window:allow-start-dragging"
+    "core:window:allow-start-dragging",
+    "updater:default"
```

### 8.4 `crates/codegen/xai-grok-desktop/src/tauri_app.rs`

```diff
@@ use ...
 use tauri::Manager;
+use tauri_plugin_updater::UpdaterExt;

@@ pub fn run() -> anyhow::Result<()>
     tauri::Builder::default()
         .plugin(tauri_plugin_dialog::init())
+        .plugin(tauri_plugin_updater::Builder::new().build())
         .setup(move |app| {
@@ setup 内、manage(AppState) 之后
+            {
+                let handle = app.handle().clone();
+                tauri::async_runtime::spawn(async move {
+                    if let Err(err) = check_for_updates(&handle).await {
+                        eprintln!("update check failed: {err}");
+                    }
+                });
+            }
@@ 文件末尾
+async fn check_for_updates(app: &tauri::AppHandle) -> anyhow::Result<()> {
+    let Some(update) = app.updater()?.check().await? else {
+        return Ok(());
+    };
+    update
+        .download_and_install(|_chunk, _total| {}, || {})
+        .await?;
+    Ok(())
+}
```

### 8.5 `crates/codegen/xai-grok-desktop/ui/package.json`（可选，走 JS 侧）

```diff
   "dependencies": {
     "@tauri-apps/api": "^2.13.0",
+    "@tauri-apps/plugin-updater": "^2.14.1",
```

### 8.6 `.gitignore` 追加（仓库根或本 crate）

```text
# 签名与 updater 私钥绝不入库
.keys/
*.pfx
*.key
!*.key.pub
```

> 注意：PUB 公钥文件需要入库（`.key.pub`），所以只忽略 `*.key` 并显式放行 `*.key.pub`。

### 8.7 CI 内的临时配置覆盖

`tauri bundle -c` 可以接 JSON 字符串或配置文件路径并与默认配置 merge（tauri-cli `bundle` 的 `--config`），适合把 `signCommand`/`createUpdaterArtifacts` 放 CI；但**运行期**的 `plugins.updater` 来自编译期嵌入的 `tauri.conf.json`，用 `-c` 改不了已编译的客户端。

## 9. 验证清单

| # | 检查 | 命令 | 期望 |
| --- | --- | --- | --- |
| 1 | 密钥对存在 | `Get-ChildItem .keys` | `.key` + `.key.pub` |
| 2 | 公钥内容是单行 base64 | `Get-Content .key.pub` | 152 B 左右一行 |
| 3 | updater 签名生成 | `node tauri.js signer sign <exe> -f <key> -p <pass> --app-version 0.1.1` | 生成 `<exe>.sig` |
| 4 | 清单结构 | `Get-Content latest.json \| ConvertFrom-Json` | `version` / `platforms` 完整 |
| 5 | 端点可访问 | `Invoke-WebRequest http://127.0.0.1:8787/latest.json` | `200` |
| 6 | 客户端发现更新 | 看应用日志/调试输出 | `found 0.1.0 -> 0.1.1` |
| 7 | Authenticode（有证书时） | `signtool verify /pa /v <exe>` | `Successfully verified` |
| 8 | Authenticode 状态 | `Get-AuthenticodeSignature <exe>` | `Status: Valid` |
| 9 | 安装包 smoke | `Start-Process <exe> -ArgumentList '/S','/D=C:\tmp\grok-test' -Wait` | 目录生成、可启动 |
| 10 | 卸载 | `Start-Process "$dir\uninstall.exe" -ArgumentList '/S' -Wait` | 目录清理 |

## 10. 参考

**本地源码（版本事实的来源）**

| 内容 | 路径 |
| --- | --- |
| Windows 配置结构、CustomSignCommandConfig、NSISInstallerMode、createUpdaterArtifacts | `C:\Users\74185\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\tauri-utils-2.11.0\src\config.rs`（`WindowsConfig` 1335-1395、`CustomSignCommandConfig` 1301-1327、`NSISInstallerMode` 1073-1096、`create_updater_artifacts` 1843-1886） |
| bundler 签名顺序、signtool 参数、%1 替换 | `C:\Users\74185\AppData\Local\Temp\grok-signing-research\bundler\src\tauri-bundler-2.11.0\src\bundle\windows\sign.rs`、`...\src\bundle.rs:132-232`、`...\src\bundle\windows\nsis\installer.nsi:157,161,321,341-351,536` |
| CLI updater 签名时机、`.sig` 命名、CI 密码回退 | `C:\Users\74185\AppData\Local\Temp\grok-signing-research\cli\src\tauri-cli-2.13.0\src\bundle.rs:199-325`、`src\helpers\updater_signature.rs:127-182` |
| updater 插件 manifest 解析、endpoint 变量、安装参数 | `C:\Users\74185\AppData\Local\Temp\grok-signing-research\upd\tauri-plugin-updater-2.14.1\src\updater.rs`（`ReleaseManifestPlatform` 80-118、`check` 533-664、Windows 安装 1001-1113）、`src\config.rs`（`WindowsUpdateInstallMode` 10-73、`WindowsConfig` 75-92、`validate_endpoints` 198-221） |
| 本仓配置与构建 | `crates/codegen/xai-grok-desktop/tauri.conf.json`、`design/packaging.md`、`crates/codegen/xai-grok-pager-bin/Cargo.toml`、`rust-toolchain.toml` |

**官方文档**

| 主题 | URL |
| --- | --- |
| Tauri updater 插件（静态 JSON / 动态服务器 / createUpdaterArtifacts / installMode） | https://v2.tauri.app/plugin/updater/ |
| Tauri Windows 代码签名（OV / Azure Key Vault / Custom Sign Command / Azure Artifact Signing） | https://v2.tauri.app/distribute/sign/windows/ |
| Tauri GitHub Actions 发布流水线 | https://v2.tauri.app/distribute/pipelines/github/ |
| tauri.conf.json 配置参考（WindowsConfig / BundleConfig） | https://v2.tauri.app/reference/config/#windowsconfig |
| Azure Artifact Signing quickstart（资格、区域 endpoint） | https://learn.microsoft.com/en-us/azure/trusted-signing/quickstart |
| Azure Artifact Signing 签名集成（signtool dlib / metadata.json） | https://learn.microsoft.com/en-us/azure/trusted-signing/how-to-signing-integrations |
| azure/artifact-signing-action | https://github.com/Azure/trusted-signing-action |
| artifact-signing-cli | https://github.com/Levminer/artifact-signing-cli |
| relic（Azure Key Vault 签名） | https://github.com/sassoftware/relic |
| 证书价格参考（第三方） | https://onesign.sg/blog/industry-news/code-signing-certificate-prices-2026 |
| 代码签名证书 459 天有效期规则 | https://knowledge.digicert.com/alerts/code-signing-certificates-459-day-validity |

**本仓脚本**

| 脚本 | 作用 |
| --- | --- |
| `crates/codegen/xai-grok-desktop/scripts/sign-local.ps1` | 自签名证书创建/复用 + signtool 签名 + 双重验证（幂等，不删文件） |
| `crates/codegen/xai-grok-desktop/scripts/make-latest-json.ps1` | 按 version + `.sig` + artifact URL 生成 `latest.json`（支持多平台，防误覆盖） |
