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
                    "MACRO" | "Macro" => GapType::Macro,
                    "MINOR" | "Minor" => GapType::Minor,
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

        // B. Calculate gaps from real observations. Native adapters insert
        // empty, regularly-timed gap-fill frames to keep the timeline dense;
        // treating those as observations hid the source dropout completely.
        let params: Vec<&dyn duckdb::ToSql> = vec![&project_id, &dataset_id];
        let mut stmt = conn
            .prepare(
                "SELECT timestamp_ms, period_id, is_gap_fill
                 FROM provider_frame_metadata
                 WHERE project_id = ? AND dataset_id = ?
                 ORDER BY frame_id",
            )
            .map_err(|e| crate::error::AppError::Database(e.to_string()))?;

        let samples = stmt
            .query_map(params.as_slice(), |row| {
                Ok(GapSample {
                    timestamp_ms: row.get(0)?,
                    period_id: row.get(1)?,
                    is_gap_fill: row.get(2)?,
                })
            })
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;
        let should_persist = samples.len() >= 2;
        Ok((calculate_gaps(&samples), should_persist))
    })?;

    // 2. Persist to DB if new
    if should_persist && !gaps.is_empty() {
        project_db.insert_data_gaps(project_id, &gaps)?;
    }

    Ok(gaps)
}

#[derive(Clone, Copy, Debug)]
struct GapSample {
    timestamp_ms: i64,
    period_id: i32,
    is_gap_fill: bool,
}

fn calculate_gaps(samples: &[GapSample]) -> Vec<GapInterval> {
    let mut intervals = samples
        .windows(2)
        .filter(|pair| pair[0].period_id == pair[1].period_id)
        .filter_map(|pair| pair[1].timestamp_ms.checked_sub(pair[0].timestamp_ms))
        .filter(|interval| *interval > 0)
        .collect::<Vec<_>>();
    if intervals.is_empty() {
        return Vec::new();
    }
    intervals.sort_unstable();
    let threshold_ms = (2.5 * intervals[intervals.len() / 2] as f64).max(150.0);

    let mut gaps = Vec::new();
    let mut previous_real = None::<GapSample>;
    for sample in samples.iter().copied().filter(|sample| !sample.is_gap_fill) {
        if let Some(previous) = previous_real {
            if previous.period_id == sample.period_id {
                let Some(diff) = sample.timestamp_ms.checked_sub(previous.timestamp_ms) else {
                    previous_real = Some(sample);
                    continue;
                };
                if diff > 0 && diff as f64 > threshold_ms {
                    gaps.push(GapInterval {
                        start: previous.timestamp_ms as f64 / 1_000.0,
                        end: sample.timestamp_ms as f64 / 1_000.0,
                        gap_type: if diff > 500 {
                            GapType::Macro
                        } else {
                            GapType::Minor
                        },
                    });
                }
            }
        }
        previous_real = Some(sample);
    }
    gaps
}

#[cfg(test)]
mod tests {
    use super::{calculate_gaps, detect_gaps, GapSample};
    use crate::db::DuckDb;
    use crate::models::GapType;

    fn samples(timestamps: &[i64]) -> Vec<GapSample> {
        timestamps
            .iter()
            .map(|timestamp_ms| GapSample {
                timestamp_ms: *timestamp_ms,
                period_id: 1,
                is_gap_fill: false,
            })
            .collect()
    }

    #[test]
    fn test_regular_data_no_gaps() {
        // 25Hz data (40ms interval)
        let timestamps: Vec<i64> = (0..100).map(|i| i * 40).collect();
        let gaps = calculate_gaps(&samples(&timestamps));
        assert!(gaps.is_empty());
    }

    #[test]
    fn test_minor_gap() {
        // 0, 40, 80, 120, 400 (gap of 280), 440
        let timestamps = vec![0, 40, 80, 120, 400, 440];
        let gaps = calculate_gaps(&samples(&timestamps));
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].gap_type, GapType::Minor); // 280ms > 150ms and < 500ms
        assert_eq!(gaps[0].start, 0.120);
        assert_eq!(gaps[0].end, 0.400);
    }

    #[test]
    fn test_macro_gap() {
        // 0, 40, 600 (gap of 560), 640
        let timestamps = vec![0, 40, 600, 640];
        let gaps = calculate_gaps(&samples(&timestamps));
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].gap_type, GapType::Macro);
    }

    #[test]
    fn test_low_frequency_data() {
        // 1Hz data (1000ms interval). Should NOT be detected as gap if consistent.
        // Median = 1000. Threshold = 2500. Diff = 1000. No gap.
        let timestamps: Vec<i64> = (0..10).map(|i| i * 1000).collect();
        let gaps = calculate_gaps(&samples(&timestamps));
        assert!(gaps.is_empty(), "Regular 1Hz data should not trigger gaps");
    }

    #[test]
    fn gap_fill_frames_do_not_hide_a_source_dropout() {
        let samples = [
            GapSample {
                timestamp_ms: 0,
                period_id: 1,
                is_gap_fill: false,
            },
            GapSample {
                timestamp_ms: 40,
                period_id: 1,
                is_gap_fill: false,
            },
            GapSample {
                timestamp_ms: 80,
                period_id: 1,
                is_gap_fill: true,
            },
            GapSample {
                timestamp_ms: 120,
                period_id: 1,
                is_gap_fill: true,
            },
            GapSample {
                timestamp_ms: 600,
                period_id: 1,
                is_gap_fill: false,
            },
        ];
        let gaps = calculate_gaps(&samples);
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].start, 0.04);
        assert_eq!(gaps[0].end, 0.6);
        assert_eq!(gaps[0].gap_type, GapType::Macro);
    }

    #[test]
    fn period_transition_is_not_reported_as_a_dropout() {
        let samples = [
            GapSample {
                timestamp_ms: 2_700_000,
                period_id: 1,
                is_gap_fill: false,
            },
            GapSample {
                timestamp_ms: 2_700_040,
                period_id: 1,
                is_gap_fill: false,
            },
            GapSample {
                timestamp_ms: 5_400_000,
                period_id: 2,
                is_gap_fill: false,
            },
            GapSample {
                timestamp_ms: 5_400_040,
                period_id: 2,
                is_gap_fill: false,
            },
        ];
        assert!(calculate_gaps(&samples).is_empty());
    }

    #[test]
    fn database_detection_sees_gap_fill_dropout_and_reuses_uppercase_cache() {
        let db = DuckDb::new();
        db.connect(":memory:").unwrap();
        db.init_schema().unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO provider_datasets (
                    project_id, dataset_id, format, semantic_profile, frame_rate,
                    manifest_json, status, is_active
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                duckdb::params![
                    "project",
                    "dataset",
                    "canonical_csv",
                    "canonical_csv",
                    25.0,
                    "{}",
                    "active",
                    true,
                ],
            )
            .map_err(|error| crate::error::AppError::Database(error.to_string()))?;
            for (frame_id, timestamp_ms, is_gap_fill) in [
                (0_i64, 0_i64, false),
                (1, 40, false),
                (2, 80, true),
                (3, 120, true),
                (4, 600, false),
            ] {
                conn.execute(
                    "INSERT INTO provider_frame_metadata (
                        project_id, dataset_id, frame_id, provider_frame_id,
                        timestamp_ms, period_id, period_time_ms, is_gap_fill
                     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    duckdb::params![
                        "project",
                        "dataset",
                        frame_id,
                        frame_id.to_string(),
                        timestamp_ms,
                        1,
                        timestamp_ms,
                        is_gap_fill,
                    ],
                )
                .map_err(|error| crate::error::AppError::Database(error.to_string()))?;
            }
            Ok(())
        })
        .unwrap();

        let detected = detect_gaps(&db, "project").unwrap();
        assert_eq!(detected.len(), 1);
        assert_eq!(detected[0].gap_type, GapType::Macro);

        let persisted_type = db
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT gap_type FROM data_gaps WHERE project_id = ?",
                    ["project"],
                    |row| row.get::<_, String>(0),
                )
                .map_err(|error| crate::error::AppError::Database(error.to_string()))
            })
            .unwrap();
        assert_eq!(persisted_type, "MACRO");

        let cached = detect_gaps(&db, "project").unwrap();
        assert_eq!(cached.len(), 1);
        assert_eq!(cached[0].start, detected[0].start);
        assert_eq!(cached[0].end, detected[0].end);
        assert_eq!(cached[0].gap_type, detected[0].gap_type);
    }
}
