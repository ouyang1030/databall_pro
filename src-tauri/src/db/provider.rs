use crate::error::{AppError, AppResult};
use crate::models::{
    CanonicalProviderEvent, PassOutcomes, ProviderAnalysisData, ProviderAnalysisEvent,
    ProviderAnalysisPlayer, ProviderAnalysisTeam, ProviderBundleKind, ProviderCoordinateTransform,
    ProviderFrameSample, ProviderIdentityLink, ProviderImportDiagnostics, ProviderPeriodMetadata,
    ProviderPlayerMetadata, ProviderRosterEntry, ProviderTeamMetadata, RawProviderEvent,
    DATABALLPRO_PROFILE, PROVIDER_NORMALIZATION_VERSION,
};
use duckdb::arrow::array::{
    ArrayRef, BooleanArray, Float64Array, Int32Array, Int64Array, StringArray,
};
use duckdb::arrow::record_batch::RecordBatch;
use duckdb::OptionalExt;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use super::duckdb::DuckDb;

/// Per-dataset tables emptied when a dataset is superseded by a new import.
/// Deliberately excludes `provider_datasets` — the import record, its archive
/// path and its diagnostics survive so the project keeps a full import history.
const SUPERSEDED_PURGE_TABLES: [&str; 12] = [
    "provider_tracking_frames",
    "provider_ball_positions",
    "provider_frame_metadata",
    "provider_events",
    "provider_raw_events",
    "provider_periods",
    "provider_roster_entries",
    "provider_identity_links",
    "provider_coordinate_transforms",
    "provider_quality_reports",
    "provider_teams",
    "provider_players",
];

pub struct NewProviderDataset<'a> {
    pub project_id: &'a str,
    pub dataset_id: &'a str,
    pub kind: ProviderBundleKind,
    pub match_id: Option<&'a str>,
    pub frame_rate: f64,
    pub archive_path: &'a str,
    pub manifest_json: &'a str,
}

#[derive(Debug, Clone)]
pub struct ProviderDatasetRecord {
    pub dataset_id: String,
    pub status: String,
    pub archive_path: Option<String>,
    pub manifest_json: String,
}

fn reject_repeated_player(
    conn: &duckdb::Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<()> {
    let repeated: Option<(String, String)> = conn
        .query_row(
            "SELECT player_id, ANY_VALUE(provider_frame_id)
               FROM provider_tracking_frames
              WHERE project_id = ? AND dataset_id = ?
              GROUP BY frame_id, player_id
             HAVING COUNT(*) > 1
              ORDER BY frame_id, player_id
              LIMIT 1",
            [project_id, dataset_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| AppError::Database(error.to_string()))?;
    match repeated {
        None => Ok(()),
        Some((player_id, frame)) => Err(AppError::Validation(format!(
            "Provider tracking lists player {player_id} more than once in frame {frame}"
        ))),
    }
}

/// One batch's rows of `provider_tracking_frames`, column by column in the
/// table's order, or `None` when no frame has a player.
///
/// The table has one row per player per frame, so it is the only one whose
/// rows are worth handing to DuckDB as columns: value by value they took half
/// of an import without compiler optimization.
fn player_columns(
    project_id: &str,
    dataset_id: &str,
    frames: &[ProviderFrameSample],
) -> AppResult<Option<RecordBatch>> {
    let rows = frames
        .iter()
        .flat_map(|frame| frame.players.iter().map(move |player| (frame, player)))
        .collect::<Vec<_>>();
    if rows.is_empty() {
        return Ok(None);
    }
    fn text<'a>(values: impl Iterator<Item = &'a str>) -> ArrayRef {
        Arc::new(StringArray::from_iter_values(values))
    }
    fn whole(values: impl Iterator<Item = i64>) -> ArrayRef {
        Arc::new(Int64Array::from_iter_values(values))
    }
    fn metres(values: impl Iterator<Item = f64>) -> ArrayRef {
        Arc::new(Float64Array::from_iter_values(values))
    }
    let period_ids = rows.iter().map(|(frame, _)| frame.period_id);
    let jerseys = rows.iter().map(|(_, player)| player.jersey);
    let goalkeepers = rows.iter().map(|(_, player)| Some(player.is_goalkeeper));
    let columns: [(&str, ArrayRef); 13] = [
        ("project_id", text(rows.iter().map(|_| project_id))),
        ("dataset_id", text(rows.iter().map(|_| dataset_id))),
        (
            "frame_id",
            whole(rows.iter().map(|(frame, _)| frame.frame_id)),
        ),
        (
            "provider_frame_id",
            text(
                rows.iter()
                    .map(|(frame, _)| frame.provider_frame_id.as_str()),
            ),
        ),
        (
            "timestamp_ms",
            whole(rows.iter().map(|(frame, _)| frame.timestamp_ms)),
        ),
        (
            "period_id",
            Arc::new(Int32Array::from_iter_values(period_ids)),
        ),
        (
            "period_time_ms",
            whole(rows.iter().map(|(frame, _)| frame.period_time_ms)),
        ),
        (
            "player_id",
            text(rows.iter().map(|(_, player)| player.player_id.as_str())),
        ),
        (
            "team_id",
            text(rows.iter().map(|(_, player)| player.team_id.as_str())),
        ),
        ("jersey", Arc::new(jerseys.collect::<Int32Array>())),
        (
            "is_goalkeeper",
            Arc::new(goalkeepers.collect::<BooleanArray>()),
        ),
        ("x", metres(rows.iter().map(|(_, player)| player.x))),
        ("y", metres(rows.iter().map(|(_, player)| player.y))),
    ];
    RecordBatch::try_from_iter(columns)
        .map(Some)
        .map_err(|error| AppError::Database(error.to_string()))
}

impl DuckDb {
    pub fn active_provider_analysis_data(
        &self,
        project_id: &str,
    ) -> AppResult<Option<ProviderAnalysisData>> {
        let Some(dataset_id) = self.active_provider_dataset_id(project_id)? else {
            return Ok(None);
        };

        self.with_conn(|conn| {
            let tactical_scale =
                super::frames::active_provider_tactical_scale(conn, project_id, &dataset_id)?;

            let mut team_stmt = conn
                .prepare(
                    "SELECT team_id, side, name
                       FROM provider_teams
                      WHERE project_id = ? AND dataset_id = ?
                      ORDER BY CASE LOWER(side) WHEN 'home' THEN 0 WHEN 'away' THEN 1 ELSE 2 END,
                               team_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let teams = team_stmt
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    Ok(ProviderAnalysisTeam {
                        team_id: row.get(0)?,
                        side: row.get(1)?,
                        name: row.get(2)?,
                    })
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;

            let mut player_stmt = conn
                .prepare(
                    "SELECT player_id, team_id, side, name, jersey
                       FROM provider_players
                      WHERE project_id = ? AND dataset_id = ?
                      ORDER BY CASE LOWER(side) WHEN 'home' THEN 0 WHEN 'away' THEN 1 ELSE 2 END,
                               jersey NULLS LAST, player_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let players = player_stmt
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    Ok(ProviderAnalysisPlayer {
                        player_id: row.get(0)?,
                        team_id: row.get(1)?,
                        side: row.get(2)?,
                        name: row.get(3)?,
                        jersey: row.get(4)?,
                    })
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;

            let mut event_stmt = conn
                .prepare(
                    "SELECT CAST(event.event_id AS VARCHAR),
                            event.event_type,
                            event.frame_id,
                            COALESCE(
                                frame.timestamp_ms,
                                period_frame.timestamp_ms
                                  + event.period_time_ms
                                  - period.start_period_time_ms
                            ) AS timestamp_ms,
                            event.start_x,
                            event.start_y,
                            event.team_id,
                            NULLIF(team.side, '') AS team_side,
                            event.player_id,
                            event.period_id,
                            event.subtype,
                            event.receiver_id,
                            event.outcome,
                            event.end_x,
                            event.end_y,
                            COALESCE(raw.original_type = 'offside pass', FALSE)
                       FROM provider_events AS event
                       LEFT JOIN provider_raw_events AS raw
                         ON raw.project_id = event.project_id
                        AND raw.dataset_id = event.dataset_id
                        AND raw.source_event_id = event.source_event_id
                       LEFT JOIN provider_frame_metadata AS frame
                         ON frame.project_id = event.project_id
                        AND frame.dataset_id = event.dataset_id
                        AND frame.frame_id = event.frame_id
                       LEFT JOIN provider_periods AS period
                         ON period.project_id = event.project_id
                        AND period.dataset_id = event.dataset_id
                        AND period.period_id = event.period_id
                       LEFT JOIN provider_frame_metadata AS period_frame
                         ON period_frame.project_id = period.project_id
                        AND period_frame.dataset_id = period.dataset_id
                        AND period_frame.frame_id = period.start_frame_id
                       LEFT JOIN provider_teams AS team
                         ON team.project_id = event.project_id
                        AND team.dataset_id = event.dataset_id
                        AND team.team_id = event.team_id
                      WHERE event.project_id = ? AND event.dataset_id = ?
                        AND COALESCE(frame.timestamp_ms, period_frame.timestamp_ms) IS NOT NULL
                      ORDER BY timestamp_ms, event.event_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let events = event_stmt
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    let project =
                        |(x, y)| super::frames::project_tactical_coordinate(x, y, tactical_scale);
                    let start = row
                        .get::<_, Option<f64>>(4)?
                        .zip(row.get::<_, Option<f64>>(5)?);
                    let end = row
                        .get::<_, Option<f64>>(13)?
                        .zip(row.get::<_, Option<f64>>(14)?);
                    let position = start.map(project);
                    let timestamp_ms: i64 = row.get(3)?;
                    Ok(ProviderAnalysisEvent {
                        event_id: row.get(0)?,
                        event_type: row.get(1)?,
                        frame_id: row.get(2)?,
                        timestamp: timestamp_ms as f64 / 1000.0,
                        x: position.map(|p| p.0),
                        y: position.map(|p| p.1),
                        end: end.map(project),
                        displacement: start.zip(end).map(|(a, b)| (b.0 - a.0, b.1 - a.1)),
                        offside: row.get(15)?,
                        period_id: row.get(9)?,
                        subtype: row.get(10)?,
                        receiver_id: row.get(11)?,
                        outcome: row.get(12)?,
                        team_id: row.get(6)?,
                        team_side: row.get(7)?,
                        player_id: row.get(8)?,
                    })
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;

            let (period_starts, period_ends) = conn
                .prepare(
                    "SELECT period_id, MIN(timestamp_ms) / 1000.0 AS start_time,
                            MAX(timestamp_ms) / 1000.0
                       FROM provider_frame_metadata
                      WHERE project_id = ? AND dataset_id = ? AND period_id BETWEEN 1 AND 5
                      GROUP BY period_id ORDER BY start_time",
                )
                .map_err(|error| AppError::Database(error.to_string()))?
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    Ok(((row.get(0)?, row.get(1)?), row.get::<_, f64>(2)?))
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<(Vec<(i32, f64)>, Vec<f64>), _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;

            let format = super::frames::provider_dataset_format(conn, project_id, &dataset_id)?;
            let format = format.as_deref();
            let csv = format == Some(ProviderBundleKind::CanonicalCsv.as_str());
            let received = [
                ProviderBundleKind::OptaMatchTgv10,
                ProviderBundleKind::OptaMatchTgv25,
            ]
            .iter()
            .any(|kind| format == Some(kind.as_str()));

            Ok(Some(ProviderAnalysisData {
                period_starts,
                period_ends,
                pass_outcomes: if csv {
                    PassOutcomes::Missing
                } else if received {
                    PassOutcomes::Received
                } else {
                    PassOutcomes::Recorded
                },
                // Every native adapter normalizes the periods; a CSV is read as is.
                home_attacks_right: !csv,
                teams,
                players,
                events,
            }))
        })
    }

    pub fn begin_provider_dataset(&self, dataset: NewProviderDataset<'_>) -> AppResult<()> {
        self.with_conn(|conn| {
            conn.execute(
                "DELETE FROM provider_datasets WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![dataset.project_id, dataset.dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "INSERT INTO provider_datasets
                    (project_id, dataset_id, format, semantic_profile, match_id,
                     frame_rate, archive_path, manifest_json, status, is_active)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'staging', FALSE)",
                duckdb::params![
                    dataset.project_id,
                    dataset.dataset_id,
                    dataset.kind.as_str(),
                    DATABALLPRO_PROFILE,
                    dataset.match_id,
                    dataset.frame_rate,
                    dataset.archive_path,
                    dataset.manifest_json
                ],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn insert_provider_metadata(
        &self,
        project_id: &str,
        dataset_id: &str,
        teams: &[ProviderTeamMetadata],
        players: &[ProviderPlayerMetadata],
    ) -> AppResult<()> {
        self.with_conn_mut(|conn| {
            let tx = conn
                .transaction()
                .map_err(|error| AppError::Database(error.to_string()))?;

            {
                let mut appender = tx
                    .appender("provider_teams")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for team in teams {
                    appender
                        .append_row(duckdb::params![
                            project_id,
                            dataset_id,
                            team.team_id,
                            team.side,
                            team.name
                        ])
                        .map_err(|e| AppError::Database(e.to_string()))?;
                }
                appender
                    .flush()
                    .map_err(|e| AppError::Database(e.to_string()))?;
            }

            {
                let mut appender = tx
                    .appender("provider_players")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for player in players {
                    appender
                        .append_row(duckdb::params![
                            project_id,
                            dataset_id,
                            player.player_id,
                            player.team_id,
                            player.side,
                            player.name,
                            player.jersey,
                            player.is_goalkeeper
                        ])
                        .map_err(|e| AppError::Database(e.to_string()))?;
                }
                appender
                    .flush()
                    .map_err(|e| AppError::Database(e.to_string()))?;
            }

            tx.commit()
                .map_err(|error| AppError::Database(error.to_string()))
        })
    }

    pub fn insert_provider_game_structure(
        &self,
        project_id: &str,
        dataset_id: &str,
        periods: &[ProviderPeriodMetadata],
        roster: &[ProviderRosterEntry],
        identity_links: &[ProviderIdentityLink],
        transforms: &[ProviderCoordinateTransform],
    ) -> AppResult<()> {
        self.with_conn_mut(|conn| {
            let tx = conn
                .transaction()
                .map_err(|error| AppError::Database(error.to_string()))?;

            for period in periods {
                tx.execute(
                    "INSERT INTO provider_periods
                        (project_id, dataset_id, period_id, source_period_id,
                         start_frame_id, end_frame_id, start_provider_frame_id,
                         end_provider_frame_id, start_period_time_ms,
                         end_period_time_ms, start_absolute_timestamp_ms,
                         end_absolute_timestamp_ms, is_playing_period,
                         provenance_json)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    duckdb::params![
                        project_id,
                        dataset_id,
                        period.period_id,
                        period.source_period_id,
                        period.start_frame_id,
                        period.end_frame_id,
                        period.start_provider_frame_id,
                        period.end_provider_frame_id,
                        period.start_period_time_ms,
                        period.end_period_time_ms,
                        period.start_absolute_timestamp_ms,
                        period.end_absolute_timestamp_ms,
                        period.is_playing_period,
                        period.provenance_json
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            }

            for entry in roster {
                tx.execute(
                    "INSERT INTO provider_roster_entries
                        (project_id, dataset_id, roster_entry_id, source_system,
                         source_player_id, canonical_player_id, team_id, side,
                         display_name, jersey, position, is_starting, is_goalkeeper,
                         active_from_period_id, active_from_ms, active_to_period_id,
                         active_to_ms, provenance_json)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    duckdb::params![
                        project_id,
                        dataset_id,
                        entry.roster_entry_id,
                        entry.source_system,
                        entry.source_player_id,
                        entry.canonical_player_id,
                        entry.team_id,
                        entry.side,
                        entry.display_name,
                        entry.jersey,
                        entry.position,
                        entry.is_starting,
                        entry.is_goalkeeper,
                        entry.active_from_period_id,
                        entry.active_from_ms,
                        entry.active_to_period_id,
                        entry.active_to_ms,
                        entry.provenance_json
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            }

            for link in identity_links {
                tx.execute(
                    "INSERT INTO provider_identity_links
                        (project_id, dataset_id, identity_link_id,
                         left_source_system, left_player_id, right_source_system,
                         right_player_id, canonical_player_id, team_id, method,
                         confidence, status, user_confirmed, evidence_json)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    duckdb::params![
                        project_id,
                        dataset_id,
                        link.identity_link_id,
                        link.left_source_system,
                        link.left_player_id,
                        link.right_source_system,
                        link.right_player_id,
                        link.canonical_player_id,
                        link.team_id,
                        link.method,
                        link.confidence,
                        link.status,
                        link.user_confirmed,
                        link.evidence_json
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            }

            for transform in transforms {
                tx.execute(
                    "INSERT INTO provider_coordinate_transforms
                        (project_id, dataset_id, transform_id, domain, period_id,
                         source_system, source_units, source_origin, target_origin,
                         pitch_length_m, pitch_width_m, source_to_canonical_json,
                         canonical_to_source_json, orientation_policy,
                         normalization_version, provenance_json)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    duckdb::params![
                        project_id,
                        dataset_id,
                        transform.transform_id,
                        transform.domain,
                        transform.period_id,
                        transform.source_system,
                        transform.source_units,
                        transform.source_origin,
                        transform.target_origin,
                        transform.pitch_length_m,
                        transform.pitch_width_m,
                        transform.source_to_canonical_json,
                        transform.canonical_to_source_json,
                        transform.orientation_policy,
                        transform.normalization_version,
                        transform.provenance_json
                    ],
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            }

            tx.commit()
                .map_err(|error| AppError::Database(error.to_string()))
        })
    }

    pub fn append_provider_frames(
        &self,
        project_id: &str,
        dataset_id: &str,
        frames: &[ProviderFrameSample],
    ) -> AppResult<()> {
        self.with_conn_mut(|conn| {
            // Each batch writes to three tables. Without a transaction a failure on
            // the second or third appender left frames whose player or ball rows
            // were missing, and quality and synchronization then ran over a dataset
            // that looked complete.
            let tx = conn
                .transaction()
                .map_err(|error| AppError::Database(error.to_string()))?;

            {
                let mut appender = tx
                    .appender("provider_frame_metadata")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for frame in frames {
                    appender
                        .append_row(duckdb::params![
                            project_id,
                            dataset_id,
                            frame.frame_id,
                            frame.provider_frame_id,
                            frame.timestamp_ms,
                            frame.period_id,
                            frame.period_time_ms,
                            frame.ball_status,
                            frame.ball_possession,
                            frame.absolute_timestamp_ms,
                            frame.is_gap_fill
                        ])
                        .map_err(|e| AppError::Database(e.to_string()))?;
                }
                appender
                    .flush()
                    .map_err(|e| AppError::Database(e.to_string()))?;
            }

            if let Some(players) = player_columns(project_id, dataset_id, frames)? {
                let mut appender = tx
                    .appender("provider_tracking_frames")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                appender
                    .append_record_batch(players)
                    .map_err(|e| AppError::Database(e.to_string()))?;
                appender
                    .flush()
                    .map_err(|e| AppError::Database(e.to_string()))?;
            }

            {
                let mut appender = tx
                    .appender("provider_ball_positions")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for frame in frames {
                    if let Some(ball) = &frame.ball {
                        appender
                            .append_row(duckdb::params![
                                project_id,
                                dataset_id,
                                frame.frame_id,
                                ball.x,
                                ball.y,
                                ball.z
                            ])
                            .map_err(|e| AppError::Database(e.to_string()))?;
                    }
                }
                appender
                    .flush()
                    .map_err(|e| AppError::Database(e.to_string()))?;
            }

            tx.commit()
                .map_err(|error| AppError::Database(error.to_string()))
        })
    }

    /// Fails if one frame of the dataset holds a player more than once.
    ///
    /// The table has no key that would reject the second row, and a TRACAB or
    /// TGV file can list a player twice. Quality and synchronization would count
    /// both, so an import checks this before them.
    pub fn assert_unique_player_rows(&self, project_id: &str, dataset_id: &str) -> AppResult<()> {
        self.with_conn(|conn| reject_repeated_player(conn, project_id, dataset_id))
    }

    /// Point each period's canonical frame bounds at the frames that were
    /// actually persisted.
    ///
    /// Only the streaming adapters know a frame's canonical id: they number
    /// frames sequentially and insert gap-fill frames for dropped source frames,
    /// so any id a metadata parser derives from the source file drifts by the
    /// number of gap fills before it. A drifted `start_frame_id` makes the
    /// period-start join in `active_provider_analysis_data` miss, which silently
    /// drops every unsynchronized event from the analysis reads.
    ///
    /// Periods with no persisted frames keep whatever the adapter declared.
    pub fn reconcile_provider_period_frame_bounds(
        &self,
        project_id: &str,
        dataset_id: &str,
    ) -> AppResult<()> {
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE provider_periods
                    SET start_frame_id = (
                            SELECT MIN(frame.frame_id)
                              FROM provider_frame_metadata AS frame
                             WHERE frame.project_id = provider_periods.project_id
                               AND frame.dataset_id = provider_periods.dataset_id
                               AND frame.period_id = provider_periods.period_id
                        ),
                        end_frame_id = (
                            SELECT MAX(frame.frame_id)
                              FROM provider_frame_metadata AS frame
                             WHERE frame.project_id = provider_periods.project_id
                               AND frame.dataset_id = provider_periods.dataset_id
                               AND frame.period_id = provider_periods.period_id
                        )
                  WHERE project_id = ? AND dataset_id = ?
                    AND EXISTS (
                            SELECT 1
                              FROM provider_frame_metadata AS frame
                             WHERE frame.project_id = provider_periods.project_id
                               AND frame.dataset_id = provider_periods.dataset_id
                               AND frame.period_id = provider_periods.period_id
                        )",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
    }

    pub fn insert_provider_events(
        &self,
        project_id: &str,
        dataset_id: &str,
        raw_events: &[RawProviderEvent],
        events: &[CanonicalProviderEvent],
    ) -> AppResult<()> {
        self.with_conn_mut(|conn| {
            // Raw and canonical events describe the same rows from two angles; a
            // half-written pair makes the export join emit events with no source.
            let tx = conn
                .transaction()
                .map_err(|error| AppError::Database(error.to_string()))?;

            {
                let mut appender = tx
                    .appender("provider_raw_events")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for event in raw_events {
                    appender
                        .append_row(duckdb::params![
                            project_id,
                            dataset_id,
                            event.source_event_id,
                            event.ordinal,
                            event.period_id,
                            event.period_time_ms,
                            event.original_type,
                            event.team_id,
                            event.player_id,
                            event.raw_payload
                        ])
                        .map_err(|e| AppError::Database(e.to_string()))?;
                }
                appender
                    .flush()
                    .map_err(|e| AppError::Database(e.to_string()))?;
            }

            {
                let mut appender = tx
                    .appender("provider_events")
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for event in events {
                    appender
                        .append_row(duckdb::params![
                            project_id,
                            dataset_id,
                            event.event_id,
                            event.source_event_id,
                            DATABALLPRO_PROFILE,
                            event.event_type.as_str(),
                            event.subtype,
                            event.period_id,
                            event.period_time_ms,
                            event.team_id,
                            event.player_id,
                            event.opponent_id,
                            event.receiver_id,
                            event.start_x,
                            event.start_y,
                            event.end_x,
                            event.end_y,
                            event.outcome,
                            event.facets_json,
                            event.provenance_json,
                            event.frame_id,
                            event.sync_offset_ms,
                            event.sync_method,
                            event.sync_confidence,
                            PROVIDER_NORMALIZATION_VERSION
                        ])
                        .map_err(|e| AppError::Database(e.to_string()))?;
                }
                appender
                    .flush()
                    .map_err(|e| AppError::Database(e.to_string()))?;
            }

            tx.commit()
                .map_err(|error| AppError::Database(error.to_string()))
        })
    }

    pub fn synchronize_provider_events_by_clock(
        &self,
        project_id: &str,
        dataset_id: &str,
        method: &str,
        confidence: f64,
    ) -> AppResult<()> {
        self.with_conn(|conn| {
            conn.execute_batch(
                "DROP TABLE IF EXISTS provider_sync_candidates;
                 CREATE TEMP TABLE provider_sync_candidates (
                    project_id VARCHAR NOT NULL,
                    dataset_id VARCHAR NOT NULL,
                    event_id BIGINT NOT NULL,
                    frame_id BIGINT NOT NULL,
                    period_time_ms BIGINT NOT NULL
                 );",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                r#"
                INSERT INTO provider_sync_candidates
                SELECT event.project_id,
                       event.dataset_id,
                       event.event_id,
                       ARG_MIN(frame.frame_id,
                               ABS(frame.period_time_ms - event.period_time_ms)),
                       ARG_MIN(frame.period_time_ms,
                               ABS(frame.period_time_ms - event.period_time_ms))
                  FROM provider_events AS event
                  JOIN provider_frame_metadata AS frame
                   ON frame.project_id = event.project_id
                   AND frame.dataset_id = event.dataset_id
                   AND frame.period_id = event.period_id
                   AND frame.period_time_ms
                       BETWEEN event.period_time_ms - 10000
                           AND event.period_time_ms + 10000
                 WHERE event.project_id = ?
                   AND event.dataset_id = ?
                 GROUP BY event.project_id, event.dataset_id,
                          event.event_id
                "#,
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                r#"
                UPDATE provider_events AS event
                   SET frame_id = nearest.frame_id,
                       sync_offset_ms =
                           nearest.period_time_ms - event.period_time_ms,
                       sync_method = ?,
                       sync_confidence = ?
                  FROM provider_sync_candidates AS nearest
                 WHERE nearest.project_id = event.project_id
                   AND nearest.dataset_id = event.dataset_id
                   AND nearest.event_id =
                       event.event_id
                "#,
                duckdb::params![method, confidence],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute_batch("DROP TABLE provider_sync_candidates;")
                .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn synchronize_tgv_events_by_period_clock(
        &self,
        project_id: &str,
        dataset_id: &str,
    ) -> AppResult<()> {
        self.with_conn(|conn| {
            let frame_rate: f64 = conn
                .query_row(
                    "SELECT frame_rate
                       FROM provider_datasets
                      WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, dataset_id],
                    |row| row.get(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let frame_interval_ms = (1_000.0 / frame_rate).round() as i64;
            if !matches!(frame_interval_ms, 40 | 100) {
                return Err(AppError::Validation(format!(
                    "TGV direct synchronization requires 10 or 25 Hz, got {frame_rate} Hz"
                )));
            }
            let maximum_offset_ms = frame_interval_ms / 2;
            let sync_method = format!("tgv_period_clock_direct_{frame_interval_ms}ms");
            conn.execute_batch(
                "DROP TABLE IF EXISTS provider_tgv_sync_candidates;
                 CREATE TEMP TABLE provider_tgv_sync_candidates (
                    project_id VARCHAR NOT NULL,
                    dataset_id VARCHAR NOT NULL,
                    event_id BIGINT NOT NULL,
                    frame_id BIGINT NOT NULL,
                    offset_ms BIGINT NOT NULL,
                    confidence DOUBLE NOT NULL
                 );",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute(
                r#"
                INSERT INTO provider_tgv_sync_candidates
                SELECT project_id,
                       dataset_id,
                       event_id,
                       frame_id,
                       offset_ms,
                       GREATEST(0.0, 1.0 - ABS(offset_ms) / ?)
                  FROM (
                    SELECT event.project_id,
                           event.dataset_id,
                           event.event_id,
                           frame.frame_id,
                           frame.period_time_ms - event.period_time_ms AS offset_ms,
                           ROW_NUMBER() OVER (
                               PARTITION BY event.project_id,
                                            event.dataset_id,
                                            event.event_id
                               ORDER BY ABS(frame.period_time_ms - event.period_time_ms),
                                        frame.period_time_ms,
                                        frame.frame_id
                           ) AS candidate_rank
                      FROM provider_events AS event
                      JOIN provider_frame_metadata AS frame
                        ON frame.project_id = event.project_id
                       AND frame.dataset_id = event.dataset_id
                       AND frame.period_id = event.period_id
                       AND ABS(frame.period_time_ms - event.period_time_ms) <= ?
                     WHERE event.project_id = ?
                       AND event.dataset_id = ?
                  ) AS ranked
                 WHERE candidate_rank = 1
                "#,
                duckdb::params![
                    frame_interval_ms as f64,
                    maximum_offset_ms,
                    project_id,
                    dataset_id
                ],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute(
                "UPDATE provider_events
                    SET frame_id = NULL,
                        sync_offset_ms = NULL,
                        sync_method = NULL,
                        sync_confidence = NULL
                  WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute(
                r#"
                UPDATE provider_events AS event
                   SET frame_id = candidate.frame_id,
                       sync_offset_ms = candidate.offset_ms,
                       sync_method = ?,
                       sync_confidence = candidate.confidence
                  FROM provider_tgv_sync_candidates AS candidate
                 WHERE candidate.project_id = event.project_id
                   AND candidate.dataset_id = event.dataset_id
                   AND candidate.event_id = event.event_id
                "#,
                duckdb::params![sync_method],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            conn.execute_batch("DROP TABLE provider_tgv_sync_candidates;")
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
    }

    pub fn activate_provider_dataset(
        &self,
        project_id: &str,
        dataset_id: &str,
        kind: ProviderBundleKind,
        unmapped_event_types: Vec<String>,
        warnings: Vec<String>,
    ) -> AppResult<ProviderImportDiagnostics> {
        self.with_conn_mut(|conn| {
            reject_repeated_player(conn, project_id, dataset_id)?;
            let player_rows: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM provider_tracking_frames
                     WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, dataset_id],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let frame_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM provider_frame_metadata
                     WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, dataset_id],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let ball_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM provider_ball_positions
                     WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, dataset_id],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let raw_event_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM provider_raw_events
                     WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, dataset_id],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let canonical_event_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM provider_events
                     WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, dataset_id],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let databallpy_event_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM provider_events
                     WHERE project_id = ? AND dataset_id = ?
                       AND event_type IN ('pass','shot','own_goal','dribble','tackle')",
                    duckdb::params![project_id, dataset_id],
                    |row| row.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let canonical_event_counts = {
                let mut statement = conn
                    .prepare(
                        "SELECT event_type, COUNT(*)
                         FROM provider_events
                         WHERE project_id = ? AND dataset_id = ?
                         GROUP BY event_type",
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                statement
                    .query_map(duckdb::params![project_id, dataset_id], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                    })
                    .map_err(|e| AppError::Database(e.to_string()))?
                    .collect::<Result<HashMap<_, _>, _>>()
                    .map_err(|e| AppError::Database(e.to_string()))?
            };
            // "Synchronized" means the event resolves to a frame that was actually
            // stored, not merely that it carries a non-null frame_id. Counting the
            // column alone reported a fully synchronized import even when every id
            // pointed at a frame that does not exist (e.g. provider frame counters
            // written against renumbered canonical frames).
            let (synchronized_event_count, average_sync_confidence): (i64, Option<f64>) = conn
                .query_row(
                    "SELECT COUNT(frame.frame_id), AVG(event.sync_confidence)
                     FROM provider_events AS event
                     LEFT JOIN provider_frame_metadata AS frame
                       ON frame.project_id = event.project_id
                      AND frame.dataset_id = event.dataset_id
                      AND frame.frame_id = event.frame_id
                     WHERE event.project_id = ? AND event.dataset_id = ?",
                    duckdb::params![project_id, dataset_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let quality = {
                let mut statement = conn
                    .prepare(
                        "SELECT report_json
                           FROM provider_quality_reports
                          WHERE project_id = ? AND dataset_id = ?",
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                let mut rows = statement
                    .query(duckdb::params![project_id, dataset_id])
                    .map_err(|error| AppError::Database(error.to_string()))?;
                rows.next()
                    .map_err(|error| AppError::Database(error.to_string()))?
                    .map(|row| {
                        let report_json: String = row
                            .get(0)
                            .map_err(|error| AppError::Database(error.to_string()))?;
                        serde_json::from_str(&report_json).map_err(AppError::from)
                    })
                    .transpose()?
            };

            if frame_count == 0 || player_rows == 0 {
                return Err(AppError::Validation(
                    "Provider dataset contains no usable player frames".to_string(),
                ));
            }

            let diagnostics = ProviderImportDiagnostics {
                dataset_id: dataset_id.to_string(),
                kind,
                raw_event_count,
                canonical_event_count,
                databallpy_event_count,
                canonical_event_counts,
                synchronized_event_count,
                average_sync_confidence,
                frame_count,
                player_row_count: player_rows,
                ball_frame_count: ball_count,
                quality,
                unmapped_event_types,
                warnings,
            };
            let diagnostics_json = serde_json::to_string(&diagnostics)?;

            let tx = conn
                .transaction()
                .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "UPDATE provider_datasets
                 SET is_active = FALSE, status = 'superseded'
                 WHERE project_id = ? AND is_active = TRUE",
                [project_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "UPDATE provider_datasets
                 SET is_active = TRUE, status = 'active', diagnostics_json = ?
                 WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![diagnostics_json, project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

            // Native provider tables are the authoritative read model. Remove any
            // pre-pipeline tracking projection left by an older application version,
            // while preserving every video-AI row and checkpoint.
            tx.execute(
                "DELETE FROM tracking_frames
                 WHERE project_id = ? AND COALESCE(source, 'csv') = 'csv'",
                [project_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "DELETE FROM ball_positions WHERE project_id = ?",
                [project_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "DELETE FROM frames_metadata WHERE project_id = ?",
                [project_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute("DELETE FROM data_gaps WHERE project_id = ?", [project_id])
                .map_err(|e| AppError::Database(e.to_string()))?;

            // Reclaim the bulk rows of the datasets this one just replaced. Nothing
            // reads a superseded dataset — every read resolves through
            // `active_provider_dataset_id` — so re-importing a match otherwise grew
            // the database by a full copy of the tracking data each time. The
            // dataset row itself stays as the import record, and the original bytes
            // remain in the on-disk archive, so a replaced import is reproducible.
            for table in SUPERSEDED_PURGE_TABLES {
                tx.execute(
                    &format!(
                        "DELETE FROM {table}
                          WHERE project_id = ?
                            AND dataset_id IN (
                                SELECT dataset_id FROM provider_datasets
                                 WHERE project_id = ? AND status = 'superseded'
                            )"
                    ),
                    duckdb::params![project_id, project_id],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            }
            tx.commit().map_err(|e| AppError::Database(e.to_string()))?;

            Ok(diagnostics)
        })
    }

    pub fn discard_provider_dataset(&self, project_id: &str, dataset_id: &str) {
        if let Err(error) = self.with_conn_mut(|conn| {
            let tx = conn
                .transaction()
                .map_err(|e| AppError::Database(e.to_string()))?;
            let is_active: Option<bool> = tx
                .query_row(
                    "SELECT is_active FROM provider_datasets
                      WHERE project_id = ? AND dataset_id = ?",
                    duckdb::params![project_id, dataset_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| AppError::Database(e.to_string()))?;
            if is_active == Some(true) {
                return Ok(());
            }
            for table in SUPERSEDED_PURGE_TABLES {
                tx.execute(
                    &format!("DELETE FROM {table} WHERE project_id = ? AND dataset_id = ?"),
                    duckdb::params![project_id, dataset_id],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            }
            tx.execute(
                "DELETE FROM provider_datasets WHERE project_id = ? AND dataset_id = ? AND is_active = FALSE",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.commit().map_err(|e| AppError::Database(e.to_string()))
        }) {
            log::warn!("Could not discard staged provider dataset {dataset_id}: {error}");
        }
    }

    /// All dataset records for one project, ordered active-first then newest-first.
    pub fn list_provider_datasets(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<ProviderDatasetRecord>> {
        self.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT dataset_id, status, archive_path, manifest_json
                       FROM provider_datasets
                      WHERE project_id = ?
                      ORDER BY is_active DESC, created_at DESC, dataset_id DESC",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let records = statement
                .query_map([project_id], |row| {
                    Ok(ProviderDatasetRecord {
                        dataset_id: row.get(0)?,
                        status: row.get(1)?,
                        archive_path: row.get(2)?,
                        manifest_json: row.get(3)?,
                    })
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(records)
        })
    }

    /// Every `dataset_id` known to `provider_datasets` across the database.
    pub fn all_provider_dataset_ids(&self) -> AppResult<HashSet<String>> {
        self.with_conn(|conn| {
            let mut statement = conn
                .prepare("SELECT dataset_id FROM provider_datasets")
                .map_err(|error| AppError::Database(error.to_string()))?;
            let ids = statement
                .query_map([], |row| row.get(0))
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<HashSet<String>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(ids)
        })
    }

    /// Store where a staged dataset's sources are archived, and their manifest.
    pub fn record_provider_dataset_archive(
        &self,
        project_id: &str,
        dataset_id: &str,
        archive_path: &str,
        manifest_json: &str,
    ) -> AppResult<()> {
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE provider_datasets
                    SET archive_path = ?, manifest_json = ?
                  WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![archive_path, manifest_json, project_id, dataset_id],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
    }

    /// Point a dataset's import record at the surviving copy of its source archive.
    pub fn update_provider_dataset_archive_path(
        &self,
        project_id: &str,
        dataset_id: &str,
        archive_path: &str,
    ) -> AppResult<()> {
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE provider_datasets
                    SET archive_path = ?
                  WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![archive_path, project_id, dataset_id],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
    }

    pub fn active_provider_dataset_id(&self, project_id: &str) -> AppResult<Option<String>> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT dataset_id FROM provider_datasets
                     WHERE project_id = ? AND is_active = TRUE LIMIT 1",
                [project_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| AppError::Database(error.to_string()))
        })
    }
}

#[cfg(test)]
#[path = "provider_tests.rs"]
mod tests;
