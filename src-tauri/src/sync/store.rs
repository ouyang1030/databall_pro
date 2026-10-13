//! The database side of synchronization: one period out of a provider
//! dataset as the core's input, and accepted frames back onto its events.

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;

use duckdb::Connection;

use super::align_period;
use super::types::{
    Ball, EventKind, PeriodInput, Profile, SyncAborted, SyncEvent, SyncStatus, TrackFrame,
};
use crate::db::DuckDb;
use crate::error::{AppError, AppResult};

/// Stored on every event row this module links.
pub const SYNC_METHOD: &str = "databallpro_v1";

/// Event types the DataBallPy alignment leaves without a frame. Only these
/// are published; every other type keeps what the legacy method stored.
const PUBLISHED_TYPES: [&str; 2] = ["clearance", "recovery"];

/// What the store knows about one event beyond the core's input, in the
/// order of `PeriodInput::events`. Import needs the id and the type; the
/// benchmark compares against the rest.
#[cfg_attr(not(test), allow(dead_code))]
pub struct StoredEvent {
    pub event_id: i64,
    pub source_event_id: Option<String>,
    pub event_type: String,
    /// The link already stored on the event, and the method that made it.
    pub frame_id: Option<i64>,
    pub sync_method: Option<String>,
}

fn database(error: duckdb::Error) -> AppError {
    AppError::Database(error.to_string())
}

/// Periods of a dataset that hold events, in order.
pub fn period_ids(conn: &Connection, project_id: &str, dataset_id: &str) -> AppResult<Vec<i32>> {
    let mut statement = conn
        .prepare(
            "SELECT DISTINCT period_id FROM provider_events
              WHERE project_id = ? AND dataset_id = ? AND period_id > 0
              ORDER BY period_id",
        )
        .map_err(database)?;
    let periods = statement
        .query_map(duckdb::params![project_id, dataset_id], |row| row.get(0))
        .map_err(database)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(database)?;
    Ok(periods)
}

/// One period's frames, the tracks of every player who has an event, and its
/// events in source order.
pub fn load_period(
    conn: &Connection,
    project_id: &str,
    dataset_id: &str,
    period_id: i32,
) -> AppResult<(PeriodInput, Vec<StoredEvent>)> {
    let scope = duckdb::params![project_id, dataset_id, period_id];
    let mut frames = Vec::new();
    let mut index_of = HashMap::new();
    let mut statement = conn
        .prepare(
            "SELECT frame.frame_id, frame.period_time_ms, LOWER(frame.ball_status),
                    COALESCE(frame.is_gap_fill, FALSE), ball.x, ball.y, ball.z
               FROM provider_frame_metadata AS frame
               LEFT JOIN provider_ball_positions AS ball
                 ON ball.project_id = frame.project_id
                AND ball.dataset_id = frame.dataset_id
                AND ball.frame_id = frame.frame_id
              WHERE frame.project_id = ? AND frame.dataset_id = ? AND frame.period_id = ?
              ORDER BY frame.frame_id",
        )
        .map_err(database)?;
    let mut rows = statement.query(scope).map_err(database)?;
    while let Some(row) = rows.next().map_err(database)? {
        let frame_id: i64 = row.get(0).map_err(database)?;
        let status: Option<String> = row.get(2).map_err(database)?;
        let x: Option<f64> = row.get(4).map_err(database)?;
        let y: Option<f64> = row.get(5).map_err(database)?;
        index_of.insert(frame_id, frames.len());
        frames.push(TrackFrame {
            frame_id,
            time_ms: row.get(1).map_err(database)?,
            alive: status.map(|status| status == "alive"),
            usable: !row.get::<_, bool>(3).map_err(database)?,
            ball: x
                .zip(y)
                .map(|(x, y)| -> Result<Ball, duckdb::Error> {
                    Ok(Ball {
                        x,
                        y,
                        z: row.get(6)?,
                    })
                })
                .transpose()
                .map_err(database)?,
        });
    }

    let mut events = Vec::new();
    let mut stored = Vec::new();
    let mut statement = conn
        .prepare(
            "SELECT event.event_id, event.source_event_id, event.event_type,
                    event.period_time_ms, event.player_id, event.frame_id, event.sync_method
               FROM provider_events AS event
               LEFT JOIN provider_raw_events AS raw
                 ON raw.project_id = event.project_id
                AND raw.dataset_id = event.dataset_id
                AND raw.source_event_id = event.source_event_id
              WHERE event.project_id = ? AND event.dataset_id = ? AND event.period_id = ?
              ORDER BY raw.ordinal, event.period_time_ms, event.event_id",
        )
        .map_err(database)?;
    let mut rows = statement.query(scope).map_err(database)?;
    while let Some(row) = rows.next().map_err(database)? {
        let event_type: String = row.get(2).map_err(database)?;
        let event_id: i64 = row.get(0).map_err(database)?;
        events.push(SyncEvent {
            id: event_id.to_string(),
            ordinal: events.len() as i64,
            kind: EventKind::from_canonical(&event_type),
            time_ms: row.get(3).map_err(database)?,
            actor: row.get(4).map_err(database)?,
        });
        stored.push(StoredEvent {
            event_id,
            source_event_id: row.get(1).map_err(database)?,
            event_type,
            frame_id: row.get(5).map_err(database)?,
            sync_method: row.get(6).map_err(database)?,
        });
    }

    let mut players: HashMap<String, Vec<Option<(f64, f64)>>> = HashMap::new();
    let mut statement = conn
        .prepare(
            "SELECT player_id, frame_id, x, y
               FROM provider_tracking_frames
              WHERE project_id = ? AND dataset_id = ? AND period_id = ?
                AND player_id IN (SELECT DISTINCT player_id FROM provider_events
                                   WHERE project_id = ? AND dataset_id = ? AND period_id = ?)",
        )
        .map_err(database)?;
    let mut rows = statement
        .query(duckdb::params![
            project_id, dataset_id, period_id, project_id, dataset_id, period_id
        ])
        .map_err(database)?;
    while let Some(row) = rows.next().map_err(database)? {
        let frame_id: i64 = row.get(1).map_err(database)?;
        let Some(&index) = index_of.get(&frame_id) else {
            continue;
        };
        let x: Option<f64> = row.get(2).map_err(database)?;
        let y: Option<f64> = row.get(3).map_err(database)?;
        players
            .entry(row.get(0).map_err(database)?)
            .or_insert_with(|| vec![None; frames.len()])[index] = x.zip(y);
    }

    let input = PeriodInput {
        frames,
        players,
        events,
    };
    Ok((input, stored))
}

struct Link {
    event_id: i64,
    frame_id: i64,
    offset_ms: i64,
    score: f64,
}

/// What one run of the trajectory step did to a dataset.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct UncoveredEventSync {
    /// Events given a frame.
    pub linked: usize,
    /// Periods whose alignment exceeded its work budget; their events were
    /// left as they were.
    pub skipped_periods: Vec<i32>,
}

impl DuckDb {
    /// Link the F24 event types the DataBallPy alignment does not cover —
    /// clearance and recovery — to TRACAB frames. Run it after that
    /// alignment: rows of other types, and rows that already hold a frame,
    /// are never written.
    ///
    /// Every supported event takes part in the alignment, because an event's
    /// neighbours bound where it can fall; only the two uncovered types are
    /// published, and only when accepted. A period whose alignment exceeds
    /// its work budget leaves its events unlinked, as they were, and is named
    /// in the result.
    ///
    /// The connection is held to read a period and to write the links, not
    /// while a period is aligned, so other reads are not kept waiting on it.
    pub fn synchronize_f24_tracab_uncovered_events(
        &self,
        project_id: &str,
        dataset_id: &str,
        cancel: &AtomicBool,
    ) -> AppResult<UncoveredEventSync> {
        self.synchronize_uncovered_events(project_id, dataset_id, &Profile::f24_tracab_25(), cancel)
    }

    /// The step itself, with the profile as an argument so a test can give it
    /// a work budget no period fits in.
    pub(super) fn synchronize_uncovered_events(
        &self,
        project_id: &str,
        dataset_id: &str,
        profile: &Profile,
        cancel: &AtomicBool,
    ) -> AppResult<UncoveredEventSync> {
        let mut links = Vec::new();
        let mut skipped_periods = Vec::new();
        for period_id in self.with_conn(|conn| period_ids(conn, project_id, dataset_id))? {
            let (input, stored) =
                self.with_conn(|conn| load_period(conn, project_id, dataset_id, period_id))?;
            let outcome = match align_period(&input, profile, cancel) {
                Ok(outcome) => outcome,
                Err(SyncAborted::Cancelled) => {
                    return Err(AppError::Cancelled(format!(
                        "Provider import {dataset_id} was cancelled"
                    )));
                }
                Err(SyncAborted::ResourceLimit) => {
                    log::warn!(
                        "databallpro sync left period {period_id} of {dataset_id} unlinked: work budget exceeded"
                    );
                    skipped_periods.push(period_id);
                    continue;
                }
            };
            for ((event, stored), result) in input.events.iter().zip(&stored).zip(&outcome.results)
            {
                debug_assert_eq!(event.id, stored.event_id.to_string());
                if result.status != SyncStatus::Accepted
                    || !PUBLISHED_TYPES.contains(&stored.event_type.as_str())
                {
                    continue;
                }
                let Some(best) = result.best else { continue };
                links.push(Link {
                    event_id: stored.event_id,
                    frame_id: best.frame_id,
                    offset_ms: best.time_ms - event.time_ms,
                    score: best.score.clamp(0.0, 1.0),
                });
            }
        }

        let linked = self.with_conn(|conn| {
            conn.execute_batch(
                "DROP TABLE IF EXISTS provider_trajectory_sync_results;
                 CREATE TEMP TABLE provider_trajectory_sync_results (
                    event_id BIGINT NOT NULL,
                    frame_id BIGINT NOT NULL,
                    offset_ms BIGINT NOT NULL,
                    confidence DOUBLE NOT NULL
                 );",
            )
            .map_err(database)?;
            {
                let mut appender = conn
                    .appender("provider_trajectory_sync_results")
                    .map_err(database)?;
                for link in &links {
                    appender
                        .append_row(duckdb::params![
                            link.event_id,
                            link.frame_id,
                            link.offset_ms,
                            link.score
                        ])
                        .map_err(database)?;
                }
                appender.flush().map_err(database)?;
            }
            // The type and empty-frame conditions repeat what `links` already
            // holds: whatever reaches this statement, it cannot touch a row
            // the legacy alignment owns.
            let published = PUBLISHED_TYPES.map(|name| format!("'{name}'")).join(", ");
            let linked = conn
                .execute(
                    &format!(
                        "UPDATE provider_events AS event
                            SET frame_id = matched.frame_id,
                                sync_offset_ms = matched.offset_ms,
                                sync_method = ?,
                                sync_confidence = matched.confidence
                           FROM provider_trajectory_sync_results AS matched
                          WHERE event.project_id = ?
                            AND event.dataset_id = ?
                            AND event.event_id = matched.event_id
                            AND event.event_type IN ({published})
                            AND event.frame_id IS NULL"
                    ),
                    duckdb::params![SYNC_METHOD, project_id, dataset_id],
                )
                .map_err(database)?;
            conn.execute_batch("DROP TABLE provider_trajectory_sync_results;")
                .map_err(database)?;
            Ok(linked)
        })?;
        Ok(UncoveredEventSync {
            linked,
            skipped_periods,
        })
    }
}
