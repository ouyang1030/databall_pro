//! Byte-preserving snapshot of the provider's original files.
//!
//! Every import writes the sources it was given into one zip and records a
//! SHA-256 while streaming those bytes. The archive — not the parsed tables —
//! is what a later reprocessing run reads and verifies.

use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

/// Canonical identity of a bundle's source bytes: sorted `(name, size_bytes, sha256)`
/// entries, independent of the order the files were selected.
pub type ProviderSourceFingerprint = Vec<(String, u64, String)>;

fn build_manifest_json(kind: ProviderBundleKind, files: Vec<Value>) -> String {
    json!({
        "format": kind.as_str(),
        "adapter": kind.as_str(),
        "parser_version": 1,
        "normalization_ruleset": "databallpro",
        "files": files,
    })
    .to_string()
}

fn source_name(source: &Path) -> AppResult<String> {
    Ok(source
        .file_name()
        .ok_or_else(|| AppError::Validation("Provider source has no file name".to_string()))?
        .to_string_lossy()
        .into_owned())
}

/// The name each source is archived and listed under: its file name, or —
/// when sources from different folders share one, as a FIFA delivery's
/// subfolders may — its folder's name and its file name.
fn archive_names(files: &[PathBuf]) -> AppResult<Vec<String>> {
    let names = files
        .iter()
        .map(|source| source_name(source))
        .collect::<AppResult<Vec<_>>>()?;
    let archived = files
        .iter()
        .zip(&names)
        .map(|(source, name)| {
            if names.iter().filter(|other| *other == name).count() == 1 {
                return name.clone();
            }
            match source.parent().and_then(Path::file_name) {
                Some(folder) => format!("{}/{name}", folder.to_string_lossy()),
                None => name.clone(),
            }
        })
        .collect::<Vec<_>>();
    if archived.iter().collect::<BTreeSet<_>>().len() < archived.len() {
        return Err(AppError::Validation(
            "Two provider files share both a file name and a folder name".to_string(),
        ));
    }
    Ok(archived)
}

fn manifest_file_entry(
    source: &Path,
    name: String,
    size_bytes: u64,
    hash: String,
) -> AppResult<Value> {
    let encoding = source_encoding(source)?;
    Ok(json!({
        "name": name,
        "size_bytes": size_bytes,
        "sha256": hash,
        "encoding": encoding,
    }))
}

/// Sorted `(name, size_bytes)` of a bundle's files, from file-system metadata
/// alone. Bundles of different shape cannot share a fingerprint, so reading and
/// hashing the files to look for a reusable archive only pays off when a stored
/// manifest has this shape.
pub fn provider_bundle_shape(bundle: &DetectedProviderBundle) -> AppResult<Vec<(String, u64)>> {
    let mut shape = bundle
        .files
        .iter()
        .zip(archive_names(&bundle.files)?)
        .map(|(source, name)| -> AppResult<(String, u64)> {
            Ok((name, fs::metadata(source)?.len()))
        })
        .collect::<AppResult<Vec<_>>>()?;
    shape.sort();
    Ok(shape)
}

/// Compute the manifest (sizes, encodings, SHA-256 digests) without creating a zip.
/// Used before archiving so a re-import of identical source files can reuse an
/// existing archive instead of compressing another copy. Stops with an error
/// once `cancelled` is set, as `archive_provider_bundle` does.
pub fn hash_provider_bundle(
    bundle: &DetectedProviderBundle,
    cancelled: &AtomicBool,
) -> AppResult<String> {
    let mut manifest = Vec::with_capacity(bundle.files.len());
    for (source, name) in bundle.files.iter().zip(archive_names(&bundle.files)?) {
        let mut source_file = HashingReader::new(File::open(source)?, cancelled);
        std::io::copy(&mut source_file, &mut std::io::sink())?;
        let (size_bytes, hash) = source_file.finish();
        manifest.push(manifest_file_entry(source, name, size_bytes, hash)?);
    }
    Ok(build_manifest_json(bundle.kind, manifest))
}

/// Extract a sorted `(name, size_bytes, sha256)` fingerprint from a stored
/// `provider_datasets.manifest_json`. Returns `None` for empty or malformed
/// manifests so they never falsely match a real bundle.
pub fn provider_bundle_fingerprint(manifest_json: &str) -> Option<ProviderSourceFingerprint> {
    let parsed: Value = serde_json::from_str(manifest_json).ok()?;
    let files = parsed.get("files")?.as_array()?;
    if files.is_empty() {
        return None;
    }
    let mut entries = Vec::with_capacity(files.len());
    for file in files {
        let name = file.get("name")?.as_str()?;
        let size_bytes = file.get("size_bytes")?.as_u64()?;
        let sha256 = file.get("sha256")?.as_str()?;
        if name.is_empty() || sha256.is_empty() {
            return None;
        }
        entries.push((name.to_string(), size_bytes, sha256.to_string()));
    }
    entries.sort();
    Some(entries)
}

/// Entries listed by the central directory of the zip at `path`, or `None`
/// when it is missing or unreadable — a truncated file from an interrupted
/// write has no intact central directory.
pub fn zip_entry_count(path: &Path) -> Option<usize> {
    let archive = zip::ZipArchive::new(File::open(path).ok()?).ok()?;
    Some(archive.len())
}

/// True when `path` is a readable zip listing `expected_files` entries, so a
/// truncated file from an interrupted write is never reused.
pub fn is_valid_zip_archive(path: &Path, expected_files: usize) -> bool {
    zip_entry_count(path) == Some(expected_files)
}

/// Zip a bundle's files at `archive_path` and return their manifest. Stops with
/// an error once `cancelled` is set; an archive that was not completed is
/// removed, because `ZipWriter` closes it into a readable zip when dropped.
pub fn archive_provider_bundle(
    bundle: &DetectedProviderBundle,
    archive_path: &Path,
    cancelled: &AtomicBool,
) -> AppResult<String> {
    let written = write_archive(bundle, archive_path, cancelled);
    if written.is_err() {
        let _ = fs::remove_file(archive_path);
    }
    written
}

fn write_archive(
    bundle: &DetectedProviderBundle,
    archive_path: &Path,
    cancelled: &AtomicBool,
) -> AppResult<String> {
    if let Some(parent) = archive_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file = File::create(archive_path)?;
    let mut zip = zip::ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut manifest = Vec::with_capacity(bundle.files.len());
    for (source, name) in bundle.files.iter().zip(archive_names(&bundle.files)?) {
        zip.start_file(&name, options)
            .map_err(|e| AppError::Io(e.to_string()))?;
        let mut source_file = HashingReader::new(File::open(source)?, cancelled);
        std::io::copy(&mut source_file, &mut zip)?;
        let (size_bytes, hash) = source_file.finish();
        manifest.push(manifest_file_entry(source, name, size_bytes, hash)?);
    }
    zip.finish().map_err(|e| AppError::Io(e.to_string()))?;
    Ok(build_manifest_json(bundle.kind, manifest))
}

pub(super) fn source_encoding(path: &Path) -> AppResult<&'static str> {
    let prefix = file_prefix(path, 256)?;
    if prefix.starts_with(&[0xff, 0xfe])
        || prefix
            .iter()
            .skip(1)
            .step_by(2)
            .filter(|byte| **byte == 0)
            .count()
            > 32
    {
        Ok("utf-16le")
    } else if prefix.starts_with(&[0xfe, 0xff])
        || prefix.iter().step_by(2).filter(|byte| **byte == 0).count() > 32
    {
        Ok("utf-16be")
    } else if std::str::from_utf8(&prefix).is_ok() {
        Ok("utf-8")
    } else {
        Ok("binary")
    }
}

struct HashingReader<'a, R> {
    inner: R,
    hasher: Sha256,
    bytes_read: u64,
    cancelled: &'a AtomicBool,
}

impl<'a, R> HashingReader<'a, R> {
    fn new(inner: R, cancelled: &'a AtomicBool) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
            bytes_read: 0,
            cancelled,
        }
    }

    fn finish(self) -> (u64, String) {
        (self.bytes_read, format!("{:x}", self.hasher.finalize()))
    }
}

impl<R: Read> Read for HashingReader<'_, R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        // Not `ErrorKind::Interrupted`: `io::copy` retries that one.
        if self.cancelled.load(Ordering::Relaxed) {
            return Err(std::io::Error::other("Provider archiving was cancelled"));
        }
        let read = self.inner.read(buffer)?;
        self.hasher.update(&buffer[..read]);
        self.bytes_read += read as u64;
        Ok(read)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn archives_original_provider_bytes_with_reprocessing_hash() {
        let directory = tempdir().unwrap();
        let source = directory.path().join("tracking.csv");
        fs::write(&source, "frame_id,timestamp,player_id,x,y\n").unwrap();
        let bundle = detect_provider_bundle(std::slice::from_ref(&source)).unwrap();
        let archive = directory.path().join("sources.zip");
        let running = AtomicBool::new(false);
        let manifest = archive_provider_bundle(&bundle, &archive, &running).unwrap();
        assert!(archive.is_file());
        assert!(manifest.contains("\"normalization_ruleset\":\"databallpro\""));
        assert!(manifest.contains("\"sha256\""));
        assert_eq!(hash_provider_bundle(&bundle, &running).unwrap(), manifest);
        assert!(is_valid_zip_archive(&archive, 1));
        assert!(!is_valid_zip_archive(&archive, 2));

        // The metadata-only shape lists the same names and sizes as the manifest.
        let fingerprint = provider_bundle_fingerprint(&manifest).unwrap();
        let shape = provider_bundle_shape(&bundle).unwrap();
        assert_eq!(
            shape,
            fingerprint
                .into_iter()
                .map(|(name, size, _)| (name, size))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn a_cancelled_archive_stops_and_leaves_no_file() {
        let directory = tempdir().unwrap();
        let source = directory.path().join("tracking.csv");
        fs::write(&source, "frame_id,timestamp,player_id,x,y\n").unwrap();
        let bundle = detect_provider_bundle(std::slice::from_ref(&source)).unwrap();
        let archive = directory.path().join("sources.zip");
        let cancelled = AtomicBool::new(true);
        assert!(archive_provider_bundle(&bundle, &archive, &cancelled).is_err());
        assert!(!archive.exists());
        assert!(hash_provider_bundle(&bundle, &cancelled).is_err());
    }

    #[test]
    fn sources_that_share_a_file_name_are_archived_under_their_folders() {
        let directory = tempdir().unwrap();
        let csv = directory.path().join("tracking.csv");
        fs::write(&csv, "frame_id,timestamp,player_id,x,y\n").unwrap();
        let mut bundle = detect_provider_bundle(std::slice::from_ref(&csv)).unwrap();
        bundle.files = ["events", "metadata"]
            .into_iter()
            .map(|folder| {
                fs::create_dir_all(directory.path().join(folder)).unwrap();
                let source = directory.path().join(folder).join("match.json");
                fs::write(&source, folder).unwrap();
                source
            })
            .chain([csv])
            .collect();

        let archive = directory.path().join("sources.zip");
        let running = AtomicBool::new(false);
        let manifest = archive_provider_bundle(&bundle, &archive, &running).unwrap();
        assert!(is_valid_zip_archive(&archive, 3));
        assert_eq!(hash_provider_bundle(&bundle, &running).unwrap(), manifest);
        let names = provider_bundle_fingerprint(&manifest)
            .unwrap()
            .into_iter()
            .map(|(name, ..)| name)
            .collect::<Vec<_>>();
        assert_eq!(
            names,
            ["events/match.json", "metadata/match.json", "tracking.csv"]
        );
        let shape = provider_bundle_shape(&bundle).unwrap();
        assert!(shape.iter().map(|(name, _)| name).eq(names.iter()));
    }

    #[test]
    fn fingerprint_is_order_independent_and_rejects_empty_manifests() {
        let a = r#"{"files":[{"name":"b.xml","size_bytes":2,"sha256":"bbb"},{"name":"a.dat","size_bytes":10,"sha256":"aaa"}]}"#;
        let b = r#"{"files":[{"name":"a.dat","size_bytes":10,"sha256":"aaa"},{"name":"b.xml","size_bytes":2,"sha256":"bbb"}]}"#;
        assert_eq!(
            provider_bundle_fingerprint(a),
            provider_bundle_fingerprint(b)
        );
        assert!(provider_bundle_fingerprint("{}").is_none());
        assert!(provider_bundle_fingerprint(r#"{"files":[]}"#).is_none());
        assert!(provider_bundle_fingerprint(
            r#"{"files":[{"name":"a.dat","size_bytes":10,"sha256":""}]}"#
        )
        .is_none());
    }

    #[test]
    fn truncated_zip_is_not_valid_for_reuse() {
        let directory = tempdir().unwrap();
        let corrupt = directory.path().join("sources.zip");
        fs::write(&corrupt, b"PK\x03\x04truncated").unwrap();
        assert!(!is_valid_zip_archive(&corrupt, 1));
        assert_eq!(zip_entry_count(&corrupt), None);
        assert_eq!(zip_entry_count(&directory.path().join("missing.zip")), None);
    }
}
