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
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State, Window};
use uuid::Uuid;

#[derive(Default)]
pub struct ProviderImportCancellation {
    /// One flag per running import, set when that import is cancelled. The
    /// import holds the same flag, so a step that runs for a while can watch
    /// it without coming back here.
    imports: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl ProviderImportCancellation {
    fn start(&self, dataset_id: &str) -> AppResult<Arc<AtomicBool>> {
        let cancelled = Arc::new(AtomicBool::new(false));
        self.imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?
            .insert(dataset_id.to_string(), Arc::clone(&cancelled));
        Ok(cancelled)
    }

    fn cancel(&self, dataset_id: &str) -> AppResult<bool> {
        let imports = self
            .imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?;
        match imports.get(dataset_id) {
            Some(cancelled) => {
                cancelled.store(true, Ordering::Relaxed);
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
        if imports
            .get(dataset_id)
            .is_some_and(|cancelled| cancelled.load(Ordering::Relaxed))
        {
            Err(AppError::Cancelled(format!(
                "Provider import {dataset_id} was cancelled"
            )))
        } else {
            Ok(())
        }
    }

    /// Cancellation and activation are decided under the one lock, so exactly
    /// one of them wins: past this point the import can no longer be cancelled.
    fn prepare_activation(&self, dataset_id: &str) -> AppResult<()> {
        let mut imports = self
            .imports
            .lock()
            .map_err(|_| AppError::Internal("Provider import state lock poisoned".to_string()))?;
        match imports
            .get(dataset_id)
            .map(|cancelled| cancelled.load(Ordering::Relaxed))
        {
            Some(true) => Err(AppError::Cancelled(format!(
                "Provider import {dataset_id} was cancelled"
            ))),
            Some(false) => {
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

    let result = (|| -> AppResult<ProviderImportResult> {
        emit_progress(
            progress,
            &dataset_id,
            "discover",
            1,
            Some(1),
            "Provider bundle detected",
        );
        cancellation.check(&dataset_id)?;
        emit_progress(
            progress,
            &dataset_id,
            "archive",
            0,
            None,
            "Archiving original provider files",
        );
        let manifest_json = archive_provider_bundle(&bundle, &archive_path)?;
        cancellation.check(&dataset_id)?;
        emit_progress(
            progress,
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
        remove_superseded_exports(project_db, &project_dir, &project.id);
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

/// Delete the derived CSVs of every dataset a later import replaced.
///
/// Nothing reads them once another dataset is active, and the project-root
/// files are links to (or copies of) the active dataset's exports, so removing
/// these frees the space without touching anything published. The archived
/// source bytes stay: they are the import record. Best effort — the import has
/// already succeeded.
fn remove_superseded_exports(project_db: &DuckDb, project_dir: &Path, project_id: &str) {
    let superseded = match project_db.superseded_provider_dataset_ids(project_id) {
        Ok(ids) => ids,
        Err(error) => {
            log::warn!("Could not list replaced provider datasets: {error}");
            return;
        }
    };
    for dataset_id in superseded {
        let exports = project_dir
            .join("provider-data")
            .join(&dataset_id)
            .join("exports");
        if let Err(error) = std::fs::remove_dir_all(&exports) {
            if error.kind() != std::io::ErrorKind::NotFound {
                log::warn!(
                    "Could not remove replaced dataset exports {}: {error}",
                    exports.display()
                );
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
        let project = Project {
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
        };
        let stages = RefCell::new(Vec::new());
        let result = import_provider_bundle_blocking(
            &database,
            &ProviderImportCancellation::default(),
            &|progress| stages.borrow_mut().push(progress.stage),
            project,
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

    /// A replaced dataset keeps its import record — the archived source bytes —
    /// but not the CSVs derived from it: nothing reads them once a newer
    /// dataset is active, and on a full match they are tens of megabytes per
    /// re-import.
    #[test]
    fn a_reimport_drops_the_replaced_datasets_derived_csvs_but_keeps_its_archive() {
        let source = tempdir().unwrap();
        write_passing_drill_bundle(source.path());
        let project = tempdir().unwrap();
        let (database, _, _) = import_bundle_into(project.path(), source.path());
        let first = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();
        drop(database);
        let (database, _, _) = import_bundle_into(project.path(), source.path());
        let second = database
            .active_provider_dataset_id("project")
            .unwrap()
            .unwrap();
        assert_ne!(first, second);

        let datasets = project.path().canonicalize().unwrap().join("provider-data");
        assert!(datasets.join(&first).join("sources.zip").is_file());
        assert!(!datasets.join(&first).join("exports").exists());
        assert!(datasets.join(&second).join("exports").is_dir());
        // The project-root copies are the new dataset's and stay readable.
        let published = std::fs::read_to_string(
            project
                .path()
                .join(crate::provider_export::TRACKING_EXPORT_FILENAME),
        )
        .unwrap();
        assert!(published.lines().count() > 1);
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
