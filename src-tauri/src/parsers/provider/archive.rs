//! Byte-preserving snapshot of the provider's original files.
//!
//! Every import writes the sources it was given into one zip and proves, before
//! the dataset is staged, that each entry decompresses back to the bytes and
//! SHA-256 it recorded. The archive — not the parsed tables — is what a later
//! reprocessing run reads.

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
    let mut expected = Vec::new();
    for source in &bundle.files {
        let name = source
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let mut hasher = Sha256::new();
        let mut hash_file = File::open(source)?;
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            let read = hash_file.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
        }
        let hash = format!("{:x}", hasher.finalize());
        let size_bytes = fs::metadata(source)?.len();
        zip.start_file(&name, options)
            .map_err(|e| AppError::Io(e.to_string()))?;
        let mut source_file = File::open(source)?;
        std::io::copy(&mut source_file, &mut zip)?;
        expected.push((name.clone(), size_bytes, hash.clone()));
        manifest.push(json!({
            "name": name,
            "size_bytes": size_bytes,
            "sha256": hash,
            "encoding": source_encoding(source)?,
        }));
    }
    zip.finish().map_err(|e| AppError::Io(e.to_string()))?;
    verify_provider_archive(archive_path, &expected)?;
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

pub(super) fn verify_provider_archive(
    archive_path: &Path,
    expected: &[(String, u64, String)],
) -> AppResult<()> {
    let file = File::open(archive_path)?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|error| AppError::Io(error.to_string()))?;
    for (name, size, hash) in expected {
        let mut entry = archive
            .by_name(name)
            .map_err(|error| AppError::Io(error.to_string()))?;
        let mut hasher = Sha256::new();
        let copied = std::io::copy(&mut entry, &mut HashingWriter(&mut hasher))?;
        let archive_hash = format!("{:x}", hasher.finalize());
        if copied != *size || archive_hash != *hash {
            return Err(AppError::Validation(format!(
                "Archived source verification failed for {name}"
            )));
        }
    }
    Ok(())
}

pub(super) struct HashingWriter<'a>(&'a mut Sha256);

impl std::io::Write for HashingWriter<'_> {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        self.0.update(buffer);
        Ok(buffer.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn archives_and_verifies_original_provider_bytes() {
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
