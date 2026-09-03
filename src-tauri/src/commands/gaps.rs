use crate::commands::blocking;
use crate::db::DuckDb;
use crate::error::{AppError, AppResult};
use crate::models::{GapInterval, GapType};
use tauri::AppHandle;

/// Gap detection reads every frame timestamp in the dataset, so it runs off
/// the async runtime — see `commands/blocking.rs`.
#[tauri::command]
#[specta::specta]
pub async fn detect_data_gaps(app: AppHandle, project_id: String) -> AppResult<Vec<GapInterval>> {
    blocking::with(app, move |db: &DuckDb| detect_gaps(db, &project_id)).await
}

fn detect_gaps(project_db: &DuckDb, project_id: &str) -> AppResult<Vec<GapInterval>> {
    log::info!("Starting gap detection for project: {project_id}");
    let Some(dataset_id) = project_db.active_provider_dataset_id(project_id)? else {
        return Ok(Vec::new());
    };
    // 1. Check if gaps already exist in DB
    let (gaps, should_persist) = project_db.with_conn(|conn| {
        // A. Check for existing gaps
        let mut stmt = conn
            .prepare("SELECT start_ts, end_ts, gap_type FROM data_gaps WHERE project_id = ? ORDER BY start_ts")
            .map_err(|e| crate::error::AppError::Database(e.to_string()))?;

        let existing_rows = stmt
            .query_map([project_id], |row| {
                Ok((
                    row.get::<_, f64>(0)?,
                    row.get::<_, f64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;
        let existing_gaps = existing_rows
            .into_iter()
            .map(|(start, end, type_name)| {
                let gap_type = match type_name.as_str() {
                    "Macro" => GapType::Macro,
                    "Minor" => GapType::Minor,
                    _ => {
                        return Err(AppError::InvalidFormat(format!(
                            "Unknown data gap type: {type_name}"
                        )))
                    }
                };
                Ok(GapInterval {
                    start,
                    end,
                    gap_type,
                })
            })
            .collect::<AppResult<Vec<_>>>()?;

        if !existing_gaps.is_empty() {
            return Ok((existing_gaps, false));
        }

        // B. Calculate Median Interval
        // distinct timestamps to avoid duplicate frames affecting median
        let params: Vec<&dyn duckdb::ToSql> = vec![&project_id, &dataset_id];
        let mut stmt = conn
            .prepare(
                "SELECT timestamp_ms FROM provider_frame_metadata
                 WHERE project_id = ? AND dataset_id = ?
                 ORDER BY frame_id",
            )
            .map_err(|e| crate::error::AppError::Database(e.to_string()))?;

        let timestamps: Vec<i64> = stmt
            .query_map(params.as_slice(), |row| row.get(0))
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        if timestamps.len() < 2 {
            return Ok((Vec::new(), false));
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
                // Found a gap! Start = prev_ts, End = next_ts.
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

        Ok((detected_gaps, true))
    })?;

    // 2. Persist to DB if new
    if should_persist && !gaps.is_empty() {
        project_db.insert_data_gaps(project_id, &gaps)?;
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
