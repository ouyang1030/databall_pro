//! Working folders in the system's temporary folder.
//!
//! Whoever creates one removes it when done. A run that crashed or was killed
//! never got to, so the next start removes what is left (`remove_stale`).

use crate::error::{AppError, AppResult};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Older folders are assumed to belong to no running session. The age keeps a
/// start away from what another instance is still writing.
const STALE_AGE: Duration = Duration::from_secs(24 * 60 * 60);

/// Create a new folder whose name starts with `prefix`.
pub fn create(prefix: &str) -> AppResult<PathBuf> {
    let dir = std::env::temp_dir().join(format!("{prefix}{}", uuid::Uuid::new_v4().simple()));
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    // `/tmp` is shared on Linux, and these folders hold footage. macOS and
    // Windows temp dirs are already per-user.
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder
        .create(&dir)
        .map_err(|error| AppError::Internal(format!("Failed to create a temp dir: {error}")))?;
    Ok(dir)
}

/// Remove the folders with one of `prefixes` that an earlier run left behind.
pub fn remove_stale(prefixes: &[&str]) {
    remove_stale_in(&std::env::temp_dir(), prefixes, SystemTime::now());
}

fn remove_stale_in(root: &Path, prefixes: &[&str], now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !prefixes.iter().any(|prefix| name.starts_with(prefix)) {
            continue;
        }
        let stale = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age >= STALE_AGE);
        if stale && entry.path().is_dir() {
            match std::fs::remove_dir_all(entry.path()) {
                Ok(()) => log::info!("Removed stale temp dir {:?}", entry.path()),
                Err(error) => log::warn!("Could not remove {:?}: {error}", entry.path()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_old_folders_with_a_prefix_are_removed() {
        let root = tempfile::tempdir().unwrap();
        for name in ["dbp_a_1", "dbp_b_1", "other"] {
            std::fs::create_dir(root.path().join(name)).unwrap();
            std::fs::write(root.path().join(name).join("0.mp4"), b"cut").unwrap();
        }
        let left = || {
            let mut names: Vec<String> = std::fs::read_dir(root.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        };

        let now = SystemTime::now();
        remove_stale_in(root.path(), &["dbp_a_", "dbp_b_"], now);
        assert_eq!(left(), ["dbp_a_1", "dbp_b_1", "other"]);
        remove_stale_in(root.path(), &["dbp_a_", "dbp_b_"], now + STALE_AGE * 2);
        assert_eq!(left(), ["other"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_is_the_users_alone() {
        use std::os::unix::fs::PermissionsExt;
        let dir = create("dbp_scratch_test_").unwrap();
        let mode = std::fs::metadata(&dir).unwrap().permissions().mode();
        std::fs::remove_dir(&dir).unwrap();
        assert_eq!(mode & 0o777, 0o700);
    }
}
