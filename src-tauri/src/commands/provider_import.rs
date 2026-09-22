use crate::db::{DuckDb, NewProviderDataset};
use crate::error::{AppError, AppResult};
use crate::models::{
    Project, ProviderBundleKind, ProviderBundlePreflight, ProviderIdentityResolution,
    ProviderImportOverrides, ProviderImportProgress, ProviderImportResult,
};
use crate::parsers::provider::{
    apply_provider_identity_resolutions, archive_provider_bundle, detect_provider_bundle,
    merge_provider_game_identities, parse_provider_events, parse_provider_metadata,
    provider_identity_candidates, stream_provider_tracking,
};
use crate::provider_export::{materialize_provider_csvs, publish_provider_exports};
use crate::utils::path::validate_path;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State, Window};
use uuid::Uuid;

#[derive(Default)]
pub struct ProviderImportCancellation {
    imports: Mutex<HashMap<String, ProviderImportState>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProviderImportState {
    Active,
    Cancelled,
}

impl ProviderImportCancellation {
    fn start(&self, dataset_id: &str) -> AppResult<()> {
        self.imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?
            .insert(dataset_id.to_string(), ProviderImportState::Active);
        Ok(())
    }

    fn cancel(&self, dataset_id: &str) -> AppResult<bool> {
        let mut imports = self
            .imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?;
        match imports.get_mut(dataset_id) {
            Some(state) => {
                *state = ProviderImportState::Cancelled;
                Ok(true)
            }
            None => Ok(false),
        }
    }

    fn check(&self, dataset_id: &str) -> AppResult<()> {
        let imports = self
            .imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?;
        if imports.get(dataset_id) == Some(&ProviderImportState::Cancelled) {
            Err(AppError::Cancelled(format!(
                "Provider import {dataset_id} was cancelled"
            )))
        } else {
            Ok(())
        }
    }

    fn prepare_activation(&self, dataset_id: &str) -> AppResult<()> {
        let mut imports = self
            .imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?;
        match imports.get(dataset_id) {
            Some(ProviderImportState::Cancelled) => Err(AppError::Cancelled(format!(
                "Provider import {dataset_id} was cancelled"
            ))),
            Some(ProviderImportState::Active) => {
                imports.remove(dataset_id);
                Ok(())
            }
            None => Err(AppError::Internal(format!(
                "Provider import {dataset_id} is not active"
            ))),
        }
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

fn emit_progress(
    window: &Window,
    dataset_id: &str,
    stage: &str,
    completed: u64,
    total: Option<u64>,
    message: &str,
) {
    let _ = window.emit(
        "provider-import-progress",
        ProviderImportProgress {
            dataset_id: dataset_id.to_string(),
            stage: stage.to_string(),
            completed,
            total,
            message: message.to_string(),
        },
    );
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
            window,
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
    window: Window,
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
    cancellation.start(&dataset_id)?;

    let result = (|| -> AppResult<ProviderImportResult> {
        emit_progress(
            &window,
            &dataset_id,
            "discover",
            1,
            Some(1),
            "Provider bundle detected",
        );
        cancellation.check(&dataset_id)?;
        emit_progress(
            &window,
            &dataset_id,
            "archive",
            0,
            None,
            "Archiving original provider files",
        );
        let manifest_json = archive_provider_bundle(&bundle, &archive_path)?;
        cancellation.check(&dataset_id)?;
        emit_progress(
            &window,
            &dataset_id,
            "archive",
            1,
            Some(1),
            "Original provider files archived",
        );

        project_db.begin_provider_dataset(NewProviderDataset {
            project_id: &project.id,
            dataset_id: &dataset_id,
            kind: bundle.kind,
            match_id: bundle.preflight.match_id.as_deref(),
            frame_rate: bundle.preflight.frame_rate,
            archive_path: &archive_path.to_string_lossy(),
            manifest_json: &manifest_json,
        })?;
        cancellation.check(&dataset_id)?;

        let mut parsed_metadata = parse_provider_metadata(&bundle)?;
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
            &window,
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
            &window,
            &dataset_id,
            "events",
            parsed_events.raw.len() as u64,
            Some(parsed_events.raw.len() as u64),
            "Provider events normalized",
        );

        emit_progress(
            &window,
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
                &window,
                &dataset_id,
                "tracking",
                emitted_frames,
                None,
                "Streaming provider tracking",
            );
            Ok(())
        })?;
        cancellation.check(&dataset_id)?;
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
            &window,
            &dataset_id,
            "synchronize",
            0,
            None,
            "Synchronizing events and tracking",
        );
        cancellation.check(&dataset_id)?;
        if !parsed_events.canonical.is_empty() && synchronization_allowed {
            match bundle.kind {
                ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => {
                    project_db.synchronize_tgv_events_by_period_clock(&project.id, &dataset_id)?;
                }
                ProviderBundleKind::OptaF24Tracab25 => {
                    project_db
                        .synchronize_f24_tracab_events_needleman_wunsch(&project.id, &dataset_id)?;
                }
                ProviderBundleKind::CanonicalCsv => {}
            }
        }
        cancellation.check(&dataset_id)?;

        let materialized = if bundle.kind == ProviderBundleKind::CanonicalCsv {
            None
        } else {
            emit_progress(
                &window,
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
                &window,
                &dataset_id,
                "convert",
                2,
                Some(2),
                "Provider CSV conversion complete",
            );
            Some(materialized)
        };

        emit_progress(
            &window,
            &dataset_id,
            "validate",
            0,
            None,
            "Validating staged provider dataset",
        );
        cancellation.prepare_activation(&dataset_id)?;
        let mut warnings = bundle.preflight.warnings.clone();
        if let Some(quality) = quality {
            warnings.extend(quality.warnings);
        }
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
            &window,
            &dataset_id,
            "activate",
            1,
            Some(1),
            "Provider dataset activated",
        );
        let exports = if let Some(materialized) = materialized.as_ref() {
            emit_progress(
                &window,
                &dataset_id,
                "publish",
                0,
                Some(2),
                "Publishing converted CSV files",
            );
            match publish_provider_exports(&project_dir, materialized) {
                Ok(files) => {
                    emit_progress(
                        &window,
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
        Ok(ProviderImportResult {
            imported: true,
            diagnostics,
            exports,
        })
    })();

    if result.is_err() {
        project_db.discard_provider_dataset(&project.id, &dataset_id);
        if let Err(error) = std::fs::remove_dir_all(&dataset_dir) {
            log::warn!(
                "Could not remove failed provider archive {}: {error}",
                dataset_dir.display()
            );
        }
    }
    cancellation.finish(&dataset_id);
    result
}

#[cfg(test)]
mod tests {
    use super::ProviderImportCancellation;
    use std::sync::{Arc, Barrier};

    #[test]
    fn cancellation_is_scoped_to_an_active_import_and_cleared_on_finish() {
        let cancellation = ProviderImportCancellation::default();

        assert!(!cancellation.cancel("missing").unwrap());
        cancellation.start("dataset-a").unwrap();
        cancellation.start("dataset-b").unwrap();
        assert!(cancellation.cancel("dataset-a").unwrap());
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
