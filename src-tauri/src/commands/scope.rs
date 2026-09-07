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

/// File `tauri-plugin-persisted-scope` restores the asset-protocol scope from.
/// Its name is the plugin's, not ours (`ASSET_SCOPE_STATE_FILENAME`).
const PERSISTED_ASSET_SCOPE: &str = ".persisted-scope-asset";

/// Marker recording that [`reset_persisted_asset_scope`] has already run.
const ASSET_SCOPE_RESET_MARKER: &str = ".asset-scope-reset";

/// Drop the asset scope this installation persisted under the old config,
/// once, before `persisted-scope` can restore it.
///
/// Removing `**` from `tauri.conf.json` does not narrow an existing install.
/// `Scope::new` seeds its allowed set from the config, `allowed_patterns()`
/// returns that whole set, and `persisted-scope` writes it out on every
/// `PathAllowed` event — and one fires on every file the user picks, because
/// `tauri-plugin-dialog` calls `tauri::scope::Scopes::allow_file`, which *is*
/// the asset-protocol scope. So anyone who ran a build carrying `**` and then
/// opened a file has `**` on disk, and it is re-allowed at every launch no
/// matter what the config now says: the runtime grants in this module would
/// be decoration rather than the boundary.
///
/// There is no API to withdraw a pattern from a live scope, so the file has to
/// go before the plugin reads it — hence a plugin registered ahead of it in
/// `lib.rs` rather than the app's own `setup`.
///
/// Deleting it costs nothing: every path in it is re-granted by
/// [`grant_project_paths`] when the project is opened, which is also how the
/// first launch after a fresh install works. The marker keeps this to one run,
/// so persistence behaves normally from then on.
pub fn reset_persisted_asset_scope(app: &AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    reset_persisted_asset_scope_in(&dir);
}

/// The file half of [`reset_persisted_asset_scope`], separated from the app
/// handle so the once-only contract is testable.
fn reset_persisted_asset_scope_in(dir: &Path) {
    let marker = dir.join(ASSET_SCOPE_RESET_MARKER);
    if marker.exists() {
        return;
    }

    let persisted = dir.join(PERSISTED_ASSET_SCOPE);
    match std::fs::remove_file(&persisted) {
        Ok(()) => log::info!(
            "Cleared the asset scope persisted under the previous configuration ({})",
            persisted.display()
        ),
        // Nothing to clear is the normal case on a fresh install.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            // Leave the marker unwritten so the next launch tries again.
            log::warn!("Could not clear {}: {error}", persisted.display());
            return;
        }
    }

    if let Err(error) = std::fs::create_dir_all(dir).and_then(|()| std::fs::write(&marker, b"1")) {
        log::warn!(
            "Could not write the asset-scope reset marker ({error}); the reset will run again next launch"
        );
    }
}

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

    fn tempdir() -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("dbp_scope_reset_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).expect("tempdir");
        dir
    }

    #[test]
    fn the_stale_asset_scope_is_cleared_once() {
        // The scope an old build persisted carries the `**` that used to be in
        // the config, and `persisted-scope` re-allows it at every launch. It
        // has to be gone before that plugin reads it.
        let dir = tempdir();
        let persisted = dir.join(PERSISTED_ASSET_SCOPE);
        std::fs::write(&persisted, b"stale scope").expect("write");

        reset_persisted_asset_scope_in(&dir);

        assert!(!persisted.exists(), "the stale scope must be cleared");
        assert!(
            dir.join(ASSET_SCOPE_RESET_MARKER).exists(),
            "the marker records that it happened"
        );

        // A scope persisted *after* the reset is a legitimate set of runtime
        // grants and must survive every later launch.
        std::fs::write(&persisted, b"grants from this version").expect("rewrite");
        reset_persisted_asset_scope_in(&dir);
        assert!(persisted.exists(), "the reset must not run twice");

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_fresh_install_is_marked_without_anything_to_clear() {
        // Nothing to delete is the normal case, and it still has to be
        // recorded — otherwise every launch retries the migration and the
        // first legitimately persisted scope gets deleted with it.
        let dir = tempdir();

        reset_persisted_asset_scope_in(&dir);

        assert!(dir.join(ASSET_SCOPE_RESET_MARKER).exists());

        let _ = std::fs::remove_dir_all(dir);
    }
}
