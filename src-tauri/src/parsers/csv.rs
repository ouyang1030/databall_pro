//! CSV tracking data parser for "wide" format
//!
//! Format is single-header, wide columns:
//! frame,ball_x,ball_y,home_1_x,home_1_y,away_1_x,away_1_y,...
//!
//! Supports 10Hz or 25Hz data.

use crate::error::{AppError, AppResult};
use crate::models::{BallPosition, PlayerPosition, TrackingFrame};
use std::collections::HashMap;
use std::fs::File;
use std::path::Path;

/// Metadata for a column in the CSV
#[derive(Debug)]
struct ColumnInfo {
    team_id: String,   // "Home", "Away", or "Ball"
    player_id: String, // "1", "2"..., or "ball"
    component: String, // "x", "y", "z"
}

/// Inspect whether a provider CSV declares usable ball coordinates without
/// parsing the full file. This is used by the import integrity gate: a matching
/// file hash is only skippable when a CSV that contains `ball_x` + `ball_y`
/// also has persisted ball rows.
pub fn csv_has_ball_coordinates(path: impl AsRef<Path>) -> AppResult<bool> {
    let file =
        File::open(path).map_err(|e| AppError::Internal(format!("Failed to open file: {e}")))?;
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(file);
    let headers = rdr
        .headers()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let normalized = headers
        .iter()
        .map(|header| header.trim().to_lowercase())
        .collect::<Vec<_>>();

    Ok(normalized.iter().any(|header| header == "ball_x")
        && normalized.iter().any(|header| header == "ball_y"))
}

pub fn parse_csv_tracking(path: impl AsRef<Path>) -> AppResult<Vec<TrackingFrame>> {
    let file =
        File::open(path).map_err(|e| AppError::Internal(format!("Failed to open file: {}", e)))?;
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true) // Allow variable length if necessary, though this format usually is fixed
        .from_reader(file);

    // 1. Parse Header to map columns
    let headers = rdr
        .headers()
        .map_err(|e| AppError::Internal(e.to_string()))?
        .clone();

    let mut col_map: HashMap<usize, ColumnInfo> = HashMap::new();
    let mut idx_frame = None;
    let mut idx_time = None; // datetime or time column

    let mut attr_cols: Vec<(usize, String)> = Vec::new();

    for (i, col_name) in headers.iter().enumerate() {
        let lower = col_name.trim().to_lowercase();

        // Frame ID
        if lower == "frame" || lower == "frame_id" {
            idx_frame = Some(i);
            continue;
        }

        // Timestamp (datetime or time)
        if lower == "datetime" || lower == "timestamp" || lower == "time" {
            idx_time = Some(i);
            // We also keep datetime as an attribute if it's the source of truth,
            // but usually we don't duplicate.
            // User request: "don't lose columns".
            // So we SHOULD allow it in attributes too?
            // Let's keep it out of attributes if it's strictly the timestamp column,
            // unless users explicitly want it.
            // For now, simpler to exclude "timestamp" from attributes to avoid redundancy.
            // But user mentioned 'datetime' in the list.
            // If we parse 'datetime' into 'timestamp' (float), we lose the string.
            // So let's ADD it to attr_cols too if we want to preserve exact string.
            attr_cols.push((i, col_name.to_string()));
            continue;
        }

        // Parse column name: home_1_x, ball_x, etc.
        let parts: Vec<&str> = lower.split('_').collect();

        // Ball: ball_x, ball_y, ball_z
        if parts[0] == "ball" && parts.len() >= 2 {
            let component = parts.last().unwrap().to_string(); // x, y, z
            if component == "x" || component == "y" || component == "z" {
                col_map.insert(
                    i,
                    ColumnInfo {
                        team_id: "Ball".to_string(),
                        player_id: "ball".to_string(),
                        component,
                    },
                );
                continue;
            }
        }

        // Players: home_1_x, away_10_y
        // Expected structure: {team}_{id}_{component}
        if parts.len() >= 3 {
            let component = parts.last().unwrap().to_string();

            // Only care about position columns for TrackingFrame.players
            if component == "x" || component == "y" {
                let team_str = parts[0];
                let team_id = if team_str == "home" {
                    "Home".to_string()
                } else if team_str == "away" {
                    "Away".to_string()
                } else {
                    // Unknown prefix -> Attribute
                    attr_cols.push((i, col_name.to_string()));
                    continue;
                };

                let raw_id = parts[1];
                let player_id = format!("{}_{}", team_id, raw_id);

                col_map.insert(
                    i,
                    ColumnInfo {
                        team_id,
                        player_id,
                        component,
                    },
                );
                continue;
            }
        }

        // If not matched above, it is an attribute
        attr_cols.push((i, col_name.to_string()));
    }

    let idx_frame = idx_frame.ok_or(AppError::Internal("Column 'frame' not found".into()))?;
    // idx_time is optional, default to 0.0 or calculated

    // 2. Parse Rows
    let mut frames = Vec::new();

    // Check reasonable sampling rate if needed, or just store all.
    // User mentioned 25Hz or 10Hz. We just read what's there.

    for result in rdr.records() {
        let record = result.map_err(|e| AppError::Internal(e.to_string()))?;

        // Parse Frame ID
        let frame_id: i32 = record
            .get(idx_frame)
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);

        // Parse Timestamp (if available) - This parser simplifies string datetime to 0.0 for now if complex
        // Ideally we'd parse ISO8601, but for visualization simpler sequencing is fine.
        // If it's a float 'time', use it.
        let timestamp: f64 = if let Some(idx) = idx_time {
            record
                .get(idx)
                .and_then(|s| {
                    // Try parsing as float first (seconds)
                    if let Ok(f) = s.parse::<f64>() {
                        Some(f)
                    } else {
                        // Try parsing as DateTime
                        // Sample: 2023-11-11 19:00:09.040000+01:00
                        // Format: %Y-%m-%d %H:%M:%S%.f%:z (added colon for %:z)
                        use chrono::DateTime;
                        if let Ok(dt) = DateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f%:z") {
                            // Return seconds since epoch (f64)
                            Some(dt.timestamp_millis() as f64 / 1000.0)
                        } else if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
                            Some(dt.timestamp_millis() as f64 / 1000.0)
                        } else {
                            // Debug failure
                            #[cfg(test)]
                            println!("Failed to parse time: {}", s);
                            None
                        }
                    }
                })
                .unwrap_or_else(|| {
                    if frame_id == 0 {
                        log::warn!("Timestamp parsing failed, falling back to 25Hz assumption (frame_id * 0.04)");
                    }
                    frame_id as f64 * 0.04
                })
        } else {
            if frame_id == 0 {
                log::warn!("No timestamp column found, using 25Hz assumption (frame_id * 0.04)");
            }
            frame_id as f64 * 0.04
        };

        // Group data
        let mut players_map: HashMap<(String, String), (Option<f64>, Option<f64>)> = HashMap::new(); // (Team, ID) -> (x, y)
        let mut ball_coords = (None, None, None); // x, y, z

        // Attributes
        let mut attributes = HashMap::new();
        for (idx, name) in &attr_cols {
            if let Some(val) = record.get(*idx) {
                if !val.is_empty() {
                    attributes.insert(name.clone(), val.to_string());
                }
            }
        }

        for (i, info) in &col_map {
            if let Some(val_str) = record.get(*i) {
                if val_str.is_empty() || val_str == "NaN" {
                    continue;
                }

                // Trim whitespace to ensure parsing works
                let val_str = val_str.trim();

                if let Ok(val) = val_str.parse::<f64>() {
                    match info.team_id.as_str() {
                        "Ball" => match info.component.as_str() {
                            "x" => ball_coords.0 = Some(val),
                            "y" => ball_coords.1 = Some(val),
                            "z" => ball_coords.2 = Some(val),
                            _ => {}
                        },
                        _ => {
                            // Player
                            let key = (info.team_id.clone(), info.player_id.clone());
                            let entry = players_map.entry(key).or_insert((None, None));
                            match info.component.as_str() {
                                "x" => entry.0 = Some(val),
                                "y" => entry.1 = Some(val),
                                _ => {}
                            }
                        }
                    }
                }
            }
        }

        // Construct Players
        let players: Vec<PlayerPosition> = players_map
            .into_iter()
            .filter_map(|((team, pid), (x_opt, y_opt))| {
                if let (Some(x), Some(y)) = (x_opt, y_opt) {
                    Some(PlayerPosition {
                        player_id: pid,
                        team_id: team,
                        x,
                        y,
                    })
                } else {
                    None
                }
            })
            .collect();

        // Construct Ball
        let ball = if let (Some(x), Some(y)) = (ball_coords.0, ball_coords.1) {
            Some(BallPosition {
                x,
                y,
                z: ball_coords.2,
            })
        } else {
            None
        };

        frames.push(TrackingFrame {
            frame_id,
            timestamp,
            players,
            ball,
            attributes,
        });
    }

    // Deduplicate frames (safeguard against duplicate rows in CSV)
    let total_rows = frames.len();
    frames.sort_by_key(|f| f.frame_id);
    frames.dedup_by_key(|f| f.frame_id);
    let unique_rows = frames.len();
    let duplicates = total_rows - unique_rows;

    log::info!(
        "CSV Parser: Read {} rows. Removed {} duplicates. Final count: {}. (Checked for Frame 0: {})",
        total_rows,
        duplicates,
        unique_rows,
        frames.iter().filter(|f| f.frame_id == 0).count()
    );

    Ok(frames)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;

    #[test]
    fn test_parse_wide_video_csv() {
        let mut file = NamedTempFile::new().expect("failed to create temp file");

        // Header matches user sample logic with datetime
        let header = "frame,ball_x,ball_y,ball_z,datetime,home_1_x,home_1_y,away_16_x,away_16_y";
        // Timestamp: 2023-11-11 19:00:09.040 +01:00
        let row1 = "100,0.11,0.16,0.0,2023-11-11 19:00:09.040000+01:00,-46.01,1.15,13.65,4.11";

        writeln!(file, "{}", header).unwrap();
        writeln!(file, "{}", row1).unwrap();

        let path = file.path();
        let frames = parse_csv_tracking(&path).expect("failed to parse");

        assert_eq!(frames.len(), 1);
        let frame = &frames[0];

        assert_eq!(frame.frame_id, 100);

        // Verify Timestamp parsing
        // We just check it's > 0 and reasonable (not 4.0 from frame_id)
        assert!(frame.timestamp > 1000000.0);

        // Ball
        let ball = frame.ball.as_ref().expect("ball missing");
        assert!((ball.x - 0.11).abs() < 1e-6);
        assert!((ball.y - 0.16).abs() < 1e-6);

        // Home Player 1
        let p1 = frame
            .players
            .iter()
            .find(|p| p.team_id == "Home" && p.player_id == "Home_1")
            .expect("Home 1 missing");
        assert!((p1.x - (-46.01)).abs() < 1e-6);
        assert!((p1.y - 1.15).abs() < 1e-6);

        // Away Player 16
        let p16 = frame
            .players
            .iter()
            .find(|p| p.team_id == "Away" && p.player_id == "Away_16")
            .expect("Away 16 missing");
        assert!((p16.x - 13.65).abs() < 1e-6);
        assert!((p16.y - 4.11).abs() < 1e-6);
    }

    #[test]
    fn test_detects_ball_coordinate_columns_case_insensitively() {
        let mut file = NamedTempFile::new().expect("failed to create temp file");
        writeln!(file, "frame, Ball_X ,BALL_Y,home_1_x,home_1_y").unwrap();
        writeln!(file, "1,10,20,30,40").unwrap();

        assert!(csv_has_ball_coordinates(file.path()).unwrap());
    }

    #[test]
    fn test_requires_both_ball_coordinate_columns() {
        let mut file = NamedTempFile::new().expect("failed to create temp file");
        writeln!(file, "frame,ball_x,home_1_x,home_1_y").unwrap();
        writeln!(file, "1,10,30,40").unwrap();

        assert!(!csv_has_ball_coordinates(file.path()).unwrap());
    }
}
