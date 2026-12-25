use crate::db::{DuckDb, NewProviderDataset, ProviderDatasetRecord};
use crate::error::{AppError, AppResult};
use crate::models::{
    Project, ProviderBundleKind, ProviderBundlePreflight, ProviderIdentityResolution,
    ProviderImportOverrides, ProviderImportProgress, ProviderImportResult,
};
use crate::parsers::provider::{
    apply_provider_identity_resolutions, archive_provider_bundle, detect_provider_bundle,
    hash_provider_bundle, is_valid_zip_archive, merge_provider_game_identities,
    parse_provider_events, parse_provider_metadata, provider_bundle_fingerprint,
    provider_bundle_shape, provider_identity_candidates, stream_provider_tracking, zip_entry_count,
    DetectedProviderBundle, ProviderSourceFingerprint,
};
use crate::provider_export::{materialize_provider_csvs, publish_provider_exports};
use crate::utils::path::{from_project_relative, to_project_relative, validate_path};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::ScopedJoinHandle;
use tauri::{Emitter, Manager, State, Window};
use uuid::Uuid;

enum RunningImport {
    Cancellable(Arc<AtomicBool>),
    Activating,
}

#[derive(Default)]
pub struct ProviderImportCancellation {
    /// One entry per running import. Starts cancellable with its shared flag
    /// (so long steps can watch it without coming back here) and flips to
    /// `Activating` once cancellation can no longer win; removed in `finish`.
    imports: Mutex<HashMap<String, RunningImport>>,
}

impl ProviderImportCancellation {
    fn start(&self, dataset_id: &str) -> AppResult<Arc<AtomicBool>> {
        let cancelled = Arc::new(AtomicBool::new(false));
        self.imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?
            .insert(
                dataset_id.to_string(),
                RunningImport::Cancellable(Arc::clone(&cancelled)),
            );
        Ok(cancelled)
    }

    fn cancel(&self, dataset_id: &str) -> AppResult<bool> {
        let imports = self
            .imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?;
        match imports.get(dataset_id) {
            Some(RunningImport::Cancellable(cancelled)) => {
                cancelled.store(true, Ordering::Relaxed);
                Ok(true)
            }
            Some(RunningImport::Activating) | None => Ok(false),
        }
    }

    fn check(&self, dataset_id: &str) -> AppResult<()> {
        let imports = self
            .imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?;
        if matches!(
            imports.get(dataset_id),
            Some(RunningImport::Cancellable(cancelled)) if cancelled.load(Ordering::Relaxed)
        ) {
            Err(AppError::Cancelled(format!(
                "Provider import {dataset_id} was cancelled"
            )))
        } else {
            Ok(())
        }
    }

    /// Cancellation and activation are decided under the one lock, so exactly
    /// one of them wins: past this point the import can no longer be cancelled,
    /// while staying tracked until `finish` so cleanup never mistakes it for a
    /// stale staging row.
    fn prepare_activation(&self, dataset_id: &str) -> AppResult<()> {
        let mut imports = self
            .imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?;
        match imports.get(dataset_id) {
            Some(RunningImport::Cancellable(cancelled)) if cancelled.load(Ordering::Relaxed) => {
                Err(AppError::Cancelled(format!(
                    "Provider import {dataset_id} was cancelled"
                )))
            }
            Some(RunningImport::Cancellable(_)) => {
                imports.insert(dataset_id.to_string(), RunningImport::Activating);
                Ok(())
            }
            Some(RunningImport::Activating) | None => Err(AppError::Internal(format!(
                "Provider import {dataset_id} is not active"
            ))),
        }
    }

    /// Imports registered right now, or `None` when the lock is poisoned: a
    /// caller about to delete folders cannot then tell which are in use.
    fn active_dataset_ids(&self) -> Option<HashSet<String>> {
        self.imports
            .lock()
            .ok()
            .map(|imports| imports.keys().cloned().collect())
    }

    fn finish(&self, dataset_id: &str) {
        if let Ok(mut imports) = self.imports.lock() {
            imports.remove(dataset_id);
        }
    }
}

fn validated_paths(paths: Vec<String>) -> AppResult<Vec<PathBuf>> {
    if paths.is_empty() {
        return Err(AppError::Validation(
            "At least one provider path is required".to_string(),
        ));
    }
    paths
        .iter()
        .map(|path| validate_path(path))
        .collect::<AppResult<Vec<_>>>()
}

/// Where an import reports its progress: the command's window, or whatever a
/// test wants to watch.
type ProgressSink<'a> = &'a dyn Fn(ProviderImportProgress);

fn emit_progress(
    progress: ProgressSink<'_>,
    dataset_id: &str,
    stage: &str,
    completed: u64,
    total: Option<u64>,
    message: &str,
) {
    progress(ProviderImportProgress {
        dataset_id: dataset_id.to_string(),
        stage: stage.to_string(),
        completed,
        total,
        message: message.to_string(),
    });
}

#[tauri::command]
#[specta::specta]
pub async fn preflight_provider_bundle(
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> AppResult<ProviderBundlePreflight> {
    crate::commands::blocking::run(app, move |_| preflight_provider_bundle_blocking(paths)).await
}

fn preflight_provider_bundle_blocking(paths: Vec<String>) -> AppResult<ProviderBundlePreflight> {
    let paths = validated_paths(paths)?;
    let bundle = detect_provider_bundle(&paths)?;
    let mut preflight = bundle.preflight.clone();
    let metadata = parse_provider_metadata(&bundle)?;
    preflight.warnings.extend(metadata.warnings.iter().cloned());
    preflight.automatic_identity_matches = metadata
        .identity_links
        .iter()
        .filter(|link| link.status == "automatic")
        .count() as u64;
    preflight.identity_candidates = provider_identity_candidates(&metadata);
    Ok(preflight)
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_provider_import(
    cancellation: State<'_, ProviderImportCancellation>,
    dataset_id: String,
) -> AppResult<bool> {
    cancellation.cancel(&dataset_id)
}

/// A blank field means "no override", not "erase the name the bundle declared".
fn override_name(value: Option<String>) -> Option<String> {
    value
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
}

#[tauri::command]
#[specta::specta]
pub async fn import_provider_bundle(
    app: tauri::AppHandle,
    window: Window,
    project: Project,
    paths: Vec<String>,
    identity_resolutions: Vec<ProviderIdentityResolution>,
    overrides: ProviderImportOverrides,
) -> AppResult<ProviderImportResult> {
    // An import parses, archives and streams a whole match into DuckDB — the
    // longest-running command in the app. It emits progress from the blocking
    // thread, which `Window::emit` supports from any thread.
    crate::commands::blocking::run(app, move |app| {
        import_provider_bundle_blocking(
            &app.state::<DuckDb>(),
            &app.state::<ProviderImportCancellation>(),
            &|progress| {
                let _ = window.emit("provider-import-progress", progress);
            },
            project,
            paths,
            identity_resolutions,
            overrides,
        )
    })
    .await
}

#[allow(clippy::too_many_arguments)]
fn import_provider_bundle_blocking(
    project_db: &DuckDb,
    cancellation: &ProviderImportCancellation,
    progress: ProgressSink<'_>,
    project: Project,
    paths: Vec<String>,
    identity_resolutions: Vec<ProviderIdentityResolution>,
    overrides: ProviderImportOverrides,
) -> AppResult<ProviderImportResult> {
    let paths = validated_paths(paths)?;
    let project_dir = validate_path(&project.project_dir)?;
    let _database_lease =
        project_db.begin_write_session_at(project_dir.join("project-tracking.duckdb"))?;
    let mut bundle = detect_provider_bundle(&paths)?;
    // Applied before `parse_provider_metadata`, which is what reads these into
    // `provider_teams` and the derived player names.
    if let Some(name) = override_name(overrides.home_team) {
        bundle.preflight.home_team = Some(name);
    }
    if let Some(name) = override_name(overrides.away_team) {
        bundle.preflight.away_team = Some(name);
    }
    let dataset_id = Uuid::new_v4().to_string();
    let dataset_dir = project_dir.join("provider-data").join(&dataset_id);
    let archive_path = dataset_dir.join("sources.zip");
    let cancelled = cancellation.start(&dataset_id)?;

    let import = |archiving: ScopedJoinHandle<'_, AppResult<PreparedArchive>>| {
        emit_progress(
            progress,
            &dataset_id,
            "discover",
            1,
            Some(1),
            "Provider data detected",
        );
        cancellation.check(&dataset_id)?;
        // The archive is still being written; its manifest and its path, which
        // a reused archive changes, are stored once it is done.
        project_db.begin_provider_dataset(NewProviderDataset {
            project_id: &project.id,
            dataset_id: &dataset_id,
            kind: bundle.kind,
            match_id: bundle.preflight.match_id.as_deref(),
            frame_rate: bundle.preflight.frame_rate,
            archive_path: &to_project_relative(&project_dir, &archive_path.to_string_lossy()),
            manifest_json: "{}",
        })?;
        cancellation.check(&dataset_id)?;

        let mut parsed_metadata = parse_provider_metadata(&bundle)?;
        let metadata_warnings = std::mem::take(&mut parsed_metadata.warnings);
        cancellation.check(&dataset_id)?;
        apply_provider_identity_resolutions(&mut parsed_metadata, &identity_resolutions)?;
        project_db.insert_provider_metadata(
            &project.id,
            &dataset_id,
            &parsed_metadata.teams,
            &parsed_metadata.players,
        )?;
        project_db.insert_provider_game_structure(
            &project.id,
            &dataset_id,
            &parsed_metadata.periods,
            &parsed_metadata.roster,
            &parsed_metadata.identity_links,
            &parsed_metadata.transforms,
        )?;

        emit_progress(
            progress,
            &dataset_id,
            "events",
            0,
            None,
            "Parsing provider events",
        );
        let mut parsed_events = parse_provider_events(&bundle)?;
        cancellation.check(&dataset_id)?;
        merge_provider_game_identities(&parsed_metadata, &mut parsed_events);
        project_db.insert_provider_events(
            &project.id,
            &dataset_id,
            &parsed_events.raw,
            &parsed_events.canonical,
        )?;
        emit_progress(
            progress,
            &dataset_id,
            "events",
            parsed_events.raw.len() as u64,
            Some(parsed_events.raw.len() as u64),
            "Provider events normalized",
        );

        emit_progress(
            progress,
            &dataset_id,
            "tracking",
            0,
            None,
            "Streaming provider tracking",
        );
        let mut emitted_frames = 0_u64;
        let tracking_stats = stream_provider_tracking(&bundle, |batch| {
            cancellation.check(&dataset_id)?;
            project_db.append_provider_frames(&project.id, &dataset_id, batch)?;
            emitted_frames += batch.len() as u64;
            emit_progress(
                progress,
                &dataset_id,
                "tracking",
                emitted_frames,
                None,
                "Streaming provider tracking",
            );
            Ok(())
        })?;
        cancellation.check(&dataset_id)?;
        project_db.assert_unique_player_rows(&project.id, &dataset_id)?;
        // Canonical frame ids only exist once the tracking stream has run, so
        // the declared period bounds are reconciled against the persisted frames
        // before quality and synchronization read them.
        project_db.reconcile_provider_period_frame_bounds(&project.id, &dataset_id)?;
        let quality = if bundle.kind == ProviderBundleKind::CanonicalCsv {
            None
        } else {
            Some(project_db.compute_and_store_provider_quality(
                &project.id,
                &dataset_id,
                bundle.preflight.frame_rate,
            )?)
        };
        let synchronization_allowed = quality
            .as_ref()
            .is_none_or(|report| report.synchronization_allowed);

        emit_progress(
            progress,
            &dataset_id,
            "synchronize",
            0,
            None,
            "Synchronizing events and tracking",
        );
        cancellation.check(&dataset_id)?;
        let mut synchronization_warnings = Vec::new();
        if !parsed_events.canonical.is_empty() && synchronization_allowed {
            match bundle.kind {
                ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => {
                    project_db.synchronize_tgv_events_by_period_clock(&project.id, &dataset_id)?;
                }
                ProviderBundleKind::OptaF24Tracab25 => {
                    project_db
                        .synchronize_f24_tracab_events_needleman_wunsch(&project.id, &dataset_id)?;
                    cancellation.check(&dataset_id)?;
                    // DataBallPy aligns five event types; clearance and
                    // recovery get their frames from the trajectory alignment.
                    let trajectory = project_db.synchronize_f24_tracab_uncovered_events(
                        &project.id,
                        &dataset_id,
                        &cancelled,
                    )?;
                    if !trajectory.skipped_periods.is_empty() {
                        let periods = trajectory
                            .skipped_periods
                            .iter()
                            .map(i32::to_string)
                            .collect::<Vec<_>>()
                            .join(", ");
                        synchronization_warnings.push(format!(
                            "Clearance and recovery events of period {periods} have no tracking \
                             frame: their alignment exceeded its work budget"
                        ));
                    }
                }
                ProviderBundleKind::Fifa => {
                    synchronization_warnings.extend(
                        project_db.synchronize_fifa_events_by_latency(&project.id, &dataset_id)?,
                    );
                }
                ProviderBundleKind::CanonicalCsv => {}
            }
        }
        cancellation.check(&dataset_id)?;

        let materialized = if bundle.kind == ProviderBundleKind::CanonicalCsv {
            None
        } else {
            emit_progress(
                progress,
                &dataset_id,
                "convert",
                0,
                Some(2),
                "Converting provider tracking and events",
            );
            let materialized =
                materialize_provider_csvs(project_db, &project_dir, &project.id, &dataset_id)?;
            cancellation.check(&dataset_id)?;
            emit_progress(
                progress,
                &dataset_id,
                "convert",
                2,
                Some(2),
                "Provider CSV conversion complete",
            );
            Some(materialized)
        };

        // No dataset becomes active without its archived sources. The archive
        // is usually done by now; its error is reported here if it failed.
        emit_progress(
            progress,
            &dataset_id,
            "archive",
            0,
            None,
            "Archiving original provider files",
        );
        let archive = archiving
            .join()
            .map_err(|_| AppError::Internal("Provider archiving panicked".to_string()))?;
        // A cancel stops the archive too, so it is checked before that error.
        cancellation.check(&dataset_id)?;
        let archive = archive?;
        project_db.record_provider_dataset_archive(
            &project.id,
            &dataset_id,
            &archive.stored_path,
            &archive.manifest_json,
        )?;
        emit_progress(
            progress,
            &dataset_id,
            "archive",
            1,
            Some(1),
            "Original provider files archived",
        );
        cancellation.check(&dataset_id)?;

        emit_progress(
            progress,
            &dataset_id,
            "validate",
            0,
            None,
            "Validating staged provider dataset",
        );
        cancellation.prepare_activation(&dataset_id)?;
        let mut warnings = bundle.preflight.warnings.clone();
        warnings.extend(metadata_warnings);
        warnings.extend(synchronization_warnings);
        if tracking_stats.ball_frames == 0 {
            warnings.push("Provider tracking contains no usable ball positions".to_string());
        }
        if tracking_stats.gap_filled_frames > 0 {
            warnings.push(format!(
                "Provider tracking dropped {} frames; the timeline was gap-filled",
                tracking_stats.gap_filled_frames
            ));
        }
        let mut diagnostics = project_db.activate_provider_dataset(
            &project.id,
            &dataset_id,
            bundle.kind,
            parsed_events.unmapped_types,
            warnings,
        )?;
        emit_progress(
            progress,
            &dataset_id,
            "activate",
            1,
            Some(1),
            "Provider dataset activated",
        );
        let exports = if let Some(materialized) = materialized.as_ref() {
            emit_progress(
                progress,
                &dataset_id,
                "publish",
                0,
                Some(2),
                "Publishing converted CSV files",
            );
            match publish_provider_exports(&project_dir, materialized) {
                Ok(files) => {
                    emit_progress(
                        progress,
                        &dataset_id,
                        "publish",
                        2,
                        Some(2),
                        "Converted CSV files published",
                    );
                    files
                }
                Err(error) => {
                    let warning = format!(
                        "Provider data was imported, but project-root CSV publication failed: {error}"
                    );
                    log::warn!("{warning}");
                    diagnostics.warnings.push(warning);
                    materialized.files.clone()
                }
            }
        } else {
            Vec::new()
        };
        cleanup_inactive_provider_data(
            project_db,
            cancellation,
            &project_dir,
            &project.id,
            &dataset_id,
        );
        Ok(ProviderImportResult {
            imported: true,
            diagnostics,
            exports,
        })
    };
    // Compressing the sources and importing them each keep one core busy, so
    // the archive is written beside the import, not before it.
    let result = std::thread::scope(|scope| {
        let archiving = scope.spawn(|| {
            prepare_provider_archive(
                project_db,
                &project_dir,
                &project.id,
                &bundle,
                &archive_path,
                &cancelled,
            )
        });
        let result = import(archiving);
        if result.is_err() {
            // The import is over: do not finish an archive nobody will use.
            cancelled.store(true, Ordering::Relaxed);
        }
        result
    });

    if result.is_err() {
        project_db.discard_provider_dataset(&project.id, &dataset_id);
        if let Err(error) = std::fs::remove_dir_all(&dataset_dir) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!(
                    "Could not remove failed provider archive {}: {error}",
                    dataset_dir.display()
                );
            }
        }
    }
    cancellation.finish(&dataset_id);
    result
}

fn canonical_or_owned(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Locate a dataset's archive inside this project's `provider-data/`: its
/// stored project-relative path, a legacy absolute path that still points into
/// this project, or else the dataset's own `provider-data/<dataset_id>/sources.zip`.
///
/// A file outside the project is never returned. Rows written before archive
/// paths were stored relative are absolute, so in a copied project they still
/// name the original folder's file; following them would make this project
/// depend on — and deduplicate its own copy against — a file it does not own.
fn resolve_dataset_archive_path(
    project_dir: &Path,
    dataset_id: &str,
    stored_archive_path: Option<&str>,
) -> Option<PathBuf> {
    let provider_data_dir = project_dir.join("provider-data");
    let canonical_provider_data = canonical_or_owned(&provider_data_dir);
    let in_project = |path: &PathBuf| {
        path.is_file() && canonical_or_owned(path).starts_with(&canonical_provider_data)
    };
    stored_archive_path
        .filter(|path| !path.is_empty())
        .map(|stored| from_project_relative(project_dir, stored))
        .filter(in_project)
        .or_else(|| Some(provider_data_dir.join(dataset_id).join("sources.zip")).filter(in_project))
}

/// The archived sources of an import: where the project stores them, relative
/// to its folder, and the manifest that names, sizes and hashes them.
struct PreparedArchive {
    manifest_json: String,
    stored_path: String,
}

/// Reuse an existing valid `sources.zip` in this project when every file name,
/// size and SHA-256 already matches; otherwise write a new archive at
/// `archive_path`. The sources are hashed for that comparison only when a
/// stored manifest already lists their names and sizes, so an import of new
/// files still reads them once. Stops with an error once `cancelled` is set.
fn prepare_provider_archive(
    project_db: &DuckDb,
    project_dir: &Path,
    project_id: &str,
    bundle: &DetectedProviderBundle,
    archive_path: &Path,
    cancelled: &AtomicBool,
) -> AppResult<PreparedArchive> {
    let shape = provider_bundle_shape(bundle)?;
    let same_shape = |fingerprint: &ProviderSourceFingerprint| {
        fingerprint.len() == shape.len()
            && fingerprint
                .iter()
                .zip(&shape)
                .all(|((name, size, _), (shape_name, shape_size))| {
                    name == shape_name && size == shape_size
                })
    };
    let candidates: Vec<(ProviderSourceFingerprint, ProviderDatasetRecord)> = project_db
        .list_provider_datasets(project_id)
        .unwrap_or_default()
        .into_iter()
        .filter(|record| matches!(record.status.as_str(), "active" | "superseded"))
        .filter_map(|record| {
            provider_bundle_fingerprint(&record.manifest_json)
                .filter(same_shape)
                .map(|fingerprint| (fingerprint, record))
        })
        .collect();

    if !candidates.is_empty() {
        let manifest_json = hash_provider_bundle(bundle, cancelled)?;
        if let Some(fingerprint) = provider_bundle_fingerprint(&manifest_json) {
            for (candidate, record) in &candidates {
                if candidate != &fingerprint {
                    continue;
                }
                if let Some(existing_archive) = resolve_dataset_archive_path(
                    project_dir,
                    &record.dataset_id,
                    record.archive_path.as_deref(),
                ) {
                    if is_valid_zip_archive(&existing_archive, fingerprint.len()) {
                        return Ok(PreparedArchive {
                            manifest_json,
                            stored_path: to_project_relative(
                                project_dir,
                                &existing_archive.to_string_lossy(),
                            ),
                        });
                    }
                }
            }
        }
    }

    let manifest_json = archive_provider_bundle(bundle, archive_path, cancelled)?;
    Ok(PreparedArchive {
        manifest_json,
        stored_path: to_project_relative(project_dir, &archive_path.to_string_lossy()),
    })
}

fn remove_dir_all_ignoring_missing(path: &Path, label: &str) {
    if let Err(error) = std::fs::remove_dir_all(path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            log::warn!("Could not remove {label} {}: {error}", path.display());
        }
    }
}

fn remove_file_ignoring_missing(path: &Path, label: &str) {
    if let Err(error) = std::fs::remove_file(path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            log::warn!("Could not remove {label} {}: {error}", path.display());
        }
    }
}

fn is_ignorable_folder_metadata(name: &std::ffi::OsStr) -> bool {
    name.to_str().is_some_and(|text| {
        text.eq_ignore_ascii_case(".DS_Store")
            || text.eq_ignore_ascii_case("Thumbs.db")
            || text.eq_ignore_ascii_case("desktop.ini")
    })
}

/// Remove a dataset directory once it holds no real files (only empty or OS
/// folder metadata such as `.DS_Store`).
fn remove_dir_if_effectively_empty(dir: &Path) {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) => {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!("Could not inspect {}: {error}", dir.display());
            }
            return;
        }
    };

    let mut metadata_files = Vec::new();
    for entry in entries {
        let Ok(entry) = entry else {
            return;
        };
        let Ok(file_type) = entry.file_type() else {
            return;
        };
        if !file_type.is_file() || !is_ignorable_folder_metadata(&entry.file_name()) {
            return;
        }
        metadata_files.push(entry.path());
    }

    for metadata in metadata_files {
        remove_file_ignoring_missing(&metadata, "folder metadata");
    }
    if let Err(error) = std::fs::remove_dir(dir) {
        if error.kind() != std::io::ErrorKind::NotFound {
            log::warn!(
                "Could not remove empty replaced dataset directory {}: {error}",
                dir.display()
            );
        }
    }
}

/// Reclaim disk space and abandoned rows after a new dataset is active:
///
/// 1. Discard stale `staging` rows (not currently running in this process) and
///    their directories left behind by crashes or forced quits.
/// 2. Delete the derived `exports/` CSVs of every superseded dataset.
/// 3. Deduplicate `sources.zip` archives that share an identical source
///    fingerprint (adopting the active dataset's reused archive into its own
///    directory and updating all matching `provider_datasets.archive_path`
///    records), then prune now-empty superseded directories.
/// 4. Remove unregistered orphan UUID directories under `provider-data/` that
///    hold no readable `sources.zip`.
///
/// Best effort — the import has already succeeded.
fn cleanup_inactive_provider_data(
    project_db: &DuckDb,
    cancellation: &ProviderImportCancellation,
    project_dir: &Path,
    project_id: &str,
    active_dataset_id: &str,
) {
    let Some(mut protected_ids) = cancellation.active_dataset_ids() else {
        log::warn!("Skipped provider data cleanup: the import state lock is poisoned");
        return;
    };
    protected_ids.insert(active_dataset_id.to_string());
    let other_in_flight = protected_ids.iter().any(|id| id != active_dataset_id);

    let provider_data_dir = project_dir.join("provider-data");
    let canonical_provider_data = canonical_or_owned(&provider_data_dir);

    let datasets = match project_db.list_provider_datasets(project_id) {
        Ok(datasets) => datasets,
        Err(error) => {
            log::warn!("Could not list provider datasets for cleanup: {error}");
            return;
        }
    };

    let retained_archive_dirs: HashSet<PathBuf> = datasets
        .iter()
        .filter(|record| matches!(record.status.as_str(), "active" | "superseded"))
        .filter_map(|record| {
            resolve_dataset_archive_path(
                project_dir,
                &record.dataset_id,
                record.archive_path.as_deref(),
            )
        })
        .filter_map(|path| canonical_or_owned(&path).parent().map(Path::to_path_buf))
        .collect();

    // 1. Discard stale `staging` rows left by an interrupted session.
    for record in datasets
        .iter()
        .filter(|record| record.status == "staging" && !protected_ids.contains(&record.dataset_id))
    {
        project_db.discard_provider_dataset(project_id, &record.dataset_id);
        let stale_dir = provider_data_dir.join(&record.dataset_id);
        if retained_archive_dirs.contains(&canonical_or_owned(&stale_dir)) {
            remove_dir_all_ignoring_missing(&stale_dir.join("exports"), "stale staging exports");
        } else {
            remove_dir_all_ignoring_missing(&stale_dir, "stale staging dataset");
        }
    }

    // 2. Delete derived CSVs of superseded datasets.
    for record in datasets
        .iter()
        .filter(|record| record.status == "superseded")
    {
        let exports = provider_data_dir.join(&record.dataset_id).join("exports");
        remove_dir_all_ignoring_missing(&exports, "replaced dataset exports");
    }

    // 3. Consolidate identical `sources.zip` archives and prune empty folders.
    // Skipped while another import is concurrently in flight so we never move
    // a shared archive out from under it.
    if !other_in_flight {
        consolidate_duplicate_archives(
            project_db,
            project_dir,
            &provider_data_dir,
            &canonical_provider_data,
            project_id,
            active_dataset_id,
            &datasets,
        );
        for record in datasets
            .iter()
            .filter(|record| record.status == "superseded")
        {
            remove_dir_if_effectively_empty(&provider_data_dir.join(&record.dataset_id));
        }
    }

    // 4. Remove orphan UUID folders with no row in `provider_datasets` (e.g.
    // a crash during archiving before `begin_provider_dataset` ran). A folder
    // whose `sources.zip` still reads back is kept: with its row gone — a lost
    // or recreated database — it may be the only copy of that import.
    let Ok(entries) = std::fs::read_dir(&provider_data_dir) else {
        return;
    };
    let folders: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            Uuid::parse_str(&name).is_ok().then(|| (name, entry.path()))
        })
        .collect();
    // Read only after listing the folders: an import registers before it
    // creates its folder and inserts its row before it unregisters, so each
    // folder listed above is still registered here, already has its row in
    // `known_ids`, or belongs to an import that failed and removes it itself.
    let Some(in_flight) = cancellation.active_dataset_ids() else {
        return;
    };
    let known_ids = match project_db.all_provider_dataset_ids() {
        Ok(ids) => ids,
        Err(error) => {
            log::warn!("Could not list known provider dataset ids: {error}");
            return;
        }
    };
    let surviving_archive_dirs: HashSet<PathBuf> = project_db
        .list_provider_datasets(project_id)
        .unwrap_or_default()
        .iter()
        .filter_map(|record| {
            resolve_dataset_archive_path(
                project_dir,
                &record.dataset_id,
                record.archive_path.as_deref(),
            )
        })
        .filter_map(|path| canonical_or_owned(&path).parent().map(Path::to_path_buf))
        .collect();

    for (name, folder) in folders {
        if known_ids.contains(&name)
            || in_flight.contains(&name)
            || surviving_archive_dirs.contains(&canonical_or_owned(&folder))
        {
            continue;
        }
        if zip_entry_count(&folder.join("sources.zip")).is_some_and(|entries| entries > 0) {
            log::info!(
                "Kept unregistered provider dataset directory {}: its sources.zip is intact",
                folder.display()
            );
            continue;
        }
        remove_dir_all_ignoring_missing(&folder, "orphaned provider dataset directory");
    }
}

fn consolidate_duplicate_archives(
    project_db: &DuckDb,
    project_dir: &Path,
    provider_data_dir: &Path,
    canonical_provider_data: &Path,
    project_id: &str,
    active_dataset_id: &str,
    datasets: &[ProviderDatasetRecord],
) {
    let retained: Vec<&ProviderDatasetRecord> = datasets
        .iter()
        .filter(|record| matches!(record.status.as_str(), "active" | "superseded"))
        .collect();

    // Track which fingerprints reference each archive path so a file shared
    // with an un-fingerprinted or distinct-fingerprint record is never removed.
    let mut path_fingerprints: HashMap<PathBuf, HashSet<Option<ProviderSourceFingerprint>>> =
        HashMap::new();
    let mut groups: BTreeMap<ProviderSourceFingerprint, Vec<&ProviderDatasetRecord>> =
        BTreeMap::new();

    for record in &retained {
        let fingerprint = provider_bundle_fingerprint(&record.manifest_json);
        if let Some(path) = resolve_dataset_archive_path(
            project_dir,
            &record.dataset_id,
            record.archive_path.as_deref(),
        ) {
            path_fingerprints
                .entry(canonical_or_owned(&path))
                .or_default()
                .insert(fingerprint.clone());
        }
        if let Some(fingerprint) = fingerprint {
            groups.entry(fingerprint).or_default().push(record);
        }
    }

    for (fingerprint, group) in groups {
        let referenced_outside_group = |path: &Path| -> bool {
            path_fingerprints.get(path).is_some_and(|owners| {
                owners
                    .iter()
                    .any(|owner| owner.as_ref() != Some(&fingerprint))
            })
        };

        let mut all_group_paths = Vec::new();
        let mut valid_paths = Vec::new();
        for record in &group {
            let mut candidates = Vec::new();
            if let Some(path) = resolve_dataset_archive_path(
                project_dir,
                &record.dataset_id,
                record.archive_path.as_deref(),
            ) {
                candidates.push(path);
            }
            let own_zip = provider_data_dir
                .join(&record.dataset_id)
                .join("sources.zip");
            if own_zip.is_file() {
                candidates.push(own_zip);
            }
            for path in candidates {
                let canonical = canonical_or_owned(&path);
                if !all_group_paths.contains(&canonical) {
                    all_group_paths.push(canonical.clone());
                }
                if is_valid_zip_archive(&canonical, fingerprint.len())
                    && !valid_paths.contains(&canonical)
                {
                    valid_paths.push(canonical);
                }
            }
        }
        if valid_paths.is_empty() {
            continue;
        }

        let mut moved_from: Option<PathBuf> = None;
        let canonical_archive = if group[0].dataset_id == active_dataset_id {
            let target = provider_data_dir
                .join(active_dataset_id)
                .join("sources.zip");
            let canonical_target = canonical_provider_data
                .join(active_dataset_id)
                .join("sources.zip");
            if valid_paths.iter().any(|path| path == &canonical_target) {
                canonical_target
            } else {
                let donor = &valid_paths[0];
                let can_move =
                    donor.starts_with(canonical_provider_data) && !referenced_outside_group(donor);
                if can_move {
                    let moved = target
                        .parent()
                        .map(std::fs::create_dir_all)
                        .transpose()
                        .and_then(|_| std::fs::rename(donor, &target));
                    match moved {
                        Ok(()) => {
                            moved_from = Some(donor.clone());
                            canonical_or_owned(&target)
                        }
                        Err(error) => {
                            log::warn!(
                                "Could not adopt reused archive {} into {}: {error}",
                                donor.display(),
                                target.display()
                            );
                            donor.clone()
                        }
                    }
                } else {
                    donor.clone()
                }
            }
        } else {
            valid_paths[0].clone()
        };

        let canonical_rel = to_project_relative(project_dir, &canonical_archive.to_string_lossy());
        let mut all_updated = true;
        let mut active_updated = group[0].dataset_id != active_dataset_id
            || group[0].archive_path.as_deref() == Some(canonical_rel.as_str());
        for record in &group {
            if record.archive_path.as_deref() == Some(canonical_rel.as_str()) {
                continue;
            }
            match project_db.update_provider_dataset_archive_path(
                project_id,
                &record.dataset_id,
                &canonical_rel,
            ) {
                Ok(()) => {
                    if record.dataset_id == active_dataset_id {
                        active_updated = true;
                    }
                }
                Err(error) => {
                    log::warn!(
                        "Could not update archive path for dataset {}: {error}",
                        record.dataset_id
                    );
                    all_updated = false;
                }
            }
        }

        // If moving the reused zip succeeded but recording its new path on the
        // active dataset failed, put the file back so DB and disk still agree.
        if !active_updated {
            if let Some(donor) = &moved_from {
                if let Err(error) = std::fs::rename(&canonical_archive, donor) {
                    log::warn!(
                        "Could not restore archive {} after failed DB update: {error}",
                        donor.display()
                    );
                }
            }
            continue;
        }

        if all_updated {
            for path in all_group_paths {
                if path == canonical_archive
                    || moved_from.as_ref() == Some(&path)
                    || !path.starts_with(canonical_provider_data)
                    || referenced_outside_group(&path)
                {
                    continue;
                }
                remove_file_ignoring_missing(&path, "duplicate provider source archive");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{import_provider_bundle_blocking, ProviderImportCancellation};
    use crate::db::DuckDb;
    use crate::error::AppError;
    use crate::models::{Project, ProviderImportOverrides};
    use crate::provider_export::EXPORT_MANIFEST_FILENAME;
    use std::cell::RefCell;
    use std::fmt::Write as _;
    use std::path::Path;
    use std::sync::atomic::Ordering;
    use std::sync::{Arc, Barrier};
    use tempfile::{tempdir, TempDir};

    const FRAME_MS: i64 = 40;
    const FIRST_FRAME: i64 = 1_000;
    const TOUCHES: usize = 31;
    /// The four players the ball goes round, on a 15 m square at the centre:
    /// `(home side, shirt number, x cm, y cm)`.
    const RING: [(bool, u32, i64, i64); 4] = [
        (true, 2, -750, -750),
        (false, 2, 750, -750),
        (true, 3, 750, 750),
        (false, 3, -750, 750),
    ];

    fn touch_frame(touch: usize) -> i64 {
        100 + 50 * touch as i64
    }

    /// A synthetic F24/F7 + TRACAB bundle: seven players a side, four of them
    /// passing the ball round a square one touch every two seconds. Thirty
    /// events cycle through pass, clearance and ball recovery and are keyed
    /// to the whole second, 700 ms behind tracking, as F24 clocks are.
    /// Returns each event's id, type and the tracking time of its touch.
    fn write_passing_drill_bundle(directory: &Path) -> Vec<(String, &'static str, i64)> {
        let frame_count = touch_frame(TOUCHES - 1) + 100;
        let shirts = 1..=7_u32;
        let standing = |home: bool, shirt: u32| -> (i64, i64) {
            RING.iter()
                .find(|(side, number, ..)| *side == home && *number == shirt)
                .map_or(
                    (
                        if home { -3_000 } else { 3_000 },
                        shirt as i64 * 500 - 2_000,
                    ),
                    |(_, _, x, y)| (*x, *y),
                )
        };

        let mut tracking = String::new();
        for frame in 0..frame_count {
            let next = (0..TOUCHES)
                .position(|touch| touch_frame(touch) > frame)
                .unwrap_or(TOUCHES);
            let spot = |touch: usize| (RING[touch % 4].2 as f64, RING[touch % 4].3 as f64);
            let ball = if next == 0 {
                spot(0)
            } else if next == TOUCHES {
                spot(TOUCHES - 1)
            } else {
                let (from, to) = (spot(next - 1), spot(next));
                let share = (frame - touch_frame(next - 1)) as f64 / 50.0;
                (
                    from.0 + (to.0 - from.0) * share,
                    from.1 + (to.1 - from.1) * share,
                )
            };
            write!(tracking, "{}:", FIRST_FRAME + frame).unwrap();
            for home in [true, false] {
                for shirt in shirts.clone() {
                    let (x, y) = standing(home, shirt);
                    write!(tracking, "{},0,{shirt},{x},{y},0;", u8::from(home)).unwrap();
                }
            }
            writeln!(tracking, ":{:.0},{:.0},10,0,Home,Alive;", ball.0, ball.1).unwrap();
        }
        std::fs::write(directory.join("tracking_drill.dat"), tracking).unwrap();

        // Opta prefixes a player id with `p` where TRACAB has the bare number;
        // that is the one form the import links without asking.
        let player_id = |home: bool, shirt: u32| if home { 100 + shirt } else { 200 + shirt };
        let roster = |home: bool, each: &dyn Fn(u32, u32) -> String| -> String {
            shirts
                .clone()
                .map(|shirt| each(shirt, player_id(home, shirt)))
                .collect::<Vec<_>>()
                .join("\n")
        };
        let tracking_players = |home: bool| {
            roster(home, &|shirt, id| {
                format!(
                    "<Player><PlayerId>{id}</PlayerId><JerseyNo>{shirt}</JerseyNo>\
                     <FirstName>Player</FirstName><LastName>{id}</LastName></Player>"
                )
            })
        };
        std::fs::write(
            directory.join("metadata_drill.xml"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<root>
  <match iId="drill-001" iFrameRateFps="25" fPitchXSizeMeters="105" fPitchYSizeMeters="68">
    <HomeTeam><TeamId>tracking-home</TeamId><LongName>Drill Home</LongName>
{}
    </HomeTeam>
    <AwayTeam><TeamId>tracking-away</TeamId><LongName>Drill Away</LongName>
{}
    </AwayTeam>
    <period iId="1" iStartFrame="{FIRST_FRAME}" iEndFrame="{}"/>
  </match>
</root>
"#,
                tracking_players(true),
                tracking_players(false),
                FIRST_FRAME + frame_count - 1,
            ),
        )
        .unwrap();

        let line_up = |home: bool| {
            let team = if home { "opta-home" } else { "opta-away" };
            roster(home, &|shirt, id| {
                format!(
                    r#"<MatchPlayer PlayerRef="p{id}" TeamRef="{team}" ShirtNumber="{shirt}" Position="Midfielder" Status="Start"/>"#
                )
            })
        };
        let names = |home: bool| {
            roster(home, &|_, id| {
                format!(
                    r#"<Player uID="p{id}"><PersonName><First>Player</First><Last>{id}</Last></PersonName></Player>"#
                )
            })
        };
        std::fs::write(
            directory.join("F7_drill.xml"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<SoccerDocument uID="fdrill-001">
  <MatchData>
    <TeamData TeamRef="opta-home" Side="Home"><PlayerLineUp>
{}
    </PlayerLineUp></TeamData>
    <TeamData TeamRef="opta-away" Side="Away"><PlayerLineUp>
{}
    </PlayerLineUp></TeamData>
  </MatchData>
  <Team uID="opta-home"><Name>Drill Home</Name>
{}
  </Team>
  <Team uID="opta-away"><Name>Drill Away</Name>
{}
  </Team>
</SoccerDocument>
"#,
                line_up(true),
                line_up(false),
                names(true),
                names(false),
            ),
        )
        .unwrap();

        let mut events = Vec::new();
        let mut f24 = String::new();
        for touch in 0..TOUCHES - 1 {
            let (home, shirt, x, y) = RING[touch % 4];
            let (type_id, event_type) =
                [(1, "pass"), (12, "clearance"), (49, "recovery")][touch % 3];
            let touch_ms = touch_frame(touch) * FRAME_MS;
            let keyed_ms = (touch_ms - 700) / 1_000 * 1_000;
            let id = format!("{}", 5_000 + touch);
            writeln!(
                f24,
                r#"    <Event id="{id}" type_id="{type_id}" period_id="1" min="{}" sec="{}" team_id="opta-{}" player_id="{}" x="{:.1}" y="{:.1}" outcome="1"/>"#,
                keyed_ms / 60_000,
                keyed_ms % 60_000 / 1_000,
                if home { "home" } else { "away" },
                player_id(home, shirt),
                50.0 + x as f64 / 105.0,
                50.0 + y as f64 / 68.0,
            )
            .unwrap();
            events.push((id, event_type, touch_ms));
        }
        std::fs::write(
            directory.join("F24_drill.xml"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<Games>
  <Game id="drill-001" home_team_id="opta-home" away_team_id="opta-away"
        home_team_name="Drill Home" away_team_name="Drill Away"
        game_date_local="2026-01-01T12:00:00" game_date_local_offset="+00:00">
{f24}  </Game>
</Games>
"#
            ),
        )
        .unwrap();
        events
    }

    /// `(source id, type, sync method, tracking time of the linked frame)`.
    type StoredLink = (String, String, Option<String>, Option<i64>);

    /// The whole import, the way the command runs it, into a fresh project
    /// folder. Returns that folder, its database, the stored event links and
    /// the progress stages the import reported.
    fn import_bundle(source: &Path) -> (TempDir, DuckDb, Vec<StoredLink>, Vec<String>) {
        let project_root = tempdir().unwrap();
        let (database, stored, stages) = import_bundle_into(project_root.path(), source);
        (project_root, database, stored, stages)
    }

    fn test_project(project_dir: &Path) -> Project {
        Project {
            id: "project".to_string(),
            name: "Drill".to_string(),
            video_path: String::new(),
            project_dir: project_dir.to_string_lossy().into_owned(),
            scheme_path: None,
            sync_offset_ms: 0.0,
            drift_rate: 1.0,
            created_at: String::new(),
            updated_at: String::new(),
            last_video_time: 0.0,
            last_zoom: 0.0,
            author: None,
            description: None,
            keywords: None,
            tracking_epoch: 0.0,
        }
    }

    fn import_bundle_into(
        project_root: &Path,
        source: &Path,
    ) -> (DuckDb, Vec<StoredLink>, Vec<String>) {
        let project_dir = project_root.canonicalize().unwrap();
        let database = DuckDb::new();
        database
            .connect(project_dir.join("project-tracking.duckdb"))
            .unwrap();
        database.init_schema().unwrap();
        let stages = RefCell::new(Vec::new());
        let result = import_provider_bundle_blocking(
            &database,
            &ProviderImportCancellation::default(),
            &|progress| stages.borrow_mut().push(progress.stage),
            test_project(&project_dir),
            vec![source.to_string_lossy().into_owned()],
            Vec::new(),
            ProviderImportOverrides::default(),
        )
        .unwrap();
        assert!(result.imported);

        let stored = database
            .with_conn(|conn| {
                let mut statement = conn
                    .prepare(
                        "SELECT event.source_event_id, event.event_type, event.sync_method,
                                frame.period_time_ms
                           FROM provider_events AS event
                           LEFT JOIN provider_frame_metadata AS frame
                             ON frame.project_id = event.project_id
                            AND frame.dataset_id = event.dataset_id
                            AND frame.frame_id = event.frame_id
                          ORDER BY event.period_id, event.period_time_ms, event.source_event_id",
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                let rows = statement
                    .query_map([], |row| {
                        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                    })
                    .map_err(|error| AppError::Database(error.to_string()))?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|error| AppError::Database(error.to_string()))?;
                Ok(rows)
            })
            .unwrap();
        (database, stored, stages.into_inner())
    }

    /// Runs the real import on a bundle that is not in the repository and
    /// keeps the resulting project folder, so its database and exports can be
    /// checked against the source files by independent means.
    #[test]
    #[ignore = "needs DBP_IMPORT_BUNDLE=<bundle dir> and DBP_IMPORT_PROJECT=<empty dir>"]
    fn import_a_local_bundle_into_a_kept_folder() {
        let (Some(bundle), Some(project)) = (
            std::env::var_os("DBP_IMPORT_BUNDLE"),
            std::env::var_os("DBP_IMPORT_PROJECT"),
        ) else {
            return;
        };
        let project = Path::new(&project);
        std::fs::create_dir_all(project).unwrap();
        assert!(
            std::fs::read_dir(project).unwrap().next().is_none(),
            "{} is not empty",
            project.display()
        );
        let started = std::time::Instant::now();
        let (_database, stored, _) = import_bundle_into(project, Path::new(&bundle));
        let mut methods = std::collections::BTreeMap::<(String, String), usize>::new();
        for (_, event_type, method, _) in &stored {
            *methods
                .entry((event_type.clone(), method.clone().unwrap_or_default()))
                .or_default() += 1;
        }
        eprintln!(
            "imported {} events in {:.1} s: {methods:?}",
            stored.len(),
            started.elapsed().as_secs_f64()
        );
    }

    /// The trajectory step is one call in the middle of the import; this is
    /// what notices if that call goes missing or starts writing other rows.
    #[test]
    fn an_f24_tracab_import_gives_clearances_and_recoveries_their_frames() {
        let source = tempdir().unwrap();
        let events = write_passing_drill_bundle(source.path());
        let (project, _database, stored, stages) = import_bundle(source.path());
        assert!(stages.iter().any(|stage| stage == "synchronize"));
        assert_eq!(stored.len(), events.len());

        let mut trajectory_links = 0;
        for (source_id, event_type, method, linked_ms) in &stored {
            let (_, expected_type, touch_ms) = events
                .iter()
                .find(|(id, ..)| id == source_id)
                .unwrap_or_else(|| panic!("unexpected event {source_id}"));
            assert_eq!(event_type, expected_type);
            match (event_type.as_str(), method.as_deref()) {
                ("pass", Some(method)) => {
                    assert_eq!(method, "databallpy_nw_stable_v1", "{source_id}");
                }
                ("pass", None) => {}
                ("clearance" | "recovery", Some(method)) => {
                    assert_eq!(method, "databallpro_v1", "{source_id}");
                    let linked_ms = linked_ms.expect("a linked event names a stored frame");
                    assert!(
                        (linked_ms - touch_ms).abs() <= FRAME_MS,
                        "{source_id}: linked at {linked_ms} ms, touched at {touch_ms} ms"
                    );
                    trajectory_links += 1;
                }
                ("clearance" | "recovery", None) => {}
                other => panic!("{source_id}: unexpected {other:?}"),
            }
        }
        // Twenty of the thirty events are clearances or recoveries; the drill
        // is clean enough that nearly all of them must be linked.
        assert!(trajectory_links >= 18, "only {trajectory_links} linked");
        assert!(stored
            .iter()
            .any(|(_, event_type, method, _)| event_type == "pass" && method.is_some()));

        // The published event file leaves the method out; the manifest beside
        // it names both steps.
        let manifest: serde_json::Value = serde_json::from_reader(
            std::fs::File::open(project.path().join(EXPORT_MANIFEST_FILENAME)).unwrap(),
        )
        .unwrap();
        let methods = manifest["synchronization_methods"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["method"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(methods, ["databallpro_v1", "databallpy_nw_stable_v1"]);
    }

    /// Re-importing the exact same source files reuses the existing archive
    /// rather than writing a second `sources.zip`, moves that single archive
    /// into the active dataset directory, updates both import records to point
    /// at it, and prunes the now-empty replaced folder.
    #[test]
    fn a_reimport_with_identical_sources_reuses_the_archive_and_prunes_the_empty_folder() {
        let source = tempdir().unwrap();
        write_passing_drill_bundle(source.path());
        let project = tempdir().unwrap();
        let (database, _, _) = import_bundle_into(project.path(), source.path());
        let first = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();
        let first_zip_bytes = std::fs::read(
            project
                .path()
                .join("provider-data")
                .join(&first)
                .join("sources.zip"),
        )
        .unwrap();
        drop(database);

        let (database, _, _) = import_bundle_into(project.path(), source.path());
        let second = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();
        assert_ne!(first, second);

        let datasets = project.path().canonicalize().unwrap().join("provider-data");
        assert!(!datasets.join(&first).exists());
        assert!(datasets.join(&second).join("sources.zip").is_file());
        assert!(datasets.join(&second).join("exports").is_dir());
        assert_eq!(
            std::fs::read(datasets.join(&second).join("sources.zip")).unwrap(),
            first_zip_bytes
        );

        let records = database.list_provider_datasets("project").unwrap();
        let expected_rel = format!("provider-data/{second}/sources.zip");
        assert_eq!(records.len(), 2);
        for record in &records {
            assert_eq!(record.archive_path.as_deref(), Some(expected_rel.as_str()));
        }

        // The project-root copies are the new dataset's and stay readable.
        let published = std::fs::read_to_string(
            project
                .path()
                .join(crate::provider_export::TRACKING_EXPORT_FILENAME),
        )
        .unwrap();
        assert!(published.lines().count() > 1);
    }

    /// Re-importing a *different* source bundle drops the replaced dataset's
    /// derived CSVs while keeping its distinct `sources.zip` intact as its
    /// import record.
    #[test]
    fn a_reimport_with_different_sources_drops_replaced_exports_but_keeps_distinct_archive() {
        let source_a = tempdir().unwrap();
        write_passing_drill_bundle(source_a.path());
        let source_b = tempdir().unwrap();
        write_passing_drill_bundle(source_b.path());
        // Change one source file without changing its size, so the names and
        // sizes match and only the SHA-256 comparison tells the bundles apart.
        let f24_b = source_b.path().join("F24_drill.xml");
        let modified_f24 = std::fs::read_to_string(&f24_b)
            .unwrap()
            .replace("Drill Home", "Drill Hxme");
        std::fs::write(&f24_b, modified_f24).unwrap();

        let project = tempdir().unwrap();
        let (database, _, _) = import_bundle_into(project.path(), source_a.path());
        let first = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();
        drop(database);

        let (database, _, _) = import_bundle_into(project.path(), source_b.path());
        let second = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();
        assert_ne!(first, second);

        let datasets = project.path().canonicalize().unwrap().join("provider-data");
        assert!(datasets.join(&first).join("sources.zip").is_file());
        assert!(!datasets.join(&first).join("exports").exists());
        assert!(datasets.join(&second).join("sources.zip").is_file());
        assert!(datasets.join(&second).join("exports").is_dir());
    }

    fn copy_dir(from: &Path, to: &Path) {
        std::fs::create_dir_all(to).unwrap();
        for entry in std::fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            let target = to.join(entry.file_name());
            if entry.file_type().unwrap().is_dir() {
                copy_dir(&entry.path(), &target);
            } else {
                std::fs::copy(entry.path(), target).unwrap();
            }
        }
    }

    /// Rows written before archive paths were stored relative hold absolute
    /// paths, so in a copied project they still name the original folder's
    /// archive. A re-import there reuses and keeps the copy's own archive: it
    /// never points the copy at the original, nor deletes the copy's archive as
    /// a duplicate of it.
    #[test]
    fn a_reimport_in_a_copied_project_keeps_its_own_archive_not_the_originals() {
        let source = tempdir().unwrap();
        write_passing_drill_bundle(source.path());
        let original = tempdir().unwrap();
        let original_dir = original.path().canonicalize().unwrap();
        let (database, _, _) = import_bundle_into(&original_dir, source.path());
        let first = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();
        let original_zip = original_dir
            .join("provider-data")
            .join(&first)
            .join("sources.zip");
        database
            .update_provider_dataset_archive_path(
                "project",
                &first,
                &original_zip.to_string_lossy(),
            )
            .unwrap();
        drop(database);
        let original_bytes = std::fs::read(&original_zip).unwrap();

        let copy = tempdir().unwrap();
        let copy_dir_path = copy.path().canonicalize().unwrap().join("Copy");
        copy_dir(&original_dir, &copy_dir_path);
        let (database, _, _) = import_bundle_into(&copy_dir_path, source.path());
        let second = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();

        let copied_datasets = copy_dir_path.join("provider-data");
        assert_eq!(
            std::fs::read(copied_datasets.join(&second).join("sources.zip")).unwrap(),
            original_bytes
        );
        assert!(!copied_datasets.join(&first).exists());
        let expected_rel = format!("provider-data/{second}/sources.zip");
        let records = database.list_provider_datasets("project").unwrap();
        assert_eq!(records.len(), 2);
        for record in &records {
            assert_eq!(record.archive_path.as_deref(), Some(expected_rel.as_str()));
        }

        // The original project is left exactly as it was.
        assert_eq!(std::fs::read(&original_zip).unwrap(), original_bytes);
        assert!(original_dir
            .join("provider-data")
            .join(&first)
            .join("exports")
            .is_dir());
    }

    /// A re-import cleans up legacy duplicate archives (even folders holding
    /// `.DS_Store`), abandoned `staging` rows and their DuckDB frames, and
    /// unregistered orphan UUID directories without a readable archive — while
    /// sparing an import currently running in `ProviderImportCancellation`, an
    /// unregistered folder whose archive is intact, and any non-UUID folder.
    #[test]
    fn a_reimport_cleans_up_stale_staging_orphaned_dirs_and_legacy_duplicate_archives() {
        let source = tempdir().unwrap();
        write_passing_drill_bundle(source.path());
        let project = tempdir().unwrap();
        let project_dir = project.path().canonicalize().unwrap();

        let (database, _, _) = import_bundle_into(&project_dir, source.path());
        let first = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();
        let first_record = database
            .list_provider_datasets("project")
            .unwrap()
            .into_iter()
            .find(|record| record.dataset_id == first)
            .unwrap();
        let datasets_dir = project_dir.join("provider-data");
        let first_zip = datasets_dir.join(&first).join("sources.zip");

        // 1. Legacy superseded dataset with a duplicate sources.zip, exports/, and .DS_Store.
        let legacy_superseded = uuid::Uuid::new_v4().to_string();
        let legacy_dir = datasets_dir.join(&legacy_superseded);
        std::fs::create_dir_all(legacy_dir.join("exports")).unwrap();
        std::fs::copy(&first_zip, legacy_dir.join("sources.zip")).unwrap();
        std::fs::write(
            legacy_dir.join("exports").join("tracking_data.csv"),
            "old\n",
        )
        .unwrap();
        std::fs::write(legacy_dir.join(".DS_Store"), b"finder").unwrap();
        database
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO provider_datasets
                        (project_id, dataset_id, format, semantic_profile, match_id,
                         frame_rate, archive_path, manifest_json, status, is_active)
                     VALUES ('project', ?, 'opta_f24_tracab_25', 'databallpro', 'drill-001',
                             25.0, ?, ?, 'superseded', FALSE)",
                    duckdb::params![
                        legacy_superseded,
                        legacy_dir.join("sources.zip").to_string_lossy().to_string(),
                        first_record.manifest_json
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
                Ok(())
            })
            .unwrap();

        // 2. Stale staging dataset from an interrupted session (with DB rows + files).
        let stale_staging = uuid::Uuid::new_v4().to_string();
        let stale_dir = datasets_dir.join(&stale_staging);
        std::fs::create_dir_all(stale_dir.join("exports")).unwrap();
        std::fs::copy(&first_zip, stale_dir.join("sources.zip")).unwrap();
        database
            .begin_provider_dataset(crate::db::NewProviderDataset {
                project_id: "project",
                dataset_id: &stale_staging,
                kind: crate::models::ProviderBundleKind::OptaF24Tracab25,
                match_id: Some("drill-001"),
                frame_rate: 25.0,
                archive_path: &stale_dir.join("sources.zip").to_string_lossy(),
                manifest_json: &first_record.manifest_json,
            })
            .unwrap();
        database
            .append_provider_frames(
                "project",
                &stale_staging,
                &[crate::models::ProviderFrameSample {
                    frame_id: 0,
                    provider_frame_id: "0".to_string(),
                    timestamp_ms: 0,
                    absolute_timestamp_ms: None,
                    period_id: 1,
                    period_time_ms: 0,
                    ball_status: None,
                    ball_possession: None,
                    is_gap_fill: false,
                    players: vec![crate::models::ProviderPlayerSample {
                        player_id: "p1".to_string(),
                        team_id: "home".to_string(),
                        jersey: Some(1),
                        is_goalkeeper: false,
                        x: 0.0,
                        y: 0.0,
                    }],
                    ball: None,
                }],
            )
            .unwrap();

        // 3. In-flight staging dataset registered in ProviderImportCancellation.
        let in_flight = uuid::Uuid::new_v4().to_string();
        let in_flight_dir = datasets_dir.join(&in_flight);
        std::fs::create_dir_all(&in_flight_dir).unwrap();
        std::fs::write(in_flight_dir.join("sources.zip"), b"writing").unwrap();
        database
            .begin_provider_dataset(crate::db::NewProviderDataset {
                project_id: "project",
                dataset_id: &in_flight,
                kind: crate::models::ProviderBundleKind::OptaF24Tracab25,
                match_id: Some("drill-001"),
                frame_rate: 25.0,
                archive_path: &in_flight_dir.join("sources.zip").to_string_lossy(),
                manifest_json: "{}",
            })
            .unwrap();
        let cancellation = ProviderImportCancellation::default();
        cancellation.start(&in_flight).unwrap();

        // 4. Unregistered orphan UUID dir (crash before begin_provider_dataset).
        let orphan_uuid = uuid::Uuid::new_v4().to_string();
        let orphan_dir = datasets_dir.join(&orphan_uuid);
        std::fs::create_dir_all(&orphan_dir).unwrap();
        std::fs::write(orphan_dir.join("sources.zip"), b"PK\x03\x04partial").unwrap();

        // 4b. Unregistered UUID dir whose archive is intact (its row was lost):
        // possibly the only copy of that import, so it is kept.
        let intact_orphan_dir = datasets_dir.join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&intact_orphan_dir).unwrap();
        std::fs::copy(&first_zip, intact_orphan_dir.join("sources.zip")).unwrap();

        // 5. Unrelated non-UUID folder must never be touched.
        let custom_dir = datasets_dir.join("custom-notes");
        std::fs::create_dir_all(&custom_dir).unwrap();
        std::fs::write(custom_dir.join("readme.txt"), "keep").unwrap();

        // Re-import while `in_flight` is still registered.
        let result = import_provider_bundle_blocking(
            &database,
            &cancellation,
            &|_| {},
            test_project(&project_dir),
            vec![source.path().to_string_lossy().into_owned()],
            Vec::new(),
            ProviderImportOverrides::default(),
        )
        .unwrap();
        assert!(result.imported);

        // Stale staging (DB + disk), orphan UUID dir, and superseded exports are gone.
        assert!(!stale_dir.exists());
        assert!(!orphan_dir.exists());
        assert!(!legacy_dir.join("exports").exists());
        let stale_frames: i64 = database
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM provider_tracking_frames WHERE dataset_id = ?",
                    [&stale_staging],
                    |row| row.get(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))
            })
            .unwrap();
        assert_eq!(stale_frames, 0);
        assert!(!database
            .all_provider_dataset_ids()
            .unwrap()
            .contains(&stale_staging));

        // The in-flight import and non-UUID folder both survived untouched.
        assert!(in_flight_dir.is_dir());
        assert!(database
            .all_provider_dataset_ids()
            .unwrap()
            .contains(&in_flight));
        assert!(custom_dir.join("readme.txt").is_file());

        // Once the concurrent import finishes and is discarded/abandoned, the next
        // re-import collapses all identical archives into the single active folder
        // and prunes the legacy `.DS_Store`-only superseded folder.
        cancellation.finish(&in_flight);
        let result = import_provider_bundle_blocking(
            &database,
            &cancellation,
            &|_| {},
            test_project(&project_dir),
            vec![source.path().to_string_lossy().into_owned()],
            Vec::new(),
            ProviderImportOverrides::default(),
        )
        .unwrap();
        assert!(result.imported);
        let third = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();

        assert!(!legacy_dir.exists());
        assert!(!datasets_dir.join(&first).exists());
        assert!(!in_flight_dir.exists());
        assert!(datasets_dir.join(&third).join("sources.zip").is_file());
        assert!(datasets_dir.join(&third).join("exports").is_dir());
        assert!(custom_dir.join("readme.txt").is_file());
        assert!(intact_orphan_dir.join("sources.zip").is_file());

        let expected_rel = format!("provider-data/{third}/sources.zip");
        for record in database.list_provider_datasets("project").unwrap() {
            assert_eq!(record.archive_path.as_deref(), Some(expected_rel.as_str()));
        }
    }

    /// Cancelling a re-import — while its sources are still being archived, or
    /// once it has reused the active dataset's `sources.zip` — must leave the
    /// active dataset's archive and exports completely intact.
    #[test]
    fn a_cancelled_reimport_of_identical_sources_leaves_the_active_archive_intact() {
        let source = tempdir().unwrap();
        write_passing_drill_bundle(source.path());
        let project = tempdir().unwrap();
        let project_dir = project.path().canonicalize().unwrap();

        let (database, _, _) = import_bundle_into(&project_dir, source.path());
        let first = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();
        let datasets_dir = project_dir.join("provider-data");
        let first_zip = datasets_dir.join(&first).join("sources.zip");
        let original_bytes = std::fs::read(&first_zip).unwrap();

        for (stage, completed) in [("events", 0), ("archive", 1)] {
            let cancellation = ProviderImportCancellation::default();
            let outcome = import_provider_bundle_blocking(
                &database,
                &cancellation,
                &|progress| {
                    if progress.stage == stage && progress.completed == completed {
                        let _ = cancellation.cancel(&progress.dataset_id);
                    }
                },
                test_project(&project_dir),
                vec![source.path().to_string_lossy().into_owned()],
                Vec::new(),
                ProviderImportOverrides::default(),
            );
            assert!(matches!(outcome, Err(AppError::Cancelled(_))));
            assert_eq!(
                database
                    .active_provider_dataset_id("project")
                    .unwrap()
                    .as_deref(),
                Some(first.as_str())
            );
            assert_eq!(std::fs::read(&first_zip).unwrap(), original_bytes);
            assert!(datasets_dir.join(&first).join("exports").is_dir());
            // No leftover UUID directory from the cancelled attempt.
            let dirs: Vec<_> = std::fs::read_dir(&datasets_dir)
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            assert_eq!(dirs, vec![first.clone()]);
        }
    }

    /// A tracking file that lists one player twice in a frame is refused before
    /// quality or synchronization count that player twice, and the project
    /// keeps the data it had.
    #[test]
    fn a_source_with_a_player_twice_in_one_frame_leaves_the_active_dataset() {
        let source = tempdir().unwrap();
        write_passing_drill_bundle(source.path());
        let project = tempdir().unwrap();
        let project_dir = project.path().canonicalize().unwrap();
        let (database, _, _) = import_bundle_into(&project_dir, source.path());
        let active = database.active_provider_dataset_id("project").unwrap();
        assert!(active.is_some());

        let tracking = source.path().join("tracking_drill.dat");
        let text = std::fs::read_to_string(&tracking).unwrap();
        let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
        let (frame, rest) = lines[10].split_once(':').unwrap();
        let (player, _) = rest.split_once(';').unwrap();
        let frame = frame.to_string();
        lines[10] = format!("{frame}:{player};{rest}");
        std::fs::write(&tracking, lines.join("\n")).unwrap();

        let stages = RefCell::new(Vec::new());
        let error = import_provider_bundle_blocking(
            &database,
            &ProviderImportCancellation::default(),
            &|progress| stages.borrow_mut().push(progress.stage),
            test_project(&project_dir),
            vec![source.path().to_string_lossy().into_owned()],
            Vec::new(),
            ProviderImportOverrides::default(),
        )
        .unwrap_err();

        assert!(matches!(error, AppError::Validation(_)), "{error:?}");
        assert!(
            error
                .to_string()
                .ends_with(&format!("more than once in frame {frame}")),
            "{error}"
        );
        assert!(!stages.borrow().iter().any(|stage| stage == "synchronize"));
        assert_eq!(
            database.active_provider_dataset_id("project").unwrap(),
            active
        );
        let staged: i64 = database
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM provider_tracking_frames WHERE dataset_id <> ?",
                    [active.unwrap()],
                    |row| row.get(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))
            })
            .unwrap();
        assert_eq!(staged, 0);
    }

    /// The archive is written beside the import, so its error arrives after
    /// the rows are staged. It must still keep the dataset from going live.
    #[test]
    fn an_import_whose_sources_cannot_be_archived_never_becomes_active() {
        let source = tempdir().unwrap();
        let csv = source.path().join("tracking.csv");
        let mut rows = "frame,timestamp,home_1_x,home_1_y,away_1_x,away_1_y\n".to_string();
        for frame in 0..50 {
            let seconds = f64::from(frame) * 0.04;
            writeln!(rows, "{frame},{seconds:.2},-10.0,1.0,10.0,2.0").unwrap();
        }
        std::fs::write(&csv, rows).unwrap();
        let project = tempdir().unwrap();
        let project_dir = project.path().canonicalize().unwrap();
        let database = DuckDb::new();
        database
            .connect(project_dir.join("project-tracking.duckdb"))
            .unwrap();
        database.init_schema().unwrap();
        let import = || {
            import_provider_bundle_blocking(
                &database,
                &ProviderImportCancellation::default(),
                &|_| {},
                test_project(&project_dir),
                vec![csv.to_string_lossy().into_owned()],
                Vec::new(),
                ProviderImportOverrides::default(),
            )
        };

        // A file where the archive folder belongs makes archiving fail.
        std::fs::write(project_dir.join("provider-data"), "").unwrap();
        assert!(matches!(import(), Err(AppError::Io(_))));
        assert_eq!(
            database.active_provider_dataset_id("project").unwrap(),
            None
        );
        assert!(database.all_provider_dataset_ids().unwrap().is_empty());

        // The same import succeeds once the folder can be made, and its record
        // names the archive and lists the source.
        std::fs::remove_file(project_dir.join("provider-data")).unwrap();
        assert!(import().unwrap().imported);
        let records = database.list_provider_datasets("project").unwrap();
        assert_eq!(records.len(), 1);
        let stored = records[0].archive_path.as_deref().unwrap();
        assert!(project_dir.join(stored).is_file());
        let fingerprint = super::provider_bundle_fingerprint(&records[0].manifest_json).unwrap();
        assert_eq!(fingerprint.len(), 1);
        assert_eq!(fingerprint[0].0, "tracking.csv");
    }

    /// Match XML + TGV keeps its direct period-clock links for every event
    /// type; the trajectory step is not part of that import.
    #[test]
    fn a_tgv_import_is_linked_by_the_period_clock_alone() {
        let fixture =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/provider/match_tgv");
        let source = tempdir().unwrap();
        // Real Match XML is UTF-16; the fixture is kept as readable text.
        let xml = std::fs::read_to_string(fixture.join("Match_fixture.xml.template")).unwrap();
        let mut bytes = vec![0xff, 0xfe];
        bytes.extend(xml.encode_utf16().flat_map(u16::to_le_bytes));
        std::fs::write(source.path().join("Match_fixture.xml"), bytes).unwrap();
        std::fs::copy(
            fixture.join("tracking_tgv_10fps_fixture.txt"),
            source.path().join("tracking_tgv_10fps_fixture.txt"),
        )
        .unwrap();

        let (_project, _database, stored, _) = import_bundle(source.path());
        let methods: Vec<&str> = stored
            .iter()
            .filter_map(|(.., method, _)| method.as_deref())
            .collect();
        assert!(!methods.is_empty(), "{stored:?}");
        assert!(
            methods
                .iter()
                .all(|method| *method == "tgv_period_clock_direct_100ms"),
            "{stored:?}"
        );
    }

    #[test]
    fn cancellation_is_scoped_to_an_active_import_and_cleared_on_finish() {
        let cancellation = ProviderImportCancellation::default();

        assert!(!cancellation.cancel("missing").unwrap());
        // The flag an import is handed is the one a cancel reaches, so a step
        // that only watches the flag stops as well.
        let cancelled_a = cancellation.start("dataset-a").unwrap();
        let cancelled_b = cancellation.start("dataset-b").unwrap();
        assert!(!cancelled_a.load(Ordering::Relaxed));
        assert!(cancellation.cancel("dataset-a").unwrap());
        assert!(cancelled_a.load(Ordering::Relaxed));
        assert!(!cancelled_b.load(Ordering::Relaxed));
        assert!(cancellation.check("dataset-a").is_err());
        assert!(cancellation.check("dataset-b").is_ok());

        cancellation.finish("dataset-a");
        assert!(cancellation.check("dataset-a").is_ok());
        assert!(!cancellation.cancel("dataset-a").unwrap());
        assert!(cancellation.cancel("dataset-b").unwrap());
        cancellation.finish("dataset-b");

        cancellation.start("dataset-c").unwrap();
        cancellation.prepare_activation("dataset-c").unwrap();
        assert!(!cancellation.cancel("dataset-c").unwrap());
    }

    #[test]
    fn cancellation_and_activation_have_one_atomic_winner() {
        for iteration in 0..100 {
            let cancellation = Arc::new(ProviderImportCancellation::default());
            let dataset_id = format!("dataset-{iteration}");
            cancellation.start(&dataset_id).unwrap();
            let barrier = Arc::new(Barrier::new(3));

            let cancel_state = Arc::clone(&cancellation);
            let cancel_barrier = Arc::clone(&barrier);
            let cancel_id = dataset_id.clone();
            let cancel = std::thread::spawn(move || {
                cancel_barrier.wait();
                cancel_state.cancel(&cancel_id).unwrap()
            });

            let activate_state = Arc::clone(&cancellation);
            let activate_barrier = Arc::clone(&barrier);
            let activate_id = dataset_id.clone();
            let activate = std::thread::spawn(move || {
                activate_barrier.wait();
                activate_state.prepare_activation(&activate_id).is_ok()
            });

            barrier.wait();
            let cancel_won = cancel.join().unwrap();
            let activation_won = activate.join().unwrap();
            assert_ne!(
                cancel_won, activation_won,
                "exactly one transition must win for {dataset_id}"
            );
            cancellation.finish(&dataset_id);
        }
    }
}
