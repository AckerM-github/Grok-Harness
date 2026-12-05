//! Desktop frontend entry point.
//!
//! Deliberately its own bin rather than a subcommand of `xai-grok-pager`:
//! a GUI build wants `#![windows_subsystem = "windows"]` (no console window),
//! and that attribute is crate-level, so it cannot be shared with the TUI bin.
//! The whole file is skipped by default builds via the `required-features`
//! on its `[[bin]]` entry.
//!
//! Release builds get no console window; debug builds keep one because the
//! ACP connect log and the WebView2 diagnostics are the only way to see what
//! went wrong on a machine without a debugger attached.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() -> anyhow::Result<()> {
    xai_grok_desktop::run()
}
