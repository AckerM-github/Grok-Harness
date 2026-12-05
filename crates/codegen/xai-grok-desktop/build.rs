//! Build-time wiring for the optional Tauri webview shell.
//!
//! The crate is GUI-free by default, so this script must stay a no-op unless the
//! `webview` feature is enabled. tauri-build generates the ACL manifests and, on
//! Windows, compiles the icon/version resource; both are only needed when the
//! shell is actually being built.

fn main() {
    if std::env::var_os("CARGO_FEATURE_WEBVIEW").is_none() {
        return;
    }

    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=capabilities");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    // The assets embedded by `generate_context!` live here.
    println!("cargo:rerun-if-changed=ui/dist");

    tauri_build::build();
}
