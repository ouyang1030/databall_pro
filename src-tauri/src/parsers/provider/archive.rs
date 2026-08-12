//! Byte-preserving snapshot of the provider's original files.
//!
//! Every import writes the sources it was given into one zip and records a
//! SHA-256 while streaming those bytes. The archive — not the parsed tables —
//! is what a later reprocessing run reads and verifies.

use super::*;

pub fn archive_provider_bundle(
    bundle: &DetectedProviderBundle,
    archive_path: &Path,
) -> AppResult<String> {
    if let Some(parent) = archive_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file = File::create(archive_path)?;
    let mut zip = zip::ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut manifest = Vec::new();
    for source in &bundle.files {
        let name = source
            .file_name()
            .ok_or_else(|| AppError::Validation("Provider source has no file name".to_string()))?
            .to_string_lossy()
            .into_owned();
        let encoding = source_encoding(source)?;
        zip.start_file(&name, options)
            .map_err(|e| AppError::Io(e.to_string()))?;
        let mut source_file = HashingReader::new(File::open(source)?);
        std::io::copy(&mut source_file, &mut zip)?;
        let (size_bytes, hash) = source_file.finish();
        manifest.push(json!({
            "name": name,
            "size_bytes": size_bytes,
            "sha256": hash,
            "encoding": encoding,
        }));
    }
    zip.finish().map_err(|e| AppError::Io(e.to_string()))?;
    Ok(json!({
        "format": bundle.kind.as_str(),
        "adapter": bundle.kind.as_str(),
        "parser_version": 1,
        "normalization_ruleset": "databallpro",
        "files": manifest,
    })
    .to_string())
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

struct HashingReader<R> {
    inner: R,
    hasher: Sha256,
    bytes_read: u64,
}

impl<R> HashingReader<R> {
    fn new(inner: R) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
            bytes_read: 0,
        }
    }

    fn finish(self) -> (u64, String) {
        (self.bytes_read, format!("{:x}", self.hasher.finalize()))
    }
}

impl<R: Read> Read for HashingReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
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
        let manifest = archive_provider_bundle(&bundle, &archive).unwrap();
        assert!(archive.is_file());
        assert!(manifest.contains("\"normalization_ruleset\":\"databallpro\""));
        assert!(manifest.contains("\"sha256\""));
    }
}
