use crate::db::{DuckDb, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::models::Annotation;
use crate::utils::path::validate_path;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io::Write;
use std::path::Path;
use tauri::State;

/// Check if the output path wants JSON format
fn is_json_output(path: &Path) -> bool {
    path.extension()
        .map(|ext| ext.eq_ignore_ascii_case("json"))
        .unwrap_or(false)
}

/// Sync parameters bundled together so `execute_export` doesn't exceed
/// clippy's 7-argument cap. Fields keep their original semantic names.
pub struct ExportSyncParams {
    pub sync_offset_ms: f64,
    pub drift_rate: f64,
    pub video_fps: f64,
    pub tracking_epoch: f64,
}

/// Logic to export fused data, separated for testing.
///
/// Takes a `&Connection` rather than the `SqliteDb` singleton so tests
/// can construct a fresh connection without exercising the singleton's
/// connect-once semantics, and so the caller (typically a Tauri command)
/// can borrow the connection from the singleton via `with_conn`.
pub fn execute_export(
    project_db: &DuckDb,
    sqlite_conn: &Connection,
    output_path: &Path,
    project_id: &str,
    sync: &ExportSyncParams,
) -> AppResult<()> {
    let ExportSyncParams {
        sync_offset_ms,
        drift_rate,
        video_fps,
        tracking_epoch,
    } = *sync;
    // 1. Fetch frames
    let frames = project_db.get_all_imported_tracking_frames(project_id)?;
    if frames.is_empty() {
        return Err(AppError::Validation(
            "No tracking data found to export".into(),
        ));
    }

    // 2. Fetch all annotations (SQLite) - filter by project_id
    let mut stmt = sqlite_conn.prepare(
        "SELECT id, project_id, category, subcategory, label, start_frame, end_frame,
         coder_id, scheme_version, notes, tags, clip_path, created_at, updated_at
         FROM annotations WHERE project_id = ? ORDER BY start_frame",
    )?;

    let annotations_iter = stmt.query_map([project_id], |row| {
        Ok(Annotation {
            id: row.get(0)?,
            project_id: row.get(1)?,
            category: row.get(2)?,
            subcategory: row.get(3)?,
            label: row.get(4)?,
            start_frame: row.get(5)?,
            end_frame: row.get(6)?,
            coder_id: row.get(7)?,
            scheme_version: row.get(8)?,
            notes: row.get(9)?,
            tags: row
                .get::<_, Option<String>>(10)?
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default(),
            clip_path: row.get(11)?,
            created_at: row.get(12)?,
            updated_at: row.get(13)?,
        })
    })?;

    let mut annotations = Vec::new();
    for ann in annotations_iter {
        annotations.push(ann?);
    }

    // Debug: Log annotation and frame info
    log::info!(
        "Export: Found {} annotations, {} tracking frames",
        annotations.len(),
        frames.len()
    );

    if !annotations.is_empty() {
        let first_ann = &annotations[0];
        log::info!(
            "First annotation: start_frame={}, end_frame={:?}, label={}",
            first_ann.start_frame,
            first_ann.end_frame,
            first_ann.label
        );
    }

    let offset_sec = sync_offset_ms / 1000.0;
    let effective_drift = if drift_rate > 0.0 { drift_rate } else { 1.0 };
    // Restore original absolute timestamps for export by adding epoch back
    let epoch = tracking_epoch;

    if !frames.is_empty() {
        let first_frame = &frames[0];
        let last_frame = &frames[frames.len() - 1];

        // T_video = (T_data - syncOffset) / driftRate
        let first_video_frame =
            (((first_frame.timestamp - offset_sec) / effective_drift) * video_fps).round() as i64;
        let last_video_frame =
            (((last_frame.timestamp - offset_sec) / effective_drift) * video_fps).round() as i64;

        log::info!(
            "Tracking data: first_ts={:.3}s (video_frame={}), last_ts={:.3}s (video_frame={})",
            first_frame.timestamp,
            first_video_frame,
            last_frame.timestamp,
            last_video_frame
        );
        log::info!(
            "Sync offset: {}ms, drift_rate: {:.4}, video_fps: {}",
            sync_offset_ms,
            drift_rate,
            video_fps
        );
    }

    // 3. Determine Columns (Players & Attributes)
    let mut unique_players = BTreeSet::new();
    let mut unique_attributes = BTreeSet::new();

    for frame in &frames {
        for player in &frame.players {
            unique_players.insert((player.team_id.clone(), player.player_id.clone()));
        }
        for key in frame.attributes.keys() {
            unique_attributes.insert(key.clone());
        }
    }

    // Helper: resolve active annotations for a given tracking frame
    // Sync formula: T_data = T_video * driftRate + syncOffset
    // Inverse:      T_video = (T_data - syncOffset) / driftRate
    let resolve_annotations =
        |frame_timestamp: f64| -> (Vec<String>, Vec<String>, Vec<String>, Vec<String>) {
            let mut cats = Vec::new();
            let mut subs = Vec::new();
            let mut labels = Vec::new();
            let mut notes_v = Vec::new();

            for ann in &annotations {
                let video_time = (frame_timestamp - offset_sec) / effective_drift;
                let video_frame = (video_time * video_fps).round() as i64;

                let end = ann.end_frame.unwrap_or(ann.start_frame) as i64;
                let start = ann.start_frame as i64;

                let is_match = if start == end {
                    video_frame == start
                } else {
                    video_frame >= start && video_frame < end
                };

                if is_match {
                    cats.push(ann.category.clone());
                    subs.push(ann.subcategory.clone().unwrap_or_default());
                    labels.push(ann.label.clone());
                    notes_v.push(ann.notes.clone().unwrap_or_default());
                }
            }
            (cats, subs, labels, notes_v)
        };

    // Branch: JSON or CSV
    if is_json_output(output_path) {
        // ── JSON Export ──
        let mut rows: Vec<Value> = Vec::with_capacity(frames.len());

        for frame in &frames {
            let mut obj = serde_json::Map::new();
            obj.insert("Frame".into(), json!(frame.frame_id));
            obj.insert("Timestamp_Absolute".into(), json!(frame.timestamp + epoch));
            obj.insert("Timestamp".into(), json!(frame.timestamp));

            // Ball
            if let Some(ball) = &frame.ball {
                obj.insert("Ball_X".into(), json!(ball.x));
                obj.insert("Ball_Y".into(), json!(ball.y));
                obj.insert("Ball_Z".into(), json!(ball.z.unwrap_or(0.0)));
            } else {
                obj.insert("Ball_X".into(), Value::Null);
                obj.insert("Ball_Y".into(), Value::Null);
                obj.insert("Ball_Z".into(), Value::Null);
            }

            // Players
            let frame_players: HashMap<(String, String), (f64, f64)> = frame
                .players
                .iter()
                .map(|p| ((p.team_id.clone(), p.player_id.clone()), (p.x, p.y)))
                .collect();

            for key in &unique_players {
                let prefix = if key.1.starts_with(&key.0) {
                    key.1.clone()
                } else {
                    format!("{}_{}", key.0, key.1)
                };
                if let Some((x, y)) = frame_players.get(key) {
                    obj.insert(format!("{}_X", prefix), json!(x));
                    obj.insert(format!("{}_Y", prefix), json!(y));
                } else {
                    obj.insert(format!("{}_X", prefix), Value::Null);
                    obj.insert(format!("{}_Y", prefix), Value::Null);
                }
            }

            // Attributes
            for attr in &unique_attributes {
                if let Some(val) = frame.attributes.get(attr) {
                    obj.insert(attr.clone(), json!(val));
                } else {
                    obj.insert(attr.clone(), Value::Null);
                }
            }

            // Active Annotations
            let (cats, subs, labels, notes_v) = resolve_annotations(frame.timestamp);
            obj.insert("Annotation_Category".into(), json!(cats.join("; ")));
            obj.insert("Annotation_Subcategory".into(), json!(subs.join("; ")));
            obj.insert("Annotation_Label".into(), json!(labels.join("; ")));
            obj.insert("Annotation_Notes".into(), json!(notes_v.join("; ")));

            rows.push(Value::Object(obj));
        }

        let mut file = File::create(output_path)?;
        let json_bytes = serde_json::to_string_pretty(&rows)
            .map_err(|e| AppError::Validation(format!("JSON serialization failed: {}", e)))?;
        file.write_all(json_bytes.as_bytes())?;
    } else {
        // ── CSV Export ──
        let file = File::create(output_path)?;
        let mut wtr = csv::Writer::from_writer(file);

        // Header
        let mut header = vec![
            "Frame".to_string(),
            "Timestamp_Absolute".to_string(),
            "Timestamp".to_string(),
            "Ball_X".to_string(),
            "Ball_Y".to_string(),
            "Ball_Z".to_string(),
        ];

        // Player headers
        for (team_id, player_id) in &unique_players {
            let prefix = if player_id.starts_with(team_id) {
                player_id.clone()
            } else {
                format!("{}_{}", team_id, player_id)
            };
            header.push(format!("{}_X", prefix));
            header.push(format!("{}_Y", prefix));
        }

        // Attribute headers
        for attr in &unique_attributes {
            header.push(attr.clone());
        }

        header.push("Annotation_Category".to_string());
        header.push("Annotation_Subcategory".to_string());
        header.push("Annotation_Label".to_string());
        header.push("Annotation_Notes".to_string());

        wtr.write_record(&header)?;

        // Rows
        for frame in &frames {
            let mut record = Vec::with_capacity(header.len());

            // Frame Info
            record.push(frame.frame_id.to_string());
            record.push((frame.timestamp + epoch).to_string());
            record.push(frame.timestamp.to_string());

            // Ball
            if let Some(ball) = &frame.ball {
                record.push(ball.x.to_string());
                record.push(ball.y.to_string());
                record.push(ball.z.unwrap_or(0.0).to_string());
            } else {
                record.push("".to_string());
                record.push("".to_string());
                record.push("".to_string());
            }

            // Players
            let frame_players: HashMap<(String, String), (f64, f64)> = frame
                .players
                .iter()
                .map(|p| ((p.team_id.clone(), p.player_id.clone()), (p.x, p.y)))
                .collect();

            for key in &unique_players {
                if let Some((x, y)) = frame_players.get(key) {
                    record.push(x.to_string());
                    record.push(y.to_string());
                } else {
                    record.push("".to_string());
                    record.push("".to_string());
                }
            }

            // Attributes
            for attr in &unique_attributes {
                if let Some(val) = frame.attributes.get(attr) {
                    record.push(val.clone());
                } else {
                    record.push("".to_string());
                }
            }

            // Active Annotations
            let (cats, subs, labels, notes_v) = resolve_annotations(frame.timestamp);
            record.push(cats.join("; "));
            record.push(subs.join("; "));
            record.push(labels.join("; "));
            record.push(notes_v.join("; "));

            wtr.write_record(&record)?;
        }

        wtr.flush()?;
    }

    Ok(())
}

/// Export fused data (tracking + annotations) to a CSV file.
#[tauri::command]
#[specta::specta]
pub async fn export_fused_data(
    project_db: State<'_, DuckDb>,
    sqlite: State<'_, SqliteDb>,
    project_dir: String,
    output_path: String,
    video_fps: f64,
) -> AppResult<()> {
    log::info!("Starting fused data export to: {}", output_path);
    let start_time = std::time::Instant::now();
    let project_dir = validate_path(&project_dir)?;

    // SQLite singleton must already be connected by `open_project`. We
    // sanity-check the file exists so a misuse produces a clear error
    // rather than "Database not initialized".
    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }

    // Borrow the connection for the lifetime of the export so we don't
    // hold the singleton lock across the (potentially multi-second) DuckDB
    // round-trips. `execute_export` does its own DuckDB queries first,
    // then the SQLite annotation read; we keep the lock for both.
    sqlite.with_conn(|sqlite_conn| {
        // Get Project ID, Sync Offset, Drift Rate, and Tracking Epoch
        let (project_id, sync_offset_ms, drift_rate, tracking_epoch): (String, f64, f64, f64) =
            sqlite_conn.query_row(
                "SELECT id, sync_offset_ms, COALESCE(drift_rate, 1.0), COALESCE(tracking_epoch, 0.0) FROM projects LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )?;

        execute_export(
            &project_db,
            sqlite_conn,
            Path::new(&output_path),
            &project_id,
            &ExportSyncParams {
                sync_offset_ms,
                drift_rate,
                video_fps,
                tracking_epoch,
            },
        )?;
        Ok(())
    })?;

    log::info!(
        "Export completed in {:.2?}s",
        start_time.elapsed().as_secs_f64()
    );
    Ok(())
}

/// Helper to export only annotations (frame-by-frame).
///
/// Takes a `&Connection` so callers can borrow it from the SQLite singleton
/// (in production) or open one ad-hoc (in tests).
pub fn execute_export_annotations_only(
    sqlite_conn: &Connection,
    output_path: &Path,
    project_id: &str,
    total_frames: u32,
    video_fps: f64,
) -> AppResult<()> {
    if video_fps <= 0.0 {
        return Err(AppError::Validation("FPS must be greater than zero".into()));
    }

    // 1. Fetch all annotations - filter by project_id
    let mut stmt = sqlite_conn.prepare(
        "SELECT id, project_id, category, subcategory, label, start_frame, end_frame,
         coder_id, scheme_version, notes, tags, clip_path, created_at, updated_at
         FROM annotations WHERE project_id = ? ORDER BY start_frame",
    )?;

    let annotations_iter = stmt.query_map([project_id], |row| {
        Ok(Annotation {
            id: row.get(0)?,
            project_id: row.get(1)?,
            category: row.get(2)?,
            subcategory: row.get(3)?,
            label: row.get(4)?,
            start_frame: row.get(5)?,
            end_frame: row.get(6)?,
            coder_id: row.get(7)?,
            scheme_version: row.get(8)?,
            notes: row.get(9)?,
            tags: row
                .get::<_, Option<String>>(10)?
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default(),
            clip_path: row.get(11)?,
            created_at: row.get(12)?,
            updated_at: row.get(13)?,
        })
    })?;

    let mut annotations = Vec::new();
    for ann in annotations_iter {
        annotations.push(ann?);
    }

    // Helper: resolve annotations for a given frame
    let resolve_frame_annotations =
        |frame_id: u32| -> (Vec<String>, Vec<String>, Vec<String>, Vec<String>) {
            let mut cats = Vec::new();
            let mut subs = Vec::new();
            let mut labels = Vec::new();
            let mut notes_v = Vec::new();

            for ann in &annotations {
                let end = ann.end_frame.unwrap_or(ann.start_frame) as u32;
                let start = ann.start_frame as u32;

                let is_match = if start == end {
                    frame_id == start
                } else {
                    frame_id >= start && frame_id < end
                };

                if is_match {
                    cats.push(ann.category.clone());
                    subs.push(ann.subcategory.clone().unwrap_or_default());
                    labels.push(ann.label.clone());
                    notes_v.push(ann.notes.clone().unwrap_or_default());
                }
            }
            (cats, subs, labels, notes_v)
        };

    // Branch: JSON or CSV
    if is_json_output(output_path) {
        // ── JSON Export ──
        let mut rows: Vec<Value> = Vec::with_capacity((total_frames + 1) as usize);

        for frame_id in 0..=total_frames {
            let timestamp = frame_id as f64 / video_fps;
            let (cats, subs, labels, notes_v) = resolve_frame_annotations(frame_id);

            rows.push(json!({
                "Frame": frame_id,
                "Timestamp": (timestamp * 10000.0).round() / 10000.0,
                "Annotation_Category": cats.join("; "),
                "Annotation_Subcategory": subs.join("; "),
                "Annotation_Label": labels.join("; "),
                "Annotation_Notes": notes_v.join("; ")
            }));
        }

        let mut file = File::create(output_path)?;
        let json_bytes = serde_json::to_string_pretty(&rows)
            .map_err(|e| AppError::Validation(format!("JSON serialization failed: {}", e)))?;
        file.write_all(json_bytes.as_bytes())?;
    } else {
        // ── CSV Export ──
        let file = File::create(output_path)?;
        let mut wtr = csv::Writer::from_writer(file);

        let header = vec![
            "Frame",
            "Timestamp",
            "Annotation_Category",
            "Annotation_Subcategory",
            "Annotation_Label",
            "Annotation_Notes",
        ];
        wtr.write_record(&header)?;

        for frame_id in 0..=total_frames {
            let timestamp = frame_id as f64 / video_fps;
            let (cats, subs, labels, notes_v) = resolve_frame_annotations(frame_id);

            wtr.write_record(&[
                frame_id.to_string(),
                format!("{:.4}", timestamp),
                cats.join("; "),
                subs.join("; "),
                labels.join("; "),
                notes_v.join("; "),
            ])?;
        }

        wtr.flush()?;
    }

    Ok(())
}

/// Export only annotations as a CSV time-series (no tracking data)
#[tauri::command]
#[specta::specta]
pub async fn export_annotations_only(
    sqlite: State<'_, SqliteDb>,
    project_dir: String,
    output_path: String,
    total_frames: u32,
    video_fps: f64,
) -> AppResult<()> {
    log::info!("Starting annotation-only export to: {}", output_path);
    let start_time = std::time::Instant::now();
    let project_dir = validate_path(&project_dir)?;

    let sqlite_path = project_dir.join("project.sqlite");
    if !sqlite_path.exists() {
        return Err(AppError::FileNotFound("Project database not found".into()));
    }

    sqlite.with_conn(|sqlite_conn| {
        let project_id: String =
            sqlite_conn.query_row("SELECT id FROM projects LIMIT 1", [], |row| row.get(0))?;

        execute_export_annotations_only(
            sqlite_conn,
            Path::new(&output_path),
            &project_id,
            total_frames,
            video_fps,
        )?;
        Ok(())
    })?;

    log::info!(
        "Annotation export completed in {:.2?}s",
        start_time.elapsed().as_secs_f64()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{BallPosition, PlayerPosition, TrackingFrame};
    use tempfile::tempdir;

    /// Helper: open a fresh, schema-initialized SqliteDb at `path`.
    /// Mirrors the DuckDb test fixture pattern; consolidates the
    /// per-test boilerplate after the singleton refactor.
    fn setup_sqlite(path: &Path) -> SqliteDb {
        let db = SqliteDb::new();
        db.connect(path).unwrap();
        db.init_schema().unwrap();
        db
    }

    #[test]
    fn test_export_fused_data() {
        // 1. Setup
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let csv_path = dir.path().join("output.csv");
        let project_id = "test_p1";

        // Init SQLite
        let sqlite = setup_sqlite(&db_path);

        // Init DuckDB
        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();

        // 2. Insert Data
        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Test Project", "/tmp/vid.mp4"],
                )?;
                conn.execute(
                    "INSERT INTO annotations (id, project_id, category, label, start_frame, end_frame, coder_id, scheme_version)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    rusqlite::params!["a1", project_id, "Phase", "Attack", 0, 10, "me", "v1"],
                )?;
                Ok(())
            })
            .unwrap();

        // Tracking (Frame 5)
        let frame = TrackingFrame {
            frame_id: 5,
            timestamp: 0.2,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                x: 10.0,
                y: 20.0,
            }],
            ball: Some(BallPosition {
                x: 50.0,
                y: 50.0,
                z: None,
            }),

            attributes: HashMap::new(),
        };
        duck.insert_tracking_data(project_id, &[frame]).unwrap();

        // 3. Execute
        sqlite
            .with_conn(|conn| {
                execute_export(
                    &duck,
                    conn,
                    &csv_path,
                    project_id,
                    &ExportSyncParams {
                        sync_offset_ms: 0.0,
                        drift_rate: 1.0, // no drift
                        video_fps: 25.0, // so frame 5 at 0.2s aligns: 0.2*25 = 5
                        tracking_epoch: 0.0,
                    },
                )
            })
            .expect("Export failed");

        // 4. Verify CSV Content
        let mut rdr = csv::Reader::from_path(&csv_path).unwrap();
        let headers = rdr.headers().unwrap().clone();

        // Check Headers
        assert!(headers.iter().any(|h| h == "Home_p1_X"));
        assert!(headers.iter().any(|h| h == "Annotation_Label"));
        assert!(headers.iter().any(|h| h == "Annotation_Category"));

        // Check Row
        let mut records = rdr.records();
        let record = records.next().unwrap().unwrap();

        // Find Annotation column index
        let phase_idx = headers
            .iter()
            .position(|h| h == "Annotation_Category")
            .unwrap();
        let val = &record[phase_idx];
        assert_eq!(val, "Phase");

        let label_idx = headers
            .iter()
            .position(|h| h == "Annotation_Label")
            .unwrap();
        let val = &record[label_idx];
        assert_eq!(val, "Attack");

        // Find Player X index
        let px_idx = headers.iter().position(|h| h == "Home_p1_X").unwrap();
        let val = &record[px_idx];
        assert_eq!(val, "10");
    }
    #[test]
    fn test_export_fused_data_json() {
        // 1. Setup
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let json_path = dir.path().join("output.json");
        let project_id = "test_p1";

        let sqlite = setup_sqlite(&db_path);

        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();

        // 2. Insert Data
        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Test Project", "/tmp/vid.mp4"],
                )?;
                conn.execute(
                    "INSERT INTO annotations (id, project_id, category, label, start_frame, end_frame, coder_id, scheme_version)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    rusqlite::params!["a1", project_id, "Phase", "Attack", 0, 10, "me", "v1"],
                )?;
                Ok(())
            })
            .unwrap();

        let frame = TrackingFrame {
            frame_id: 5,
            timestamp: 0.2,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                x: 10.0,
                y: 20.0,
            }],
            ball: Some(BallPosition {
                x: 50.0,
                y: 50.0,
                z: None,
            }),

            attributes: HashMap::new(),
        };
        duck.insert_tracking_data(project_id, &[frame]).unwrap();

        // 3. Execute
        sqlite
            .with_conn(|conn| {
                execute_export(
                    &duck,
                    conn,
                    &json_path,
                    project_id,
                    &ExportSyncParams {
                        sync_offset_ms: 0.0,
                        drift_rate: 1.0,
                        video_fps: 25.0,
                        tracking_epoch: 0.0,
                    },
                )
            })
            .expect("Export failed");

        // 4. Verify JSON Content
        let file = File::open(&json_path).unwrap();
        let json: Value = serde_json::from_reader(file).unwrap();

        assert!(json.is_array());
        let rows = json.as_array().unwrap();
        assert_eq!(rows.len(), 1);

        let row = &rows[0];
        assert_eq!(row["Frame"], 5);
        assert_eq!(row["Home_p1_X"], 10.0);
        assert_eq!(row["Annotation_Label"], "Attack");
        assert_eq!(row["Annotation_Category"], "Phase");
    }

    #[test]
    fn test_export_restores_epoch_in_csv() {
        // Verify that exported CSV timestamps include the tracking_epoch offset
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let csv_path = dir.path().join("output.csv");
        let project_id = "test_epoch";

        let sqlite = setup_sqlite(&db_path);

        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();

        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Epoch Test", "/tmp/vid.mp4"],
                )?;
                Ok(())
            })
            .unwrap();

        // Insert a frame with normalized timestamp (0.2s)
        // but the original epoch was 1699725600.0
        let frame = TrackingFrame {
            frame_id: 5,
            timestamp: 0.2,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                x: 10.0,
                y: 20.0,
            }],
            ball: None,
            attributes: HashMap::new(),
        };
        duck.insert_tracking_data(project_id, &[frame]).unwrap();

        let epoch = 1699725600.0;
        sqlite
            .with_conn(|conn| {
                execute_export(
                    &duck,
                    conn,
                    &csv_path,
                    project_id,
                    &ExportSyncParams {
                        sync_offset_ms: 0.0,
                        drift_rate: 1.0,
                        video_fps: 25.0,
                        tracking_epoch: epoch, // should be added back
                    },
                )
            })
            .expect("Export failed");

        // Read CSV and check both timestamp columns
        let mut rdr = csv::Reader::from_path(&csv_path).unwrap();
        let headers = rdr.headers().unwrap().clone();
        let abs_idx = headers
            .iter()
            .position(|h| h == "Timestamp_Absolute")
            .unwrap();
        let rel_idx = headers.iter().position(|h| h == "Timestamp").unwrap();

        let record = rdr.records().next().unwrap().unwrap();
        let abs_ts: f64 = record[abs_idx].parse().unwrap();
        let rel_ts: f64 = record[rel_idx].parse().unwrap();

        // insert_tracking_data normalizes: stored = 0.0 (only 1 frame)
        // Absolute = 0.0 + epoch = 1699725600.0
        assert!(
            (abs_ts - epoch).abs() < 1.0,
            "Absolute timestamp should be ~{}, got {}",
            epoch,
            abs_ts
        );
        // Relative = 0.0 (normalized)
        assert!(
            rel_ts.abs() < 0.001,
            "Relative timestamp should be ~0, got {}",
            rel_ts
        );
    }

    #[test]
    fn test_export_restores_epoch_in_json() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let json_path = dir.path().join("output.json");
        let project_id = "test_epoch_json";

        let sqlite = setup_sqlite(&db_path);

        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();

        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Epoch JSON Test", "/tmp/vid.mp4"],
                )?;
                Ok(())
            })
            .unwrap();

        let frame = TrackingFrame {
            frame_id: 1,
            timestamp: 0.5,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                x: 5.0,
                y: 5.0,
            }],
            ball: None,
            attributes: HashMap::new(),
        };
        duck.insert_tracking_data(project_id, &[frame]).unwrap();

        let epoch = 1000000.0;
        sqlite
            .with_conn(|conn| {
                execute_export(
                    &duck,
                    conn,
                    &json_path,
                    project_id,
                    &ExportSyncParams {
                        sync_offset_ms: 0.0,
                        drift_rate: 1.0,
                        video_fps: 25.0,
                        tracking_epoch: epoch,
                    },
                )
            })
            .expect("Export failed");

        let file = File::open(&json_path).unwrap();
        let json: Value = serde_json::from_reader(file).unwrap();
        let rows = json.as_array().unwrap();
        assert_eq!(rows.len(), 1);

        let abs_ts = rows[0]["Timestamp_Absolute"].as_f64().unwrap();
        let rel_ts = rows[0]["Timestamp"].as_f64().unwrap();
        // Stored normalized = 0.0 (single frame)
        assert!(
            (abs_ts - epoch).abs() < 1.0,
            "Absolute timestamp should be ~{}, got {}",
            epoch,
            abs_ts
        );
        assert!(
            rel_ts.abs() < 0.001,
            "Relative timestamp should be ~0, got {}",
            rel_ts
        );
    }

    #[test]
    fn test_export_zero_epoch_preserves_timestamps() {
        // When epoch is 0 (already relative data), export should not alter timestamps
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let csv_path = dir.path().join("output.csv");
        let project_id = "test_zero_epoch";

        let sqlite = setup_sqlite(&db_path);

        let duck = DuckDb::new();
        duck.connect(":memory:").unwrap();
        duck.init_schema().unwrap();

        sqlite
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO projects (id, name, video_path) VALUES (?, ?, ?)",
                    [project_id, "Zero Epoch", "/tmp/vid.mp4"],
                )?;
                Ok(())
            })
            .unwrap();

        let frame = TrackingFrame {
            frame_id: 5,
            timestamp: 0.2,
            players: vec![PlayerPosition {
                player_id: "p1".into(),
                team_id: "Home".into(),
                x: 1.0,
                y: 2.0,
            }],
            ball: None,
            attributes: HashMap::new(),
        };
        duck.insert_tracking_data(project_id, &[frame]).unwrap();

        sqlite
            .with_conn(|conn| {
                execute_export(
                    &duck,
                    conn,
                    &csv_path,
                    project_id,
                    &ExportSyncParams {
                        sync_offset_ms: 0.0,
                        drift_rate: 1.0,
                        video_fps: 25.0,
                        tracking_epoch: 0.0,
                    },
                )
            })
            .expect("Export failed");

        let mut rdr = csv::Reader::from_path(&csv_path).unwrap();
        let headers = rdr.headers().unwrap().clone();
        let ts_idx = headers.iter().position(|h| h == "Timestamp").unwrap();
        let record = rdr.records().next().unwrap().unwrap();
        let ts: f64 = record[ts_idx].parse().unwrap();

        // With epoch=0, timestamp should remain as stored (normalized to 0.0 for single frame)
        assert!(ts.abs() < 0.001, "Timestamp should be ~0, got {}", ts);
    }
}
