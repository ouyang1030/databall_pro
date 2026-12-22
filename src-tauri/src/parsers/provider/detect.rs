//! Deciding which provider format a set of dropped paths actually is.
//!
//! A directory is expanded and only a complete set of files becomes a bundle.
//! The Match XML is recognised by content (UTF-16 text with the `Match` and
//! `Events` elements); the TGV, F24, F7 and TRACAB files are picked by file
//! name, the FIFA files by content (`fifa::detect_fifa`), and the bundle is
//! then cross-checked by match id and cadence. The preflight summary the
//! dialog shows is assembled here too, so the user confirms against what was
//! really recognised.

use super::*;

/// The files a selection names: each selected file and each selected
/// folder's own files, then — with `with_subfolders` — the files of those
/// folders' immediate subfolders. Hidden entries are skipped. The folders'
/// own files come first, so a name-picked file is taken from the folder
/// before its subfolders.
pub(super) fn expand_paths(paths: &[PathBuf], with_subfolders: bool) -> AppResult<Vec<PathBuf>> {
    let is_hidden = |entry: &fs::DirEntry| entry.file_name().to_string_lossy().starts_with('.');
    let mut files = BTreeSet::new();
    let mut nested = BTreeSet::new();
    for path in paths {
        if path.is_dir() {
            for entry in fs::read_dir(path)? {
                let entry = entry?;
                if is_hidden(&entry) {
                    continue;
                }
                let file_type = entry.file_type()?;
                if file_type.is_file() {
                    files.insert(entry.path());
                } else if with_subfolders && file_type.is_dir() {
                    for inner in fs::read_dir(entry.path())? {
                        let inner = inner?;
                        if !is_hidden(&inner) && inner.file_type()?.is_file() {
                            nested.insert(inner.path());
                        }
                    }
                }
            }
        } else if path.is_file() {
            files.insert(path.clone());
        }
    }
    nested.retain(|path| !files.contains(path));
    if files.is_empty() && nested.is_empty() {
        return Err(AppError::InvalidFormat(
            "No provider files were found in the selection".to_string(),
        ));
    }
    Ok(files.into_iter().chain(nested).collect())
}

pub(super) fn file_prefix(path: &Path, limit: usize) -> AppResult<Vec<u8>> {
    let mut file = File::open(path)?;
    let mut bytes = vec![0; limit];
    let read = file.read(&mut bytes)?;
    bytes.truncate(read);
    Ok(bytes)
}

pub(super) fn is_utf16_match_xml(path: &Path) -> bool {
    // A match video can begin with bytes that look like UTF-16, and the check
    // below then reads the whole file.
    if !path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("xml"))
    {
        return false;
    }
    let Ok(bytes) = file_prefix(path, 4096) else {
        return false;
    };
    let has_utf16_shape = bytes.starts_with(&[0xff, 0xfe])
        || bytes.starts_with(&[0xfe, 0xff])
        || bytes
            .iter()
            .skip(1)
            .step_by(2)
            .take(64)
            .filter(|byte| **byte == 0)
            .count()
            > 24
        || bytes
            .iter()
            .step_by(2)
            .take(64)
            .filter(|byte| **byte == 0)
            .count()
            > 24;
    if !has_utf16_shape {
        return false;
    }
    read_xml_text(path)
        .map(|text| text.contains("<Match ") && text.contains("<Events"))
        .unwrap_or(false)
}

pub(super) fn summarize_files(files: &[PathBuf]) -> AppResult<Vec<ProviderFileSummary>> {
    files
        .iter()
        .map(|path| {
            Ok(ProviderFileSummary {
                name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                size_bytes: fs::metadata(path)?.len(),
            })
        })
        .collect()
}

/// The bundle a selection holds. It is first read as given: the selected
/// files and each selected folder's own files. Only when that is no bundle are
/// the folders' subfolders searched as well, and only for a FIFA delivery,
/// which keeps its three files in separate subfolders and is recognised by
/// content. The formats picked by file name are not: in a folder of match
/// folders they would take each file from whichever match sorts first.
pub fn detect_provider_bundle(paths: &[PathBuf]) -> AppResult<DetectedProviderBundle> {
    match expand_paths(paths, false).and_then(|files| detect_in_files(&files)) {
        Err(error @ AppError::InvalidFormat(_)) if paths.iter().any(|path| path.is_dir()) => {
            fifa::detect_fifa(&expand_paths(paths, true)?)?.ok_or(error)
        }
        result => result,
    }
}

fn detect_in_files(files: &[PathBuf]) -> AppResult<DetectedProviderBundle> {
    let csvs = files
        .iter()
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("csv"))
        })
        .cloned()
        .collect::<Vec<_>>();
    if files.len() == 1 && csvs.len() == 1 {
        let csv = csvs[0].clone();
        let size = fs::metadata(&csv)?.len();
        let probe = crate::parsers::csv::probe_csv_preflight(&csv);
        return Ok(DetectedProviderBundle {
            kind: ProviderBundleKind::CanonicalCsv,
            files: files.to_vec(),
            csv: Some(csv.clone()),
            f24: None,
            f7: None,
            tracab_metadata: None,
            tracab_tracking: None,
            match_xml: None,
            tgv_tracking: None,
            fifa: None,
            preflight: ProviderBundlePreflight {
                kind: ProviderBundleKind::CanonicalCsv,
                match_id: None,
                home_team: None,
                away_team: None,
                match_date: None,
                frame_rate: probe.inferred_frame_rate.unwrap_or(0.0),
                files: vec![ProviderFileSummary {
                    name: csv
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    size_bytes: size,
                }],
                warnings: vec![
                    "A CSV does not include the provider's original event files".to_string()
                ],
                automatic_identity_matches: 0,
                identity_candidates: Vec::new(),
                csv_source_hint: probe.source_hint,
                timelines: Vec::new(),
            },
        });
    }

    let lower_names = files
        .iter()
        .map(|path| {
            (
                path,
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_lowercase(),
            )
        })
        .collect::<Vec<_>>();
    let match_xml = files.iter().find(|path| is_utf16_match_xml(path)).cloned();
    let tgv_tracking = lower_names
        .iter()
        .find(|(_, name)| name.contains("tgv") && name.ends_with(".txt"))
        .map(|(path, _)| (*path).clone());
    if let (Some(match_xml), Some(tgv_tracking)) = (match_xml, tgv_tracking) {
        let metadata = parse_match_preflight(&match_xml)?;
        let cadence = probe_tgv_cadence(&tgv_tracking)?;
        if let (Some(xml_match_id), Some(tracking_match_id)) = (
            metadata.match_id.as_deref(),
            filename_tgv_match_id(&tgv_tracking).as_deref(),
        ) {
            if xml_match_id != tracking_match_id {
                return Err(AppError::Validation(format!(
                    "Match XML ID {xml_match_id} does not match TGV filename ID \
                     {tracking_match_id}"
                )));
            }
        }
        let selected = vec![match_xml.clone(), tgv_tracking.clone()];
        return Ok(DetectedProviderBundle {
            kind: cadence.kind,
            files: selected.clone(),
            csv: None,
            f24: None,
            f7: None,
            tracab_metadata: None,
            tracab_tracking: None,
            match_xml: Some(match_xml),
            tgv_tracking: Some(tgv_tracking),
            fifa: None,
            preflight: ProviderBundlePreflight {
                kind: cadence.kind,
                match_id: metadata.match_id,
                home_team: metadata.home_team,
                away_team: metadata.away_team,
                match_date: metadata.match_date,
                frame_rate: cadence.frame_rate,
                files: summarize_files(&selected)?,
                warnings: Vec::new(),
                automatic_identity_matches: 0,
                identity_candidates: Vec::new(),
                csv_source_hint: None,
                timelines: Vec::new(),
            },
        });
    }

    let f24 = lower_names
        .iter()
        .find(|(_, name)| name.contains("f24") && name.ends_with(".xml"))
        .map(|(path, _)| (*path).clone());
    let f7 = lower_names
        .iter()
        .find(|(_, name)| name.contains("f7") && name.ends_with(".xml"))
        .map(|(path, _)| (*path).clone());
    let tracab_metadata = lower_names
        .iter()
        .find(|(_, name)| name.contains("metadata") && name.ends_with(".xml"))
        .map(|(path, _)| (*path).clone());
    let tracab_tracking = lower_names
        .iter()
        .find(|(_, name)| name.ends_with(".dat"))
        .map(|(path, _)| (*path).clone());
    if let (Some(f24), Some(f7), Some(tracab_metadata), Some(tracab_tracking)) =
        (f24, f7, tracab_metadata, tracab_tracking)
    {
        let metadata = parse_tracab_metadata(&tracab_metadata)?;
        let f24_meta = parse_f24_preflight(&f24)?;
        let f7_match_id = parse_f7_match_id(&f7)?;
        if metadata.match_id.is_some()
            && f24_meta.match_id.is_some()
            && metadata.match_id != f24_meta.match_id
        {
            return Err(AppError::Validation(format!(
                "F24 match ID {:?} does not match TRACAB match ID {:?}",
                f24_meta.match_id, metadata.match_id
            )));
        }
        if let (Some(f24_match_id), Some(f7_match_id)) = (&f24_meta.match_id, &f7_match_id) {
            if f24_match_id != f7_match_id {
                return Err(AppError::Validation(format!(
                    "F24 match ID {f24_match_id} does not match F7 match ID {f7_match_id}"
                )));
            }
        }
        let selected = vec![
            f24.clone(),
            f7.clone(),
            tracab_metadata.clone(),
            tracab_tracking.clone(),
        ];
        return Ok(DetectedProviderBundle {
            kind: ProviderBundleKind::OptaF24Tracab25,
            files: selected.clone(),
            csv: None,
            f24: Some(f24),
            f7: Some(f7),
            tracab_metadata: Some(tracab_metadata),
            tracab_tracking: Some(tracab_tracking),
            match_xml: None,
            tgv_tracking: None,
            fifa: None,
            preflight: ProviderBundlePreflight {
                kind: ProviderBundleKind::OptaF24Tracab25,
                match_id: metadata.match_id,
                home_team: f24_meta.home_team,
                away_team: f24_meta.away_team,
                match_date: f24_meta.match_date,
                frame_rate: metadata.frame_rate,
                files: summarize_files(&selected)?,
                warnings: Vec::new(),
                automatic_identity_matches: 0,
                identity_candidates: Vec::new(),
                csv_source_hint: None,
                timelines: Vec::new(),
            },
        });
    }

    if let Some(bundle) = fifa::detect_fifa(files)? {
        return Ok(bundle);
    }

    Err(AppError::InvalidFormat(
        "The selected files are not a complete set of supported provider data".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    /// A Match XML + TGV bundle in `folder`: UTF-16LE without a BOM.
    fn write_tgv_bundle(folder: &Path) {
        let xml = r#"<?xml version="1.0"?><Match IdMatch="42" DateAndTime="2026-01-01"><Team IdTeam="1" Type="HomeTeam" Name="Home"/><Team IdTeam="2" Type="AwayTeam" Name="Away"/><Events/></Match>"#;
        let bytes = xml
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>();
        fs::write(folder.join("Match.xml"), bytes).unwrap();
        fs::write(
            folder.join("tracking_tgv_10fps.txt"),
            "0;0,1,0:0,1,9,0,0:0,0,0;\n100;100,1,0:0,1,9,0,0:0,0,0;\n",
        )
        .unwrap();
    }

    #[test]
    fn detects_utf16le_match_xml_without_a_bom() {
        let directory = tempdir().unwrap();
        write_tgv_bundle(directory.path());

        let bundle = detect_provider_bundle(&[directory.path().to_path_buf()]).unwrap();
        assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv10);
        assert_eq!(bundle.preflight.match_id.as_deref(), Some("42"));
    }

    #[test]
    fn a_folder_of_match_folders_is_no_bundle() {
        let directory = tempdir().unwrap();
        let season = directory.path().join("season");
        let first_match = season.join("first-match");
        fs::create_dir_all(&first_match).unwrap();
        write_tgv_bundle(&first_match);

        // Subfolders are searched for a FIFA delivery only.
        let error = detect_provider_bundle(&[season]).unwrap_err();
        assert!(matches!(error, AppError::InvalidFormat(_)), "{error}");
        let bundle = detect_provider_bundle(&[first_match]).unwrap();
        assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv10);
    }
}
