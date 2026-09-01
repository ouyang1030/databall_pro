//! Path validation utilities for security.
//!
//! Prevents path traversal attacks by canonicalizing and validating paths
//! received from the frontend.

use crate::error::{AppError, AppResult};
use std::path::{Path, PathBuf};

/// Validate that a path is absolute, canonical, and does not contain traversal sequences.
///
/// Returns the canonicalized path on success.
/// Returns an error if the path contains `..` components or is not absolute.
pub fn validate_path(path: &str) -> AppResult<PathBuf> {
    // On Windows, `fs::canonicalize` always returns the `\\?\` extended-length
    // verbatim form. When such a path is round-tripped back through this
    // function (e.g. main window canonicalizes once, sends to Code Window via
    // IPC, Code Window re-validates), re-canonicalizing the already-verbatim
    // path can fail on some Windows versions / drives — especially with
    // non-ASCII characters in the path. Strip the prefix first so canonicalize
    // sees a normal path; it will re-attach the prefix on success.
    #[cfg(target_os = "windows")]
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);

    let p = Path::new(path);

    // Reject paths with traversal components before canonicalization
    for component in p.components() {
        if let std::path::Component::ParentDir = component {
            return Err(AppError::Validation(
                "Path contains invalid traversal component (..)".into(),
            ));
        }
    }

    // Canonicalize to resolve symlinks and normalize
    let canonical = p.canonicalize().map_err(|e| {
        AppError::Validation(format!("Path does not exist or cannot be resolved: {e}"))
    })?;

    Ok(canonical)
}

/// Validate a path whose leaf component may not exist yet (e.g. for
/// "save as" / "create new" flows). The parent directory must exist and
/// is canonicalized; the leaf is re-attached unchanged.
///
/// Returns a path whose ancestors are verified to be on disk and free of
/// traversal (`..`), so callers can safely pass the result to `create_dir_all`,
/// `File::create`, etc. without an attacker being able to redirect writes
/// via symlinks higher up the path or `..` segments.
pub fn validate_parent_path(path: &str) -> AppResult<PathBuf> {
    // On Windows, paths returned from a previous canonicalize already carry
    // the `\\?\` extended-length prefix; strip it so canonicalize sees a
    // normal path (it will re-attach the prefix on success).
    #[cfg(target_os = "windows")]
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);

    let p = Path::new(path);

    // Reject traversal in any component before touching the filesystem.
    for component in p.components() {
        if matches!(component, std::path::Component::ParentDir) {
            return Err(AppError::Validation(
                "Path contains invalid traversal component (..)".into(),
            ));
        }
    }

    let parent = p
        .parent()
        .ok_or_else(|| AppError::Validation(format!("Path has no parent directory: {p:?}")))?;
    let file_name = p
        .file_name()
        .ok_or_else(|| AppError::Validation(format!("Path has no file name component: {p:?}")))?;

    let canonical_parent = parent.canonicalize().map_err(|e| {
        AppError::Validation(format!(
            "Parent directory does not exist or cannot be resolved: {e}"
        ))
    })?;

    Ok(canonical_parent.join(file_name))
}

/// Resolve a request-supplied relative path against a serving root, refusing
/// anything that escapes it.
///
/// This is the confinement primitive for the app's local HTTP servers, which
/// hand a client-controlled path straight to the filesystem. It must not be
/// replaced by the tempting one-liner:
///
/// ```text
/// let file = root.join(request);           // WRONG
/// if !file.starts_with(root) { reject() }  // always true
/// ```
///
/// `Path::starts_with` compares components lexically and never resolves `..`,
/// so `root.join("../../etc/passwd")` still "starts with" `root` and the check
/// passes. Both sides have to be canonical before the prefix test means
/// anything, which is what this function does — and canonicalizing the joined
/// path also closes the symlink case, where a link planted inside the serving
/// directory points outside it.
///
/// Returns [`AppError::Validation`] when the request tries to escape (map to
/// 403) and [`AppError::FileNotFound`] when it simply does not resolve (404),
/// so callers can answer without leaking which of the two happened for paths
/// outside the root.
pub fn resolve_within(root: &Path, request_path: &str) -> AppResult<PathBuf> {
    if request_path.is_empty() {
        return Err(AppError::Validation("Empty request path".into()));
    }

    let requested = Path::new(request_path);
    for component in requested.components() {
        match component {
            // `..` escapes the root.
            std::path::Component::ParentDir => {
                return Err(AppError::Validation(
                    "Request path contains a traversal component (..)".into(),
                ));
            }
            // A leading `/` (or a Windows drive/UNC prefix) would make `join`
            // discard the root entirely and serve an absolute path.
            std::path::Component::RootDir | std::path::Component::Prefix(_) => {
                return Err(AppError::Validation(
                    "Request path must be relative to the serving directory".into(),
                ));
            }
            std::path::Component::CurDir | std::path::Component::Normal(_) => {}
        }
    }

    let canonical_root = root
        .canonicalize()
        .map_err(|e| AppError::Internal(format!("Serving directory is unavailable: {e}")))?;

    let canonical_target = canonical_root
        .join(requested)
        .canonicalize()
        .map_err(|_| AppError::FileNotFound(request_path.to_string()))?;

    if !canonical_target.starts_with(&canonical_root) {
        return Err(AppError::Validation(
            "Request path resolves outside the serving directory".into(),
        ));
    }

    Ok(canonical_target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_validate_path_rejects_traversal() {
        let result = validate_path("/tmp/../etc/passwd");
        assert!(result.is_err());
    }

    #[test]
    fn test_validate_path_accepts_valid() {
        let dir = tempdir().unwrap();
        let path = dir.path().to_str().unwrap();
        let result = validate_path(path);
        assert!(result.is_ok());
    }

    #[test]
    fn test_validate_parent_path_accepts_nonexistent_leaf() {
        let dir = tempdir().unwrap();
        let nonexistent = dir.path().join("not_yet.mp4");
        let result = validate_parent_path(nonexistent.to_str().unwrap());
        assert!(
            result.is_ok(),
            "leaf may not exist; parent does: {result:?}"
        );
    }

    #[test]
    fn test_validate_parent_path_rejects_traversal() {
        let dir = tempdir().unwrap();
        let evil = format!("{}/sub/../../../etc/passwd", dir.path().display());
        let result = validate_parent_path(&evil);
        assert!(result.is_err(), "traversal must be rejected: {result:?}");
    }

    #[test]
    fn test_validate_parent_path_rejects_missing_parent() {
        let result = validate_parent_path("/this/path/definitely/does/not/exist/file.mp4");
        assert!(
            result.is_err(),
            "missing parent directory must be rejected: {result:?}"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_validate_path_strips_verbatim_prefix() {
        // Round-trip: canonicalize gives `\\?\` form, validate_path must
        // accept that form back without erroring.
        let dir = tempdir().unwrap();
        let canonical = dir.path().canonicalize().unwrap();
        let canonical_str = canonical.to_str().unwrap();
        assert!(
            canonical_str.starts_with(r"\\?\"),
            "expected verbatim prefix, got {canonical_str}"
        );
        let result = validate_path(canonical_str);
        assert!(
            result.is_ok(),
            "validate_path must accept its own canonicalize output: {result:?}"
        );
    }

    // ── resolve_within ──────────────────────────────────────────────────
    //
    // The regression these pin down: `root.join("../x").starts_with(root)` is
    // `true`, so the lexical check the HLS server used to run never rejected
    // anything. See the doc comment on `resolve_within`.

    #[test]
    fn resolve_within_serves_a_file_inside_the_root() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("seg00001.ts"), b"payload").unwrap();

        let resolved = resolve_within(dir.path(), "seg00001.ts").unwrap();
        assert_eq!(std::fs::read(resolved).unwrap(), b"payload");
    }

    #[test]
    fn resolve_within_serves_a_file_in_a_subdirectory() {
        let dir = tempdir().unwrap();
        std::fs::create_dir(dir.path().join("v1")).unwrap();
        std::fs::write(dir.path().join("v1/live.m3u8"), b"#EXTM3U").unwrap();

        assert!(resolve_within(dir.path(), "v1/live.m3u8").is_ok());
    }

    #[test]
    fn resolve_within_rejects_parent_traversal() {
        let dir = tempdir().unwrap();
        let outside = dir.path().parent().unwrap().join("outside_the_root.txt");
        std::fs::write(&outside, b"secret").unwrap();

        // Sanity check that the naive guard really would have let this through,
        // so this test fails loudly if anyone reintroduces it.
        let naive = dir.path().join("../outside_the_root.txt");
        assert!(
            naive.starts_with(dir.path()),
            "Path::starts_with is expected to be lexical; the naive guard is not a guard"
        );

        let result = resolve_within(dir.path(), "../outside_the_root.txt");
        assert!(result.is_err(), "traversal must be rejected: {result:?}");

        let _ = std::fs::remove_file(outside);
    }

    #[test]
    fn resolve_within_rejects_deep_traversal_to_a_system_file() {
        let dir = tempdir().unwrap();
        let result = resolve_within(dir.path(), "../../../../../../etc/passwd");
        assert!(
            result.is_err(),
            "deep traversal must be rejected: {result:?}"
        );
    }

    #[test]
    fn resolve_within_rejects_absolute_paths() {
        let dir = tempdir().unwrap();
        // `join` on an absolute path discards the root entirely.
        let result = resolve_within(dir.path(), "/etc/passwd");
        assert!(
            result.is_err(),
            "absolute paths must be rejected: {result:?}"
        );
    }

    #[test]
    fn resolve_within_rejects_an_empty_path() {
        let dir = tempdir().unwrap();
        assert!(resolve_within(dir.path(), "").is_err());
    }

    #[test]
    fn resolve_within_reports_a_missing_file_as_not_found() {
        let dir = tempdir().unwrap();
        let result = resolve_within(dir.path(), "no_such_segment.ts");
        assert!(
            matches!(result, Err(AppError::FileNotFound(_))),
            "expected FileNotFound, got {result:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn resolve_within_rejects_a_symlink_that_escapes_the_root() {
        let dir = tempdir().unwrap();
        let outside = tempdir().unwrap();
        std::fs::write(outside.path().join("secret.txt"), b"secret").unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("secret.txt"),
            dir.path().join("escape.ts"),
        )
        .unwrap();

        let result = resolve_within(dir.path(), "escape.ts");
        assert!(
            result.is_err(),
            "a symlink out of the root must be rejected: {result:?}"
        );
    }
}
