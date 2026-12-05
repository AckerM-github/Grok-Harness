//! Workspace file index for the composer's `@` reference picker.
//!
//! The desktop app never indexes the whole disk: it walks the active session's
//! working directory once per query, skipping the directories that dominate a
//! Rust/Node checkout (`.git`, `target`, `node_modules`). A single walk of
//! grok-build's 4.5k files takes a few milliseconds, so there is no cache to
//! invalidate and no watcher to keep alive.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Directories that are never worth scanning: build output, dependency trees
/// and VCS internals. Compared case-insensitively against the directory name.
const SKIPPED_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".tmp",
    ".cache",
    ".venv",
    ".next",
    ".turbo",
    "node_modules",
    "target",
    "target-desktop",
    "dist",
    "build",
    "coverage",
    "__pycache__",
    ".gradle",
    ".idea",
    ".vscode",
    "venv",
];

/// Hard cap so a runaway tree (or a symlink loop) can never stall the UI.
const MAX_ENTRIES: usize = 20_000;
const MAX_DEPTH: usize = 12;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileHit {
    /// Path relative to the workspace root, always with forward slashes so the
    /// inserted text reads the same on Windows and Unix.
    pub path: String,
    /// Final path component, used by the picker to render the accent.
    pub name: String,
}

/// List files under `root` matching `query`, best match first.
///
/// An empty query returns the shallowest files, which gives the picker
/// something useful to show the moment `@` is typed.
pub fn search(root: &Path, query: &str, limit: usize) -> Vec<FileHit> {
    let mut files = Vec::new();
    collect(root, root, 0, &mut files);
    let needle = query.trim().to_ascii_lowercase();

    let mut scored: Vec<(i32, FileHit)> = files
        .into_iter()
        .filter_map(|hit| score(&hit, &needle).map(|score| (score, hit)))
        .collect();

    scored.sort_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| left.1.path.len().cmp(&right.1.path.len()))
            .then_with(|| left.1.path.cmp(&right.1.path))
    });
    scored.truncate(limit.max(1));
    scored.into_iter().map(|(_, hit)| hit).collect()
}

/// Ranking used by both the picker and its tests.
///
/// The scale is deliberately coarse: exact basename > basename prefix >
/// path substring > subsequence. Length breaks ties in `search`.
fn score(hit: &FileHit, needle: &str) -> Option<i32> {
    if needle.is_empty() {
        // Prefer shallow files so the opening list is not a wall of deep paths.
        return Some(1_000 - hit.path.len().min(900) as i32);
    }
    let path = hit.path.to_ascii_lowercase();
    let name = hit.name.to_ascii_lowercase();

    if name == needle {
        return Some(1_000);
    }
    if name.starts_with(needle) {
        return Some(900 - (name.len() - needle.len()).min(90) as i32);
    }
    if path.ends_with(needle) {
        return Some(800 - (path.len() - needle.len()).min(90) as i32);
    }
    if let Some(position) = path.find(needle) {
        // Earlier hits usually mean the match is in an outer directory.
        return Some(700 - (position.min(400) as i32));
    }
    if is_subsequence(&path, needle) {
        return Some(300 - (path.len().min(250) as i32));
    }
    None
}

fn is_subsequence(haystack: &str, needle: &str) -> bool {
    let mut chars = haystack.chars();
    needle.chars().all(|wanted| chars.any(|candidate| candidate == wanted))
}

fn collect(root: &Path, dir: &Path, depth: usize, out: &mut Vec<FileHit>) {
    if depth > MAX_DEPTH || out.len() >= MAX_ENTRIES {
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        // Unreadable directories (permissions, races) are not errors worth
        // surfacing: the picker simply does not offer their files.
        Err(_) => return,
    };

    for entry in entries.flatten() {
        if out.len() >= MAX_ENTRIES {
            return;
        }
        let path = entry.path();
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            // Do not follow links: they can leave the workspace or loop.
            continue;
        }
        if file_type.is_dir() {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if SKIPPED_DIRS.contains(&name.as_str()) {
                continue;
            }
            collect(root, &path, depth + 1, out);
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let relative = match path.strip_prefix(root) {
            Ok(relative) => relative,
            Err(_) => continue,
        };
        out.push(FileHit {
            path: relative.to_string_lossy().replace('\\', "/"),
            name,
        });
    }
}

/// Resolve the directory the picker should search.
///
/// Precedence mirrors session creation: the active session's cwd, then the
/// workspace remembered in `desktop-state.json`, then the process cwd.
pub fn resolve_root(session_cwd: Option<PathBuf>, remembered: Option<PathBuf>) -> PathBuf {
    // An unreadable session cwd must not shadow a usable remembered workspace.
    session_cwd
        .into_iter()
        .chain(remembered)
        .find(|path| path.is_dir())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_tree() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "grok-files-{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(root.join("crates/codegen/xai-grok-desktop/src")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/left-pad")).unwrap();
        std::fs::create_dir_all(root.join("target/debug")).unwrap();
        std::fs::write(root.join("crates/codegen/xai-grok-desktop/src/main.rs"), "fn main() {}")
            .unwrap();
        std::fs::write(root.join("crates/codegen/xai-grok-desktop/README.md"), "# readme").unwrap();
        std::fs::write(root.join("node_modules/left-pad/index.js"), "").unwrap();
        std::fs::write(root.join("target/debug/artifact.bin"), "").unwrap();
        root
    }

    #[test]
    fn skips_build_and_dependency_directories() {
        let root = temp_tree();
        let hits = search(&root, "", 50);
        let paths: Vec<&str> = hits.iter().map(|hit| hit.path.as_str()).collect();
        assert!(paths.contains(&"crates/codegen/xai-grok-desktop/src/main.rs"));
        assert!(paths.contains(&"crates/codegen/xai-grok-desktop/README.md"));
        assert!(!paths.iter().any(|path| path.starts_with("node_modules")));
        assert!(!paths.iter().any(|path| path.starts_with("target/")));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn ranks_exact_basename_above_path_substring() {
        let hits = vec![
            FileHit { path: "src/lib/main_window.rs".into(), name: "main_window.rs".into() },
            FileHit { path: "main.rs".into(), name: "main.rs".into() },
        ];
        let needle = "main.rs";
        assert!(score(&hits[1], needle).unwrap() > score(&hits[0], needle).unwrap());
    }

    #[test]
    fn matches_subsequence_but_ranks_it_last() {
        let hit = FileHit {
            path: "crates/xai_grok_desktop/src/tauri_app.rs".into(),
            name: "tauri_app.rs".into(),
        };
        assert!(score(&hit, "tadir").is_some());
        assert!(score(&hit, "zzz").is_none());
    }

    #[test]
    fn search_respects_limit_and_uses_forward_slashes() {
        let root = temp_tree();
        let hits = search(&root, "main", 1);
        assert_eq!(hits.len(), 1);
        assert!(!hits[0].path.contains('\\'));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn resolve_root_prefers_existing_session_cwd() {
        let missing = PathBuf::from("\\definitely\\missing\\path");
        let root = temp_tree();
        assert_eq!(resolve_root(Some(missing), Some(root.clone())), root);
        std::fs::remove_dir_all(&root).ok();
    }
}
