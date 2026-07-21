//! DuckDB tracking data-quality (QC) query.
//!
//! `compute_tracking_qc` produces a post-import sanity report: dataset-level
//! sampling stats (nominal Hz, out-of-order / duplicate / gap counts, coordinate
//! range) plus a per-player breakdown (presence coverage, effective Hz, coord
//! range). The intent is to let an analyst catch unit errors, dropped tracking,
//! and identity problems *before* trusting derived metrics.
//!
//! The SQL only does cheap aggregation; the sequential statistics (median dt,
//! gaps, out-of-order, duplicates) are computed in Rust from a one-row-per-frame
//! timeline so the logic is unit-testable without a database.
//!
//! **Scope: CSV-imported rows only** (`source = 'csv'`). `tracking_frames` also
//! holds AI-tracker output (`source` in `ai-raw` / `ai` / `auto_track`, with
//! synthetic `{video}::ai-track-N` player ids and placeholder 0,0 coords). This
//! is the *Import* Data Quality report, so those pipelines are excluded — mixing
//! them polluted the player list and coordinate ranges.

use super::DuckDb;
use crate::error::{AppError, AppResult};
use crate::models::{PlayerQcRow, TrackingQcReport};

/// Sequential statistics derived from a frame timeline ordered by frame id.
pub(crate) struct TimelineStats {
    pub median_dt_ms: f64,
    pub out_of_order: i64,
    pub duplicate_timestamps: i64,
    pub gap_count: i64,
    pub largest_gap_ms: f64,
}

/// Median of an `i64` slice (sorts in place). Returns 0 for an empty slice.
pub(crate) fn median_i64(vals: &mut [i64]) -> f64 {
    if vals.is_empty() {
        return 0.0;
    }
    vals.sort_unstable();
    let n = vals.len();
    if n % 2 == 1 {
        vals[n / 2] as f64
    } else {
        (vals[n / 2 - 1] + vals[n / 2]) as f64 / 2.0
    }
}

/// Compute timeline statistics from `(frame_id, timestamp_ms)` pairs that are
/// already ordered by `frame_id`.
///
/// - `out_of_order`: consecutive frames whose timestamp goes backwards.
/// - `duplicate_timestamps`: frames sharing a timestamp with another frame.
/// - `median_dt_ms`: median of the positive inter-frame intervals (the nominal
///   sampling period); backward steps are excluded so they can't skew it.
/// - `gap_count`: positive intervals exceeding 1.5× the median (dropped samples).
/// - `largest_gap_ms`: the biggest positive interval.
pub(crate) fn timeline_stats(timeline: &[(i64, i64)]) -> TimelineStats {
    let mut pos_dts: Vec<i64> = Vec::with_capacity(timeline.len().saturating_sub(1));
    let mut out_of_order = 0i64;
    let mut largest_gap_ms = 0.0f64;

    for w in timeline.windows(2) {
        let dt = w[1].1 - w[0].1;
        if dt < 0 {
            out_of_order += 1;
        } else {
            pos_dts.push(dt);
            if dt as f64 > largest_gap_ms {
                largest_gap_ms = dt as f64;
            }
        }
    }

    let median_dt_ms = median_i64(&mut pos_dts);
    let gap_count = if median_dt_ms > 0.0 {
        let threshold = median_dt_ms * 1.5;
        pos_dts.iter().filter(|&&dt| dt as f64 > threshold).count() as i64
    } else {
        0
    };

    // Frames sharing a timestamp with another frame = total − distinct timestamps.
    let distinct: std::collections::HashSet<i64> = timeline.iter().map(|&(_, ts)| ts).collect();
    let duplicate_timestamps = (timeline.len() - distinct.len()) as i64;

    TimelineStats {
        median_dt_ms,
        out_of_order,
        duplicate_timestamps,
        gap_count,
        largest_gap_ms,
    }
}

impl DuckDb {
    /// Compute a data-quality report for a project's tracking data.
    pub fn compute_tracking_qc(&self, project_id: &str) -> AppResult<TrackingQcReport> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::Database("Failed to lock database".to_string()))?;

        let conn = &guard
            .as_ref()
            .ok_or_else(|| AppError::Database("Database not initialized".to_string()))?
            .conn;

        // --- Frame timeline (one row per frame id) ---
        let mut stmt = conn
            .prepare(
                "SELECT frame_id, MIN(timestamp_ms) AS ts
                 FROM tracking_frames
                 WHERE project_id = ? AND source = 'csv'
                 GROUP BY frame_id
                 ORDER BY frame_id",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        let timeline: Vec<(i64, i64)> = stmt
            .query_map([project_id], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        if timeline.is_empty() {
            return Ok(TrackingQcReport {
                total_frames: 0,
                total_player_rows: 0,
                num_players: 0,
                duration_sec: 0.0,
                nominal_hz: 0.0,
                median_dt_ms: 0.0,
                out_of_order_frames: 0,
                duplicate_timestamps: 0,
                gap_count: 0,
                largest_gap_sec: 0.0,
                min_x: 0.0,
                max_x: 0.0,
                min_y: 0.0,
                max_y: 0.0,
                players: Vec::new(),
            });
        }

        let stats = timeline_stats(&timeline);
        let total_frames = timeline.len() as i64;
        let min_ts = timeline.iter().map(|&(_, ts)| ts).min().unwrap_or(0);
        let max_ts = timeline.iter().map(|&(_, ts)| ts).max().unwrap_or(0);
        let duration_sec = (max_ts - min_ts) as f64 / 1000.0;
        let nominal_hz = if stats.median_dt_ms > 0.0 {
            1000.0 / stats.median_dt_ms
        } else {
            0.0
        };

        // --- Per-player aggregates ---
        let mut stmt2 = conn
            .prepare(
                "SELECT player_id, COALESCE(team_id, 'Unknown') AS team_id,
                        COUNT(*) AS frames_present,
                        MIN(timestamp_ms) AS min_ts, MAX(timestamp_ms) AS max_ts,
                        MIN(x) AS min_x, MAX(x) AS max_x,
                        MIN(y) AS min_y, MAX(y) AS max_y
                 FROM tracking_frames
                 WHERE project_id = ? AND source = 'csv'
                 GROUP BY player_id, team_id
                 ORDER BY player_id",
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

        #[allow(clippy::type_complexity)]
        let raw: Vec<(String, String, i64, i64, i64, f64, f64, f64, f64)> = stmt2
            .query_map([project_id], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                ))
            })
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut total_player_rows = 0i64;
        let mut ds_min_x = f64::INFINITY;
        let mut ds_max_x = f64::NEG_INFINITY;
        let mut ds_min_y = f64::INFINITY;
        let mut ds_max_y = f64::NEG_INFINITY;
        let mut players = Vec::with_capacity(raw.len());

        for (pid, tid, cnt, p_min_ts, p_max_ts, min_x, max_x, min_y, max_y) in raw {
            total_player_rows += cnt;
            ds_min_x = ds_min_x.min(min_x);
            ds_max_x = ds_max_x.max(max_x);
            ds_min_y = ds_min_y.min(min_y);
            ds_max_y = ds_max_y.max(max_y);

            // Effective rate over the player's own active span. cnt samples span
            // (cnt − 1) intervals, so (cnt − 1)/span is the average sampling rate.
            let span_sec = (p_max_ts - p_min_ts) as f64 / 1000.0;
            let effective_hz = if cnt > 1 && span_sec > 0.0 {
                (cnt - 1) as f64 / span_sec
            } else {
                0.0
            };
            let coverage_pct = if total_frames > 0 {
                cnt as f64 / total_frames as f64 * 100.0
            } else {
                0.0
            };

            players.push(PlayerQcRow {
                player_id: pid,
                team_id: tid,
                frames_present: cnt,
                coverage_pct,
                effective_hz,
                min_x,
                max_x,
                min_y,
                max_y,
            });
        }

        let num_players = players.len() as i64;
        // If somehow there were frames but no player rows, fall back to 0 range.
        if !players.is_empty() {
            // ranges already accumulated above
        } else {
            ds_min_x = 0.0;
            ds_max_x = 0.0;
            ds_min_y = 0.0;
            ds_max_y = 0.0;
        }

        Ok(TrackingQcReport {
            total_frames,
            total_player_rows,
            num_players,
            duration_sec,
            nominal_hz,
            median_dt_ms: stats.median_dt_ms,
            out_of_order_frames: stats.out_of_order,
            duplicate_timestamps: stats.duplicate_timestamps,
            gap_count: stats.gap_count,
            largest_gap_sec: stats.largest_gap_ms / 1000.0,
            min_x: ds_min_x,
            max_x: ds_max_x,
            min_y: ds_min_y,
            max_y: ds_max_y,
            players,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn median_handles_odd_even_empty() {
        assert_eq!(median_i64(&mut []), 0.0);
        assert_eq!(median_i64(&mut [40]), 40.0);
        assert_eq!(median_i64(&mut [40, 40, 40]), 40.0);
        assert_eq!(median_i64(&mut [10, 40, 20, 30]), 25.0); // (20+30)/2
    }

    #[test]
    fn regular_10hz_timeline_is_clean() {
        // 6 frames, 100 ms apart, monotonic.
        let timeline: Vec<(i64, i64)> = (0..6).map(|i| (i, i * 100)).collect();
        let s = timeline_stats(&timeline);
        assert_eq!(s.median_dt_ms, 100.0);
        assert_eq!(s.out_of_order, 0);
        assert_eq!(s.duplicate_timestamps, 0);
        assert_eq!(s.gap_count, 0);
        assert_eq!(s.largest_gap_ms, 100.0);
    }

    #[test]
    fn detects_gap_out_of_order_and_duplicate() {
        // ts sequence: 0,100,200, 200(dup), 100(backwards), 700(gap of 600ms)
        // frame ids strictly increasing so ordering is by id.
        let timeline = vec![(0, 0), (1, 100), (2, 200), (3, 200), (4, 100), (5, 700)];
        let s = timeline_stats(&timeline);
        // positive dts: 100,100,0,(skip -100),600  → median of [0,100,100,600]=100
        assert_eq!(s.median_dt_ms, 100.0);
        // one backward step (200 → 100)
        assert_eq!(s.out_of_order, 1);
        // ts 200 repeats (frames 2,3) AND ts 100 repeats (frames 1,4) → 2 extras
        assert_eq!(s.duplicate_timestamps, 2);
        // 600 > 1.5×100 = 150 → one gap
        assert_eq!(s.gap_count, 1);
        assert_eq!(s.largest_gap_ms, 600.0);
    }
}
