//! DuckDB data-gap persistence.
//!
//! Single concern — write detected tracking-gap intervals so the gap
//! analyzer can surface them in the UI without re-running detection.
//! Reads happen via raw SQL queries elsewhere; this file owns the
//! `INSERT` path with the column-order discipline DuckDB's appender
//! requires.

use super::duckdb::DuckDb;
use crate::error::{AppError, AppResult};

impl DuckDb {
    /// Insert detected data gaps
    pub fn insert_data_gaps(
        &self,
        project_id: &str,
        gaps: &[crate::models::GapInterval],
    ) -> AppResult<()> {
        self.with_conn_mut(|conn| {
            let tx = conn
                .transaction()
                .map_err(|e| AppError::Database(e.to_string()))?;

            // Replace existing gaps for this project
            tx.execute("DELETE FROM data_gaps WHERE project_id = ?", [project_id])
                .map_err(|e| AppError::Database(e.to_string()))?;

            {
                let mut stmt = tx
                    .prepare("INSERT INTO data_gaps (project_id, start_ts, end_ts, gap_type) VALUES (?, ?, ?, ?)")
                    .map_err(|e| AppError::Database(e.to_string()))?;

                for gap in gaps {
                    let gap_type = match gap.gap_type {
                        crate::models::GapType::Minor => "MINOR",
                        crate::models::GapType::Macro => "MACRO",
                    };
                    stmt.execute(duckdb::params![
                        project_id,
                        gap.start,
                        gap.end,
                        gap_type
                    ])
                    .map_err(|e| AppError::Database(e.to_string()))?;
                }
            }

            tx.commit().map_err(|e| AppError::Database(e.to_string()))?;

            Ok(())
        })
    }
}
