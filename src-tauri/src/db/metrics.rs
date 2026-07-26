//! DuckDB physical-metric queries.
//!
//! Two analytical SQL workflows live here:
//!   - `compute_physical_metrics` — per-player distance, speed-zone
//!     breakdown, and max/avg speed summary, optionally scoped to a
//!     time range (for annotation-derived metrics). (No acceleration
//!     or metabolic-power model is computed — kept as descriptive
//!     distance/speed measures only.)
//!   - `compute_team_distance_timeline` — per-team cumulative distance
//!     bucketed per minute, for time-series visualization.
//!
//! ## Scope: active provider dataset
//!
//! Native imports read `provider_tracking_frames` through the active
//! `provider_datasets` record. Projects created before provider datasets were
//! introduced fall back to legacy CSV rows. Video-AI rows are never included.
//!
//! ## Data-quality gate (shared by both queries)
//!
//! A per-frame displacement is only counted when the previous sample
//! for that player is `dt_ms` in `(0, 500]` **and** the implied speed
//! is `<= 13 m/s` (≈ 46.8 km/h, above elite human sprint speed). The
//! speed bound rejects tracking artifacts (identity swaps, camera-cut
//! teleports) that would otherwise be integrated into the distance
//! total. Applying it to the distance sum — not just the speed columns
//! — keeps `total_distance` equal to the sum of the speed-zone
//! distances and stops noise from systematically inflating totals.
//!
//! Extracted from `db/duckdb.rs` to keep the SQL strings and their
//! row-decoders close together — both are 80+ line beasts that don't
//! interact with the rest of the DuckDb API.

use super::DuckDb;
use crate::error::{AppError, AppResult};

impl DuckDb {
    /// Compute physical metrics per player using DuckDB window functions
    /// Optionally filters to specific time ranges (for annotation-based metrics)
    pub fn compute_physical_metrics(
        &self,
        project_id: &str,
        time_ranges: Option<Vec<(f64, f64)>>,
    ) -> AppResult<Vec<crate::models::PlayerPhysicalMetrics>> {
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        // Build time range filter clause (validate floats to prevent SQL injection)
        let time_filter = if let Some(ref ranges) = time_ranges {
            if ranges.is_empty() {
                return Ok(Vec::new());
            }
            for (start, end) in ranges {
                if !start.is_finite() || !end.is_finite() {
                    return Err(AppError::Validation(
                        "Invalid time range: values must be finite".into(),
                    ));
                }
            }
            let conditions: Vec<String> = ranges
                .iter()
                .map(|(start, end)| format!("(timestamp_ms BETWEEN {start} AND {end})"))
                .collect();
            format!("AND ({})", conditions.join(" OR "))
        } else {
            String::new()
        };

        // Speed zone thresholds (m/s, converted from km/h):
        //   Walk:   0 - 1.944 m/s  (0 - 7 km/h)
        //   Jog:    1.944 - 3.889  (7 - 14 km/h)
        //   Run:    3.889 - 5.556  (14 - 20 km/h)
        //   HSR:    5.556 - 6.944  (20 - 25 km/h)
        //   Sprint: > 6.944        (> 25 km/h)
        // Data quality: max dt 500ms, speed cap 13.0 m/s
        let (source_table, source_filter) = if active_dataset.is_some() {
            (
                "provider_tracking_frames",
                "project_id = ? AND dataset_id = ?",
            )
        } else {
            (
                "tracking_frames",
                "project_id = ? AND COALESCE(source, 'csv') = 'csv'",
            )
        };
        let sql = format!(
            r#"
            WITH ordered AS (
                SELECT
                    player_id, team_id, frame_id, timestamp_ms, x, y,
                    LAG(x) OVER w AS prev_x,
                    LAG(y) OVER w AS prev_y,
                    LAG(timestamp_ms) OVER w AS prev_ts
                FROM {source_table}
                WHERE {source_filter} {time_filter}
                WINDOW w AS (PARTITION BY player_id ORDER BY frame_id)
            ),
            with_dt AS (
                SELECT *,
                    CASE WHEN prev_ts IS NOT NULL
                        THEN timestamp_ms - prev_ts
                        ELSE NULL END AS dt_ms
                FROM ordered
            ),
            with_speed AS (
                SELECT *,
                    CASE WHEN dt_ms IS NOT NULL AND dt_ms > 0 AND dt_ms <= 500
                        THEN SQRT(POW(x - prev_x, 2) + POW(y - prev_y, 2))
                             / (dt_ms / 1000.0)
                        ELSE NULL END AS speed_ms,
                    -- Distance shares the speed plausibility gate (<= 13 m/s) so
                    -- the total equals the sum of the speed zones and excludes
                    -- teleport/identity-swap artifacts (see module docs).
                    CASE WHEN dt_ms IS NOT NULL AND dt_ms > 0 AND dt_ms <= 500
                            AND SQRT(POW(x - prev_x, 2) + POW(y - prev_y, 2))
                                / (dt_ms / 1000.0) <= 13.0
                        THEN SQRT(POW(x - prev_x, 2) + POW(y - prev_y, 2))
                        ELSE 0 END AS dist_m
                FROM with_dt
            )
            SELECT
                player_id,
                COALESCE(team_id, 'Unknown') AS team_id,
                COALESCE(SUM(dist_m) / 1000.0, 0) AS total_distance_km,
                -- 5 speed zones (km/h thresholds converted to m/s)
                COALESCE(SUM(CASE WHEN speed_ms IS NOT NULL AND speed_ms <= 1.944 THEN dist_m ELSE 0 END) / 1000.0, 0) AS walk_distance_km,
                COALESCE(SUM(CASE WHEN speed_ms > 1.944 AND speed_ms <= 3.889 THEN dist_m ELSE 0 END) / 1000.0, 0) AS jog_distance_km,
                COALESCE(SUM(CASE WHEN speed_ms > 3.889 AND speed_ms <= 5.556 THEN dist_m ELSE 0 END) / 1000.0, 0) AS run_distance_km,
                COALESCE(SUM(CASE WHEN speed_ms > 5.556 AND speed_ms <= 6.944 THEN dist_m ELSE 0 END) / 1000.0, 0) AS hsr_distance_km,
                COALESCE(SUM(CASE WHEN speed_ms > 6.944 AND speed_ms <= 13.0 THEN dist_m ELSE 0 END) / 1000.0, 0) AS sprint_distance_km,
                COALESCE(MAX(CASE WHEN speed_ms <= 13.0 THEN speed_ms ELSE NULL END), 0) AS max_speed,
                COALESCE(AVG(CASE WHEN speed_ms IS NOT NULL AND speed_ms <= 13.0 THEN speed_ms ELSE NULL END), 0) AS avg_speed
            FROM with_speed
            GROUP BY player_id, team_id
            ORDER BY player_id
            "#
        );

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| AppError::Database(e.to_string()))?;

        let params: Vec<&dyn duckdb::ToSql> = if let Some(dataset_id) = active_dataset.as_ref() {
            vec![
                &project_id as &dyn duckdb::ToSql,
                dataset_id as &dyn duckdb::ToSql,
            ]
        } else {
            vec![&project_id]
        };
        let metrics: Vec<crate::models::PlayerPhysicalMetrics> = stmt
            .query_map(params.as_slice(), |row| {
                Ok(crate::models::PlayerPhysicalMetrics {
                    player_id: row.get(0)?,
                    team_id: row.get(1)?,
                    total_distance_km: row.get(2)?,
                    walk_distance_km: row.get(3)?,
                    jog_distance_km: row.get(4)?,
                    run_distance_km: row.get(5)?,
                    hsr_distance_km: row.get(6)?,
                    sprint_distance_km: row.get(7)?,
                    max_speed: row.get(8)?,
                    avg_speed: row.get(9)?,
                })
            })
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(metrics)
    }

    /// Compute cumulative team distance per minute for time-series chart
    pub fn compute_team_distance_timeline(
        &self,
        project_id: &str,
    ) -> AppResult<Vec<crate::models::TeamDistanceTimeSeries>> {
        let active_dataset = self.active_provider_dataset_id(project_id)?;
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        let (source_table, source_filter) = if active_dataset.is_some() {
            (
                "provider_tracking_frames",
                "project_id = ? AND dataset_id = ?",
            )
        } else {
            (
                "tracking_frames",
                "project_id = ? AND COALESCE(source, 'csv') = 'csv'",
            )
        };
        let sql = format!(
            r#"
            WITH ts_bounds AS (
                SELECT MIN(timestamp_ms) AS min_ts
                FROM {source_table}
                WHERE {source_filter}
            ),
            ordered AS (
                SELECT
                    tf.player_id, tf.team_id, tf.frame_id, tf.timestamp_ms, tf.x, tf.y,
                    LAG(tf.x) OVER w AS prev_x,
                    LAG(tf.y) OVER w AS prev_y,
                    LAG(tf.timestamp_ms) OVER w AS prev_ts
                FROM {source_table} tf
                WHERE tf.{source_filter}
                WINDOW w AS (PARTITION BY tf.player_id ORDER BY tf.frame_id)
            ),
            with_dist AS (
                SELECT
                    o.team_id,
                    CAST(FLOOR((o.timestamp_ms - b.min_ts) / 60000.0) AS INTEGER) AS minute,
                    -- Same <= 13 m/s plausibility gate as compute_physical_metrics,
                    -- so the timeline distance is consistent with the per-player totals.
                    CASE WHEN o.prev_ts IS NOT NULL
                            AND (o.timestamp_ms - o.prev_ts) > 0
                            AND (o.timestamp_ms - o.prev_ts) <= 500
                            AND SQRT(POW(o.x - o.prev_x, 2) + POW(o.y - o.prev_y, 2))
                                / ((o.timestamp_ms - o.prev_ts) / 1000.0) <= 13.0
                        THEN SQRT(POW(o.x - o.prev_x, 2) + POW(o.y - o.prev_y, 2))
                        ELSE 0 END AS dist_m
                FROM ordered o
                CROSS JOIN ts_bounds b
            )
            SELECT
                COALESCE(team_id, 'Unknown') AS team_id,
                minute,
                SUM(dist_m) / 1000.0 AS distance_km
            FROM with_dist
            GROUP BY team_id, minute
            ORDER BY team_id, minute
        "#
        );

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| AppError::Database(e.to_string()))?;

        let params: Vec<&dyn duckdb::ToSql> = if let Some(dataset_id) = active_dataset.as_ref() {
            vec![
                &project_id as &dyn duckdb::ToSql,
                dataset_id as &dyn duckdb::ToSql,
                &project_id as &dyn duckdb::ToSql,
                dataset_id as &dyn duckdb::ToSql,
            ]
        } else {
            vec![&project_id, &project_id]
        };
        let results: Vec<crate::models::TeamDistanceTimeSeries> = stmt
            .query_map(params.as_slice(), |row| {
                Ok(crate::models::TeamDistanceTimeSeries {
                    team_id: row.get(0)?,
                    minute: row.get(1)?,
                    distance_km: row.get(2)?,
                })
            })
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        Ok(results)
    }
}
