//! Atomic file replacement: write beside the destination, then rename over it.
//!
//! `std::fs::rename` replaces an existing file atomically on every platform
//! this app ships on (Windows: `MoveFileExW` with `MOVEFILE_REPLACE_EXISTING`),
//! so readers see either the old file or the new one, never a partial one.
//! The temporary lives in the destination's directory so the rename never
//! crosses a volume.

use crate::error::{AppError, AppResult};
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

/// Hidden, uniquely named sibling of `path` to write into before replacing it.
///
/// Keeps `path`'s extension last, because FFmpeg picks its muxer from it.
pub fn temporary_sibling(path: &Path) -> PathBuf {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let extension = path
        .extension()
        .map(|extension| format!(".{}", extension.to_string_lossy()))
        .unwrap_or_default();
    path.with_file_name(format!(".{stem}.{}.tmp{extension}", uuid::Uuid::new_v4()))
}

/// Move the finished `temporary` over `destination`. On failure the temporary
/// is removed and `destination` is untouched.
pub fn replace(temporary: &Path, destination: &Path) -> AppResult<()> {
    fs::rename(temporary, destination).map_err(|error| {
        let _ = fs::remove_file(temporary);
        AppError::Io(format!(
            "Could not write {}: {error}",
            destination.display()
        ))
    })
}

/// Write `destination` atomically: `write` fills a buffered temporary sibling,
/// which replaces `destination` only once `write` succeeded and was flushed.
pub fn write_atomically<T>(
    destination: &Path,
    write: impl FnOnce(&mut BufWriter<File>) -> AppResult<T>,
) -> AppResult<T> {
    let temporary = temporary_sibling(destination);
    let written = File::create(&temporary)
        .map_err(AppError::from)
        .and_then(|file| {
            let mut writer = BufWriter::new(file);
            let value = write(&mut writer)?;
            writer.flush()?;
            Ok(value)
        });
    match written {
        Ok(value) => replace(&temporary, destination).map(|()| value),
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            Err(error)
        }
    }
}

/// Copy `source` over `destination` atomically.
pub fn copy_atomically(source: &Path, destination: &Path) -> AppResult<()> {
    let temporary = temporary_sibling(destination);
    if let Err(error) = fs::copy(source, &temporary) {
        let _ = fs::remove_file(&temporary);
        return Err(AppError::Io(format!(
            "Could not copy {} to {}: {error}",
            source.display(),
            destination.display()
        )));
    }
    replace(&temporary, destination)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn temporary_keeps_the_extension_last() {
        let temporary = temporary_sibling(Path::new("/tmp/export.mp4"));
        assert_eq!(temporary.extension().and_then(|e| e.to_str()), Some("mp4"));
        assert!(temporary
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with(".export."));
    }

    #[test]
    fn a_failed_write_leaves_the_destination_and_no_temporary() {
        let dir = tempfile::tempdir().unwrap();
        let destination = dir.path().join("out.csv");
        fs::write(&destination, b"previous").unwrap();

        let result: AppResult<()> = write_atomically(&destination, |writer| {
            writer.write_all(b"partial")?;
            Err(AppError::Internal("boom".into()))
        });

        assert!(result.is_err());
        assert_eq!(fs::read(&destination).unwrap(), b"previous");
        assert_eq!(entries(dir.path()), vec!["out.csv"]);
    }

    #[test]
    fn a_successful_write_replaces_the_destination() {
        let dir = tempfile::tempdir().unwrap();
        let destination = dir.path().join("out.csv");
        fs::write(&destination, b"previous").unwrap();

        write_atomically(&destination, |writer| Ok(writer.write_all(b"new")?)).unwrap();

        assert_eq!(fs::read(&destination).unwrap(), b"new");
        assert_eq!(entries(dir.path()), vec!["out.csv"]);
    }

    #[test]
    fn a_failed_copy_keeps_the_destination() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("a-directory");
        fs::create_dir(&source).unwrap();
        let destination = dir.path().join("clip.mp4");
        fs::write(&destination, b"original").unwrap();

        assert!(copy_atomically(&source, &destination).is_err());
        assert_eq!(fs::read(&destination).unwrap(), b"original");
        assert_eq!(entries(dir.path()), vec!["a-directory", "clip.mp4"]);
    }
}
