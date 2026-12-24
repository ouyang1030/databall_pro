//! Imports a FIFA coded timeline (`parsers::fifa_timeline`) as annotations of
//! coder `FIFA`, after the bundle's provider import, replacing the earlier
//! ones in one transaction.

use crate::commands::annotation::{
    annotation_from_row, broadcast_annotation_changed, project_database, restore_annotation_at,
    stored_clip_path, with_clip_location, ANNOTATION_COLUMNS,
};
use crate::commands::blocking;
use crate::commands::export::VideoClock;
use crate::commands::frame_index::cached_frame_index;
use crate::commands::project::require_target_project_id;
use crate::db::{DuckDb, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::models::{Annotation, FifaTimelineImport, FifaTimelineOptions, TeamSide};
use crate::parsers::fifa_timeline::{self, Placement, CODER_ID};
use crate::utils::path::{from_project_relative, validate_path};
use rusqlite::params;
use specta::specta;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

/// Largest timeline read: the preflight lists none larger.
const MAX_TIMELINE_BYTES: u64 = 8 * 1024 * 1024;

#[tauri::command]
#[specta]
pub async fn import_fifa_timeline(
    app: AppHandle,
    project_path: String,
    timeline_path: String,
    options: FifaTimelineOptions,
) -> AppResult<FifaTimelineImport> {
    blocking::run(app, move |app| {
        let (project_id, result) = import_blocking(
            &app.state::<DuckDb>(),
            &app.state::<SqliteDb>(),
            &project_path,
            &timeline_path,
            &options,
        )?;
        broadcast_annotation_changed(app, &project_path, &project_id);
        Ok(result)
    })
    .await
}

/// Removes `remove` and restores `restore` in one transaction: the undo and
/// redo of a timeline import.
#[tauri::command]
#[specta]
pub async fn replace_annotations(
    app: AppHandle,
    project_path: String,
    project_id: String,
    remove: Vec<String>,
    restore: Vec<Annotation>,
) -> AppResult<()> {
    blocking::run(app, move |app| {
        let project_root = validate_path(&project_path)?;
        app.state::<SqliteDb>()
            .with_conn_at(project_database(&project_root), |conn| {
                replace_at(
                    conn,
                    &project_root,
                    &project_path,
                    &project_id,
                    &remove,
                    &restore,
                )
            })?;
        broadcast_annotation_changed(app, &project_path, &project_id);
        Ok(())
    })
    .await
}

fn replace_at(
    conn: &rusqlite::Connection,
    project_root: &std::path::Path,
    project_path: &str,
    project_id: &str,
    remove: &[String],
    restore: &[Annotation],
) -> AppResult<()> {
    if require_target_project_id(conn, project_root)? != project_id {
        return Err(AppError::Validation(
            "Annotations belong to another project".into(),
        ));
    }
    let transaction = conn.unchecked_transaction()?;
    for id in remove {
        transaction.execute(
            "DELETE FROM annotations WHERE id = ?1 AND project_id = ?2",
            params![id, project_id],
        )?;
    }
    for annotation in restore {
        // Clip paths are stored relative to the project.
        let stored = Annotation {
            clip_path: annotation
                .clip_path
                .as_deref()
                .map(|clip_path| stored_clip_path(project_path, clip_path)),
            ..annotation.clone()
        };
        restore_annotation_at(&transaction, project_id, &stored)?;
    }
    transaction.commit()?;
    Ok(())
}

/// The project's `FIFA` annotations, as stored.
fn fifa_annotations(conn: &rusqlite::Connection, project_id: &str) -> AppResult<Vec<Annotation>> {
    let mut statement = conn.prepare(&format!(
        "SELECT {ANNOTATION_COLUMNS} FROM annotations
          WHERE project_id = ?1 AND coder_id = ?2
          ORDER BY start_frame, COALESCE(end_frame, start_frame), id"
    ))?;
    let annotations = statement
        .query_map(params![project_id, CODER_ID], annotation_from_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(annotations)
}

/// The player's video clock, and whether it comes from its cached frame index.
fn video_clock(
    project_root: &std::path::Path,
    video_path: &str,
    video_fps: f64,
) -> AppResult<(VideoClock, bool)> {
    let index = validate_path(&from_project_relative(project_root, video_path).to_string_lossy())
        .ok()
        .and_then(|source| cached_frame_index(project_root, &source));
    let frame_index = index.is_some();
    let clock = VideoClock::resolve(index, video_fps);
    if !(clock.fps().is_finite() && clock.fps() > 0.0) {
        return Err(AppError::Validation(
            "The video's frame rate is not known yet".into(),
        ));
    }
    Ok((clock, frame_index))
}

/// The import, and the project it wrote to.
fn import_blocking(
    duck: &DuckDb,
    sqlite: &SqliteDb,
    project_path: &str,
    timeline_path: &str,
    options: &FifaTimelineOptions,
) -> AppResult<(String, FifaTimelineImport)> {
    let project_root = validate_path(project_path)?;
    let timeline_path = validate_path(timeline_path)?;
    if std::fs::metadata(&timeline_path)?.len() > MAX_TIMELINE_BYTES {
        return Err(AppError::Validation(
            "The timeline is larger than 8 MB".into(),
        ));
    }
    let timeline = fifa_timeline::parse_timeline(&std::fs::read(&timeline_path)?)
        .ok_or_else(|| AppError::InvalidFormat("The file is not a FIFA timeline".into()))?;
    let database = project_database(&project_root);
    let (project_id, video_path, sync_offset_ms, drift_rate) =
        sqlite.with_conn_at(&database, |conn| {
            let project_id = require_target_project_id(conn, &project_root)?;
            let (video_path, sync_offset_ms, drift_rate) = conn.query_row(
                "SELECT video_path, sync_offset_ms, COALESCE(drift_rate, 1.0)
                   FROM projects WHERE id = ?1",
                [&project_id],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, f64>(1)?,
                        row.get::<_, f64>(2)?,
                    ))
                },
            )?;
            Ok((project_id, video_path, sync_offset_ms, drift_rate))
        })?;
    let video_path = video_path
        .filter(|path| !path.is_empty())
        .ok_or_else(|| AppError::Validation("The project has no video".into()))?;
    if !(drift_rate.is_finite() && drift_rate > 0.0) {
        return Err(AppError::Validation(
            "The project's drift rate must be positive".into(),
        ));
    }

    let data = duck.fifa_timeline_data(&project_id)?;
    let rows = fifa_timeline::player_rows(&timeline);
    let players = fifa_timeline::match_players(&rows, &data.roster);
    let filing = fifa_timeline::filing(&options.teams, &data.teams, &rows, &players, &data.roster)?;
    let plan = fifa_timeline::plan_annotations(&timeline, &options.kinds, &filing)?;
    let labels = rows
        .iter()
        .zip(&players)
        .filter_map(|(row, player)| Some((row, player.as_ref()?)))
        .flat_map(|(row, player)| row.times_ms.iter().map(|time| (player.clone(), *time)))
        .collect::<Vec<_>>();
    let estimate = fifa_timeline::estimate_clock(&labels, &data.events)?;
    log::info!(
        "FIFA timeline: clock {} ms from {} of {} player labels",
        estimate.offset_ms,
        estimate.matched,
        estimate.labels
    );
    let placement = Placement {
        clock_offset_ms: estimate.offset_ms,
        periods: data.periods,
        sync_offset_s: sync_offset_ms / 1000.0,
        drift_rate,
    };

    let (clock, frame_index) = video_clock(&project_root, &video_path, options.video_fps)?;
    let (placed, outside_video) = fifa_timeline::place_annotations(
        &plan.annotations,
        &placement,
        options.video_duration_s,
        |seconds| clock.frame_at_seconds(seconds),
    );

    let (created, replaced) = sqlite.with_conn_at(&database, |conn| {
        let transaction = conn.unchecked_transaction()?;
        let replaced = fifa_annotations(&transaction, &project_id)?;
        transaction.execute(
            "DELETE FROM annotations WHERE project_id = ?1 AND coder_id = ?2",
            params![project_id, CODER_ID],
        )?;
        {
            let mut insert = transaction.prepare(
                "INSERT INTO annotations (
                    id, project_id, category, subcategory, label, start_frame, end_frame,
                    coder_id, scheme_version, notes, qualifiers, clip_path, team
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10, NULL, ?11)",
            )?;
            for annotation in &placed {
                insert.execute(params![
                    Uuid::new_v4().to_string(),
                    project_id,
                    annotation.tag.category,
                    annotation.tag.subcategory,
                    annotation.tag.label,
                    annotation.start_frame,
                    annotation.end_frame,
                    CODER_ID,
                    fifa_timeline::scheme_version(annotation.kind),
                    serde_json::to_string(&annotation.qualifiers)?,
                    annotation.team.map(TeamSide::as_str),
                ])?;
            }
        }
        let created = fifa_annotations(&transaction, &project_id)?;
        transaction.commit()?;
        Ok((created, replaced))
    })?;

    let located = |annotations: Vec<Annotation>| -> Vec<Annotation> {
        annotations
            .into_iter()
            .map(|annotation| with_clip_location(&project_root, annotation))
            .collect()
    };
    Ok((
        project_id,
        FifaTimelineImport {
            created: located(created),
            replaced: located(replaced),
            matched_labels: estimate.matched,
            player_labels: estimate.labels,
            matched_players: players.iter().flatten().count() as u32,
            player_rows: rows.len() as u32,
            outside_video,
            replaced_separators: plan.replaced_separators,
            frame_index,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{FifaRowKind, FifaTeamSide};
    use serde_json::json;
    use std::path::Path;
    use tempfile::tempdir;

    const PROJECT: &str = "project-1";
    /// Where the timeline's clock is ahead of the data clock.
    const CLOCK_MS: i64 = 290_000;

    struct Fixture {
        _temp: tempfile::TempDir,
        dir: std::path::PathBuf,
        duck: DuckDb,
        sqlite: SqliteDb,
    }

    /// A project 20.01 s behind its data (off frame boundaries) with an earlier
    /// `FIFA` and a `user` annotation; a FIFA dataset of two periods whose
    /// events trail the tracking by 1,040 ms.
    fn fixture() -> Fixture {
        let temp = tempdir().unwrap();
        let dir = temp.path().canonicalize().unwrap();
        let sqlite = SqliteDb::new();
        sqlite.connect(dir.join("project.sqlite")).unwrap();
        sqlite.init_schema().unwrap();
        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path, sync_offset_ms, drift_rate)
                     VALUES (?1, 'p', '/missing/video.mp4', -20010, 1.0)",
                    [PROJECT],
                )?;
                // An import of the first format, which the next import
                // replaces, and an annotation of another coder.
                for (id, coder, scheme) in [
                    ("earlier", "FIFA", "FIFA-timeline-v1"),
                    ("mine", "user", "v"),
                ] {
                    conn.execute(
                        "INSERT INTO annotations (id, project_id, category, label, start_frame,
                             end_frame, coder_id, scheme_version)
                         VALUES (?1, ?2, 'Old', 'Old', 5, NULL, ?3, ?4)",
                        params![id, PROJECT, coder, scheme],
                    )?;
                }
                Ok(())
            })
            .unwrap();
        std::fs::write(dir.join(".research-project"), PROJECT).unwrap();

        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();
        duck.with_conn(|conn| {
            conn.execute_batch(&format!(
                "INSERT INTO provider_datasets (project_id, dataset_id, format, semantic_profile,
                     frame_rate, manifest_json, status, is_active)
                 VALUES ('{PROJECT}', 'd', 'fifa', 'fifa', 50, '{{}}', 'active', TRUE);
                 INSERT INTO provider_players VALUES
                     ('{PROJECT}', 'd', 'h10', 'home', 'Home', 'Ana Lopez', 10, FALSE),
                     ('{PROJECT}', 'd', 'a7', 'away', 'Away', 'Eve Park', 7, FALSE);
                 INSERT INTO provider_teams VALUES
                     ('{PROJECT}', 'd', 'home', 'home', 'Ajax'),
                     ('{PROJECT}', 'd', 'away', 'away', NULL);"
            ))
            .map_err(|error| AppError::Database(error.to_string()))?;
            // Period 1 starts the data clock; period 2 starts at 3,000 s.
            for (frame_id, (period, timestamp_ms, period_start_ms)) in (0..=60)
                .map(|step| (1, step * 10_000, 0))
                .chain((0..=60).map(|step| (2, 3_000_000 + step * 10_000, 3_000_000)))
                .enumerate()
            {
                conn.execute(
                    "INSERT INTO provider_frame_metadata (project_id, dataset_id, frame_id,
                         provider_frame_id, timestamp_ms, period_id, period_time_ms)
                     VALUES (?, 'd', ?, ?, ?, ?, ?)",
                    duckdb::params![
                        PROJECT,
                        frame_id as i64,
                        frame_id.to_string(),
                        timestamp_ms,
                        period,
                        timestamp_ms - period_start_ms
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            }
            for (ordinal, (player, period, period_time_ms)) in (0..30)
                .map(|step| ("h10", 1, 10_000 + step * 15_000))
                .chain((0..30).map(|step| ("a7", 2, 10_000 + step * 15_000)))
                .enumerate()
            {
                conn.execute(
                    "INSERT INTO provider_raw_events VALUES
                         (?, 'd', ?, ?, ?, ?, 'pass', 'team', ?, '{}')",
                    duckdb::params![
                        PROJECT,
                        format!("e{ordinal}"),
                        ordinal as i64,
                        period,
                        period_time_ms,
                        player
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
                // The linked frame, 1,040 ms before the event.
                let frame_id = 1_000 + ordinal as i64;
                let period_start_ms = if period == 1 { 0 } else { 3_000_000 };
                conn.execute(
                    "INSERT INTO provider_frame_metadata (project_id, dataset_id, frame_id,
                         provider_frame_id, timestamp_ms, period_id, period_time_ms)
                     VALUES (?, 'd', ?, ?, ?, ?, ?)",
                    duckdb::params![
                        PROJECT,
                        frame_id,
                        frame_id.to_string(),
                        period_start_ms + period_time_ms - 1_040,
                        period,
                        period_time_ms - 1_040
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
                conn.execute(
                    "INSERT INTO provider_events (project_id, dataset_id, event_id,
                         source_event_id, semantic_profile, event_type, period_id, period_time_ms,
                         player_id, facets_json, provenance_json, frame_id, sync_offset_ms,
                         sync_method, normalization_version)
                     VALUES (?, 'd', ?, ?, 'fifa', 'pass', ?, ?, ?, '{}', '{}', ?, -1040,
                             'fifa_latency_v1', 'v')",
                    duckdb::params![
                        PROJECT,
                        ordinal as i64,
                        format!("e{ordinal}"),
                        period,
                        period_time_ms,
                        player,
                        frame_id
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            }
            Ok(())
        })
        .unwrap();
        Fixture {
            _temp: temp,
            dir,
            duck,
            sqlite,
        }
    }

    /// One labelled clip per event, at its data time plus `CLOCK_MS`.
    fn player_clips(data_times_ms: impl Iterator<Item = i64>) -> Vec<serde_json::Value> {
        data_times_ms
            .map(|data_ms| {
                let time = (data_ms + CLOCK_MS) as f64 / 1000.0;
                json!({
                    "time_start": time - 3.0,
                    "time_end": time + 3.0,
                    "qualifiers": { "qualifiers_array": [
                        { "category": "PASS", "name": "Done", "time": time,
                          "qualifier_attributes": [{ "category": "UNITS", "name": 2.0 }] }
                    ] }
                })
            })
            .collect()
    }

    fn write_timeline(dir: &Path, home_events_ms: impl Iterator<Item = i64>) -> String {
        let rows = json!({
            "row_count": 4,
            "rows": [
                { "row_name": "XA_10 Ana Lopez", "clips": player_clips(home_events_ms) },
                { "row_name": "XB_7 Eve Park",
                  "clips": player_clips((0..30).map(|step| 3_000_000 + 10_000 + step * 15_000)) },
                { "row_name": "XA_PRESS", "clips": [
                    { "time_start": 300.0, "time_end": 320.0,
                      "qualifiers": { "qualifiers_array": [
                          { "category": "PRESS LOCATION", "name": "High", "time": 302.0 }
                      ] } }
                ] },
                { "row_name": "KICK OFF", "clips": [{ "time_start": 291.0, "time_end": 297.0 }] }
            ]
        });
        let path = dir.join("timeline.json");
        std::fs::write(&path, rows.to_string()).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn options(kinds: Vec<FifaRowKind>) -> FifaTimelineOptions {
        FifaTimelineOptions {
            kinds,
            teams: vec![
                FifaTeamSide {
                    code: "XA".into(),
                    side: TeamSide::Home,
                },
                FifaTeamSide {
                    code: "XB".into(),
                    side: TeamSide::Away,
                },
            ],
            video_fps: 25.0,
            video_duration_s: 4_000.0,
        }
    }

    fn stored(fixture: &Fixture) -> Vec<(String, String)> {
        fixture
            .sqlite
            .with_conn(|conn| {
                let mut statement = conn.prepare(
                    "SELECT id, coder_id FROM annotations ORDER BY coder_id, start_frame, id",
                )?;
                let rows = statement
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(rows)
            })
            .unwrap()
    }

    #[test]
    fn replacement_checks_the_target_even_for_deletes_and_rolls_back_invalid_restores() {
        let f = fixture();
        let before = stored(&f);
        f.sqlite
            .with_conn(|conn| {
                let path = f.dir.to_str().unwrap();
                let remove = ["earlier".to_string()];
                assert!(replace_at(conn, &f.dir, path, "other", &remove, &[]).is_err());
                let mut rows = fifa_annotations(conn, PROJECT)?;
                rows[0].project_id = "other".into();
                assert!(replace_at(conn, &f.dir, path, PROJECT, &remove, &rows).is_err());
                Ok(())
            })
            .unwrap();
        assert_eq!(stored(&f), before);
    }

    #[test]
    fn a_timeline_is_placed_through_the_data_and_replaces_the_earlier_import() {
        let fixture = fixture();
        let timeline = write_timeline(&fixture.dir, (0..30).map(|step| 10_000 + step * 15_000));
        let (project_id, result) = import_blocking(
            &fixture.duck,
            &fixture.sqlite,
            &fixture.dir.to_string_lossy(),
            &timeline,
            &options(vec![
                FifaRowKind::Phase,
                FifaRowKind::Player,
                FifaRowKind::Event,
            ]),
        )
        .unwrap();
        assert_eq!(project_id, PROJECT);
        assert_eq!((result.matched_labels, result.player_labels), (60, 60));
        assert_eq!((result.matched_players, result.player_rows), (2, 2));
        assert!(!result.frame_index);
        assert_eq!(result.created.len(), 62);
        assert_eq!(result.replaced.len(), 1);
        assert_eq!(result.replaced[0].id, "earlier");

        // Event at 10 s, action 1.04 s earlier, video 20.01 s behind: frame 724.
        // Filed as the FIFA players template records the player: under the
        // team's name, as the roster writes the player.
        let first = result
            .created
            .iter()
            .find(|annotation| annotation.subcategory.as_deref() == Some("10 Ana Lopez"))
            .unwrap();
        assert_eq!((first.start_frame, first.end_frame), (724, None));
        assert_eq!(
            (first.category.as_str(), first.label.as_str()),
            ("Ajax", "")
        );
        assert_eq!(first.team, Some(TeamSide::Home));
        assert_eq!(
            (first.coder_id.as_str(), first.scheme_version.as_str()),
            ("FIFA", "FIFA-player-v2")
        );
        assert_eq!(first.qualifiers.len(), 2);
        assert_eq!(first.qualifiers[1].text, "2");
        // The away team has no name in the dataset: its code.
        let away = result
            .created
            .iter()
            .find(|annotation| annotation.subcategory.as_deref() == Some("7 Eve Park"))
            .unwrap();
        assert_eq!(
            (away.category.as_str(), away.team),
            ("XB", Some(TeamSide::Away))
        );
        // Trimmed by 2 s at each end: 30.97 s to 46.97 s of video.
        let phase = result
            .created
            .iter()
            .find(|annotation| annotation.subcategory.as_deref() == Some("PRESS"))
            .unwrap();
        assert_eq!((phase.start_frame, phase.end_frame), (774, Some(1_174)));
        // Filed under Out of Possession, the phase as subcategory.
        assert_eq!(
            (
                phase.category.as_str(),
                phase.label.as_str(),
                phase.scheme_version.as_str(),
                phase.team
            ),
            (
                "Out of Possession",
                "",
                "FIFA-phase-v2",
                Some(TeamSide::Home)
            )
        );
        let kick_off = result
            .created
            .iter()
            .find(|annotation| annotation.category == "KICK OFF")
            .unwrap();
        assert_eq!(
            (kick_off.scheme_version.as_str(), kick_off.team),
            ("FIFA-event-v2", None)
        );

        let after = stored(&fixture);
        assert_eq!(after.len(), 63);
        assert!(after.contains(&("mine".into(), "user".into())));
        assert!(!after.iter().any(|(id, _)| id == "earlier"));
    }

    #[test]
    fn a_timeline_that_does_not_match_the_events_leaves_the_project_unchanged() {
        let fixture = fixture();
        let before = stored(&fixture);
        // The home player's labels mark nothing: half of all labels match.
        let timeline = write_timeline(&fixture.dir, (0..30).map(|step| 7_777 + step * 15_331));
        let error = import_blocking(
            &fixture.duck,
            &fixture.sqlite,
            &fixture.dir.to_string_lossy(),
            &timeline,
            &options(vec![FifaRowKind::Player]),
        )
        .unwrap_err();
        assert!(matches!(error, AppError::Validation(message) if message.contains("90 %")));
        assert_eq!(stored(&fixture), before);
    }

    /// An error's variant only: its message can name a row.
    fn error_kind(error: &AppError) -> &'static str {
        match error {
            AppError::Database(_) => "database",
            AppError::FileNotFound(_) => "file not found",
            AppError::InvalidFormat(_) => "invalid format",
            AppError::ParseError(_) => "parse error",
            AppError::Io(_) => "io",
            AppError::Validation(_) => "validation",
            AppError::NotFound(_) => "not found",
            _ => "other",
        }
    }

    /// An import's figures, naming nothing (`real_delivery_check`), including
    /// how close matched labels land to their events' linked frames.
    fn check_report(
        duck: &DuckDb,
        sqlite: &SqliteDb,
        project_dir: &Path,
        timeline: &str,
        options: &FifaTimelineOptions,
    ) -> Vec<String> {
        let mut lines = Vec::new();
        let outcome = (|| -> AppResult<()> {
            let parsed = fifa_timeline::parse_timeline(&std::fs::read(timeline)?)
                .ok_or_else(|| AppError::InvalidFormat(String::new()))?;
            let summary =
                fifa_timeline::summarize_timeline(String::new(), String::new(), 0, &parsed);
            lines.push(format!(
                "timeline: {} rows, {} clips, {} attributes, {} team codes",
                summary.row_count,
                summary.clip_count,
                summary.attribute_count,
                summary.teams.len()
            ));
            for (kind, name) in [
                (FifaRowKind::Phase, "phase"),
                (FifaRowKind::Player, "player"),
                (FifaRowKind::Event, "event"),
            ] {
                let count = summary.counts.iter().filter(|count| count.kind == kind);
                let (rows, annotations) = count.fold((0, 0), |(rows, annotations), count| {
                    (rows + count.rows, annotations + count.annotations)
                });
                lines.push(format!(
                    "{name} rows: {rows}, annotations planned: {annotations}"
                ));
            }

            let (project_id, result) = import_blocking(
                duck,
                sqlite,
                &project_dir.to_string_lossy(),
                timeline,
                options,
            )?;
            lines.push(format!(
                "player rows matched to the roster: {} of {}",
                result.matched_players, result.player_rows
            ));
            lines.push(format!(
                "player labels matched to an event: {} of {} ({:.1} %)",
                result.matched_labels,
                result.player_labels,
                100.0 * f64::from(result.matched_labels) / f64::from(result.player_labels.max(1))
            ));
            lines.push(format!(
                "annotations created: {}, replaced: {}, outside the video: {}, separators replaced: {}",
                result.created.len(),
                result.replaced.len(),
                result.outside_video,
                result.replaced_separators
            ));
            lines.push(format!(
                "frames from the frame index: {}",
                if result.frame_index { "yes" } else { "no" }
            ));
            // The import's annotations by kind and team.
            let filed = sqlite.with_conn_at(project_database(project_dir), |conn| {
                let mut statement = conn.prepare(
                    "SELECT scheme_version, COALESCE(team, 'none'), COUNT(*) FROM annotations
                      WHERE project_id = ?1 AND coder_id = ?2
                      GROUP BY 1, 2 ORDER BY 1, 2",
                )?;
                let rows = statement
                    .query_map(params![project_id, CODER_ID], |row| {
                        Ok(format!(
                            "{}, {}: {}",
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, i64>(2)?
                        ))
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(rows)
            })?;
            lines.extend(filed);

            // Each matched label against its event's linked frame.
            let data = duck.fifa_timeline_data(&project_id)?;
            let rows = fifa_timeline::player_rows(&parsed);
            let players = fifa_timeline::match_players(&rows, &data.roster);
            let labels = rows
                .iter()
                .zip(&players)
                .filter_map(|(row, player)| Some((row, player.as_ref()?)))
                .flat_map(|(row, player)| row.times_ms.iter().map(|time| (player.clone(), *time)))
                .collect::<Vec<_>>();
            let estimate = fifa_timeline::estimate_clock(&labels, &data.events)?;
            let (video_path, sync_offset_ms, drift_rate) =
                sqlite.with_conn_at(project_database(project_dir), |conn| {
                    Ok(conn.query_row(
                        "SELECT video_path, sync_offset_ms, COALESCE(drift_rate, 1.0)
                           FROM projects WHERE id = ?1",
                        [&project_id],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, f64>(1)?,
                                row.get::<_, f64>(2)?,
                            ))
                        },
                    )?)
                })?;
            let placement = Placement {
                clock_offset_ms: estimate.offset_ms,
                periods: data.periods,
                sync_offset_s: sync_offset_ms / 1000.0,
                drift_rate,
            };
            let (clock, _) = video_clock(project_dir, &video_path, options.video_fps)?;
            let mut linked = std::collections::HashMap::<String, Vec<(i64, i64)>>::new();
            duck.with_conn(|conn| {
                let mut statement = conn
                    .prepare(
                        "SELECT raw.player_id, raw.period_time_ms + base.start_ms, frame.timestamp_ms
                           FROM provider_raw_events AS raw
                           JOIN provider_datasets AS dataset
                             ON dataset.project_id = raw.project_id
                            AND dataset.dataset_id = raw.dataset_id
                            AND dataset.is_active AND dataset.format = 'fifa'
                           JOIN provider_events AS event
                             ON event.project_id = raw.project_id
                            AND event.dataset_id = raw.dataset_id
                            AND event.source_event_id = raw.source_event_id
                           JOIN provider_frame_metadata AS frame
                             ON frame.project_id = event.project_id
                            AND frame.dataset_id = event.dataset_id
                            AND frame.frame_id = event.frame_id
                           JOIN (SELECT dataset_id, period_id,
                                        MIN(timestamp_ms - period_time_ms) AS start_ms
                                   FROM provider_frame_metadata WHERE project_id = ?
                                  GROUP BY dataset_id, period_id) AS base
                             ON base.dataset_id = raw.dataset_id AND base.period_id = raw.period_id
                          WHERE raw.project_id = ? AND raw.player_id IS NOT NULL
                            AND event.sync_method = 'fifa_latency_v1'",
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                let rows = statement
                    .query_map(duckdb::params![project_id, project_id], |row| {
                        Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?))
                    })
                    .map_err(|error| AppError::Database(error.to_string()))?;
                for row in rows {
                    let (player, event_ms, frame_ms) =
                        row.map_err(|error| AppError::Database(error.to_string()))?;
                    linked.entry(player).or_default().push((event_ms, frame_ms));
                }
                Ok(())
            })?;
            let frame_of_data = |data_s: f64| {
                clock.frame_at_seconds((data_s - placement.sync_offset_s) / drift_rate)
            };
            let mut residuals = labels
                .iter()
                .filter_map(|(player, time)| {
                    let (_, frame_ms) = linked
                        .get(player)?
                        .iter()
                        .filter(|(event_ms, _)| (time - event_ms - estimate.offset_ms).abs() <= 200)
                        .min_by_key(|(event_ms, _)| (time - event_ms - estimate.offset_ms).abs())?;
                    let placed = clock.frame_at_seconds(placement.video_seconds(*time));
                    Some((placed - frame_of_data(*frame_ms as f64 / 1000.0)).abs())
                })
                .collect::<Vec<_>>();
            residuals.sort_unstable();
            let share = |frames: i64| {
                100.0
                    * residuals
                        .iter()
                        .filter(|residual| **residual <= frames)
                        .count() as f64
                    / residuals.len().max(1) as f64
            };
            lines.push(format!(
                "matched actions against their event's linked frame: {} actions, {:.1} % on it, \
                 {:.1} % within 1 frame, {:.1} % within 2 frames",
                residuals.len(),
                share(0),
                share(1),
                share(2)
            ));
            Ok(())
        })();
        if let Err(error) = outcome {
            lines.push(format!("stopped: {}", error_kind(&error)));
        }
        lines
    }

    /// The check's lines name no row, player, team or path.
    #[test]
    fn the_check_report_names_nothing() {
        let fixture = fixture();
        let timeline = write_timeline(&fixture.dir, (0..30).map(|step| 10_000 + step * 15_000));
        let lines = check_report(
            &fixture.duck,
            &fixture.sqlite,
            &fixture.dir,
            &timeline,
            &options(vec![
                FifaRowKind::Phase,
                FifaRowKind::Player,
                FifaRowKind::Event,
            ]),
        );
        assert!(
            !lines.iter().any(|line| line.starts_with("stopped")),
            "{lines:?}"
        );
        assert!(lines.last().unwrap().contains("100.0 % on it"), "{lines:?}");
        // The import's counts by kind and team hold fixed words and a number
        // only; the fixture's team ids are the side words, so these lines are
        // checked word by word instead.
        let is_count = |line: &str| {
            line.split_once(", ")
                .and_then(|(scheme, rest)| Some((scheme, rest.split_once(": ")?)))
                .is_some_and(|(scheme, (side, count))| {
                    ["FIFA-phase-v2", "FIFA-event-v2", "FIFA-player-v2"].contains(&scheme)
                        && ["home", "away", "none"].contains(&side)
                        && count.parse::<usize>().is_ok()
                })
        };
        assert!(lines.iter().any(|line| is_count(line)), "{lines:?}");
        let names = [
            "Ana", "Lopez", "Eve", "Park", "XA", "XB", "h10", "a7", "PASS", "PRESS", "KICK",
            "UNITS", PROJECT, "home", "away", "/",
        ];
        for line in lines.iter().filter(|line| !is_count(line)) {
            for name in names {
                assert!(!line.contains(name), "{line} names {name}");
            }
        }
    }

    /// Local check of a real delivery: `FIFA_CHECK_DELIVERY`; to import it,
    /// `FIFA_CHECK_PROJECT` (a project copy), `FIFA_CHECK_VIDEO_FPS`,
    /// `FIFA_CHECK_VIDEO_SECONDS`. Prints counts only.
    #[test]
    #[ignore]
    fn real_delivery_check() {
        let variable = |name: &str| std::env::var(name).ok();
        let Some(delivery) = variable("FIFA_CHECK_DELIVERY") else {
            return;
        };
        let number = |name: &str| variable(name).and_then(|text| text.parse::<f64>().ok());
        let mut lines = Vec::new();
        let outcome = (|| -> AppResult<()> {
            let bundle =
                crate::parsers::provider::detect_provider_bundle(&[std::path::PathBuf::from(
                    &delivery,
                )])?;
            let timeline = bundle
                .preflight
                .timelines
                .iter()
                .max_by_key(|timeline| timeline.attribute_count)
                .ok_or_else(|| AppError::NotFound(String::new()))?
                .path
                .clone();
            for summary in &bundle.preflight.timelines {
                let on = |side: Option<TeamSide>| {
                    summary
                        .teams
                        .iter()
                        .filter(|team| team.side == side)
                        .count()
                };
                lines.push(format!(
                    "timeline team codes: {}, home {}, away {}, undecided {}",
                    summary.teams.len(),
                    on(Some(TeamSide::Home)),
                    on(Some(TeamSide::Away)),
                    on(None)
                ));
            }
            let Some(project) = variable("FIFA_CHECK_PROJECT") else {
                return Ok(());
            };
            let project = std::path::PathBuf::from(&project).canonicalize()?;
            let duck = DuckDb::new();
            duck.connect(project.join("project-tracking.duckdb"))?;
            duck.init_schema()?;
            let sqlite = SqliteDb::new();
            sqlite.connect(project.join("project.sqlite"))?;
            sqlite.init_schema()?;
            let options = FifaTimelineOptions {
                kinds: vec![FifaRowKind::Phase, FifaRowKind::Player, FifaRowKind::Event],
                // The sides the roster decides.
                teams: bundle
                    .preflight
                    .timelines
                    .iter()
                    .find(|summary| summary.path == timeline)
                    .map(|summary| {
                        summary
                            .teams
                            .iter()
                            .filter_map(|team| {
                                Some(FifaTeamSide {
                                    code: team.code.clone(),
                                    side: team.side?,
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                video_fps: number("FIFA_CHECK_VIDEO_FPS").unwrap_or(25.0),
                video_duration_s: number("FIFA_CHECK_VIDEO_SECONDS").unwrap_or(0.0),
            };
            lines.extend(check_report(&duck, &sqlite, &project, &timeline, &options));
            Ok(())
        })();
        if let Err(error) = outcome {
            lines.push(format!("stopped: {}", error_kind(&error)));
        }
        for line in lines {
            println!("{line}");
        }
    }
}
