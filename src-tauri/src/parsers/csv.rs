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
#[derive(Debug, Clone)]
struct ColumnInfo {
    team_id: String,   // "Home", "Away", or "Ball"
    player_id: String, // "1", "2"..., or "ball"
    component: String, // "x", "y", "z"
    name: String,
}

#[derive(Debug, Clone, Copy)]
enum TimestampKind {
    Seconds,
    Milliseconds,
    DateTime,
    Timedelta,
}

#[derive(Debug, Clone, Copy)]
struct TimestampColumn {
    index: usize,
    kind: TimestampKind,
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
         Add a supported time column (`datetime`, `timestamp`, `time`, \
         `timestamp_ms`, `period_time_ms`, or `gametime_td`), or name the file \
         with `10fps`/`25fps` to declare the cadence.",
        path.display()
    ))
}

fn column_info(name: &str) -> Option<ColumnInfo> {
    let lower = name.trim().to_lowercase();
    let parts = lower.split('_').collect::<Vec<_>>();
    let component = parts.last()?.to_string();
    if parts.first() == Some(&"ball") && matches!(component.as_str(), "x" | "y" | "z") {
        return Some(ColumnInfo {
            team_id: "Ball".to_string(),
            player_id: "ball".to_string(),
            component,
            name: name.to_string(),
        });
    }
    if parts.len() < 3 || !matches!(component.as_str(), "x" | "y") {
        return None;
    }
    let team_id = match parts[0] {
        "home" => "Home",
        "away" => "Away",
        _ => return None,
    };
    Some(ColumnInfo {
        team_id: team_id.to_string(),
        player_id: format!("{team_id}_{}", parts[1]),
        component,
        name: name.to_string(),
    })
}

/// Player identities declared by a wide CSV header. Preflight needs only the
/// header; reading every tracking row here made its memory and latency scale
/// with the full match before the user had even confirmed the import.
pub fn csv_player_columns(path: &Path) -> AppResult<Vec<(String, String)>> {
    let file = File::open(path)?;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(file);
    let headers = reader
        .headers()
        .map_err(|error| AppError::InvalidFormat(error.to_string()))?;
    let mut players = headers
        .iter()
        .filter_map(column_info)
        .filter(|column| column.team_id != "Ball")
        .map(|column| (column.player_id, column.team_id))
        .collect::<Vec<_>>();
    players.sort();
    players.dedup();
    Ok(players)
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

fn timestamp_column(headers: &csv::StringRecord) -> Option<TimestampColumn> {
    [
        ("datetime", TimestampKind::DateTime),
        ("timestamp_ms", TimestampKind::Milliseconds),
        ("period_time_ms", TimestampKind::Milliseconds),
        ("timestamp", TimestampKind::Seconds),
        ("time", TimestampKind::Seconds),
        ("gametime_td", TimestampKind::Timedelta),
    ]
    .into_iter()
    .find_map(|(name, kind)| {
        headers
            .iter()
            .position(|header| header.trim().eq_ignore_ascii_case(name))
            .map(|index| TimestampColumn { index, kind })
    })
}

/// Whole milliseconds, or `None` for NaN / infinity.
fn finite_ms(value: f64) -> Option<i64> {
    value.is_finite().then(|| value.round() as i64)
}

/// A date-time that carries its UTC offset: an instant.
fn parse_instant_to_ms(value: &str) -> Option<i64> {
    use chrono::DateTime;
    DateTime::parse_from_str(value, "%Y-%m-%d %H:%M:%S%.f%:z")
        .or_else(|_| DateTime::parse_from_rfc3339(value))
        .ok()
        .map(|value| value.timestamp_millis())
}

/// A date-time with no offset: a local clock, such as the one a Match XML +
/// TGV export writes. Read as written — only differences between rows matter.
fn parse_local_datetime_to_ms(value: &str) -> Option<i64> {
    use chrono::NaiveDateTime;
    ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%d %H:%M:%S%.f"]
        .iter()
        .find_map(|format| NaiveDateTime::parse_from_str(value, format).ok())
        .map(|value| value.and_utc().timestamp_millis())
}

fn parse_datetime_to_ms(value: &str) -> Option<i64> {
    parse_instant_to_ms(value).or_else(|| parse_local_datetime_to_ms(value))
}

fn parse_timedelta_to_ms(value: &str) -> Option<i64> {
    let (days, clock) = if let Some((days, clock)) = value.split_once(" days ") {
        (days.trim().parse::<i64>().ok()?, clock)
    } else if let Some((days, clock)) = value.split_once(" day ") {
        (days.trim().parse::<i64>().ok()?, clock)
    } else {
        (0, value)
    };
    if days < 0 {
        return None;
    }
    let mut parts = clock.split(':');
    let hours = parts.next()?.trim().parse::<i64>().ok()?;
    let minutes = parts.next()?.trim().parse::<i64>().ok()?;
    let seconds = parts.next()?.trim().parse::<f64>().ok()?;
    if parts.next().is_some()
        || hours < 0
        || !(0..60).contains(&minutes)
        || !seconds.is_finite()
        || !(0.0..60.0).contains(&seconds)
    {
        return None;
    }
    // Checked: the fields come from a user's file, and an absurd hour count
    // must fail the row rather than overflow.
    days.checked_mul(86_400_000)?
        .checked_add(hours.checked_mul(3_600_000)?)?
        .checked_add(minutes * 60_000 + (seconds * 1_000.0).round() as i64)
}

/// Parse a timestamp according to the selected column's declared unit.
/// Column names, rather than value magnitude, define whether a number is in
/// seconds or milliseconds so preflight and import cannot disagree.
fn parse_timestamp_to_ms(value: &str, kind: TimestampKind) -> Option<i64> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("nan") {
        return None;
    }
    match kind {
        TimestampKind::Milliseconds => trimmed.parse::<f64>().ok().and_then(finite_ms),
        TimestampKind::Seconds => trimmed
            .parse::<f64>()
            .ok()
            .and_then(|seconds| finite_ms(seconds * 1_000.0))
            .or_else(|| parse_datetime_to_ms(trimmed)),
        TimestampKind::DateTime => parse_datetime_to_ms(trimmed).or_else(|| {
            trimmed
                .parse::<f64>()
                .ok()
                .and_then(|seconds| finite_ms(seconds * 1_000.0))
        }),
        TimestampKind::Timedelta => parse_timedelta_to_ms(trimmed).or_else(|| {
            trimmed
                .parse::<f64>()
                .ok()
                .and_then(|seconds| finite_ms(seconds * 1_000.0))
        }),
    }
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

    let mut inferred_frame_rate = None;
    if let Some(timestamp) = timestamp_column(&headers) {
        let Ok(file) = File::open(path) else {
            return CsvPreflight {
                source_hint,
                inferred_frame_rate,
            };
        };
        let mut rdr = csv::ReaderBuilder::new()
            .has_headers(true)
            .flexible(true)
            .from_reader(file);
        let timestamps_ms = rdr
            .records()
            .take(100)
            .filter_map(Result::ok)
            .filter_map(|record| {
                record
                    .get(timestamp.index)
                    .and_then(|value| parse_timestamp_to_ms(value, timestamp.kind))
            })
            .collect::<Vec<_>>();
        if timestamps_ms.len() >= 2 {
            inferred_frame_rate = timestamps_ms
                .windows(2)
                .filter_map(|pair| pair[1].checked_sub(pair[0]))
                .map(i64::saturating_abs)
                .filter(|delta| *delta > 0)
                .min()
                .map(|delta| 1_000.0 / delta as f64);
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

/// Whether the file's clock column holds date-times written without a UTC
/// offset. Such a clock orders the rows and measures the time between them,
/// but does not say when they happened, so nothing read from it may be stored
/// or exported as an instant. Decided by the first row that has a value.
pub fn csv_clock_is_local(path: &Path) -> AppResult<bool> {
    let file = File::open(path)
        .map_err(|error| AppError::Internal(format!("Failed to open file: {error}")))?;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(file);
    let headers = reader
        .headers()
        .map_err(|error| AppError::Internal(error.to_string()))?
        .clone();
    let Some(timestamp) = timestamp_column(&headers) else {
        return Ok(false);
    };
    for record in reader.records() {
        let record = record.map_err(|error| AppError::Internal(error.to_string()))?;
        let value = record.get(timestamp.index).map_or("", str::trim);
        if value.is_empty() || value.eq_ignore_ascii_case("nan") {
            continue;
        }
        return Ok(
            parse_instant_to_ms(value).is_none() && parse_local_datetime_to_ms(value).is_some()
        );
    }
    Ok(false)
}

fn visit_csv_tracking<F>(path: &Path, mut visit: F) -> AppResult<()>
where
    F: FnMut(TrackingFrame) -> AppResult<()>,
{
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
    let timestamp = timestamp_column(&headers);

    let mut attr_cols: Vec<(usize, String)> = Vec::new();

    for (i, col_name) in headers.iter().enumerate() {
        let lower = col_name.trim().to_lowercase();

        // Frame ID
        if lower == "frame" || lower == "frame_id" {
            idx_frame = Some(i);
            continue;
        }

        // Preserve the selected timestamp's original representation as an
        // attribute while also parsing it into the normalized frame clock.
        if timestamp.is_some_and(|timestamp| timestamp.index == i) {
            attr_cols.push((i, col_name.to_string()));
            continue;
        }

        if let Some(info) = column_info(col_name) {
            col_map.insert(i, info);
            continue;
        }

        // If not matched above, it is an attribute
        attr_cols.push((i, col_name.to_string()));
    }

    let idx_frame = idx_frame.ok_or(AppError::Internal("Column 'frame' not found".into()))?;
    // idx_time is optional, default to 0.0 or calculated

    // 2. Parse Rows
    let mut total_rows = 0_usize;
    let mut emitted_rows = 0_usize;
    let mut duplicates = 0_usize;
    let mut saw_frame_zero = false;
    let mut previous_frame_id = None;
    let mut previous_timestamp = None;

    // Check reasonable sampling rate if needed, or just store all.
    // User mentioned 25Hz or 10Hz. We just read what's there.

    for (row_index, result) in rdr.records().enumerate() {
        total_rows += 1;
        let record = result.map_err(|e| AppError::Internal(e.to_string()))?;

        // A malformed frame number is an error, not frame 0: a float column
        // (`1.0`, `2.0`) would otherwise collapse the match into one frame.
        let raw_frame = record.get(idx_frame).unwrap_or_default().trim();
        let frame_id: i32 = raw_frame.parse().map_err(|_| {
            AppError::ParseError(format!(
                "CSV row {} has an unusable frame number {raw_frame:?}; the \
                 `frame` column must be an integer",
                row_index + 2
            ))
        })?;
        saw_frame_zero |= frame_id == 0;

        // No guessed cadence: an unparsable time is an error, and a missing
        // time column needs the cadence declared in the filename.
        let timestamp: f64 = if let Some(timestamp) = timestamp {
            let raw = record.get(timestamp.index).unwrap_or_default().trim();
            parse_timestamp_to_ms(raw, timestamp.kind)
                .map(|milliseconds| milliseconds as f64 / 1_000.0)
                .ok_or_else(|| {
                    AppError::ParseError(format!(
                        "CSV row {} has an unusable timestamp {raw:?}",
                        row_index + 2
                    ))
                })?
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
                let val_str = val_str.trim();
                if val_str.is_empty() || val_str.eq_ignore_ascii_case("nan") {
                    continue;
                }
                let val = val_str.parse::<f64>().map_err(|_| {
                    AppError::ParseError(format!(
                        "CSV row {} column {} has an unusable coordinate {val_str:?}",
                        row_index + 2,
                        info.name
                    ))
                })?;
                if !val.is_finite() {
                    return Err(AppError::ParseError(format!(
                        "CSV row {} column {} must contain a finite coordinate",
                        row_index + 2,
                        info.name
                    )));
                }
                match info.team_id.as_str() {
                    "Ball" => match info.component.as_str() {
                        "x" => ball_coords.0 = Some(val),
                        "y" => ball_coords.1 = Some(val),
                        "z" => ball_coords.2 = Some(val),
                        _ => {}
                    },
                    _ => {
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

        if let Some(previous) = previous_frame_id {
            if frame_id < previous {
                return Err(AppError::Validation(format!(
                    "CSV frame numbers move backwards from {previous} to {frame_id} at row {}",
                    row_index + 2
                )));
            }
            if frame_id == previous {
                duplicates += 1;
                continue;
            }
        }
        if previous_timestamp.is_some_and(|previous| timestamp < previous) {
            return Err(AppError::Validation(format!(
                "CSV time moves backwards at frame {frame_id} (row {})",
                row_index + 2
            )));
        }

        visit(TrackingFrame {
            frame_id,
            timestamp,
            players,
            ball,
            attributes,
        })?;
        previous_frame_id = Some(frame_id);
        previous_timestamp = Some(timestamp);
        emitted_rows += 1;
    }

    log::info!(
        "CSV Parser: Read {} rows. Removed {} duplicates. Final count: {}. (Checked for Frame 0: {})",
        total_rows,
        duplicates,
        emitted_rows,
        usize::from(saw_frame_zero)
    );

    Ok(())
}

pub fn stream_csv_tracking<F>(path: impl AsRef<Path>, visit: F) -> AppResult<()>
where
    F: FnMut(TrackingFrame) -> AppResult<()>,
{
    visit_csv_tracking(path.as_ref(), visit)
}

#[cfg(test)]
fn parse_csv_tracking(path: impl AsRef<Path>) -> AppResult<Vec<TrackingFrame>> {
    let mut frames = Vec::new();
    stream_csv_tracking(path, |frame| {
        frames.push(frame);
        Ok(())
    })?;
    Ok(frames)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_datetime_without_an_offset_is_read_as_written() {
        // What a Match XML + TGV export writes: the source's local clock.
        let with_offset = parse_datetime_to_ms("2024-11-19T20:00:03.800+00:00").unwrap();
        assert_eq!(
            parse_datetime_to_ms("2024-11-19T20:00:03.800"),
            Some(with_offset)
        );
        assert_eq!(
            parse_datetime_to_ms("2024-11-19 20:00:03.800"),
            Some(with_offset)
        );
        assert_eq!(
            parse_datetime_to_ms("2024-11-19T20:00:04"),
            Some(with_offset + 200)
        );
        assert_eq!(parse_datetime_to_ms("20:00:03"), None);
    }

    #[test]
    fn a_clock_column_without_an_offset_is_recognised_as_local() {
        let dir = tempfile::tempdir().unwrap();
        let clock_is_local = |name: &str, body: &str| {
            let path = dir.path().join(name);
            std::fs::write(&path, body).unwrap();
            csv_clock_is_local(&path).unwrap()
        };
        // The first row may be empty; the first value decides.
        assert!(clock_is_local(
            "local.csv",
            "frame,datetime,home_1_x,home_1_y\n\
             0,,0,0\n\
             1,2024-11-19T20:00:03.800,0,0\n",
        ));
        assert!(!clock_is_local(
            "instant.csv",
            "frame,datetime,home_1_x,home_1_y\n0,2024-11-19T20:00:03.800+00:00,0,0\n",
        ));
        // Unix seconds are an instant by definition; relative seconds are
        // neither, and are kept out of absolute time by their size.
        assert!(!clock_is_local(
            "unix.csv",
            "frame,timestamp,home_1_x,home_1_y\n0,1700000000.0,0,0\n",
        ));
        assert!(!clock_is_local(
            "no-clock-25fps.csv",
            "frame,home_1_x,home_1_y\n0,0,0\n",
        ));
    }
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

    #[test]
    fn gametime_timedelta_has_the_same_meaning_in_preflight_and_import() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "tracking.csv",
            "frame,gametime_td,home_1_x,home_1_y\n\
             1,0 days 00:00:00.000000,0.0,0.0\n\
             2,0 days 00:00:00.040000,0.1,0.1\n\
             3,0 days 00:00:00.080000,0.2,0.2\n",
        );

        let probe = probe_csv_preflight(&path);
        assert_eq!(probe.inferred_frame_rate, Some(25.0));
        let frames = parse_csv_tracking(&path).expect("timedelta CSV should import");
        assert_eq!(frames.len(), 3);
        assert_eq!(frames[0].timestamp, 0.0);
        assert_eq!(frames[1].timestamp, 0.04);
        assert_eq!(frames[2].timestamp, 0.08);
    }

    #[test]
    fn timestamp_column_names_define_numeric_units() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let milliseconds = write_named_csv(
            directory.path(),
            "milliseconds.csv",
            "frame,timestamp_ms,home_1_x,home_1_y\n1,1000,0,0\n2,1040,1,1\n",
        );
        let seconds = write_named_csv(
            directory.path(),
            "seconds.csv",
            "frame,time,home_1_x,home_1_y\n1,1000,0,0\n2,1001,1,1\n",
        );

        assert_eq!(
            probe_csv_preflight(&milliseconds).inferred_frame_rate,
            Some(25.0)
        );
        assert_eq!(probe_csv_preflight(&seconds).inferred_frame_rate, Some(1.0));
        assert_eq!(parse_csv_tracking(&milliseconds).unwrap()[0].timestamp, 1.0);
        assert_eq!(parse_csv_tracking(&seconds).unwrap()[0].timestamp, 1000.0);
    }

    #[test]
    fn non_finite_timestamp_is_rejected_even_when_filename_declares_cadence() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "tracking_25fps.csv",
            "frame,time,home_1_x,home_1_y\n1,NaN,0,0\n2,0.04,1,1\n",
        );

        let error = parse_csv_tracking(&path).expect_err("NaN time must fail");
        assert!(error.to_string().contains("unusable timestamp"));
    }

    #[test]
    fn non_finite_coordinate_is_rejected() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "tracking.csv",
            "frame,time,home_1_x,home_1_y\n1,0,inf,0\n",
        );

        let error = parse_csv_tracking(&path).expect_err("infinite coordinate must fail");
        assert!(error.to_string().contains("finite coordinate"));
        assert!(error.to_string().contains("home_1_x"));
    }

    #[test]
    fn overflowing_timedelta_is_rejected_without_panicking() {
        let directory = tempfile::tempdir().expect("failed to create temp dir");
        let path = write_named_csv(
            directory.path(),
            "tracking.csv",
            "frame,gametime_td,home_1_x,home_1_y\n\
             1,9223372036854775807:00:00,0,0\n",
        );

        let error = parse_csv_tracking(&path).expect_err("overflowing clock must fail");
        assert!(error.to_string().contains("unusable timestamp"));
    }
}
