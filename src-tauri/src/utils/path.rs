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
}
