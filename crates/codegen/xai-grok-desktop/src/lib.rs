//! Grok Build 桌面前端。
//!
//! 这一层只负责两件事：把 ACP 会话事件翻译成前端能消费的形状，把前端动作
//! 翻译回 ACP 请求。渲染本身（TUI 是 ratatui，桌面是 webview）不在这里，
//! 所以本 crate 默认零 GUI 依赖，能被 `cargo build --workspace` 安全地编进来。
//!
//! 入口 [`run`] 由 `xai-grok-pager-bin` 的 `grok-desktop` bin 调用，而那个 bin
//! 带 `required-features = ["desktop"]`，默认构建不会编到。

pub mod acp;
pub mod errors;
pub mod files;
pub mod frame;
pub mod leader;
pub mod pty;
pub mod settings;
#[cfg(feature = "webview")]
pub mod tauri_app;

/// 启动桌面前端。
///
/// 打开 `webview` feature 时启动 Tauri 窗口（`ui/dist` 内嵌的 React 界面 +
/// ACP 命令/事件桥）；不打开时保持零 GUI 依赖，只打印版本与提示。
pub fn run() -> anyhow::Result<()> {
    #[cfg(feature = "webview")]
    {
        return tauri_app::run();
    }
    #[cfg(not(feature = "webview"))]
    {
        println!("xai-grok-desktop {}", env!("CARGO_PKG_VERSION"));
        println!(
            "built without the webview shell; rebuild with `--features webview` to launch the desktop UI"
        );
        Ok(())
    }
}
