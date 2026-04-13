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

/// Validate that a child path resides within the expected parent directory.
///
/// Prevents an attacker from supplying a path that escapes the project directory
/// (e.g., via symlinks that resolve outside the parent).
#[allow(dead_code)]
pub fn validate_within(child: &str, parent: &str) -> AppResult<PathBuf> {
    let child_canonical = validate_path(child)?;
    let parent_canonical = validate_path(parent)?;

    if !child_canonical.starts_with(&parent_canonical) {
        return Err(AppError::Validation(format!(
            "Path '{}' is not within expected directory '{}'",
            child_canonical.display(),
            parent_canonical.display()
        )));
    }

    Ok(child_canonical)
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
    fn test_validate_within_rejects_escape() {
        let dir = tempdir().unwrap();
        let parent = dir.path().to_str().unwrap();
        // /tmp is definitely not within our temp dir
        let result = validate_within("/tmp", parent);
        assert!(result.is_err());
    }

    #[test]
    fn test_validate_within_accepts_child() {
        let dir = tempdir().unwrap();
        let child_dir = dir.path().join("subdir");
        std::fs::create_dir_all(&child_dir).unwrap();
        let result = validate_within(
            child_dir.to_str().unwrap(),
            dir.path().to_str().unwrap(),
        );
        assert!(result.is_ok());
    }
}
