use std::path::Path;
use std::process::Command;

fn git_stdout(args: &[&str]) -> Option<String> {
    Command::new("git")
        .args(args)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
}

fn main() {
    println!("cargo:rerun-if-env-changed=GROK_VERSION");
    let mut watch_paths = Vec::new();
    watch_paths.extend(git_stdout(&["rev-parse", "--git-path", "HEAD"]));
    watch_paths.extend(git_stdout(&["rev-parse", "--git-path", "logs/HEAD"]));
    if let Some(head_ref) = git_stdout(&["symbolic-ref", "-q", "HEAD"]) {
        watch_paths.extend(git_stdout(&["rev-parse", "--git-path", &head_ref]));
    }
    for path in watch_paths.iter().filter(|p| Path::new(p).exists()) {
        println!("cargo:rerun-if-changed={path}");
    }
    let commit = git_stdout(&["rev-parse", "HEAD"])
        .map(|s| s.chars().take(12).collect::<String>())
        .filter(|s| s.len() == 12)
        .unwrap_or_else(|| "unknown".to_string());
    let version = std::env::var("GROK_VERSION")
        .or_else(|_| std::env::var("CARGO_PKG_VERSION"))
        .unwrap_or_else(|_| "0.0.0".to_string());
    println!("cargo:rustc-env=VERSION_WITH_COMMIT={version} ({commit})");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        println!("cargo:rustc-link-arg=/DELAYLOAD:ProjectedFSLib.dll");
        println!("cargo:rustc-link-arg=delayimp.lib");
        if std::env::var_os("CARGO_FEATURE_DESKTOP").is_some() {
            desktop_resources();
        }
    }
}

/// The desktop shell needs a real Win32 resource section: the application
/// manifest (without one the process binds comctl32 v5, WebView2's bootstrap
/// dialog cannot resolve TaskDialogIndirect and the window never appears) and
/// the icon tauri loads for the title bar and taskbar.
///
/// tauri-build already produces both in its own resource.lib, but that library
/// only reaches the webview crate's own targets: cargo:rustc-link-arg is not
/// forwarded to a dependent package's binaries. So the resources are compiled
/// here, for the grok-desktop bin.
fn desktop_resources() {
    let desktop = Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default())
        .join("../xai-grok-desktop");
    let manifest = absolute(desktop.join("app.manifest"));
    let icon = absolute(desktop.join("icons/icon.ico"));
    // The crate can be built without its design/icon assets (a shallow export,
    // a vendored copy); a missing manifest is a warning, not a build failure.
    if !manifest.is_file() {
        println!(
            "cargo:warning=grok-desktop resource section skipped: {} is missing",
            manifest.display()
        );
        return;
    }
    println!("cargo:rerun-if-changed={}", manifest.display());
    let icon = if icon.is_file() {
        println!("cargo:rerun-if-changed={}", icon.display());
        Some(icon)
    } else {
        println!(
            "cargo:warning=grok-desktop icon skipped: {} is missing",
            icon.display()
        );
        None
    };

    if let Some(res) = compile_resources(&manifest, icon.as_deref()) {
        println!("cargo:rustc-link-arg={}", res.display());
    } else {
        // No rc.exe on this machine: still embed the manifest so the app can
        // start, and accept a default icon.
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    }
}

/// Compiles a .res holding the manifest (RT_MANIFEST id 1) and the app icon
/// (RT_GROUP_ICON 32512, the id tauri looks up for the default window icon).
fn compile_resources(manifest: &Path, icon: Option<&Path>) -> Option<std::path::PathBuf> {
    let rc = rc_tool()?;
    let out = Path::new(&std::env::var("OUT_DIR").ok()?).to_path_buf();
    let script = out.join("grok-desktop.rc");
    let res = out.join("grok-desktop.res");
    // Resource-compiler string literals treat a backslash as an escape, so a
    // Windows path has to be doubled or rc reads "\xai-grok-desktop" as a hex
    // escape and then reports the file as missing.
    let escape = |path: &Path| path.display().to_string().replace('\\', "\\\\");
    let mut source = format!(
        "#pragma code_page(65001)\n1 24 \"{}\"\n",
        escape(manifest)
    );
    if let Some(icon) = icon {
        source.push_str(&format!("32512 ICON \"{}\"\n", escape(icon)));
    }
    std::fs::write(&script, source).ok()?;
    let status = Command::new(&rc)
        .arg("/nologo")
        .arg(format!("/fo{}", res.display()))
        .arg(&script)
        .status()
        .ok()?;
    status.success().then_some(res)
}

/// Finds rc.exe: the RC env var, then where rc, then the newest Windows SDK.
fn rc_tool() -> Option<std::path::PathBuf> {
    if let Some(rc) = std::env::var_os("RC") {
        let rc = std::path::PathBuf::from(rc);
        if rc.is_file() {
            return Some(rc);
        }
    }
    if let Ok(output) = Command::new("where").arg("rc").output() {
        if output.status.success() {
            let first = String::from_utf8_lossy(&output.stdout)
                .lines()
                .next()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(std::path::PathBuf::from);
            if let Some(path) = first.filter(|path| path.is_file()) {
                return Some(path);
            }
        }
    }
    let root = std::env::var_os("ProgramFiles(x86)")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("C:/Program Files (x86)"))
        .join("Windows Kits/10/bin");
    let mut versions: Vec<_> = std::fs::read_dir(root).ok()?.flatten().map(|entry| entry.path()).filter(|path| path.is_dir()).collect();
    versions.sort();
    versions.reverse();
    versions
        .into_iter()
        .map(|version| version.join("x64/rc.exe"))
        .find(|rc| rc.is_file())
}

fn absolute(path: std::path::PathBuf) -> std::path::PathBuf {
    std::path::absolute(&path).unwrap_or(path)
}
