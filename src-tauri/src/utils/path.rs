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

/// The form in which a file inside a project folder is written into that
/// project's database: its path relative to the folder, with `/` separators,
/// so the row still names the file after the folder is moved, renamed or
/// copied to another computer.
///
/// A file outside the folder has no such form and is returned unchanged, as is
/// a path that is already relative or contains `..`. [`from_project_relative`]
/// is the way back.
///
/// The file need not exist. An edit may be written after its clip was deleted
/// or renamed and must still land on the row it belongs to, so the path is
/// compared as it was given as well as resolved — and so is the root, because
/// the two may have been spelled through different links to the same place
/// (`/tmp` and `/private/tmp` on macOS).
pub fn to_project_relative(project_root: &Path, path: &str) -> String {
    let given = Path::new(path);
    let leaves_or_is_relative = !given.is_absolute()
        || given
            .components()
            .any(|component| matches!(component, std::path::Component::ParentDir));
    if leaves_or_is_relative {
        return path.to_string();
    }
    let resolved_root = project_root.canonicalize().ok();
    let resolved = given.canonicalize().ok();
    // Resolved against resolved first: it is the pairing that cannot be fooled
    // by a link.
    let roots = resolved_root.as_deref().into_iter().chain([project_root]);
    for root in roots {
        for candidate in resolved.as_deref().into_iter().chain([given]) {
            if let Some(relative) = relative_within(root, candidate) {
                return relative;
            }
        }
    }
    path.to_string()
}

/// Where a path written by [`to_project_relative`] is now, under the folder
/// the project was opened from. A stored path that is absolute — a file
/// outside the project, or a row written before paths were stored relative —
/// is returned as it is, also when another operating system wrote it.
pub fn from_project_relative(project_root: &Path, stored: &str) -> PathBuf {
    let path = Path::new(stored);
    // macOS and Linux read all of `C:\a\b.mp4` as one ordinary file name.
    let stays_inside = absolute_path_separators(stored).is_none()
        && path
            .components()
            .all(|component| matches!(component, std::path::Component::Normal(_)));
    if !stays_inside {
        return PathBuf::from(stored);
    }
    // Joined part by part so the result uses the platform's own separator.
    stored
        .split('/')
        .filter(|part| !part.is_empty())
        .fold(project_root.to_path_buf(), |joined, part| joined.join(part))
}

/// The file name at the end of a stored absolute path, whichever operating
/// system wrote it; `None` for a relative path. `Path` only reads the paths of
/// the system it runs on, and a project may come from another one.
///
/// The name is always a single component here, so joining it to a folder
/// cannot leave that folder.
pub fn absolute_path_file_name(stored: &str) -> Option<&str> {
    let name = stored.rsplit(absolute_path_separators(stored)?).next()?;
    (Path::new(name).file_name() == Some(name.as_ref())).then_some(name)
}

/// The characters that separate the parts of `stored` when it is an absolute
/// Windows or Unix path, else `None`. A backslash is an ordinary character in
/// a Unix file name.
fn absolute_path_separators(stored: &str) -> Option<&'static [char]> {
    match stored.as_bytes() {
        [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic() => Some(&['\\', '/']),
        [b'\\', b'\\', ..] => Some(&['\\', '/']),
        [b'/', ..] => Some(&['/']),
        _ => None,
    }
}

/// `path` below `root` as `a/b/c`, or `None` when it is not below it.
fn relative_within(root: &Path, path: &Path) -> Option<String> {
    let root = without_verbatim_prefix(root);
    let path = without_verbatim_prefix(path);
    let parts = path
        .strip_prefix(&root)
        .ok()?
        .components()
        .map(|component| match component {
            std::path::Component::Normal(part) => part.to_str(),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Windows spells a resolved path `\\?\C:\…`, while the same path joined by
/// hand has no such prefix; the two have to compare equal.
fn without_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    if let Some(plain) = path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        return PathBuf::from(plain);
    }
    path.to_path_buf()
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

    /// A project folder holding `clips/a.mp4`, by its resolved path.
    fn project_with_clip() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join("clips").join("half-2")).unwrap();
        let clip = root.join("clips").join("a.mp4");
        std::fs::write(&clip, b"").unwrap();
        (dir, root, clip)
    }

    #[test]
    fn a_file_inside_the_project_is_stored_relative_to_it() {
        let (_dir, root, clip) = project_with_clip();
        assert_eq!(
            to_project_relative(&root, &clip.to_string_lossy()),
            "clips/a.mp4"
        );
        let nested = root.join("clips").join("half-2").join("b.mp4");
        std::fs::write(&nested, b"").unwrap();
        assert_eq!(
            to_project_relative(&root, &nested.to_string_lossy()),
            "clips/half-2/b.mp4"
        );
        let beside_the_database = root.join("c.mp4");
        std::fs::write(&beside_the_database, b"").unwrap();
        assert_eq!(
            to_project_relative(&root, &beside_the_database.to_string_lossy()),
            "c.mp4"
        );
    }

    #[test]
    fn a_file_outside_the_project_keeps_its_absolute_path() {
        let (_dir, root, _clip) = project_with_clip();
        let elsewhere = tempdir().unwrap();
        let external = elsewhere.path().canonicalize().unwrap().join("a.mp4");
        std::fs::write(&external, b"").unwrap();
        let external = external.to_string_lossy().into_owned();
        assert_eq!(to_project_relative(&root, &external), external);
        // A sibling whose name merely starts with the project's is outside too.
        let sibling = format!("{}-copy/clips/a.mp4", root.to_string_lossy());
        assert_eq!(to_project_relative(&root, &sibling), sibling);
        // The folder itself is not a file inside it.
        let itself = root.to_string_lossy().into_owned();
        assert_eq!(to_project_relative(&root, &itself), itself);
    }

    #[test]
    fn a_relative_or_escaping_path_is_left_as_given() {
        let (_dir, root, _clip) = project_with_clip();
        assert_eq!(to_project_relative(&root, "clips/a.mp4"), "clips/a.mp4");
        let escaping = format!("{}/clips/../../a.mp4", root.to_string_lossy());
        assert_eq!(to_project_relative(&root, &escaping), escaping);
    }

    #[test]
    fn a_file_that_no_longer_exists_still_gets_its_relative_form() {
        let (_dir, root, clip) = project_with_clip();
        std::fs::remove_file(&clip).unwrap();
        assert_eq!(
            to_project_relative(&root, &clip.to_string_lossy()),
            "clips/a.mp4"
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_root_and_the_file_may_be_spelled_through_a_link() {
        let (dir, root, clip) = project_with_clip();
        let link = dir.path().canonicalize().unwrap().with_extension("link");
        std::os::unix::fs::symlink(&root, &link).unwrap();
        let through_link = link.join("clips").join("a.mp4");

        // Either side through the link, or both.
        assert_eq!(
            to_project_relative(&root, &through_link.to_string_lossy()),
            "clips/a.mp4"
        );
        assert_eq!(
            to_project_relative(&link, &clip.to_string_lossy()),
            "clips/a.mp4"
        );
        // And once the file is gone only the spelling is left to go by.
        std::fs::remove_file(&clip).unwrap();
        assert_eq!(
            to_project_relative(&link, &through_link.to_string_lossy()),
            "clips/a.mp4"
        );
        std::fs::remove_file(&link).unwrap();
    }

    #[test]
    fn a_stored_path_is_found_again_wherever_the_project_is_now() {
        let (dir, root, clip) = project_with_clip();
        let stored = to_project_relative(&root, &clip.to_string_lossy());
        assert_eq!(from_project_relative(&root, &stored), clip);

        // The folder is renamed: the same stored value names the moved file.
        let moved = root.with_extension("moved");
        std::fs::rename(&root, &moved).unwrap();
        let found = from_project_relative(&moved, &stored);
        assert_eq!(found, moved.join("clips").join("a.mp4"));
        assert!(found.exists());
        std::fs::rename(&moved, &root).unwrap();
        drop(dir);
    }

    #[test]
    fn an_absolute_or_escaping_stored_path_is_returned_as_stored() {
        let root = Path::new("/project");
        // Every system's absolute paths, whichever one the test runs on.
        for stored in [
            "/elsewhere/a.mp4",
            r"C:\elsewhere\a.mp4",
            "C:/elsewhere/a.mp4",
            r"\\?\C:\elsewhere\a.mp4",
            r"\\server\share\a.mp4",
            // Absolute, though it ends in no usable file name.
            r"C:\",
            "../a.mp4",
        ] {
            assert_eq!(from_project_relative(root, stored), Path::new(stored));
        }
    }

    #[test]
    fn the_file_name_of_an_absolute_path_is_read_whichever_system_wrote_it() {
        for stored in [
            "/Users/x/match/clips/a.mp4",
            r"C:\match\clips\a.mp4",
            r"C:\match\clips/a.mp4",
            r"\\?\C:\match\clips\a.mp4",
            r"\\server\share\clips\a.mp4",
        ] {
            assert_eq!(absolute_path_file_name(stored), Some("a.mp4"), "{stored}");
        }
        for stored in [
            "",
            "a.mp4",
            "clips/a.mp4",
            "../a.mp4",
            // Absolute, but ending in nothing that names a file in a folder.
            "/",
            "/match/clips/",
            "/match/clips/..",
            r"C:\",
            r"C:\match\clips\..",
        ] {
            assert_eq!(absolute_path_file_name(stored), None, "{stored}");
        }
    }

    #[test]
    fn a_backslash_in_a_unix_file_name_cannot_lead_out_of_the_folder() {
        // One name on macOS and Linux; on Windows it would be a path.
        let name = absolute_path_file_name(r"/match/clips/..\a.mp4");
        assert_eq!(name, (!cfg!(windows)).then_some(r"..\a.mp4"));
    }
}
