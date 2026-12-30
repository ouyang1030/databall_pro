//! Database module
//!
//! Handles SQLite (annotations) and DuckDB (tracking data) connections.

use crate::error::{AppError, AppResult};
use std::path::PathBuf;
use std::sync::atomic::Ordering;

pub mod duckdb;
mod frames; // Extension impls on DuckDb for single-frame + bulk frame reads.
mod gaps; // Extension impls on DuckDb for data-gap persistence.
mod metrics; // Extension impls on DuckDb for physical-metric queries.
mod passages; // Extension impls on DuckDb for the most demanding passages.
pub mod player_analysis;
mod provider;
mod provider_latency_sync; // FIFA event-to-frame links by measured latency.
mod provider_qc;
mod provider_sync;
mod qc; // Extension impls on DuckDb for the post-import data-quality report.
pub mod sqlite;
mod tracking; // Extension impls on DuckDb for AI tracking persistence.
mod zones; // Extension impls on DuckDb for the speed zones over match time.

pub use duckdb::{AiTrackedFrame, AiTrackingCheckpoint, DuckDb, DuckDbWriteLease};
pub use frames::BallStatusSample;
pub(crate) use frames::{ABSOLUTE_TIMESTAMP_ATTRIBUTE, SOURCE_ROTATED_ATTRIBUTE};
pub use provider::{NewProviderDataset, ProviderDatasetRecord};
pub(crate) use provider_qc::BALL_SPEED_MAX_MS;
pub use sqlite::SqliteDb;

/// Publish a pair of fully prepared project connections as one session.
///
/// Callers open, migrate, and validate the candidate databases before this
/// function. Both managed connection mutexes stay locked while the pair is
/// replaced, so no command can observe SQLite from one project and DuckDB
/// from another. `expected_*` is an optimistic generation check: a concurrent
/// project switch wins cleanly instead of being overwritten by a stale one.
pub(crate) fn commit_project_session(
    sqlite: &SqliteDb,
    duckdb: &DuckDb,
    expected_sqlite: Option<PathBuf>,
    expected_duckdb: Option<PathBuf>,
    prepared_sqlite: Option<SqliteDb>,
    prepared_duckdb: Option<DuckDb>,
) -> AppResult<()> {
    let replacement_sqlite = prepared_sqlite
        .map(|database| {
            database
                .inner
                .into_inner()
                .map_err(|_| {
                    AppError::Database("Failed to take prepared SQLite connection".into())
                })?
                .ok_or_else(|| AppError::Database("Prepared SQLite is not connected".into()))
        })
        .transpose()?;

    let replacement_duckdb = prepared_duckdb
        .map(|database| {
            database
                .inner
                .into_inner()
                .map_err(|_| {
                    AppError::Database("Failed to take prepared DuckDB connection".into())
                })?
                .ok_or_else(|| AppError::Database("Prepared DuckDB is not connected".into()))
        })
        .transpose()?;

    commit_project_session_states(
        sqlite,
        duckdb,
        expected_sqlite,
        expected_duckdb,
        replacement_sqlite,
        replacement_duckdb,
    )
}

fn commit_project_session_states(
    sqlite: &SqliteDb,
    duckdb: &DuckDb,
    expected_sqlite: Option<PathBuf>,
    expected_duckdb: Option<PathBuf>,
    replacement_sqlite: Option<sqlite::ConnState>,
    replacement_duckdb: Option<duckdb::ConnState>,
) -> AppResult<()> {
    // Lock order is fixed here and nowhere else takes both locks. Holding both
    // through publication makes the pair externally atomic.
    let mut sqlite_guard = sqlite
        .inner
        .lock()
        .map_err(|_| AppError::Database("Failed to lock SQLite database".into()))?;
    let mut duckdb_guard = duckdb
        .inner
        .lock()
        .map_err(|_| AppError::Database("Failed to lock DuckDB database".into()))?;

    let current_sqlite = sqlite_guard.as_ref().map(|state| state.path.clone());
    let current_duckdb = duckdb_guard.as_ref().map(|state| state.path.clone());
    if current_sqlite != expected_sqlite || current_duckdb != expected_duckdb {
        return Err(AppError::Validation(
            "Project database session changed while opening a project".into(),
        ));
    }
    if replacement_duckdb.is_some() && duckdb.active_writers.load(Ordering::Acquire) > 0 {
        return Err(AppError::Validation(
            "Wait for the active tracking/import task to finish before switching projects".into(),
        ));
    }

    if let Some(state) = replacement_sqlite {
        *sqlite_guard = Some(state);
    }
    if let Some(state) = replacement_duckdb {
        *duckdb_guard = Some(state);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sqlite_at(path: &std::path::Path) -> SqliteDb {
        let database = SqliteDb::new();
        database.connect(path).unwrap();
        database.init_schema().unwrap();
        database
    }

    fn duckdb_at(path: &std::path::Path) -> DuckDb {
        let database = DuckDb::new();
        database.connect(path).unwrap();
        database.init_schema().unwrap();
        database
    }

    #[test]
    fn project_session_commit_is_atomic_and_respects_active_writers() {
        let directory = tempfile::tempdir().unwrap();
        let sqlite_a = directory.path().join("a.sqlite");
        let duck_a = directory.path().join("a.duckdb");
        let sqlite_b = directory.path().join("b.sqlite");
        let duck_b = directory.path().join("b.duckdb");
        let sqlite = sqlite_at(&sqlite_a);
        let duckdb = duckdb_at(&duck_a);

        let lease = duckdb.begin_write_session_at(&duck_a).unwrap();
        let error = commit_project_session(
            &sqlite,
            &duckdb,
            Some(sqlite_a.clone()),
            Some(duck_a.clone()),
            Some(sqlite_at(&sqlite_b)),
            Some(duckdb_at(&duck_b)),
        )
        .unwrap_err();
        assert!(matches!(error, AppError::Validation(_)));
        assert_eq!(sqlite.connected_path().unwrap(), Some(sqlite_a.clone()));
        assert_eq!(duckdb.connected_path().unwrap(), Some(duck_a.clone()));

        drop(lease);
        commit_project_session(
            &sqlite,
            &duckdb,
            Some(sqlite_a),
            Some(duck_a),
            Some(sqlite_at(&sqlite_b)),
            Some(duckdb_at(&duck_b)),
        )
        .unwrap();
        assert_eq!(sqlite.connected_path().unwrap(), Some(sqlite_b));
        assert_eq!(duckdb.connected_path().unwrap(), Some(duck_b));
    }
}
