use crate::db::DuckDb;
use crate::error::AppResult;
use crate::models::{GapInterval, GapType};
use tauri::{State, Window};

#[tauri::command]
#[specta::specta]
pub async fn detect_data_gaps(
    _window: Window,
    project_db: State<'_, DuckDb>,
    project_id: String,
) -> AppResult<Vec<GapInterval>> {
    log::info!("Starting gap detection for project: {}", project_id);
    let active_dataset = project_db.active_provider_dataset_id(&project_id)?;
    // 1. Check if gaps already exist in DB
    let gaps = project_db.with_conn(|conn| {
        // A. Check for existing gaps
        let mut stmt = conn
            .prepare("SELECT start_ts, end_ts, type FROM data_gaps WHERE project_id = ? ORDER BY start_ts")
            .map_err(|e| crate::error::AppError::Database(e.to_string()))?;

        let existing_gaps: Vec<GapInterval> = stmt
            .query_map([&project_id], |row| {
                 let type_str: String = row.get(2)?;
                 let gap_type = match type_str.as_str() {
                     "Macro" => GapType::Macro,
                     _ => GapType::Minor,
                 };
                 Ok(GapInterval {
                     start: row.get(0)?,
                     end: row.get(1)?,
                     gap_type,
                 })
            })
            .map_err(|e| crate::error::AppError::Database(e.to_string()))?
            .filter_map(|r| r.ok())
            .collect();

        if !existing_gaps.is_empty() {
            return Ok(existing_gaps);
        }

        // B. Calculate Median Interval
        // distinct timestamps to avoid duplicate frames affecting median
        let (timeline_sql, params): (&str, Vec<&dyn duckdb::ToSql>) =
            if let Some(dataset_id) = active_dataset.as_ref() {
                (
                    "SELECT timestamp_ms FROM provider_frame_metadata
                     WHERE project_id = ? AND dataset_id = ?
                     ORDER BY frame_id",
                    vec![
                        &project_id as &dyn duckdb::ToSql,
                        dataset_id as &dyn duckdb::ToSql,
                    ],
                )
            } else {
                (
                    "SELECT DISTINCT timestamp_ms FROM tracking_frames
                     WHERE project_id = ? AND COALESCE(source, 'csv') = 'csv'
                     ORDER BY timestamp_ms",
                    vec![&project_id],
                )
            };
        let mut stmt = conn
            .prepare(timeline_sql)
            .map_err(|e| crate::error::AppError::Database(e.to_string()))?;

        let timestamps: Vec<i64> = stmt
            .query_map(params.as_slice(), |row| row.get(0))
            .map_err(|e| crate::error::AppError::Database(e.to_string()))?
            .filter_map(|r| r.ok())
            .collect();

        if timestamps.len() < 2 {
            return Ok(Vec::new());
        }

        let mut intervals: Vec<i64> = timestamps.windows(2).map(|w| w[1] - w[0]).collect();
        intervals.sort_unstable();
        let median_interval = intervals[intervals.len() / 2];

        // C. Define Threshold
        // max(2.5 * median, 150ms)
        let median_ms = median_interval as f64;
        let threshold_ms = f64::max(2.5 * median_ms, 150.0);

        // D. Detect Gaps
        let mut detected_gaps = Vec::new();
        for window in timestamps.windows(2) {
            let diff = (window[1] - window[0]) as f64;
            if diff > threshold_ms {
                 // Found a gap!
                 // Start = prev_ts, End = next_ts.
                 let start_ts = window[0] as f64 / 1000.0;
                 let end_ts = window[1] as f64 / 1000.0;
                 let gap_type = if diff > 500.0 { GapType::Macro } else { GapType::Minor };

                 detected_gaps.push(GapInterval {
                     start: start_ts,
                     end: end_ts,
                     gap_type,
                 });
            }
        }

        Ok(detected_gaps)
    })?;

    // 2. Persist to DB if new
    if !gaps.is_empty() {
        // We need to check if we just fetched them or calculated them.
        // The check was done inside the closure, but we returned the result.
        // Logic: If we returned gaps, they might be new OR existing.
        // Optimization: We could have returned a flag.
        // Robustness: Just call insert. It does a DELETE then INSERT.
        // It's a bit duplicate if they already existed, but safe.
        project_db.insert_data_gaps(&project_id, &gaps)?;
    }

    Ok(gaps)
}

#[cfg(test)]
mod tests {
    use crate::models::{GapInterval, GapType};

    // Helper to simulate logic without DB
    fn calculate_gaps(timestamps: &[i64]) -> Vec<GapInterval> {
        if timestamps.len() < 2 {
            return Vec::new();
        }

        let mut intervals: Vec<i64> = timestamps.windows(2).map(|w| w[1] - w[0]).collect();
        intervals.sort_unstable();
        let median_interval = intervals[intervals.len() / 2];

        let median_ms = median_interval as f64;
        let threshold_ms = f64::max(2.5 * median_ms, 150.0);

        println!("Median: {}, Threshold: {}", median_ms, threshold_ms);

        let mut detected_gaps = Vec::new();
        for window in timestamps.windows(2) {
            let diff = (window[1] - window[0]) as f64;
            if diff > threshold_ms {
                let start_ts = window[0] as f64 / 1000.0;
                let end_ts = window[1] as f64 / 1000.0;
                let gap_type = if diff > 500.0 {
                    GapType::Macro
                } else {
                    GapType::Minor
                };

                detected_gaps.push(GapInterval {
                    start: start_ts,
                    end: end_ts,
                    gap_type,
                });
            }
        }
        detected_gaps
    }

    #[test]
    fn test_regular_data_no_gaps() {
        // 25Hz data (40ms interval)
        let timestamps: Vec<i64> = (0..100).map(|i| i * 40).collect();
        let gaps = calculate_gaps(&timestamps);
        assert!(gaps.is_empty());
    }

    #[test]
    fn test_minor_gap() {
        // 0, 40, 80, 120, 400 (gap of 280), 440
        let timestamps = vec![0, 40, 80, 120, 400, 440];
        let gaps = calculate_gaps(&timestamps);
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].gap_type, GapType::Minor); // 280ms > 150ms and < 500ms
        assert_eq!(gaps[0].start, 0.120);
        assert_eq!(gaps[0].end, 0.400);
    }

    #[test]
    fn test_macro_gap() {
        // 0, 40, 600 (gap of 560), 640
        let timestamps = vec![0, 40, 600, 640];
        let gaps = calculate_gaps(&timestamps);
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].gap_type, GapType::Macro);
    }

    #[test]
    fn test_low_frequency_data() {
        // 1Hz data (1000ms interval). Should NOT be detected as gap if consistent.
        // Median = 1000. Threshold = 2500. Diff = 1000. No gap.
        let timestamps: Vec<i64> = (0..10).map(|i| i * 1000).collect();
        let gaps = calculate_gaps(&timestamps);
        assert!(gaps.is_empty(), "Regular 1Hz data should not trigger gaps");
    }
}
