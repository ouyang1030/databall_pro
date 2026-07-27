use crate::error::{AppError, AppResult};
use crate::models::{
    CanonicalProviderEvent, ProviderAnalysisData, ProviderAnalysisEvent, ProviderAnalysisPlayer,
    ProviderAnalysisTeam, ProviderBundleKind, ProviderCoordinateTransform, ProviderFrameSample,
    ProviderIdentityLink, ProviderImportDiagnostics, ProviderPeriodMetadata,
    ProviderPlayerMetadata, ProviderRosterEntry, ProviderTeamMetadata, RawProviderEvent,
    DATABALLPRO_PROFILE, PROVIDER_NORMALIZATION_VERSION,
};
use std::collections::HashMap;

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
                    "SELECT event.canonical_event_id,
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
                            event.player_id
                       FROM provider_events AS event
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
                        AND event.start_x IS NOT NULL
                        AND event.start_y IS NOT NULL
                        AND COALESCE(frame.timestamp_ms, period_frame.timestamp_ms) IS NOT NULL
                      ORDER BY timestamp_ms, event.canonical_event_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let events = event_stmt
                .query_map(duckdb::params![project_id, dataset_id], |row| {
                    let (x, y) = super::frames::project_tactical_coordinate(
                        row.get(4)?,
                        row.get(5)?,
                        tactical_scale,
                    );
                    let timestamp_ms: i64 = row.get(3)?;
                    Ok(ProviderAnalysisEvent {
                        event_id: row.get(0)?,
                        event_type: row.get(1)?,
                        frame_id: row.get(2)?,
                        timestamp: timestamp_ms as f64 / 1000.0,
                        x,
                        y,
                        team_id: row.get(6)?,
                        team_side: row.get(7)?,
                        player_id: row.get(8)?,
                    })
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;

            Ok(Some(ProviderAnalysisData {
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
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &mut guard
            .as_mut()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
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
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &mut guard
            .as_mut()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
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
    }

    pub fn append_provider_frames(
        &self,
        project_id: &str,
        dataset_id: &str,
        frames: &[ProviderFrameSample],
    ) -> AppResult<()> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &mut guard
            .as_mut()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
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

        {
            let mut appender = tx
                .appender("provider_tracking_frames")
                .map_err(|e| AppError::Database(e.to_string()))?;
            for frame in frames {
                for player in &frame.players {
                    appender
                        .append_row(duckdb::params![
                            project_id,
                            dataset_id,
                            frame.frame_id,
                            frame.provider_frame_id,
                            frame.timestamp_ms,
                            frame.period_id,
                            frame.period_time_ms,
                            player.player_id,
                            player.team_id,
                            player.jersey,
                            player.is_goalkeeper,
                            player.x,
                            player.y
                        ])
                        .map_err(|e| AppError::Database(e.to_string()))?;
                }
            }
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
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &mut guard
            .as_mut()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;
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
                        event.canonical_event_id,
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
                    canonical_event_id VARCHAR NOT NULL,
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
                       event.canonical_event_id,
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
                          event.canonical_event_id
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
                   AND nearest.canonical_event_id =
                       event.canonical_event_id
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
                    canonical_event_id VARCHAR NOT NULL,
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
                       canonical_event_id,
                       frame_id,
                       offset_ms,
                       GREATEST(0.0, 1.0 - ABS(offset_ms) / ?)
                  FROM (
                    SELECT event.project_id,
                           event.dataset_id,
                           event.canonical_event_id,
                           frame.frame_id,
                           frame.period_time_ms - event.period_time_ms AS offset_ms,
                           ROW_NUMBER() OVER (
                               PARTITION BY event.project_id,
                                            event.dataset_id,
                                            event.canonical_event_id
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
                   AND candidate.canonical_event_id = event.canonical_event_id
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
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;
        let conn = &mut guard
            .as_mut()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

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
        let (synchronized_event_count, average_sync_confidence): (i64, Option<f64>) = conn
            .query_row(
                "SELECT COUNT(frame_id), AVG(sync_confidence)
                 FROM provider_events
                 WHERE project_id = ? AND dataset_id = ?",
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
    }

    pub fn discard_provider_dataset(&self, project_id: &str, dataset_id: &str) {
        if let Err(error) = self.with_conn(|conn| {
            conn.execute(
                "DELETE FROM provider_coordinate_transforms
                 WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_identity_links
                 WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_roster_entries
                 WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_periods
                 WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_teams WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_players WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_frame_metadata WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_tracking_frames WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_ball_positions WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_quality_reports WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_raw_events WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_events WHERE project_id = ? AND dataset_id = ?",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM provider_datasets WHERE project_id = ? AND dataset_id = ? AND is_active = FALSE",
                duckdb::params![project_id, dataset_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        }) {
            log::warn!("Could not discard staged provider dataset {dataset_id}: {error}");
        }
    }

    pub fn active_provider_dataset_id(&self, project_id: &str) -> AppResult<Option<String>> {
        self.with_conn(|conn| {
            let result = conn
                .query_row(
                    "SELECT dataset_id FROM provider_datasets
                     WHERE project_id = ? AND is_active = TRUE LIMIT 1",
                    [project_id],
                    |row| row.get(0),
                )
                .ok();
            Ok(result)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{BallPosition, CanonicalEventType, ProviderPlayerSample, RawProviderEvent};
    use crate::parsers::provider::{
        detect_provider_bundle, merge_provider_game_identities, parse_provider_events,
        parse_provider_metadata, stream_provider_tracking,
    };
    use std::path::PathBuf;

    fn frame(frame_id: i64, period_time_ms: i64) -> ProviderFrameSample {
        ProviderFrameSample {
            frame_id,
            provider_frame_id: format!("source-{frame_id}"),
            timestamp_ms: period_time_ms,
            absolute_timestamp_ms: Some(1_700_000_000_000 + period_time_ms),
            period_id: 1,
            period_time_ms,
            ball_status: Some("alive".to_string()),
            ball_possession: Some("home".to_string()),
            is_gap_fill: false,
            players: vec![ProviderPlayerSample {
                player_id: "player-1".to_string(),
                team_id: "home".to_string(),
                jersey: Some(9),
                is_goalkeeper: false,
                x: 1.0,
                y: 2.0,
            }],
            ball: Some(BallPosition {
                x: 1.5,
                y: 2.5,
                z: Some(0.0),
            }),
        }
    }

    fn event() -> CanonicalProviderEvent {
        CanonicalProviderEvent {
            canonical_event_id: "event-1".to_string(),
            source_event_id: "raw-1".to_string(),
            event_type: CanonicalEventType::Pass,
            subtype: None,
            period_id: 1,
            period_time_ms: 120,
            team_id: Some("home".to_string()),
            player_id: Some("player-1".to_string()),
            opponent_id: None,
            receiver_id: None,
            start_x: Some(1.0),
            start_y: Some(2.0),
            end_x: Some(3.0),
            end_y: Some(4.0),
            outcome: Some(true),
            facets_json: "{}".to_string(),
            provenance_json: "{}".to_string(),
            frame_id: None,
            sync_offset_ms: None,
            sync_method: None,
            sync_confidence: None,
        }
    }

    fn windowed_dataset(frame_count: i64, interval_ms: i64) -> DuckDb {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: ProviderBundleKind::CanonicalCsv,
            match_id: None,
            frame_rate: 1_000.0 / interval_ms as f64,
            archive_path: "sources.zip",
            manifest_json: "{}",
        })
        .unwrap();
        let frames = (0..frame_count)
            .map(|index| frame(index, index * interval_ms))
            .collect::<Vec<_>>();
        db.append_provider_frames("project", "dataset", &frames)
            .unwrap();
        db.activate_provider_dataset(
            "project",
            "dataset",
            ProviderBundleKind::CanonicalCsv,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();
        db
    }

    /// A window must decode to exactly what the whole-match read produces for
    /// the same frames, including the neighbours needed to interpolate across
    /// the window edges.
    #[test]
    fn tracking_window_matches_the_whole_match_read_and_brackets_the_range() {
        let db = windowed_dataset(50, 100);
        let all = db.get_all_imported_tracking_frames("project").unwrap();
        let window = db.get_tracking_window("project", 1.0, 2.0).unwrap();

        let extent = window.extent.expect("extent");
        assert_eq!(extent.frame_count, 50);
        assert_eq!(extent.start_timestamp, 0.0);
        assert_eq!(extent.end_timestamp, 4.9);

        // Frames 10..=20 cover [1.0, 2.0]; 9 and 21 are the bracketing frames.
        let ids = window
            .frames
            .iter()
            .map(|frame| frame.frame_id)
            .collect::<Vec<_>>();
        assert_eq!(ids.first(), Some(&9));
        assert_eq!(ids.last(), Some(&21));
        for frame in &window.frames {
            let reference = all
                .iter()
                .find(|candidate| candidate.frame_id == frame.frame_id)
                .expect("whole-match counterpart");
            assert_eq!(frame.timestamp, reference.timestamp);
            assert_eq!(frame.players.len(), reference.players.len());
            assert_eq!(
                (frame.players[0].x, frame.players[0].y),
                (reference.players[0].x, reference.players[0].y)
            );
            assert_eq!(
                frame.ball.as_ref().map(|ball| (ball.x, ball.y)),
                reference.ball.as_ref().map(|ball| (ball.x, ball.y))
            );
            assert_eq!(frame.attributes, reference.attributes);
        }
    }

    #[test]
    fn tracking_window_edges_stay_inside_the_dataset() {
        let db = windowed_dataset(10, 100);

        let leading = db.get_tracking_window("project", 0.0, 0.2).unwrap();
        assert_eq!(leading.frames.first().map(|frame| frame.frame_id), Some(0));

        let trailing = db.get_tracking_window("project", 0.8, 5.0).unwrap();
        assert_eq!(trailing.frames.last().map(|frame| frame.frame_id), Some(9));

        let beyond = db.get_tracking_window("project", 60.0, 61.0).unwrap();
        assert_eq!(beyond.frames.len(), 1, "keeps the nearest bracketing frame");
        assert!(beyond.extent.is_some());

        assert!(db.get_tracking_window("project", 2.0, 1.0).is_err());
    }

    #[test]
    fn empty_project_reports_no_extent_and_no_window_frames() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        assert!(db.tracking_extent("project").unwrap().is_none());
        let window = db.get_tracking_window("project", 0.0, 60.0).unwrap();
        assert!(window.frames.is_empty());
        assert!(window.extent.is_none());
    }

    /// Attributes the project-open cost across the queries the frontend runs
    /// before it can draw the first frame. Printed rather than asserted: the
    /// absolute numbers are machine-dependent, the ranking is what matters.
    #[test]
    #[ignore = "requires the licensed F24/F7 provider sample"]
    fn measures_project_open_query_costs() {
        let sample = std::env::var("DATABALLPRO_F24_SAMPLE_DIR")
            .expect("DATABALLPRO_F24_SAMPLE_DIR must point to the sample directory");
        let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
        let mut events = parse_provider_events(&bundle).unwrap();
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: bundle.kind,
            match_id: bundle.preflight.match_id.as_deref(),
            frame_rate: bundle.preflight.frame_rate,
            archive_path: "sources.zip",
            manifest_json: "{}",
        })
        .unwrap();
        let metadata = parse_provider_metadata(&bundle).unwrap();
        merge_provider_game_identities(&metadata, &mut events);
        db.insert_provider_metadata("project", "dataset", &metadata.teams, &metadata.players)
            .unwrap();
        db.insert_provider_game_structure(
            "project",
            "dataset",
            &metadata.periods,
            &metadata.roster,
            &metadata.identity_links,
            &metadata.transforms,
        )
        .unwrap();
        db.insert_provider_events("project", "dataset", &events.raw, &events.canonical)
            .unwrap();
        stream_provider_tracking(&bundle, |batch| {
            db.append_provider_frames("project", "dataset", batch)
        })
        .unwrap();
        db.activate_provider_dataset(
            "project",
            "dataset",
            bundle.kind,
            events.unmapped_types,
            Vec::new(),
        )
        .unwrap();

        let measure = |label: &str, run: &dyn Fn()| {
            let started = std::time::Instant::now();
            run();
            eprintln!("OPEN_COST {label}: {:?}", started.elapsed());
        };
        measure("tracking_extent", &|| {
            db.tracking_extent("project").unwrap();
        });
        measure("tracked_players", &|| {
            db.tracked_players("project").unwrap();
        });
        measure("tracked_goalkeepers", &|| {
            db.tracked_goalkeepers("project").unwrap();
        });
        measure("active_provider_analysis_data", &|| {
            db.active_provider_analysis_data("project").unwrap();
        });
        measure("first_tracking_window", &|| {
            db.get_tracking_window("project", 0.0, 60.0).unwrap();
        });
        // The timeline scan is the bulk of `detect_data_gaps`, which the store
        // awaits before anything else on the open path.
        measure("gap_timeline_scan", &|| {
            db.with_conn(|conn| {
                let mut statement = conn
                    .prepare(
                        "SELECT timestamp_ms FROM provider_frame_metadata
                          WHERE project_id = ? AND dataset_id = ?
                          ORDER BY frame_id",
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                let timestamps = statement
                    .query_map(duckdb::params!["project", "dataset"], |row| {
                        row.get::<_, i64>(0)
                    })
                    .map_err(|error| AppError::Database(error.to_string()))?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|error| AppError::Database(error.to_string()))?;
                assert_eq!(timestamps.len(), 168_829);
                Ok(())
            })
            .unwrap();
        });
    }

    /// Heatmaps used to walk every resident frame and take the selected
    /// player's position from each one. `player_track` replaces that loop with a
    /// query, so it must return exactly the same ordered points — including the
    /// tactical projection and the skipping of frames where the player has no
    /// row.
    #[test]
    fn player_track_matches_the_previous_frame_walk_point_for_point() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "non-standard",
            kind: ProviderBundleKind::OptaF24Tracab25,
            match_id: Some("match"),
            frame_rate: 25.0,
            archive_path: "archive.zip",
            manifest_json: "{}",
        })
        .unwrap();
        db.insert_provider_metadata(
            "project",
            "non-standard",
            &[
                ProviderTeamMetadata {
                    team_id: "opaque-7232".to_string(),
                    side: "Home".to_string(),
                    name: Some("Home Team".to_string()),
                },
                ProviderTeamMetadata {
                    team_id: "opaque-6991".to_string(),
                    side: "Away".to_string(),
                    name: Some("Away Team".to_string()),
                },
            ],
            &[],
        )
        .unwrap();
        // A 106 by 69 pitch makes the tactical projection non-identity, so a
        // track that forgot to project would not match the frame walk.
        db.insert_provider_game_structure(
            "project",
            "non-standard",
            &[],
            &[],
            &[],
            &[ProviderCoordinateTransform {
                transform_id: "tracking-pitch".to_string(),
                domain: "tracking".to_string(),
                period_id: Some(1),
                source_system: "tracab".to_string(),
                source_units: "centimetres".to_string(),
                source_origin: "pitch_centre".to_string(),
                target_origin: "pitch_centre".to_string(),
                pitch_length_m: 106.0,
                pitch_width_m: 69.0,
                source_to_canonical_json: "{}".to_string(),
                canonical_to_source_json: "{}".to_string(),
                orientation_policy: "home_attacks_left_to_right".to_string(),
                normalization_version: PROVIDER_NORMALIZATION_VERSION.to_string(),
                provenance_json: r#"{"source":"fixture"}"#.to_string(),
            }],
        )
        .unwrap();

        let samples = (0..5)
            .map(|index| {
                let mut sample = frame(index, index * 40);
                sample.players = vec![ProviderPlayerSample {
                    player_id: "centre".to_string(),
                    team_id: "opaque-7232".to_string(),
                    jersey: Some(8),
                    is_goalkeeper: false,
                    x: 1.5 * index as f64,
                    y: -2.25 * index as f64,
                }];
                // The away player is absent from one frame, exactly like a
                // provider drop-out the old loop skipped.
                if index != 2 {
                    sample.players.push(ProviderPlayerSample {
                        player_id: "outside".to_string(),
                        team_id: "opaque-6991".to_string(),
                        jersey: Some(9),
                        is_goalkeeper: false,
                        x: 40.0 - index as f64,
                        y: 30.0 + index as f64,
                    });
                }
                sample
            })
            .collect::<Vec<_>>();
        db.append_provider_frames("project", "non-standard", &samples)
            .unwrap();
        db.activate_provider_dataset(
            "project",
            "non-standard",
            ProviderBundleKind::OptaF24Tracab25,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();

        // The previous in-webview computation, replayed over the whole-match read.
        let frames = db.get_all_imported_tracking_frames("project").unwrap();
        let frame_walk = |team_id: &str, player_id: &str| {
            frames
                .iter()
                .filter_map(|frame| {
                    frame
                        .players
                        .iter()
                        .find(|player| player.team_id == team_id && player.player_id == player_id)
                        .map(|player| (player.x, player.y))
                })
                .collect::<Vec<_>>()
        };

        for (team_id, player_id, expected_points) in
            [("Home", "centre", 5_usize), ("Away", "outside", 4_usize)]
        {
            let expected = frame_walk(team_id, player_id);
            assert_eq!(expected.len(), expected_points);
            let track = db.player_track("project", team_id, player_id).unwrap();
            assert_eq!(
                track
                    .iter()
                    .map(|point| (point.x, point.y))
                    .collect::<Vec<_>>(),
                expected,
                "{player_id} track must match the frame walk point for point"
            );
        }

        // Guard the guard: without the projection the first away point would be
        // the stored 39.0, not the scaled value the frame walk returns.
        let away = db.player_track("project", "Away", "outside").unwrap();
        assert!((away[1].x - 39.0).abs() > 1e-6);
    }

    #[test]
    fn tracked_players_and_tracks_serve_the_analysis_dialogs() {
        let db = windowed_dataset(5, 100);
        let players = db.tracked_players("project").unwrap();
        assert_eq!(players.len(), 1);
        assert_eq!(players[0].player_id, "player-1");

        let track = db
            .player_track("project", &players[0].team_id, "player-1")
            .unwrap();
        assert_eq!(track.len(), 5);
        assert_eq!(track[0].timestamp, 0.0);
        assert_eq!((track[0].x, track[0].y), (1.0, 2.0));
        assert!(db
            .player_track("project", &players[0].team_id, "missing")
            .unwrap()
            .is_empty());
    }

    /// A period whose declared frame ids came from source line numbers, plus a
    /// second period that starts later in the canonical frame space because the
    /// stream inserted gap fills for dropped frames.
    fn dataset_with_drifted_period_bounds() -> DuckDb {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: ProviderBundleKind::OptaMatchTgv10,
            match_id: Some("match"),
            frame_rate: 10.0,
            archive_path: "archive.zip",
            manifest_json: "{}",
        })
        .unwrap();
        let period = |period_id: i32, start_frame_id: Option<i64>, end_frame_id: Option<i64>| {
            ProviderPeriodMetadata {
                period_id,
                source_period_id: period_id.to_string(),
                start_frame_id,
                end_frame_id,
                start_provider_frame_id: None,
                end_provider_frame_id: None,
                start_period_time_ms: 0,
                end_period_time_ms: None,
                start_absolute_timestamp_ms: None,
                end_absolute_timestamp_ms: None,
                is_playing_period: true,
                provenance_json: "{}".to_string(),
            }
        };
        db.insert_provider_game_structure(
            "project",
            "dataset",
            // Period 2 claims frame 2 because it is the third *line* of the
            // source file; the stream put it at frame 5 after three gap fills.
            &[
                period(1, None, None),
                period(2, Some(2), Some(2)),
                period(3, Some(9), Some(9)),
            ],
            &[],
            &[],
            &[ProviderCoordinateTransform {
                transform_id: "tgv-tracking-period-1".to_string(),
                domain: "tracking".to_string(),
                period_id: Some(1),
                source_system: "tgv".to_string(),
                source_units: "metres".to_string(),
                source_origin: "pitch_centre".to_string(),
                target_origin: "pitch_centre".to_string(),
                pitch_length_m: 105.0,
                pitch_width_m: 68.0,
                source_to_canonical_json: "{}".to_string(),
                canonical_to_source_json: "{}".to_string(),
                orientation_policy: "home_attacks_left_to_right".to_string(),
                normalization_version: PROVIDER_NORMALIZATION_VERSION.to_string(),
                provenance_json: "{}".to_string(),
            }],
        )
        .unwrap();
        let mut frames = vec![frame(0, 0), frame(1, 100)];
        for frame_id in 2..=5 {
            let mut sample = frame(frame_id, 0);
            sample.period_id = 2;
            sample.period_time_ms = (frame_id - 2) * 100;
            sample.is_gap_fill = frame_id < 5;
            frames.push(sample);
        }
        db.append_provider_frames("project", "dataset", &frames)
            .unwrap();
        db
    }

    #[test]
    fn period_frame_bounds_are_reconciled_from_the_streamed_frames() {
        let db = dataset_with_drifted_period_bounds();
        db.reconcile_provider_period_frame_bounds("project", "dataset")
            .unwrap();

        db.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT period_id, start_frame_id, end_frame_id
                       FROM provider_periods
                      WHERE project_id = 'project' AND dataset_id = 'dataset'
                      ORDER BY period_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let bounds = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i32>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                    ))
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            assert_eq!(
                bounds,
                vec![
                    // Filled in for an adapter that leaves them empty.
                    (1, Some(0), Some(1)),
                    // Corrected from the drifted line-number guess.
                    (2, Some(2), Some(5)),
                    // A declared period with no persisted frames is untouched.
                    (3, Some(9), Some(9)),
                ]
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn reconciled_period_bounds_keep_unsynchronized_events_in_the_analysis_read() {
        let db = dataset_with_drifted_period_bounds();
        db.insert_provider_metadata(
            "project",
            "dataset",
            &[ProviderTeamMetadata {
                team_id: "home".to_string(),
                side: "Home".to_string(),
                name: Some("Home".to_string()),
            }],
            &[],
        )
        .unwrap();
        // A second-half event that synchronization never matched to a frame:
        // its timestamp can only come from the period's first frame.
        let mut unsynchronized = event();
        unsynchronized.period_id = 2;
        unsynchronized.period_time_ms = 200;
        unsynchronized.frame_id = None;
        db.insert_provider_events("project", "dataset", &[], &[unsynchronized])
            .unwrap();
        db.activate_provider_dataset(
            "project",
            "dataset",
            ProviderBundleKind::OptaMatchTgv10,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();

        db.reconcile_provider_period_frame_bounds("project", "dataset")
            .unwrap();
        let analysis = db
            .active_provider_analysis_data("project")
            .unwrap()
            .expect("active dataset");
        assert_eq!(analysis.events.len(), 1);
        // Period 2 starts at canonical frame 2, whose timestamp is 0 ms, so an
        // event 200 ms into the period lands at 0.2 s.
        assert!((analysis.events[0].timestamp - 0.2).abs() < 1e-9);
    }

    #[test]
    fn drifted_period_bounds_silently_drop_unsynchronized_events() {
        let db = dataset_with_drifted_period_bounds();
        db.insert_provider_metadata(
            "project",
            "dataset",
            &[ProviderTeamMetadata {
                team_id: "home".to_string(),
                side: "Home".to_string(),
                name: Some("Home".to_string()),
            }],
            &[],
        )
        .unwrap();
        let mut unsynchronized = event();
        unsynchronized.period_id = 3;
        unsynchronized.period_time_ms = 200;
        unsynchronized.frame_id = None;
        db.insert_provider_events("project", "dataset", &[], &[unsynchronized])
            .unwrap();
        db.activate_provider_dataset(
            "project",
            "dataset",
            ProviderBundleKind::OptaMatchTgv10,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();

        // Period 3 declares frame 9, which no frame row carries — the exact
        // shape a drifted line-number bound produces. The analysis read has no
        // timestamp for the event and omits it rather than reporting a gap.
        let analysis = db
            .active_provider_analysis_data("project")
            .unwrap()
            .expect("active dataset");
        assert!(analysis.events.is_empty());
    }

    /// The CSV import adapter records no coordinate transforms, so the Pitch
    /// and analysis reads must fall back to the raw CSV space instead of
    /// failing on missing pitch dimensions.
    #[test]
    fn csv_import_datasets_stay_readable_without_recorded_pitch_dimensions() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "csv-dataset",
            kind: ProviderBundleKind::CanonicalCsv,
            match_id: None,
            frame_rate: 0.0,
            archive_path: "sources.zip",
            manifest_json: "{}",
        })
        .unwrap();
        db.append_provider_frames("project", "csv-dataset", &[frame(0, 0)])
            .unwrap();
        db.activate_provider_dataset(
            "project",
            "csv-dataset",
            ProviderBundleKind::CanonicalCsv,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();

        let frames = db.get_all_imported_tracking_frames("project").unwrap();
        assert_eq!(frames.len(), 1);
        let player = &frames[0].players[0];
        assert_eq!((player.x, player.y), (1.0, 2.0));
        let ball = frames[0].ball.as_ref().expect("CSV import ball position");
        assert_eq!((ball.x, ball.y), (1.5, 2.5));
        assert!(db.get_frame_at_timestamp("project", 0.0).unwrap().is_some());
        assert!(db
            .active_provider_analysis_data("project")
            .unwrap()
            .is_some());

        // CSV import is served by the same windowed path as native datasets.
        let window = db.get_tracking_window("project", 0.0, 60.0).unwrap();
        assert_eq!(window.frames.len(), 1);
        assert_eq!(
            (window.frames[0].players[0].x, window.frames[0].players[0].y),
            (1.0, 2.0)
        );
        assert_eq!(
            window.extent.map(|extent| extent.frame_count),
            Some(1),
            "CSV import reports its extent like any other dataset"
        );
    }

    /// A batch writes frame metadata, player rows and ball rows separately. If
    /// a later table rejects a row the earlier ones must not survive, otherwise
    /// quality and synchronization run over frames whose players are missing.
    #[test]
    fn a_rejected_frame_batch_leaves_no_partial_rows() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: ProviderBundleKind::OptaMatchTgv10,
            match_id: Some("match"),
            frame_rate: 10.0,
            archive_path: "archive.zip",
            manifest_json: "{}",
        })
        .unwrap();
        db.append_provider_frames("project", "dataset", &[frame(0, 0)])
            .unwrap();

        // Frame 1 is new, so its metadata row is accepted; the two identical
        // player ids then collide on provider_tracking_frames' primary key.
        let mut conflicting = frame(1, 100);
        conflicting.players.push(conflicting.players[0].clone());
        let error = db
            .append_provider_frames("project", "dataset", &[conflicting])
            .expect_err("the duplicate player row must be rejected");
        assert!(matches!(error, AppError::Database(_)), "{error:?}");

        db.with_conn(|conn| {
            let count = |table: &str| -> i64 {
                conn.query_row(
                    &format!(
                        "SELECT COUNT(*) FROM {table}
                          WHERE project_id = 'project' AND dataset_id = 'dataset'
                            AND frame_id = 1"
                    ),
                    [],
                    |row| row.get(0),
                )
                .unwrap()
            };
            assert_eq!(
                count("provider_frame_metadata"),
                0,
                "orphaned frame metadata"
            );
            assert_eq!(count("provider_tracking_frames"), 0);
            assert_eq!(count("provider_ball_positions"), 0);
            // The batch that did succeed is untouched.
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM provider_frame_metadata
                      WHERE project_id = 'project' AND dataset_id = 'dataset'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                1
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn superseded_datasets_release_their_rows_but_keep_the_import_record() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();

        for dataset_id in ["first", "second"] {
            db.begin_provider_dataset(NewProviderDataset {
                project_id: "project",
                dataset_id,
                kind: ProviderBundleKind::OptaMatchTgv10,
                match_id: Some("match"),
                frame_rate: 10.0,
                archive_path: &format!("{dataset_id}.zip"),
                manifest_json: "{}",
            })
            .unwrap();
            db.insert_provider_metadata(
                "project",
                dataset_id,
                &[ProviderTeamMetadata {
                    team_id: "home".to_string(),
                    side: "Home".to_string(),
                    name: Some("Home".to_string()),
                }],
                &[],
            )
            .unwrap();
            db.insert_provider_game_structure(
                "project",
                dataset_id,
                &[],
                &[],
                &[],
                &[ProviderCoordinateTransform {
                    transform_id: "tgv-tracking-period-1".to_string(),
                    domain: "tracking".to_string(),
                    period_id: Some(1),
                    source_system: "tgv".to_string(),
                    source_units: "metres".to_string(),
                    source_origin: "pitch_centre".to_string(),
                    target_origin: "pitch_centre".to_string(),
                    pitch_length_m: 105.0,
                    pitch_width_m: 68.0,
                    source_to_canonical_json: "{}".to_string(),
                    canonical_to_source_json: "{}".to_string(),
                    orientation_policy: "home_attacks_left_to_right".to_string(),
                    normalization_version: PROVIDER_NORMALIZATION_VERSION.to_string(),
                    provenance_json: "{}".to_string(),
                }],
            )
            .unwrap();
            db.append_provider_frames("project", dataset_id, &[frame(0, 0), frame(1, 100)])
                .unwrap();
            db.activate_provider_dataset(
                "project",
                dataset_id,
                ProviderBundleKind::OptaMatchTgv10,
                Vec::new(),
                Vec::new(),
            )
            .unwrap();
        }

        db.with_conn(|conn| {
            let rows_for = |dataset_id: &str| -> i64 {
                conn.query_row(
                    "SELECT COUNT(*) FROM provider_tracking_frames
                      WHERE project_id = 'project' AND dataset_id = ?",
                    [dataset_id],
                    |row| row.get(0),
                )
                .unwrap()
            };
            // Re-importing a match no longer keeps a second copy of its frames.
            assert_eq!(rows_for("first"), 0);
            assert_eq!(rows_for("second"), 2);
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM provider_teams
                      WHERE project_id = 'project' AND dataset_id = 'first'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                0
            );

            // The import record survives, so the project keeps its history and
            // the archived source bytes stay addressable.
            let (status, archive, is_active): (String, String, bool) = conn
                .query_row(
                    "SELECT status, archive_path, is_active FROM provider_datasets
                      WHERE project_id = 'project' AND dataset_id = 'first'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .unwrap();
            assert_eq!(status, "superseded");
            assert_eq!(archive, "first.zip");
            assert!(!is_active);
            Ok(())
        })
        .unwrap();

        assert_eq!(
            db.active_provider_dataset_id("project").unwrap().as_deref(),
            Some("second")
        );
        assert_eq!(
            db.get_all_imported_tracking_frames("project")
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn a_staged_dataset_survives_another_datasets_activation() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        for dataset_id in ["active", "staging"] {
            db.begin_provider_dataset(NewProviderDataset {
                project_id: "project",
                dataset_id,
                kind: ProviderBundleKind::OptaMatchTgv10,
                match_id: Some("match"),
                frame_rate: 10.0,
                archive_path: "archive.zip",
                manifest_json: "{}",
            })
            .unwrap();
            db.append_provider_frames("project", dataset_id, &[frame(0, 0)])
                .unwrap();
        }
        db.activate_provider_dataset(
            "project",
            "active",
            ProviderBundleKind::OptaMatchTgv10,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();

        // The purge is scoped to 'superseded'; an import still being written
        // must not lose its rows underneath it.
        db.with_conn(|conn| {
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM provider_tracking_frames
                      WHERE project_id = 'project' AND dataset_id = 'staging'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
                1
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn activation_is_atomic_and_preserves_ai_rows() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO tracking_frames
                 (project_id, frame_id, timestamp_ms, player_id, team_id, x, y, source, video_id)
                 VALUES ('project', 99, 99, 'ai-player', NULL, 0, 0, 'ai', 'video')",
                [],
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
        .unwrap();

        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "first",
            kind: ProviderBundleKind::OptaMatchTgv10,
            match_id: Some("match"),
            frame_rate: 10.0,
            archive_path: "archive.zip",
            manifest_json: "{}",
        })
        .unwrap();
        db.insert_provider_game_structure(
            "project",
            "first",
            &[],
            &[],
            &[],
            &[ProviderCoordinateTransform {
                transform_id: "tracking-pitch".to_string(),
                domain: "tracking".to_string(),
                period_id: None,
                source_system: "fixture".to_string(),
                source_units: "metres".to_string(),
                source_origin: "pitch_centre".to_string(),
                target_origin: "pitch_centre".to_string(),
                pitch_length_m: 105.0,
                pitch_width_m: 68.0,
                source_to_canonical_json: "{}".to_string(),
                canonical_to_source_json: "{}".to_string(),
                orientation_policy: "home_attacks_left_to_right".to_string(),
                normalization_version: PROVIDER_NORMALIZATION_VERSION.to_string(),
                provenance_json: r#"{"source":"fixture"}"#.to_string(),
            }],
        )
        .unwrap();
        db.append_provider_frames("project", "first", &[frame(0, 100), frame(1, 200)])
            .unwrap();
        db.insert_provider_events(
            "project",
            "first",
            &[RawProviderEvent {
                source_event_id: "raw-1".to_string(),
                ordinal: 0,
                period_id: 1,
                period_time_ms: 120,
                original_type: "Pass".to_string(),
                team_id: Some("home".to_string()),
                player_id: Some("player-1".to_string()),
                raw_payload: "{}".to_string(),
            }],
            &[event()],
        )
        .unwrap();
        db.synchronize_provider_events_by_clock(
            "project",
            "first",
            "period_clock_nearest_100ms",
            1.0,
        )
        .unwrap();
        let diagnostics = db
            .activate_provider_dataset(
                "project",
                "first",
                ProviderBundleKind::OptaMatchTgv10,
                Vec::new(),
                Vec::new(),
            )
            .unwrap();
        assert_eq!(diagnostics.frame_count, 2);
        assert_eq!(diagnostics.synchronized_event_count, 1);
        assert_eq!(diagnostics.canonical_event_counts.get("pass"), Some(&1));
        let loaded_frames = db.get_all_imported_tracking_frames("project").unwrap();
        assert_eq!(
            loaded_frames[0].attributes.get("ball_status"),
            Some(&"alive".to_string())
        );
        let quality_report = db.compute_tracking_qc("project").unwrap();
        assert_eq!(quality_report.total_frames, 2);
        assert_eq!(quality_report.total_player_rows, 2);
        assert_eq!(
            db.compute_physical_metrics("project", None).unwrap().len(),
            1
        );
        assert_eq!(
            db.compute_team_distance_timeline("project").unwrap().len(),
            1
        );
        assert_eq!(db.imported_tracking_summary("project").unwrap(), (2, 2, 2));
        assert_eq!(
            db.with_conn(|conn| {
                let ai_rows = conn
                    .query_row(
                        "SELECT COUNT(*) FROM tracking_frames
                         WHERE project_id = 'project' AND source = 'ai'",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                let legacy_provider_rows = conn
                    .query_row(
                        "SELECT COUNT(*) FROM tracking_frames
                         WHERE project_id = 'project'
                           AND COALESCE(source, 'csv') = 'csv'",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .map_err(|error| AppError::Database(error.to_string()))?;
                Ok((ai_rows, legacy_provider_rows))
            })
            .unwrap(),
            (1, 0)
        );
        assert_eq!(
            db.with_conn(|conn| {
                conn.query_row(
                    "SELECT frame_id FROM provider_events
                     WHERE project_id = 'project' AND dataset_id = 'first'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))
            })
            .unwrap(),
            0
        );

        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "invalid",
            kind: ProviderBundleKind::OptaMatchTgv10,
            match_id: Some("match"),
            frame_rate: 10.0,
            archive_path: "invalid.zip",
            manifest_json: "{}",
        })
        .unwrap();
        assert!(db
            .activate_provider_dataset(
                "project",
                "invalid",
                ProviderBundleKind::OptaMatchTgv10,
                Vec::new(),
                Vec::new(),
            )
            .is_err());
        assert_eq!(
            db.active_provider_dataset_id("project").unwrap().as_deref(),
            Some("first")
        );
    }

    #[test]
    fn pitch_reads_standard_projection_without_mutating_physical_provider_rows() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "non-standard",
            kind: ProviderBundleKind::OptaF24Tracab25,
            match_id: Some("match"),
            frame_rate: 25.0,
            archive_path: "archive.zip",
            manifest_json: "{}",
        })
        .unwrap();
        db.insert_provider_metadata(
            "project",
            "non-standard",
            &[
                ProviderTeamMetadata {
                    team_id: "opaque-7232".to_string(),
                    side: "Home".to_string(),
                    name: Some("Home Team".to_string()),
                },
                ProviderTeamMetadata {
                    team_id: "opaque-6991".to_string(),
                    side: "Away".to_string(),
                    name: Some("Away Team".to_string()),
                },
            ],
            &[
                ProviderPlayerMetadata {
                    player_id: "centre".to_string(),
                    team_id: "opaque-7232".to_string(),
                    side: "Home".to_string(),
                    name: Some("Home Midfielder".to_string()),
                    jersey: Some(8),
                    is_goalkeeper: false,
                },
                ProviderPlayerMetadata {
                    player_id: "outside".to_string(),
                    team_id: "opaque-6991".to_string(),
                    side: "Away".to_string(),
                    name: Some("Away Forward".to_string()),
                    jersey: Some(9),
                    is_goalkeeper: false,
                },
            ],
        )
        .unwrap();
        db.insert_provider_game_structure(
            "project",
            "non-standard",
            &[ProviderPeriodMetadata {
                period_id: 1,
                source_period_id: "1".to_string(),
                start_frame_id: Some(0),
                end_frame_id: Some(0),
                start_provider_frame_id: Some("source-0".to_string()),
                end_provider_frame_id: Some("source-0".to_string()),
                start_period_time_ms: 0,
                end_period_time_ms: Some(0),
                start_absolute_timestamp_ms: Some(1_700_000_000_000),
                end_absolute_timestamp_ms: Some(1_700_000_000_000),
                is_playing_period: true,
                provenance_json: "{}".to_string(),
            }],
            &[],
            &[],
            &[ProviderCoordinateTransform {
                transform_id: "tracking-pitch".to_string(),
                domain: "tracking".to_string(),
                period_id: Some(1),
                source_system: "tracab".to_string(),
                source_units: "centimetres".to_string(),
                source_origin: "pitch_centre".to_string(),
                target_origin: "pitch_centre".to_string(),
                pitch_length_m: 106.0,
                pitch_width_m: 69.0,
                source_to_canonical_json: "{}".to_string(),
                canonical_to_source_json: "{}".to_string(),
                orientation_policy: "home_attacks_left_to_right".to_string(),
                normalization_version: PROVIDER_NORMALIZATION_VERSION.to_string(),
                provenance_json: r#"{"source":"fixture"}"#.to_string(),
            }],
        )
        .unwrap();

        let mut sample = frame(0, 0);
        sample.players = vec![
            ProviderPlayerSample {
                player_id: "centre".to_string(),
                team_id: "opaque-7232".to_string(),
                jersey: Some(8),
                is_goalkeeper: false,
                x: 0.0,
                y: 0.0,
            },
            ProviderPlayerSample {
                player_id: "outside".to_string(),
                team_id: "opaque-6991".to_string(),
                jersey: Some(9),
                is_goalkeeper: false,
                x: 54.0,
                y: 35.0,
            },
        ];
        sample.ball = Some(BallPosition {
            x: 53.0,
            y: 34.5,
            z: Some(1.2),
        });
        db.append_provider_frames("project", "non-standard", &[sample])
            .unwrap();
        let mut provider_event = event();
        provider_event.team_id = Some("opaque-7232".to_string());
        provider_event.player_id = Some("centre".to_string());
        provider_event.start_x = Some(53.0);
        provider_event.start_y = Some(34.5);
        provider_event.frame_id = None;
        db.insert_provider_events("project", "non-standard", &[], &[provider_event])
            .unwrap();
        db.activate_provider_dataset(
            "project",
            "non-standard",
            ProviderBundleKind::OptaF24Tracab25,
            Vec::new(),
            Vec::new(),
        )
        .unwrap();

        let frames = db.get_all_imported_tracking_frames("project").unwrap();
        let frame = &frames[0];
        let centre = frame
            .players
            .iter()
            .find(|player| player.player_id == "centre")
            .unwrap();
        assert_eq!((centre.x, centre.y), (0.0, 0.0));
        assert_eq!(centre.team_id, "Home");
        let outside = frame
            .players
            .iter()
            .find(|player| player.player_id == "outside")
            .unwrap();
        assert!(outside.x > 52.5);
        assert!(outside.y > 34.0);
        assert_eq!(outside.team_id, "Away");
        let ball = frame.ball.as_ref().unwrap();
        assert!((ball.x - 52.5).abs() < 1e-9);
        assert!((ball.y - 34.0).abs() < 1e-9);
        assert_eq!(ball.z, Some(1.2));
        assert_eq!(
            frame.attributes.get("coordinate_space"),
            Some(&"tactical_standard_105x68_v1".to_string())
        );

        let single = db.get_frame_at_timestamp("project", 0.0).unwrap().unwrap();
        assert_eq!(single.players.len(), 2);
        assert_eq!(
            single
                .players
                .iter()
                .map(|player| player.team_id.as_str())
                .collect::<Vec<_>>(),
            ["Home", "Away"]
        );
        assert_eq!(
            single.attributes.get("coordinate_space"),
            Some(&"tactical_standard_105x68_v1".to_string())
        );

        let analysis = db
            .active_provider_analysis_data("project")
            .unwrap()
            .unwrap();
        assert_eq!(analysis.teams[0].name.as_deref(), Some("Home Team"));
        assert_eq!(analysis.players[0].name.as_deref(), Some("Home Midfielder"));
        assert_eq!(analysis.players[0].jersey, Some(8));
        assert_eq!(analysis.events.len(), 1);
        assert_eq!(analysis.events[0].team_side.as_deref(), Some("Home"));
        assert_eq!(analysis.events[0].player_id.as_deref(), Some("centre"));
        assert_eq!(analysis.events[0].frame_id, None);
        assert!((analysis.events[0].timestamp - 0.12).abs() < 1e-9);
        assert!((analysis.events[0].x - 52.5).abs() < 1e-9);
        assert!((analysis.events[0].y - 34.0).abs() < 1e-9);

        db.with_conn(|conn| {
            let stored: (String, f64, f64) = conn
                .query_row(
                    "SELECT team_id, x, y
                       FROM provider_tracking_frames
                      WHERE project_id = 'project'
                        AND dataset_id = 'non-standard'
                        AND player_id = 'outside'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            assert_eq!(stored, ("opaque-6991".to_string(), 54.0, 35.0));
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn tgv_direct_sync_is_period_scoped_deterministic_and_event_specific() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: ProviderBundleKind::OptaMatchTgv10,
            match_id: Some("match"),
            frame_rate: 10.0,
            archive_path: "archive.zip",
            manifest_json: "{}",
        })
        .unwrap();
        db.append_provider_frames("project", "dataset", &[frame(0, 100), frame(1, 200)])
            .unwrap();

        let mut first = event();
        first.period_time_ms = 120;
        let mut tie = event();
        tie.canonical_event_id = "event-2".to_string();
        tie.source_event_id = "raw-2".to_string();
        tie.period_time_ms = 150;
        let mut outside = event();
        outside.canonical_event_id = "event-3".to_string();
        outside.source_event_id = "raw-3".to_string();
        outside.period_time_ms = 251;
        let raw = [("raw-1", 120), ("raw-2", 150), ("raw-3", 251)]
            .into_iter()
            .enumerate()
            .map(
                |(ordinal, (source_event_id, period_time_ms))| RawProviderEvent {
                    source_event_id: source_event_id.to_string(),
                    ordinal: ordinal as i64,
                    period_id: 1,
                    period_time_ms,
                    original_type: "Pass".to_string(),
                    team_id: Some("home".to_string()),
                    player_id: Some("player-1".to_string()),
                    raw_payload: "{}".to_string(),
                },
            )
            .collect::<Vec<_>>();
        db.insert_provider_events("project", "dataset", &raw, &[first, tie, outside])
            .unwrap();
        db.synchronize_tgv_events_by_period_clock("project", "dataset")
            .unwrap();

        db.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT canonical_event_id, frame_id, sync_offset_ms,
                            sync_method, sync_confidence
                       FROM provider_events
                      WHERE project_id = 'project' AND dataset_id = 'dataset'
                      ORDER BY canonical_event_id",
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<f64>>(4)?,
                    ))
                })
                .map_err(|error| AppError::Database(error.to_string()))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| AppError::Database(error.to_string()))?;
            assert_eq!(
                rows[0],
                (
                    "event-1".to_string(),
                    Some(0),
                    Some(-20),
                    Some("tgv_period_clock_direct_100ms".to_string()),
                    Some(0.8)
                )
            );
            assert_eq!(rows[1].1, Some(0), "a 50ms tie chooses the earlier frame");
            assert_eq!(rows[1].2, Some(-50));
            assert_eq!(rows[1].4, Some(0.5));
            assert_eq!(
                rows[2],
                ("event-3".to_string(), None, None, None, None),
                "events outside the validated half-cadence window remain unmatched"
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn tgv_25hz_direct_sync_uses_a_40ms_cadence_window() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset-25",
            kind: ProviderBundleKind::OptaMatchTgv25,
            match_id: Some("match"),
            frame_rate: 25.0,
            archive_path: "archive.zip",
            manifest_json: "{}",
        })
        .unwrap();
        db.append_provider_frames("project", "dataset-25", &[frame(0, 0), frame(1, 40)])
            .unwrap();

        let raw = RawProviderEvent {
            source_event_id: "raw-1".to_string(),
            ordinal: 0,
            period_id: 1,
            period_time_ms: 20,
            original_type: "Pass".to_string(),
            team_id: Some("home".to_string()),
            player_id: Some("player-1".to_string()),
            raw_payload: "{}".to_string(),
        };
        let mut canonical = event();
        canonical.period_time_ms = 20;
        db.insert_provider_events("project", "dataset-25", &[raw], &[canonical])
            .unwrap();
        db.synchronize_tgv_events_by_period_clock("project", "dataset-25")
            .unwrap();

        db.with_conn(|conn| {
            let synchronized: (Option<i64>, Option<i64>, Option<String>, Option<f64>) = conn
                .query_row(
                    "SELECT frame_id, sync_offset_ms, sync_method, sync_confidence
                       FROM provider_events
                      WHERE project_id = 'project' AND dataset_id = 'dataset-25'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            assert_eq!(
                synchronized,
                (
                    Some(0),
                    Some(-20),
                    Some("tgv_period_clock_direct_40ms".to_string()),
                    Some(0.5)
                )
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn provider_schema_upgrade_keeps_appender_column_order() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.with_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE provider_frame_metadata (
                    project_id VARCHAR NOT NULL,
                    dataset_id VARCHAR NOT NULL,
                    frame_id BIGINT NOT NULL,
                    provider_frame_id VARCHAR NOT NULL,
                    timestamp_ms BIGINT NOT NULL,
                    period_id INTEGER NOT NULL,
                    period_time_ms BIGINT NOT NULL,
                    ball_status VARCHAR,
                    ball_possession VARCHAR,
                    PRIMARY KEY (project_id, dataset_id, frame_id)
                 );
                 CREATE TABLE provider_events (
                    project_id VARCHAR NOT NULL,
                    dataset_id VARCHAR NOT NULL,
                    canonical_event_id VARCHAR NOT NULL,
                    source_event_id VARCHAR NOT NULL,
                    semantic_profile VARCHAR NOT NULL,
                    event_type VARCHAR NOT NULL,
                    subtype VARCHAR,
                    period_id INTEGER NOT NULL,
                    period_time_ms BIGINT NOT NULL,
                    team_id VARCHAR,
                    player_id VARCHAR,
                    opponent_id VARCHAR,
                    receiver_id VARCHAR,
                    start_x DOUBLE,
                    start_y DOUBLE,
                    end_x DOUBLE,
                    end_y DOUBLE,
                    outcome BOOLEAN,
                    facets_json VARCHAR NOT NULL,
                    provenance_json VARCHAR NOT NULL,
                    frame_id BIGINT,
                    sync_offset_ms BIGINT,
                    sync_method VARCHAR,
                    sync_confidence DOUBLE,
                    PRIMARY KEY (project_id, dataset_id, canonical_event_id)
                 );",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
            Ok(())
        })
        .unwrap();
        db.init_schema().unwrap();
        db.append_provider_frames("project", "dataset", &[frame(0, 100)])
            .unwrap();
        db.insert_provider_events(
            "project",
            "dataset",
            &[RawProviderEvent {
                source_event_id: "raw-1".to_string(),
                ordinal: 0,
                period_id: 1,
                period_time_ms: 100,
                original_type: "Pass".to_string(),
                team_id: Some("home".to_string()),
                player_id: Some("player-1".to_string()),
                raw_payload: "{}".to_string(),
            }],
            &[event()],
        )
        .unwrap();
        db.with_conn(|conn| {
            let absolute_timestamp: i64 = conn
                .query_row(
                    "SELECT absolute_timestamp_ms
                     FROM provider_frame_metadata
                     WHERE project_id = 'project' AND dataset_id = 'dataset'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            let normalization_version: String = conn
                .query_row(
                    "SELECT normalization_version
                     FROM provider_events
                     WHERE project_id = 'project' AND dataset_id = 'dataset'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            assert_eq!(absolute_timestamp, 1_700_000_000_100);
            assert_eq!(normalization_version, PROVIDER_NORMALIZATION_VERSION);
            for table in [
                "provider_periods",
                "provider_roster_entries",
                "provider_identity_links",
                "provider_coordinate_transforms",
            ] {
                let row_count: i64 = conn
                    .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                        row.get(0)
                    })
                    .map_err(|error| AppError::Database(error.to_string()))?;
                assert_eq!(row_count, 0);
            }
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn provider_game_structure_round_trips_and_staged_cleanup_is_scoped() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: ProviderBundleKind::OptaF24Tracab25,
            match_id: Some("match"),
            frame_rate: 25.0,
            archive_path: "archive.zip",
            manifest_json: "{}",
        })
        .unwrap();

        db.insert_provider_game_structure(
            "project",
            "dataset",
            &[ProviderPeriodMetadata {
                period_id: 1,
                source_period_id: "first-half".to_string(),
                start_frame_id: Some(0),
                end_frame_id: Some(67_499),
                start_provider_frame_id: Some("1802775".to_string()),
                end_provider_frame_id: Some("1870274".to_string()),
                start_period_time_ms: 0,
                end_period_time_ms: Some(2_699_960),
                start_absolute_timestamp_ms: Some(1_700_000_000_000),
                end_absolute_timestamp_ms: Some(1_700_002_699_960),
                is_playing_period: true,
                provenance_json: r#"{"source":"tracab_metadata"}"#.to_string(),
            }],
            &[ProviderRosterEntry {
                roster_entry_id: "f7:player-9:starter".to_string(),
                source_system: "opta_f7".to_string(),
                source_player_id: "player-9".to_string(),
                canonical_player_id: Some("canonical-home-9".to_string()),
                team_id: "home".to_string(),
                side: "Home".to_string(),
                display_name: Some("Fixture Forward".to_string()),
                jersey: Some(9),
                position: Some("Forward".to_string()),
                is_starting: Some(true),
                is_goalkeeper: false,
                active_from_period_id: Some(1),
                active_from_ms: Some(0),
                active_to_period_id: Some(2),
                active_to_ms: Some(5_400_000),
                provenance_json: r#"{"source":"f7"}"#.to_string(),
            }],
            &[ProviderIdentityLink {
                identity_link_id: "f7-player-9--tracab-player-90".to_string(),
                left_source_system: "opta_f7".to_string(),
                left_player_id: "player-9".to_string(),
                right_source_system: "tracab".to_string(),
                right_player_id: "player-90".to_string(),
                canonical_player_id: Some("canonical-home-9".to_string()),
                team_id: Some("home".to_string()),
                method: "jersey".to_string(),
                confidence: Some(0.9),
                status: "proposed".to_string(),
                user_confirmed: false,
                evidence_json: r#"{"jersey":9}"#.to_string(),
            }],
            &[ProviderCoordinateTransform {
                transform_id: "tracab-tracking-period-1".to_string(),
                domain: "tracking".to_string(),
                period_id: Some(1),
                source_system: "tracab".to_string(),
                source_units: "centimetres".to_string(),
                source_origin: "pitch_centre".to_string(),
                target_origin: "pitch_centre".to_string(),
                pitch_length_m: 105.0,
                pitch_width_m: 68.0,
                source_to_canonical_json: r#"{"scale":[0.01,0.01],"offset":[0,0]}"#.to_string(),
                canonical_to_source_json: r#"{"scale":[100,100],"offset":[0,0]}"#.to_string(),
                orientation_policy: "home_attacks_left_to_right".to_string(),
                normalization_version: PROVIDER_NORMALIZATION_VERSION.to_string(),
                provenance_json: r#"{"source":"tracab_metadata"}"#.to_string(),
            }],
        )
        .unwrap();

        db.with_conn(|conn| {
            let counts = [
                "provider_periods",
                "provider_roster_entries",
                "provider_identity_links",
                "provider_coordinate_transforms",
            ]
            .map(|table| {
                conn.query_row(
                    &format!(
                        "SELECT COUNT(*) FROM {table}
                         WHERE project_id = 'project' AND dataset_id = 'dataset'"
                    ),
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap()
            });
            assert_eq!(counts, [1, 1, 1, 1]);

            let (source_period_id, start_frame, end_time): (String, i64, i64) = conn
                .query_row(
                    "SELECT source_period_id, start_frame_id, end_period_time_ms
                     FROM provider_periods
                     WHERE project_id = 'project' AND dataset_id = 'dataset'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            assert_eq!(source_period_id, "first-half");
            assert_eq!(start_frame, 0);
            assert_eq!(end_time, 2_699_960);

            let (method, confidence, confirmed): (String, f64, bool) = conn
                .query_row(
                    "SELECT method, confidence, user_confirmed
                     FROM provider_identity_links
                     WHERE project_id = 'project' AND dataset_id = 'dataset'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            assert_eq!(method, "jersey");
            assert_eq!(confidence, 0.9);
            assert!(!confirmed);

            let inverse: String = conn
                .query_row(
                    "SELECT canonical_to_source_json
                     FROM provider_coordinate_transforms
                     WHERE project_id = 'project' AND dataset_id = 'dataset'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| AppError::Database(error.to_string()))?;
            assert_eq!(inverse, r#"{"scale":[100,100],"offset":[0,0]}"#);
            Ok(())
        })
        .unwrap();

        db.discard_provider_dataset("project", "dataset");
        db.with_conn(|conn| {
            for table in [
                "provider_periods",
                "provider_roster_entries",
                "provider_identity_links",
                "provider_coordinate_transforms",
            ] {
                let row_count: i64 = conn
                    .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                        row.get(0)
                    })
                    .map_err(|error| AppError::Database(error.to_string()))?;
                assert_eq!(row_count, 0);
            }
            Ok(())
        })
        .unwrap();
    }

    #[allow(clippy::too_many_arguments)]
    fn assert_full_match_tgv_import(
        environment_key: &str,
        expected_kind: ProviderBundleKind,
        expected_frames: i64,
        expected_raw_events: i64,
        minimum_canonical_events: usize,
        minimum_ball_frames: i64,
        minimum_synchronized_events: i64,
        expected_largest_gap_sec: f64,
        expected_duration_sec: f64,
        maximum_effective_hz: f64,
    ) {
        let sample = std::env::var(environment_key)
            .unwrap_or_else(|_| panic!("{environment_key} must point to the sample directory"));
        let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
        assert_eq!(bundle.kind, expected_kind);
        let mut events = parse_provider_events(&bundle).unwrap();
        assert!(events.canonical.len() >= minimum_canonical_events);
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: bundle.kind,
            match_id: bundle.preflight.match_id.as_deref(),
            frame_rate: bundle.preflight.frame_rate,
            archive_path: "sources.zip",
            manifest_json: "{}",
        })
        .unwrap();
        let metadata = parse_provider_metadata(&bundle).unwrap();
        merge_provider_game_identities(&metadata, &mut events);
        db.insert_provider_metadata("project", "dataset", &metadata.teams, &metadata.players)
            .unwrap();
        db.insert_provider_game_structure(
            "project",
            "dataset",
            &metadata.periods,
            &metadata.roster,
            &metadata.identity_links,
            &metadata.transforms,
        )
        .unwrap();
        db.insert_provider_events("project", "dataset", &events.raw, &events.canonical)
            .unwrap();
        stream_provider_tracking(&bundle, |batch| {
            db.append_provider_frames("project", "dataset", batch)
        })
        .unwrap();
        let quality = db
            .compute_and_store_provider_quality("project", "dataset", bundle.preflight.frame_rate)
            .unwrap();
        assert!(quality.synchronization_allowed);
        assert_eq!(quality.kickoff_periods_checked, 2);
        assert_eq!(quality.kickoff_periods_near_center, 2);
        db.synchronize_tgv_events_by_period_clock("project", "dataset")
            .unwrap();
        let diagnostics = db
            .activate_provider_dataset(
                "project",
                "dataset",
                bundle.kind,
                events.unmapped_types,
                Vec::new(),
            )
            .unwrap();
        assert_eq!(diagnostics.frame_count, expected_frames);
        assert_eq!(diagnostics.raw_event_count, expected_raw_events);
        assert!(diagnostics.ball_frame_count >= minimum_ball_frames);
        assert!(diagnostics.synchronized_event_count >= minimum_synchronized_events);
        assert_eq!(diagnostics.quality.as_ref(), Some(&quality));

        let tracking_qc = db.compute_tracking_qc("project").unwrap();
        assert_eq!(tracking_qc.gap_count, 0);
        assert!((tracking_qc.largest_gap_sec - expected_largest_gap_sec).abs() < 1e-9);
        assert!((tracking_qc.duration_sec - expected_duration_sec).abs() < 0.2);
        // Provider out-of-bounds samples are intentionally preserved, but the
        // full range must remain metre-scale rather than centimetre-scale.
        assert!(
            tracking_qc.min_x >= -60.0 && tracking_qc.max_x <= 60.0,
            "unexpected X range [{}, {}]",
            tracking_qc.min_x,
            tracking_qc.max_x
        );
        assert!(
            tracking_qc.min_y >= -40.0 && tracking_qc.max_y <= 40.0,
            "unexpected Y range [{}, {}]",
            tracking_qc.min_y,
            tracking_qc.max_y
        );
        assert!(tracking_qc
            .players
            .iter()
            .all(|player| player.effective_hz <= maximum_effective_hz));

        let first_frame = db.get_frame_at_timestamp("project", 0.0).unwrap().unwrap();
        let sides = first_frame
            .players
            .iter()
            .map(|player| player.team_id.as_str())
            .collect::<std::collections::HashSet<_>>();
        assert!(sides.contains("Home"));
        assert!(sides.contains("Away"));

        // Windowed reads stay bounded and decode identically to the whole-match
        // read at this provider's cadence.
        let extent = db.tracking_extent("project").unwrap().expect("extent");
        assert_eq!(extent.frame_count, expected_frames);
        let all = db.get_all_imported_tracking_frames("project").unwrap();
        let cadence_frames = (60.0 * bundle.preflight.frame_rate) as usize;
        let mut resident_maximum = 0;
        let mut window_start = extent.start_timestamp;
        while window_start < extent.end_timestamp {
            let window = db
                .get_tracking_window("project", window_start, window_start + 60.0)
                .unwrap();
            resident_maximum = resident_maximum.max(window.frames.len());
            for frame in window.frames.iter().step_by(53) {
                let reference = all
                    .iter()
                    .find(|candidate| candidate.frame_id == frame.frame_id)
                    .expect("whole-match counterpart");
                assert_eq!(frame.timestamp, reference.timestamp);
                assert_eq!(frame.players.len(), reference.players.len());
                assert_eq!(
                    frame.ball.as_ref().map(|ball| (ball.x, ball.y)),
                    reference.ball.as_ref().map(|ball| (ball.x, ball.y))
                );
            }
            window_start += 60.0;
        }
        // A 60 s window is inclusive at both ends (cadence + 1 frames) plus the
        // two bracketing frames.
        assert!(
            resident_maximum <= cadence_frames + 3,
            "largest window held {resident_maximum} frames at {} Hz",
            bundle.preflight.frame_rate
        );
    }

    #[test]
    #[ignore = "requires the licensed 16TGV provider sample"]
    fn imports_full_match_tgv_sample_into_duckdb() {
        assert_full_match_tgv_import(
            "DATABALLPRO_TGV_SAMPLE_DIR",
            ProviderBundleKind::OptaMatchTgv10,
            61_591,
            2_528,
            2_300,
            60_000,
            2_300,
            0.1,
            6_158.9,
            10.01,
        );
    }

    #[test]
    #[ignore = "requires the licensed Beijing– 25 Hz provider sample"]
    fn imports_full_match_tgv_25hz_sample_into_duckdb() {
        assert_full_match_tgv_import(
            "DATABALLPRO_TGV_25_SAMPLE_DIR",
            ProviderBundleKind::OptaMatchTgv25,
            147_002,
            2_697,
            2_541,
            147_002,
            2_500,
            0.04,
            5_880.0,
            25.01,
        );
    }

    #[test]
    #[ignore = "requires the licensed F24/F7 provider sample"]
    fn imports_full_f24_tracab_sample_into_duckdb() {
        let sample = std::env::var("DATABALLPRO_F24_SAMPLE_DIR")
            .expect("DATABALLPRO_F24_SAMPLE_DIR must point to the sample directory");
        let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
        let mut events = parse_provider_events(&bundle).unwrap();
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: bundle.kind,
            match_id: bundle.preflight.match_id.as_deref(),
            frame_rate: bundle.preflight.frame_rate,
            archive_path: "sources.zip",
            manifest_json: "{}",
        })
        .unwrap();
        let metadata = parse_provider_metadata(&bundle).unwrap();
        merge_provider_game_identities(&metadata, &mut events);
        db.insert_provider_metadata("project", "dataset", &metadata.teams, &metadata.players)
            .unwrap();
        db.insert_provider_game_structure(
            "project",
            "dataset",
            &metadata.periods,
            &metadata.roster,
            &metadata.identity_links,
            &metadata.transforms,
        )
        .unwrap();
        db.insert_provider_events("project", "dataset", &events.raw, &events.canonical)
            .unwrap();
        stream_provider_tracking(&bundle, |batch| {
            db.append_provider_frames("project", "dataset", batch)
        })
        .unwrap();
        let quality = db
            .compute_and_store_provider_quality("project", "dataset", bundle.preflight.frame_rate)
            .unwrap();
        assert!(quality.synchronization_allowed);
        db.synchronize_f24_tracab_events_needleman_wunsch("project", "dataset")
            .unwrap();
        let diagnostics = db
            .activate_provider_dataset(
                "project",
                "dataset",
                bundle.kind,
                events.unmapped_types,
                Vec::new(),
            )
            .unwrap();
        assert_eq!(diagnostics.frame_count, 168_829);
        assert_eq!(diagnostics.raw_event_count, 1_742);
        assert!(diagnostics.ball_frame_count > 160_000);
        assert_eq!(diagnostics.databallpy_event_count, 1_139);
        assert_eq!(
            diagnostics.synchronized_event_count, diagnostics.databallpy_event_count,
            "every DataBallPy-profile F24 event must receive an ordered tracking frame"
        );
        let average_confidence = diagnostics
            .average_sync_confidence
            .expect("F24/TRACAB Needleman-Wunsch confidence");
        assert!(
            (average_confidence - 0.965_182_846_365_251_4).abs() < 0.02,
            "average confidence {average_confidence} must remain near the licensed DataBallPy golden"
        );
        assert_eq!(diagnostics.quality.as_ref(), Some(&quality));

        // Windowed reads must stay bounded and decode identically to the
        // whole-match read on a real 25 Hz dataset.
        let extent = db.tracking_extent("project").unwrap().expect("extent");
        assert_eq!(extent.frame_count, 168_829);
        let all = db.get_all_imported_tracking_frames("project").unwrap();
        let mut resident_maximum = 0;
        let mut window_start = extent.start_timestamp;
        while window_start < extent.end_timestamp {
            let window = db
                .get_tracking_window("project", window_start, window_start + 60.0)
                .unwrap();
            resident_maximum = resident_maximum.max(window.frames.len());
            for frame in window.frames.iter().step_by(97) {
                let reference = all
                    .iter()
                    .find(|candidate| candidate.frame_id == frame.frame_id)
                    .expect("whole-match counterpart");
                assert_eq!(frame.timestamp, reference.timestamp);
                assert_eq!(frame.players.len(), reference.players.len());
                assert_eq!(
                    frame.ball.as_ref().map(|ball| (ball.x, ball.y)),
                    reference.ball.as_ref().map(|ball| (ball.x, ball.y))
                );
            }
            window_start += 60.0;
        }
        // 60 s at 25 Hz is ~1,500 frames plus the two bracketing frames — three
        // orders of magnitude below the 168,829-frame whole-match read.
        assert!(
            (1_500..=1_600).contains(&resident_maximum),
            "largest window held {resident_maximum} frames"
        );
    }
}
