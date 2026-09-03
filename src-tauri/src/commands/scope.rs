//! Runtime scope grants for the asset protocol and the fs plugin.
//!
//! The webview reads two kinds of local file directly: the project's media
//! (through `convertFileSrc`, i.e. the asset protocol) and a handful of files
//! it opens with `@tauri-apps/plugin-fs` (clip discovery, scheme import,
//! export writes). Both are gated by a scope, and `tauri.conf.json` used to
//! open the asset protocol with a bare `**` — every file the OS user can read,
//! for the life of the app — because the project directory and the video are
//! only known at runtime.
//!
//! They are known at runtime, though, and Tauri can be told: the scope objects
//! take grants while the app runs, and `tauri-plugin-persisted-scope` writes
//! them to disk so the second open of a project does not need the wildcard
//! either. This module is where a path becomes a grant, so there is one place
//! to look when something in the webview cannot read a file it should.
//!
//! Grants are additive and never removed: revoking mid-session would break a
//! window still displaying the project it belongs to, and the persisted set is
//! scoped to projects the user actually opened.

use std::path::Path;
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

/// Authorise everything under a project directory, plus the project's video
/// wherever it lives.
///
/// Recursive on the directory because the app writes into it constantly —
/// clips, proxies, provider CSVs, burn-in exports — and the webview reads
/// those back by path. The video is granted as a single file: it is commonly
/// outside the project (a shared drive, `~/Movies`), and granting its whole
/// parent would hand over the rest of that folder for no reason.
pub fn grant_project_paths(app: &AppHandle, project_dir: &Path, video_path: Option<&Path>) {
    let asset = app.asset_protocol_scope();
    let fs = app.fs_scope();

    if let Err(error) = asset.allow_directory(project_dir, true) {
        log::warn!(
            "Could not grant asset-protocol access to {}: {error}",
            project_dir.display()
        );
    }
    if let Err(error) = fs.allow_directory(project_dir, true) {
        log::warn!(
            "Could not grant filesystem access to {}: {error}",
            project_dir.display()
        );
    }

    let Some(video_path) = video_path else {
        return;
    };
    grant_file(&asset, &fs, video_path);
}

/// Grant a single media file — the relink flow, where a project keeps its
/// directory but points at a video somewhere new.
pub fn grant_media_file(app: &AppHandle, video_path: &Path) {
    grant_file(&app.asset_protocol_scope(), &app.fs_scope(), video_path);
}

/// Allow one file through both scopes, logging rather than failing when a
/// grant is refused — a missing grant shows up as a file the webview cannot
/// display, and the log line is what makes that traceable.
fn grant_file(asset: &tauri::fs::Scope, fs: &tauri::fs::Scope, path: &Path) {
    for candidate in windows_path_variants(path) {
        if let Err(error) = asset.allow_file(&candidate) {
            log::warn!(
                "Could not grant asset-protocol access to {}: {error}",
                candidate.display()
            );
        }
        if let Err(error) = fs.allow_file(&candidate) {
            log::warn!(
                "Could not grant filesystem access to {}: {error}",
                candidate.display()
            );
        }
    }
}

/// The path, plus its non-verbatim form on Windows.
///
/// `validate_path` canonicalizes, and Windows canonicalization returns the
/// `\\?\` extended-length form. The webview asks for the path the way the
/// project record spells it, which may be either — a mismatch between the two
/// spellings is what the `**` wildcard was papering over. Granting both costs
/// nothing and removes the failure mode.
fn windows_path_variants(path: &Path) -> Vec<std::path::PathBuf> {
    let mut variants = vec![path.to_path_buf()];
    if let Some(text) = path.to_str() {
        if let Some(stripped) = text.strip_prefix(r"\\?\") {
            variants.push(std::path::PathBuf::from(stripped));
        }
    }
    variants
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plain_path_has_one_variant() {
        let variants = windows_path_variants(Path::new("/Users/x/match.mp4"));
        assert_eq!(
            variants,
            vec![std::path::PathBuf::from("/Users/x/match.mp4")]
        );
    }

    #[test]
    fn a_verbatim_windows_path_is_granted_both_ways() {
        // The scope stores what it is handed; the webview asks with whichever
        // spelling the project record holds. Both have to be allowed.
        let variants = windows_path_variants(Path::new(r"\\?\C:\videos\match.mp4"));
        assert_eq!(
            variants,
            vec![
                std::path::PathBuf::from(r"\\?\C:\videos\match.mp4"),
                std::path::PathBuf::from(r"C:\videos\match.mp4"),
            ]
        );
    }
}
