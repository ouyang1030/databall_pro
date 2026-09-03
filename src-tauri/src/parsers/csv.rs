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

/// Frame intervals a filename may declare, in seconds. A CSV without a usable
/// timestamp column can only be placed on a timeline if the cadence is stated
/// somewhere; guessing 25 Hz silently rescaled every 10 Hz export.
fn declared_frame_interval_sec(path: &Path) -> AppResult<Option<f64>> {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let declares_10 = name.contains("10fps") || name.contains("10hz");
    let declares_25 = name.contains("25fps") || name.contains("25hz");
    match (declares_10, declares_25) {
        (true, true) => Err(AppError::Validation(format!(
            "CSV filename declares both 10 and 25 Hz: {}",
            path.display()
        ))),
        (true, false) => Ok(Some(0.1)),
        (false, true) => Ok(Some(0.04)),
        (false, false) => Ok(None),
    }
}

fn missing_cadence_error(path: &Path) -> AppError {
    AppError::Validation(format!(
        "CSV {} has no parsable timestamp column, so its frame cadence is unknown. \
         Add a `datetime`, `timestamp` or `time` column, or name the file with \
         `10fps`/`25fps` to declare the cadence.",
        path.display()
    ))
}

/// Lightweight metadata extracted from a CSV header and a handful of data rows
/// during the preflight check, without parsing the entire file.
#[derive(Debug, Clone)]
pub struct CsvPreflight {
    /// `Some("databallpy")` when the header contains a `databallpy_event` column.
    pub source_hint: Option<String>,
    /// Frame rate inferred from consecutive `gametime_td` values, if present.
    pub inferred_frame_rate: Option<f64>,
}

/// Parse a timestamp string or number to milliseconds.
/// Supports:
/// - `gametime_td` / pandas timedelta: e.g. `0 days 00:00:00.040000`, `00:00:00.040`, `01:20:00.040`
/// - Milliseconds or seconds numbers: `40`, `40.0`, `1700000000000`
/// - ISO datetime strings: `2023-11-11 19:00:09.040000+01:00`
fn parse_timestamp_to_ms(value: &str) -> Option<i64> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("nan") {
        return None;
    }

    // 1. Try parsing plain numeric value (ms or sec)
    if let Ok(num) = trimmed.parse::<f64>() {
        if num > 1_000_000_000_000.0 {
            // Unix timestamp in ms
            return Some(num.round() as i64);
        } else if num > 1_000_000_000.0 {
            // Unix timestamp in seconds
            return Some((num * 1000.0).round() as i64);
        } else if (0.0..1_000_000.0).contains(&num) {
            // Relative seconds or ms offset
            // If it has decimals or is < 1000, treat as seconds
            if num < 1000.0 || trimmed.contains('.') {
                return Some((num * 1000.0).round() as i64);
            } else {
                return Some(num.round() as i64);
            }
        }
    }

    // 2. Try clock/timedelta format: e.g. "0 days 00:00:00.040000" or "00:00:00.040"
    let clock_part = if let Some(idx) = trimmed.find("day") {
        let after = &trimmed[idx + 3..];
        let after = after.strip_prefix('s').unwrap_or(after);
        after.trim()
    } else {
        trimmed
    };

    let mut parts = clock_part.splitn(3, ':');
    if let (Some(h_str), Some(m_str), Some(s_str)) = (parts.next(), parts.next(), parts.next()) {
        if let (Ok(hours), Ok(minutes), Ok(seconds_f)) = (
            h_str.trim().parse::<i64>(),
            m_str.trim().parse::<i64>(),
            s_str.trim().parse::<f64>(),
        ) {
            return Some(
                hours * 3_600_000 + minutes * 60_000 + (seconds_f * 1_000.0).round() as i64,
            );
        }
    }

    // 3. Try ISO datetime parse
    use chrono::DateTime;
    if let Ok(dt) = DateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S%.f%:z")
        .or_else(|_| DateTime::parse_from_rfc3339(trimmed))
    {
        return Some(dt.timestamp_millis());
    }

    None
}

/// Read only the CSV header and up to 100 data rows to detect:
/// - whether a `databallpy_event` column exists (→ `source_hint`)
/// - the frame rate from timestamp columns or filename declared interval (→ `inferred_frame_rate`)
pub fn probe_csv_preflight(path: &Path) -> CsvPreflight {
    let Ok(file) = File::open(path) else {
        return CsvPreflight {
            source_hint: None,
            inferred_frame_rate: None,
        };
    };
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(file);
    let Ok(headers) = reader.headers().cloned() else {
        return CsvPreflight {
            source_hint: None,
            inferred_frame_rate: None,
        };
    };

    let has_databallpy = headers
        .iter()
        .any(|h| h.trim().eq_ignore_ascii_case("databallpy_event"));
    let source_hint = if has_databallpy {
        Some("databallpy".to_string())
    } else {
        None
    };

    // Candidate timestamp column names in priority order
    let candidate_cols = [
        "datetime",
        "timestamp_ms",
        "period_time_ms",
        "timestamp",
        "time",
        "gametime_td",
    ];

    let mut inferred_frame_rate = None;

    for col_name in candidate_cols {
        if let Some(idx) = headers
            .iter()
            .position(|h| h.trim().eq_ignore_ascii_case(col_name))
        {
            let Ok(file) = File::open(path) else { continue };
            let mut rdr = csv::ReaderBuilder::new()
                .has_headers(true)
                .flexible(true)
                .from_reader(file);
            let mut timestamps_ms = Vec::new();
            for result in rdr.records().take(100) {
                let Ok(record) = result else { break };
                if let Some(value) = record.get(idx) {
                    if let Some(ms) = parse_timestamp_to_ms(value) {
                        timestamps_ms.push(ms);
                    }
                }
            }
            if timestamps_ms.len() >= 2 {
                let min_delta = timestamps_ms
                    .windows(2)
                    .map(|pair| (pair[1] - pair[0]).abs())
                    .filter(|delta| *delta > 0)
                    .min();
                if let Some(delta) = min_delta {
                    if delta > 0 {
                        inferred_frame_rate = Some(1_000.0 / delta as f64);
                        break;
                    }
                }
            }
        }
    }

    // Fallback to declared frame interval from filename if timestamps weren't parsable
    if inferred_frame_rate.is_none() {
        if let Ok(Some(interval_sec)) = declared_frame_interval_sec(path) {
            if interval_sec > 0.0 {
                inferred_frame_rate = Some(1.0 / interval_sec);
            }
        }
    }

    CsvPreflight {
        source_hint,
        inferred_frame_rate,
    }
}

pub fn parse_csv_tracking(path: impl AsRef<Path>) -> AppResult<Vec<TrackingFrame>> {
    let path = path.as_ref();
    let declared_interval_sec = declared_frame_interval_sec(path)?;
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

    for (row_index, result) in rdr.records().enumerate() {
        let record = result.map_err(|e| AppError::Internal(e.to_string()))?;

        // Parse Frame ID. A malformed frame number used to become 0 silently.
        // When the whole column is unusable — a float frame column such as
        // `1.0`, `2.0` is the realistic case — every row landed on frame 0 and
        // the frame-id dedup below then collapsed the match into one frame.
        let raw_frame = record.get(idx_frame).unwrap_or_default().trim();
        let frame_id: i32 = raw_frame.parse().map_err(|_| {
            AppError::ParseError(format!(
                "CSV row {} has an unusable frame number {raw_frame:?}; the \
                 `frame` column must be an integer",
                row_index + 2
            ))
        })?;

        // Parse Timestamp. Both the "column present but unparsable" and the
        // "no column at all" paths used to fall back to a hard-coded 25 Hz,
        // which rescaled the whole timeline of a 10 Hz export by 2.5x.
        let timestamp: f64 = if let Some(idx) = idx_time {
            let raw = record.get(idx).unwrap_or_default().trim();
            let parsed = if let Ok(seconds) = raw.parse::<f64>() {
                Some(seconds)
            } else {
                // Sample: 2023-11-11 19:00:09.040000+01:00
                use chrono::DateTime;
                DateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S%.f%:z")
                    .or_else(|_| DateTime::parse_from_rfc3339(raw))
                    .ok()
                    .map(|dt| dt.timestamp_millis() as f64 / 1000.0)
            };
            match parsed {
                Some(seconds) => seconds,
                None => {
                    let interval =
                        declared_interval_sec.ok_or_else(|| missing_cadence_error(path))?;
                    log::warn!(
                        "CSV row {} timestamp {raw:?} is unparsable; using the \
                         filename-declared {interval}s cadence",
                        row_index + 2
                    );
                    frame_id as f64 * interval
                }
            }
        } else {
            let interval = declared_interval_sec.ok_or_else(|| missing_cadence_error(path))?;
            frame_id as f64 * interval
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
                    // The CSV's column prefix *is* the side ("Home_11_x"), and
                    // the import writes the roster from the same strings, so
                    // this is where the side is resolved for this format.
                    let side = crate::models::TeamSide::from_roster(&team);
                    Some(PlayerPosition {
                        player_id: pid,
                        team_id: team,
                        side,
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
        let frames = parse_csv_tracking(path).expect("failed to parse");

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

    /// Writes a CSV into a directory so the file name (and therefore any
    /// declared cadence) is under the test's control.
    fn write_named_csv(directory: &std::path::Path, name: &str, body: &str) -> std::path::PathBuf {
        let path = directory.join(name);
        std::fs::write(&path, body).expect("failed to write fixture");
        path
    }

    #[test]
    fn an_unusable_frame_number_fails_instead_of_becoming_frame_zero() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "tracking.csv",
            "frame,time,home_1_x,home_1_y\n1,0.0,1.0,2.0\n,0.1,1.1,2.1\n",
        );

        let error = parse_csv_tracking(&path).expect_err("malformed frame must fail");
        assert!(
            error.to_string().contains("row 3"),
            "the error must name the offending row: {error}"
        );
        assert!(
            error.to_string().contains("frame number"),
            "unexpected error: {error}"
        );
    }

    /// The case that actually cost data: a float frame column parses to nothing
    /// for every row, so each one became frame 0 and the frame-id dedup kept a
    /// single frame out of the whole match — reported as a successful import.
    #[test]
    fn a_float_frame_column_fails_instead_of_collapsing_the_match() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "tracking.csv",
            "frame,time,home_1_x,home_1_y\n\
             1.0,0.0,1.0,2.0\n\
             2.0,0.1,1.1,2.1\n\
             3.0,0.2,1.2,2.2\n",
        );

        let error = parse_csv_tracking(&path).expect_err("a float frame column must fail");
        assert!(
            error.to_string().contains("must be an integer"),
            "unexpected error: {error}"
        );
    }

    #[test]
    fn a_missing_timestamp_column_without_a_declared_cadence_is_rejected() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "tracking.csv",
            "frame,home_1_x,home_1_y\n0,1.0,2.0\n1,1.1,2.1\n",
        );

        let error = parse_csv_tracking(&path).expect_err("unknown cadence must fail");
        assert!(
            error.to_string().contains("cadence is unknown"),
            "unexpected error: {error}"
        );
    }

    #[test]
    fn a_filename_declared_ten_hertz_cadence_drives_the_timeline() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "match_10fps.csv",
            "frame,home_1_x,home_1_y\n0,1.0,2.0\n10,1.1,2.1\n",
        );

        let frames = parse_csv_tracking(&path).expect("failed to parse");
        assert_eq!(frames.len(), 2);
        assert!((frames[0].timestamp - 0.0).abs() < 1e-9);
        // 10 frames at 10 Hz is one second, not the 0.4s a 25 Hz guess produced.
        assert!((frames[1].timestamp - 1.0).abs() < 1e-9);
    }

    #[test]
    fn a_filename_declared_twenty_five_hertz_cadence_drives_the_timeline() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "match_25fps.csv",
            "frame,home_1_x,home_1_y\n0,1.0,2.0\n10,1.1,2.1\n",
        );

        let frames = parse_csv_tracking(&path).expect("failed to parse");
        assert!((frames[1].timestamp - 0.4).abs() < 1e-9);
    }

    #[test]
    fn contradictory_filename_cadences_are_rejected() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "match_10fps_25fps.csv",
            "frame,home_1_x,home_1_y\n0,1.0,2.0\n",
        );

        let error = parse_csv_tracking(&path).expect_err("ambiguous cadence must fail");
        assert!(
            error.to_string().contains("both 10 and 25"),
            "unexpected error: {error}"
        );
    }

    #[test]
    fn test_probe_csv_preflight_databallpy_and_hz() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "databallpy_export.csv",
            "frame,gametime_td,databallpy_event,home_1_x,home_1_y\n\
             1,0 days 00:00:00.000000,pass,0.0,0.0\n\
             2,0 days 00:00:00.040000,,0.1,0.1\n\
             3,0 days 00:00:00.080000,,0.2,0.2\n",
        );

        let probe = probe_csv_preflight(&path);
        assert_eq!(probe.source_hint.as_deref(), Some("databallpy"));
        assert!(probe.inferred_frame_rate.is_some());
        assert!((probe.inferred_frame_rate.unwrap() - 25.0).abs() < 1e-3);
    }

    #[test]
    fn test_probe_csv_preflight_datetime_iso_microsecond() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "tracking_data.csv",
            "frame,datetime,gametime_td,databallpy_event\n\
             1802775,2026-05-02 20:01:51+02:00,00:00,\n\
             1802776,2026-05-02 20:01:51.040000+02:00,00:00,\n\
             1802777,2026-05-02 20:01:51.080000+02:00,00:00,pass\n",
        );

        let probe = probe_csv_preflight(&path);
        assert_eq!(probe.source_hint.as_deref(), Some("databallpy"));
        assert!(probe.inferred_frame_rate.is_some());
        assert!((probe.inferred_frame_rate.unwrap() - 25.0).abs() < 1e-3);
    }
}
