use crate::db::DuckDb;
use crate::error::{AppError, AppResult};
use crate::models::{
    provider_event_ordinal, ProviderExportFile, ProviderExportKind, DATABALLPRO_PROFILE,
    DATABALLPY_PROFILE, PROVIDER_EXPORT_SCHEMA_VERSION,
};
use chrono::{TimeZone, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[cfg(test)]
thread_local! {
    static MAX_TRACKING_EVENT_BUFFER: std::cell::Cell<usize> =
        const { std::cell::Cell::new(0) };
}

pub const TRACKING_EXPORT_FILENAME: &str = "tracking_data.csv";
pub const EVENT_EXPORT_FILENAME: &str = "event_data.csv";
pub const EXPORT_MANIFEST_FILENAME: &str = "provider_export_manifest.json";

#[derive(Debug, Clone, Copy)]
enum SerializationFormat {
    Csv,
    Json,
}

impl SerializationFormat {
    fn from_path(path: &Path) -> AppResult<Self> {
        match path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_lowercase)
            .as_deref()
        {
            Some("csv") => Ok(Self::Csv),
            Some("json") => Ok(Self::Json),
            _ => Err(AppError::Validation(
                "Provider exports support only CSV and JSON".to_string(),
            )),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Json => "json",
        }
    }
}

enum ProjectionWriter {
    Csv {
        writer: Box<csv::Writer<BufWriter<File>>>,
    },
    Json {
        writer: BufWriter<File>,
        first: bool,
    },
}

impl ProjectionWriter {
    fn create(path: &Path, format: SerializationFormat, headers: &[String]) -> AppResult<Self> {
        let file = File::create(path)?;
        match format {
            SerializationFormat::Csv => {
                let mut writer = csv::Writer::from_writer(BufWriter::new(file));
                writer.write_record(headers)?;
                Ok(Self::Csv {
                    writer: Box::new(writer),
                })
            }
            SerializationFormat::Json => {
                let mut writer = BufWriter::new(file);
                writer.write_all(b"[")?;
                Ok(Self::Json {
                    writer,
                    first: true,
                })
            }
        }
    }

    fn write_row(&mut self, headers: &[String], values: &[Value]) -> AppResult<()> {
        if headers.len() != values.len() {
            return Err(AppError::Internal(format!(
                "Provider export row has {} values for {} headers",
                values.len(),
                headers.len()
            )));
        }
        match self {
            Self::Csv { writer } => {
                let record = values.iter().map(csv_value).collect::<Vec<_>>();
                writer.write_record(record)?;
            }
            Self::Json { writer, first } => {
                if !*first {
                    writer.write_all(b",")?;
                }
                *first = false;
                let object = headers
                    .iter()
                    .cloned()
                    .zip(values.iter().cloned())
                    .collect::<Map<_, _>>();
                serde_json::to_writer(writer, &object)?;
            }
        }
        Ok(())
    }

    fn finish(mut self) -> AppResult<()> {
        match &mut self {
            Self::Csv { writer } => writer.flush()?,
            Self::Json { writer, .. } => {
                writer.write_all(b"]")?;
                writer.flush()?;
            }
        }
        Ok(())
    }
}

fn csv_value(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(value) => value.clone(),
        Value::Bool(value) => value.to_string(),
        Value::Number(value) => value.to_string(),
        Value::Array(_) | Value::Object(_) => value.to_string(),
    }
}

fn optional_value<T: Serialize>(value: Option<T>) -> Value {
    value.map_or(Value::Null, |value| json!(value))
}

fn optional_json(value: Option<String>) -> Value {
    value
        .and_then(|value| serde_json::from_str(&value).ok())
        .unwrap_or(Value::Null)
}

pub(crate) fn is_databallpy_type(event_type: &str) -> bool {
    matches!(
        event_type,
        "pass" | "shot" | "own_goal" | "dribble" | "tackle"
    )
}

fn sanitize_column_component(value: &str) -> String {
    let result = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() {
                character.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect::<String>();
    result.trim_matches('_').to_string()
}

/// The CSV column prefix for every player in a dataset — `home_7`, `away_11`.
///
/// One implementation for both export paths. There were two: this one, and
/// `commands::export`'s `active_provider_player_prefixes`, which joined the
/// roster but did not sanitize, did not map `0`/`1` onto a side, and had no
/// collision handling. The same player was therefore `home_7` in the provider
/// export and `Home Team FC_7` (or `0_7`) in the fused export, and an analyst
/// joining the two files on column name silently lost every row.
///
/// The side comes from `provider_teams.side`, like every other side in the
/// app — never from pattern-matching the team id. A dataset with no roster row
/// for a team keeps that team's sanitized id as the prefix, which is honest
/// about not knowing rather than guessing a side from the string.
#[derive(Debug)]
pub(crate) struct PlayerColumnLayout {
    /// Column bases in header order.
    pub(crate) headers: Vec<String>,
    /// Column index for a player, keyed by the raw provider team id **and**
    /// by the resolved side, so a caller can look up with whichever of the two
    /// its rows carry. `commands::export` reads frames whose `team_id` is
    /// already `COALESCE(side, team_id)`; this module reads the raw column.
    indices: HashMap<(String, String), usize>,
}

impl PlayerColumnLayout {
    pub(crate) fn index_of(&self, team_id: &str, player_id: &str) -> Option<usize> {
        self.indices
            .get(&(team_id.to_string(), player_id.to_string()))
            .copied()
    }

    /// The column base for a player, e.g. `home_7`.
    pub(crate) fn prefix_of(&self, team_id: &str, player_id: &str) -> Option<&str> {
        self.index_of(team_id, player_id)
            .and_then(|index| self.headers.get(index))
            .map(String::as_str)
    }
}

pub(crate) fn player_column_layout(
    conn: &duckdb::Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<PlayerColumnLayout> {
    let mut statement = conn
        .prepare(
            "SELECT tracking.team_id, team.side, tracking.player_id, MAX(tracking.jersey)
             FROM provider_tracking_frames AS tracking
             LEFT JOIN provider_teams AS team
               ON team.project_id = tracking.project_id
              AND team.dataset_id = tracking.dataset_id
              AND team.team_id = tracking.team_id
             WHERE tracking.project_id = ? AND tracking.dataset_id = ?
             GROUP BY tracking.team_id, team.side, tracking.player_id",
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let rows = statement
        .query_map(duckdb::params![project_id, dataset_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<i32>>(3)?,
            ))
        })
        .map_err(|error| AppError::Database(error.to_string()))?;
    let mut players = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| AppError::Database(error.to_string()))?;

    let side_of = |team_id: &str, roster_side: &Option<String>| -> String {
        roster_side
            .as_deref()
            .and_then(crate::models::TeamSide::from_roster)
            .map(|side| match side {
                crate::models::TeamSide::Home => "home".to_string(),
                crate::models::TeamSide::Away => "away".to_string(),
            })
            .unwrap_or_else(|| sanitize_column_component(team_id))
    };

    players.sort_by(|left, right| {
        side_of(&left.0, &left.1)
            .cmp(&side_of(&right.0, &right.1))
            .then(left.3.unwrap_or(i32::MAX).cmp(&right.3.unwrap_or(i32::MAX)))
            .then(left.2.cmp(&right.2))
    });

    let mut base_indices = BTreeMap::<String, usize>::new();
    let mut indices = HashMap::new();
    for (team_id, roster_side, player_id, jersey) in players {
        let side = side_of(&team_id, &roster_side);
        let identity = jersey
            .map(|number| number.to_string())
            .unwrap_or_else(|| sanitize_column_component(&player_id));
        let mut base = format!("{side}_{identity}");
        // Two players cannot share a column: the second would overwrite the
        // first's coordinates on every frame. Collisions are pathological (a
        // duplicated jersey, or two ids that sanitize alike) but silent, so
        // disambiguate rather than merge.
        if let Some(existing) = base_indices.get(&base) {
            let taken_by_other_player = indices
                .iter()
                .any(|((_, other_player), index)| index == existing && other_player != &player_id);
            if taken_by_other_player {
                base = format!("{base}_{}", sanitize_column_component(&player_id));
            }
        }
        let next_index = base_indices.len();
        let index = *base_indices.entry(base).or_insert(next_index);
        // A player is registered under every spelling of its team the two
        // callers can present. This module reads `provider_tracking_frames`
        // directly and holds the raw provider team id; `commands::export`
        // reads assembled frames whose team id is already
        // `COALESCE(team.side, team_id)` — the roster's own string, "Home",
        // not the normalised "home" the column is named after. All three keys
        // point at one column, which is the whole point of sharing this.
        for key in [
            team_id.as_str(),
            side.as_str(),
            roster_side.as_deref().unwrap_or(""),
        ] {
            if !key.is_empty() {
                indices.insert((key.to_string(), player_id.clone()), index);
            }
        }
    }

    // `headers[i]` must name the column `indices` maps to `i`, because
    // `write_provider_tracking` writes `player_values[index]` positionally
    // against it. A BTreeMap yields keys lexicographically, not in insertion
    // order, so collecting them directly put `home_10` and `home_11` between
    // `home_1` and `home_2` and shifted every subsequent player's data under
    // someone else's column name. Place each base at its own index instead.
    let mut headers = vec![String::new(); base_indices.len()];
    for (base, index) in base_indices {
        headers[index] = base;
    }

    Ok(PlayerColumnLayout { headers, indices })
}

/// The layout for the project's active dataset, for callers outside this
/// module that hold a `DuckDb` rather than a connection.
pub(crate) fn active_player_column_layout(
    project_db: &crate::db::DuckDb,
    project_id: &str,
) -> AppResult<Option<PlayerColumnLayout>> {
    let Some(dataset_id) = project_db.active_provider_dataset_id(project_id)? else {
        return Ok(None);
    };
    project_db.with_conn(|conn| player_column_layout(conn, project_id, &dataset_id).map(Some))
}

#[derive(Debug)]
struct FrameEventLink {
    ordinal: Option<i64>,
    canonical_event_id: String,
    event_type: String,
    sync_confidence: Option<f64>,
}

#[derive(Debug)]
struct FrameEventRow {
    frame_id: i64,
    link: FrameEventLink,
}

#[derive(Debug)]
struct PlayerFrameRow {
    frame_id: i64,
    team_id: String,
    player_id: String,
    x: f64,
    y: f64,
}

#[derive(Debug, Clone, Copy)]
struct BallMotion {
    period_id: i32,
    timestamp_ms: i64,
    x: f64,
    y: f64,
    vx: Option<f64>,
    vy: Option<f64>,
}

fn format_datetime(timestamp_ms: Option<i64>) -> Option<String> {
    timestamp_ms.and_then(|timestamp| {
        Utc.timestamp_millis_opt(timestamp)
            .single()
            .map(|value| value.to_rfc3339())
    })
}

fn format_game_time(period_time_ms: i64) -> String {
    let total_ms = period_time_ms.max(0);
    let hours = total_ms / 3_600_000;
    let minutes = total_ms % 3_600_000 / 60_000;
    let seconds = total_ms % 60_000 / 1_000;
    let millis = total_ms % 1_000;
    format!("{hours:02}:{minutes:02}:{seconds:02}.{millis:03}")
}

fn write_provider_tracking(
    database: &DuckDb,
    project_id: &str,
    dataset_id: &str,
    output_path: &Path,
    format: SerializationFormat,
) -> AppResult<u64> {
    database.with_conn(|conn| {
        let layout = player_column_layout(conn, project_id, dataset_id)?;
        let mut headers = vec![
            "frame".to_string(),
            "ball_x".to_string(),
            "ball_y".to_string(),
            "ball_z".to_string(),
            "ball_status".to_string(),
            "team_possession".to_string(),
        ];
        for base in &layout.headers {
            headers.push(format!("{base}_x"));
            headers.push(format!("{base}_y"));
        }
        headers.extend(
            [
                "period_id",
                "datetime",
                "gametime_td",
                "ball_vx",
                "ball_vy",
                "ball_velocity",
                "ball_ax",
                "ball_ay",
                "ball_acceleration",
                "databallpy_event",
                "event_id",
                "sync_certainty",
                "databallpro_event",
                "databallpro_event_ids",
                "canonical_frame_id",
                "timestamp_ms",
                "period_time_ms",
                "dataset_id",
                "export_schema_version",
            ]
            .into_iter()
            .map(str::to_string),
        );
        let mut writer = ProjectionWriter::create(output_path, format, &headers)?;

        let mut player_statement = conn
            .prepare(
                "SELECT frame_id, team_id, player_id, x, y
                 FROM provider_tracking_frames
                 WHERE project_id = ? AND dataset_id = ?
                 ORDER BY frame_id, team_id, player_id",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
        let player_rows = player_statement
            .query_map(duckdb::params![project_id, dataset_id], |row| {
                Ok(PlayerFrameRow {
                    frame_id: row.get(0)?,
                    team_id: row.get(1)?,
                    player_id: row.get(2)?,
                    x: row.get(3)?,
                    y: row.get(4)?,
                })
            })
            .map_err(|error| AppError::Database(error.to_string()))?;
        let mut player_rows = player_rows.into_iter();
        let mut next_player = player_rows
            .next()
            .transpose()
            .map_err(|error| AppError::Database(error.to_string()))?;

        let mut event_statement = conn
            .prepare(
                "SELECT event.frame_id, raw.ordinal, event.source_event_id,
                        event.canonical_event_id, event.event_type,
                        event.sync_confidence
                 FROM provider_events AS event
                 LEFT JOIN provider_raw_events AS raw
                   ON raw.project_id = event.project_id
                  AND raw.dataset_id = event.dataset_id
                  AND raw.source_event_id = event.source_event_id
                 WHERE event.project_id = ? AND event.dataset_id = ?
                   AND event.frame_id IS NOT NULL
                 ORDER BY event.frame_id, raw.ordinal",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
        let event_rows = event_statement
            .query_map(duckdb::params![project_id, dataset_id], |row| {
                Ok(FrameEventRow {
                    frame_id: row.get(0)?,
                    link: FrameEventLink {
                        ordinal: provider_event_ordinal(
                            row.get::<_, Option<i64>>(1)?,
                            &row.get::<_, String>(2)?,
                        ),
                        canonical_event_id: row.get(3)?,
                        event_type: row.get(4)?,
                        sync_confidence: row.get(5)?,
                    },
                })
            })
            .map_err(|error| AppError::Database(error.to_string()))?;
        let mut event_rows = event_rows.into_iter();
        let mut next_event = event_rows
            .next()
            .transpose()
            .map_err(|error| AppError::Database(error.to_string()))?;

        let mut frame_statement = conn
            .prepare(
                "SELECT metadata.frame_id, metadata.provider_frame_id,
                        metadata.timestamp_ms, metadata.absolute_timestamp_ms,
                        metadata.period_id, metadata.period_time_ms,
                        metadata.ball_status, metadata.ball_possession,
                        ball.x, ball.y, ball.z
                 FROM provider_frame_metadata AS metadata
                 LEFT JOIN provider_ball_positions AS ball
                   ON ball.project_id = metadata.project_id
                  AND ball.dataset_id = metadata.dataset_id
                  AND ball.frame_id = metadata.frame_id
                 WHERE metadata.project_id = ? AND metadata.dataset_id = ?
                 ORDER BY metadata.frame_id",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
        let frame_rows = frame_statement
            .query_map(duckdb::params![project_id, dataset_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, i32>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<f64>>(8)?,
                    row.get::<_, Option<f64>>(9)?,
                    row.get::<_, Option<f64>>(10)?,
                ))
            })
            .map_err(|error| AppError::Database(error.to_string()))?;

        let mut previous_ball: Option<BallMotion> = None;
        let mut row_count = 0_u64;
        for frame in frame_rows {
            let (
                frame_id,
                provider_frame_id,
                timestamp_ms,
                absolute_timestamp_ms,
                period_id,
                period_time_ms,
                ball_status,
                ball_possession,
                ball_x,
                ball_y,
                ball_z,
            ) = frame.map_err(|error| AppError::Database(error.to_string()))?;

            let mut player_values = vec![None; layout.headers.len()];
            // `<=` rather than `==`, like the event cursor below: a player row
            // whose frame has no metadata row must be skipped, not left at the
            // head of the cursor where it would block every later frame.
            while next_player
                .as_ref()
                .is_some_and(|player| player.frame_id <= frame_id)
            {
                let player = next_player.take().expect("checked player row");
                if player.frame_id == frame_id {
                    if let Some(index) = layout.index_of(&player.team_id, &player.player_id) {
                        player_values[index] = Some((player.x, player.y));
                    }
                }
                next_player = player_rows
                    .next()
                    .transpose()
                    .map_err(|error| AppError::Database(error.to_string()))?;
            }

            let mut velocity = (None, None, None);
            let mut acceleration = (None, None, None);
            if let (Some(x), Some(y)) = (ball_x, ball_y) {
                if let Some(previous) = previous_ball.filter(|previous| {
                    previous.period_id == period_id && timestamp_ms > previous.timestamp_ms
                }) {
                    let seconds = (timestamp_ms - previous.timestamp_ms) as f64 / 1_000.0;
                    let vx = (x - previous.x) / seconds;
                    let vy = (y - previous.y) / seconds;
                    velocity = (Some(vx), Some(vy), Some(vx.hypot(vy)));
                    if let (Some(previous_vx), Some(previous_vy)) = (previous.vx, previous.vy) {
                        let ax = (vx - previous_vx) / seconds;
                        let ay = (vy - previous_vy) / seconds;
                        acceleration = (Some(ax), Some(ay), Some(ax.hypot(ay)));
                    }
                }
                previous_ball = Some(BallMotion {
                    period_id,
                    timestamp_ms,
                    x,
                    y,
                    vx: velocity.0,
                    vy: velocity.1,
                });
            } else {
                previous_ball = None;
            }

            let mut events = Vec::new();
            while next_event
                .as_ref()
                .is_some_and(|event| event.frame_id <= frame_id)
            {
                let event = next_event.take().expect("checked event row");
                if event.frame_id == frame_id {
                    events.push(event.link);
                }
                next_event = event_rows
                    .next()
                    .transpose()
                    .map_err(|error| AppError::Database(error.to_string()))?;
            }
            #[cfg(test)]
            MAX_TRACKING_EVENT_BUFFER.with(|maximum| {
                maximum.set(maximum.get().max(events.len()));
            });
            let databallpy_events = events
                .iter()
                .filter(|event| is_databallpy_type(&event.event_type))
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>()
                .join(";");
            let databallpy_link = events
                .iter()
                .find(|event| is_databallpy_type(&event.event_type));
            let databallpro_events = events
                .iter()
                .map(|event| event.event_type.as_str())
                .collect::<Vec<_>>()
                .join(";");
            let canonical_ids = events
                .iter()
                .map(|event| event.canonical_event_id.as_str())
                .collect::<Vec<_>>()
                .join(";");

            let mut values = vec![
                json!(provider_frame_id),
                optional_value(ball_x),
                optional_value(ball_y),
                optional_value(ball_z),
                optional_value(ball_status),
                optional_value(ball_possession),
            ];
            for value in player_values {
                values.push(optional_value(value.map(|position| position.0)));
                values.push(optional_value(value.map(|position| position.1)));
            }
            values.extend([
                json!(period_id),
                optional_value(format_datetime(absolute_timestamp_ms)),
                json!(format_game_time(period_time_ms)),
                optional_value(velocity.0),
                optional_value(velocity.1),
                optional_value(velocity.2),
                optional_value(acceleration.0),
                optional_value(acceleration.1),
                optional_value(acceleration.2),
                optional_value((!databallpy_events.is_empty()).then_some(databallpy_events)),
                optional_value(databallpy_link.and_then(|event| event.ordinal)),
                optional_value(databallpy_link.and_then(|event| event.sync_confidence)),
                optional_value((!databallpro_events.is_empty()).then_some(databallpro_events)),
                optional_value((!canonical_ids.is_empty()).then_some(canonical_ids)),
                json!(frame_id),
                json!(timestamp_ms),
                json!(period_time_ms),
                json!(dataset_id),
                json!(PROVIDER_EXPORT_SCHEMA_VERSION),
            ]);
            writer.write_row(&headers, &values)?;
            row_count += 1;
        }
        writer.finish()?;
        Ok(row_count)
    })
}

fn raw_payload_field(payload: &Value, key: &str) -> Value {
    payload
        .get("attributes")
        .and_then(|attributes| attributes.get(key))
        .or_else(|| payload.get(key))
        .cloned()
        .unwrap_or(Value::Null)
}

fn write_provider_events(
    database: &DuckDb,
    project_id: &str,
    dataset_id: &str,
    output_path: &Path,
    format: SerializationFormat,
) -> AppResult<u64> {
    database.with_conn(|conn| {
        let headers = [
            "event_id",
            "databallpy_event",
            "period_id",
            "minutes",
            "seconds",
            "player_id",
            "player_name",
            "team_id",
            "is_successful",
            "start_x",
            "start_y",
            "datetime",
            "original_event_id",
            "original_annotation_id",
            "original_event",
            "event_type_id",
            "team_name",
            "tracking_frame",
            "sync_certainty",
            "databallpro_event",
            "subtype",
            "opponent_id",
            "receiver_id",
            "end_x",
            "end_y",
            "sync_offset_ms",
            "canonical_event_id",
            "facets_json",
            "provenance_json",
        ]
        .into_iter()
        .map(str::to_string)
        .collect::<Vec<_>>();
        let mut writer = ProjectionWriter::create(output_path, format, &headers)?;
        let mut statement = conn
            .prepare(
                "SELECT raw.ordinal, raw.source_event_id, raw.period_id,
                        raw.period_time_ms, raw.original_type, raw.team_id,
                        raw.player_id, raw.raw_payload,
                        event.canonical_event_id, event.event_type,
                        event.subtype, event.player_id, event.team_id,
                        event.opponent_id, event.receiver_id,
                        event.start_x, event.start_y, event.end_x, event.end_y,
                        event.outcome, event.facets_json, event.provenance_json,
                        event.frame_id, event.sync_offset_ms,
                        event.sync_confidence, player.name, team.name,
                        frame.absolute_timestamp_ms
                 FROM provider_raw_events AS raw
                 LEFT JOIN provider_events AS event
                   ON event.project_id = raw.project_id
                  AND event.dataset_id = raw.dataset_id
                  AND event.source_event_id = raw.source_event_id
                 LEFT JOIN provider_players AS player
                   ON player.project_id = raw.project_id
                  AND player.dataset_id = raw.dataset_id
                  AND player.player_id = COALESCE(event.player_id, raw.player_id)
                 LEFT JOIN provider_teams AS team
                   ON team.project_id = raw.project_id
                  AND team.dataset_id = raw.dataset_id
                  AND team.team_id = COALESCE(event.team_id, raw.team_id)
                 LEFT JOIN provider_frame_metadata AS frame
                   ON frame.project_id = event.project_id
                  AND frame.dataset_id = event.dataset_id
                  AND frame.frame_id = event.frame_id
                 WHERE raw.project_id = ? AND raw.dataset_id = ?
                 ORDER BY raw.ordinal",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
        let rows = statement
            .query_map(duckdb::params![project_id, dataset_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i32>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, Option<String>>(9)?,
                    row.get::<_, Option<String>>(10)?,
                    row.get::<_, Option<String>>(11)?,
                    row.get::<_, Option<String>>(12)?,
                    row.get::<_, Option<String>>(13)?,
                    row.get::<_, Option<String>>(14)?,
                    row.get::<_, Option<f64>>(15)?,
                    row.get::<_, Option<f64>>(16)?,
                    row.get::<_, Option<f64>>(17)?,
                    row.get::<_, Option<f64>>(18)?,
                    row.get::<_, Option<bool>>(19)?,
                    row.get::<_, Option<String>>(20)?,
                    row.get::<_, Option<String>>(21)?,
                    row.get::<_, Option<i64>>(22)?,
                    row.get::<_, Option<i64>>(23)?,
                    row.get::<_, Option<f64>>(24)?,
                    row.get::<_, Option<String>>(25)?,
                    row.get::<_, Option<String>>(26)?,
                    row.get::<_, Option<i64>>(27)?,
                ))
            })
            .map_err(|error| AppError::Database(error.to_string()))?;

        let mut row_count = 0_u64;
        for row in rows {
            let (
                ordinal,
                source_event_id,
                period_id,
                period_time_ms,
                original_type,
                raw_team_id,
                raw_player_id,
                raw_payload,
                canonical_event_id,
                event_type,
                subtype,
                canonical_player_id,
                canonical_team_id,
                opponent_id,
                receiver_id,
                start_x,
                start_y,
                end_x,
                end_y,
                outcome,
                facets_json,
                provenance_json,
                frame_id,
                sync_offset_ms,
                sync_confidence,
                player_name,
                team_name,
                absolute_timestamp_ms,
            ) = row.map_err(|error| AppError::Database(error.to_string()))?;
            let raw_payload_value =
                serde_json::from_str::<Value>(&raw_payload).unwrap_or_else(|_| json!({}));
            let databallpy_event = event_type
                .as_deref()
                .filter(|event_type| is_databallpy_type(event_type))
                .map(str::to_string);
            let minutes = period_time_ms / 60_000;
            let seconds = (period_time_ms % 60_000) as f64 / 1_000.0;
            let values = vec![
                json!(ordinal),
                optional_value(databallpy_event),
                json!(period_id),
                json!(minutes),
                json!(seconds),
                optional_value(canonical_player_id.or(raw_player_id)),
                optional_value(player_name),
                optional_value(canonical_team_id.or(raw_team_id)),
                optional_value(outcome),
                optional_value(start_x),
                optional_value(start_y),
                optional_value(format_datetime(absolute_timestamp_ms)),
                raw_payload_field(&raw_payload_value, "event_id"),
                json!(source_event_id),
                json!(original_type),
                raw_payload_field(&raw_payload_value, "type_id"),
                optional_value(team_name),
                optional_value(frame_id),
                optional_value(sync_confidence),
                optional_value(event_type),
                optional_value(subtype),
                optional_value(opponent_id),
                optional_value(receiver_id),
                optional_value(end_x),
                optional_value(end_y),
                optional_value(sync_offset_ms),
                optional_value(canonical_event_id),
                optional_json(facets_json),
                optional_json(provenance_json),
            ];
            writer.write_row(&headers, &values)?;
            row_count += 1;
        }
        writer.finish()?;
        Ok(row_count)
    })
}

fn write_projection(
    database: &DuckDb,
    project_id: &str,
    dataset_id: &str,
    kind: ProviderExportKind,
    output_path: &Path,
    format: SerializationFormat,
) -> AppResult<u64> {
    match kind {
        ProviderExportKind::Tracking => {
            write_provider_tracking(database, project_id, dataset_id, output_path, format)
        }
        ProviderExportKind::Events => {
            write_provider_events(database, project_id, dataset_id, output_path, format)
        }
    }
}

fn describe_export(
    kind: ProviderExportKind,
    path: &Path,
    format: SerializationFormat,
    row_count: u64,
) -> AppResult<ProviderExportFile> {
    Ok(ProviderExportFile {
        kind,
        path: path.to_string_lossy().into_owned(),
        format: format.as_str().to_string(),
        row_count,
        size_bytes: fs::metadata(path)?.len(),
        schema_version: PROVIDER_EXPORT_SCHEMA_VERSION.to_string(),
    })
}

#[derive(Debug, Serialize)]
struct ProviderExportManifest<'a> {
    dataset_id: &'a str,
    schema_version: &'static str,
    normalization_profile: &'static str,
    compatibility_profile: &'static str,
    ball_motion_method: &'static str,
    generated_at: String,
    files: &'a [ProviderExportFile],
}

fn write_manifest(path: &Path, dataset_id: &str, files: &[ProviderExportFile]) -> AppResult<()> {
    let manifest = ProviderExportManifest {
        dataset_id,
        schema_version: PROVIDER_EXPORT_SCHEMA_VERSION,
        normalization_profile: DATABALLPRO_PROFILE,
        compatibility_profile: DATABALLPY_PROFILE,
        ball_motion_method: "previous_frame_finite_difference",
        generated_at: Utc::now().to_rfc3339(),
        files,
    };
    write_atomically(path, |writer| {
        serde_json::to_writer_pretty(writer, &manifest)?;
        Ok(())
    })
}

/// Hidden, uniquely named sibling of `path` to write into before replacing it.
pub(crate) fn temporary_sibling(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    path.with_file_name(format!(".{name}.{}.tmp", Uuid::new_v4()))
}

/// Move a fully written `temporary` over `destination`.
///
/// The temporary is always gone afterwards, whether the move succeeded or not.
/// When the move fails the previous `destination` is restored; if even that
/// fails the error names the hidden backup that still holds it.
pub(crate) fn replace_with_temporary(temporary: &Path, destination: &Path) -> AppResult<()> {
    let backup = destination.with_file_name(format!(
        ".{}.{}.backup",
        destination
            .file_name()
            .unwrap_or_default()
            .to_string_lossy(),
        Uuid::new_v4()
    ));
    let had_destination = destination.exists();
    if had_destination {
        if let Err(error) = fs::rename(destination, &backup) {
            let _ = fs::remove_file(temporary);
            return Err(AppError::Io(format!(
                "Could not replace {}: {error}",
                destination.display()
            )));
        }
    }
    if let Err(error) = fs::rename(temporary, destination) {
        let _ = fs::remove_file(temporary);
        if had_destination {
            if let Err(restore_error) = fs::rename(&backup, destination) {
                return Err(AppError::Io(format!(
                    "Could not write {}: {error}; the previous file is kept at {} ({restore_error})",
                    destination.display(),
                    backup.display()
                )));
            }
        }
        return Err(AppError::Io(format!(
            "Could not write {}: {error}",
            destination.display()
        )));
    }
    if had_destination {
        let _ = fs::remove_file(backup);
    }
    Ok(())
}

/// Write `destination` atomically: `write` fills a buffered temporary sibling,
/// which replaces `destination` only once `write` succeeded and was flushed.
/// On any failure the temporary is removed and `destination` is untouched.
pub(crate) fn write_atomically<T>(
    destination: &Path,
    write: impl FnOnce(&mut BufWriter<File>) -> AppResult<T>,
) -> AppResult<T> {
    let temporary = temporary_sibling(destination);
    let written = File::create(&temporary)
        .map_err(AppError::from)
        .and_then(|file| {
            let mut writer = BufWriter::new(file);
            let value = write(&mut writer)?;
            writer.flush()?;
            Ok(value)
        });
    match written {
        Ok(value) => {
            replace_with_temporary(&temporary, destination)?;
            Ok(value)
        }
        Err(error) => {
            let _ = fs::remove_file(&temporary);
            Err(error)
        }
    }
}

pub struct MaterializedProviderExports {
    pub files: Vec<ProviderExportFile>,
    pub manifest_path: PathBuf,
}

pub fn materialize_provider_csvs(
    database: &DuckDb,
    project_dir: &Path,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<MaterializedProviderExports> {
    let exports_dir = project_dir
        .join("provider-data")
        .join(dataset_id)
        .join("exports");
    fs::create_dir_all(&exports_dir)?;
    let tracking_path = exports_dir.join(TRACKING_EXPORT_FILENAME);
    let events_path = exports_dir.join(EVENT_EXPORT_FILENAME);
    let tracking_part = temporary_sibling(&tracking_path);
    let events_part = temporary_sibling(&events_path);

    // Write both parts before replacing either, so a failure part-way leaves
    // the previous tracking and event files together rather than a new
    // tracking file beside a stale event file.
    let written = write_projection(
        database,
        project_id,
        dataset_id,
        ProviderExportKind::Tracking,
        &tracking_part,
        SerializationFormat::Csv,
    )
    .and_then(|tracking_count| {
        write_projection(
            database,
            project_id,
            dataset_id,
            ProviderExportKind::Events,
            &events_part,
            SerializationFormat::Csv,
        )
        .map(|event_count| (tracking_count, event_count))
    });
    let (tracking_count, event_count) = match written {
        Ok(counts) => counts,
        Err(error) => {
            let _ = fs::remove_file(&tracking_part);
            let _ = fs::remove_file(&events_part);
            return Err(error);
        }
    };
    if let Err(error) = replace_with_temporary(&tracking_part, &tracking_path) {
        let _ = fs::remove_file(&events_part);
        return Err(error);
    }
    replace_with_temporary(&events_part, &events_path)?;

    let files = vec![
        describe_export(
            ProviderExportKind::Tracking,
            &tracking_path,
            SerializationFormat::Csv,
            tracking_count,
        )?,
        describe_export(
            ProviderExportKind::Events,
            &events_path,
            SerializationFormat::Csv,
            event_count,
        )?,
    ];
    let manifest_path = exports_dir.join(EXPORT_MANIFEST_FILENAME);
    write_manifest(&manifest_path, dataset_id, &files)?;
    Ok(MaterializedProviderExports {
        files,
        manifest_path,
    })
}

fn stage_link_or_copy(source: &Path, destination: &Path) -> AppResult<()> {
    if fs::hard_link(source, destination).is_err() {
        fs::copy(source, destination)?;
    }
    Ok(())
}

pub fn publish_provider_exports(
    project_dir: &Path,
    materialized: &MaterializedProviderExports,
) -> AppResult<Vec<ProviderExportFile>> {
    let tracking_source = materialized
        .files
        .iter()
        .find(|file| file.kind == ProviderExportKind::Tracking)
        .ok_or_else(|| AppError::Internal("Tracking export is missing".to_string()))?;
    let event_source = materialized
        .files
        .iter()
        .find(|file| file.kind == ProviderExportKind::Events)
        .ok_or_else(|| AppError::Internal("Event export is missing".to_string()))?;
    let destinations = [
        (
            PathBuf::from(&tracking_source.path),
            project_dir.join(TRACKING_EXPORT_FILENAME),
        ),
        (
            PathBuf::from(&event_source.path),
            project_dir.join(EVENT_EXPORT_FILENAME),
        ),
        (
            materialized.manifest_path.clone(),
            project_dir.join(EXPORT_MANIFEST_FILENAME),
        ),
    ];
    let mut staged = Vec::with_capacity(destinations.len());
    for (source, destination) in &destinations {
        let temporary = temporary_sibling(destination);
        if let Err(error) = stage_link_or_copy(source, &temporary) {
            for (staged_path, _) in &staged {
                let _ = fs::remove_file(staged_path);
            }
            return Err(error);
        }
        staged.push((temporary, destination.clone()));
    }
    let mut backups = Vec::with_capacity(staged.len());
    for (_, destination) in &staged {
        let backup = temporary_sibling(destination).with_extension("backup");
        if destination.exists() {
            if let Err(error) = fs::rename(destination, &backup) {
                for ((_, prior_destination), prior_backup) in staged.iter().zip(backups.iter()) {
                    if let Some(prior_backup) = prior_backup {
                        let _ = fs::rename(prior_backup, prior_destination);
                    }
                }
                for (staged_path, _) in &staged {
                    let _ = fs::remove_file(staged_path);
                }
                return Err(AppError::Io(error.to_string()));
            }
            backups.push(Some(backup));
        } else {
            backups.push(None);
        }
    }

    for (published, (temporary, destination)) in staged.iter().enumerate() {
        if let Err(error) = fs::rename(temporary, destination) {
            for (_, published_path) in staged.iter().take(published) {
                let _ = fs::remove_file(published_path);
            }
            for ((_, destination), backup) in staged.iter().zip(backups.iter()) {
                if let Some(backup) = backup {
                    let _ = fs::rename(backup, destination);
                }
            }
            for (remaining, _) in staged.iter().skip(published) {
                let _ = fs::remove_file(remaining);
            }
            return Err(AppError::Io(error.to_string()));
        }
    }
    for backup in backups.into_iter().flatten() {
        let _ = fs::remove_file(backup);
    }

    let mut files = materialized.files.clone();
    for file in &mut files {
        file.path = project_dir
            .join(match file.kind {
                ProviderExportKind::Tracking => TRACKING_EXPORT_FILENAME,
                ProviderExportKind::Events => EVENT_EXPORT_FILENAME,
            })
            .to_string_lossy()
            .into_owned();
    }
    Ok(files)
}

pub fn export_active_provider_data(
    database: &DuckDb,
    project_id: &str,
    output_path: &Path,
    kind: ProviderExportKind,
) -> AppResult<ProviderExportFile> {
    let dataset_id = database
        .active_provider_dataset_id(project_id)?
        .ok_or_else(|| AppError::NotFound("No active native provider dataset".to_string()))?;
    let format = SerializationFormat::from_path(output_path)?;
    let temporary = temporary_sibling(output_path);
    let row_count =
        match write_projection(database, project_id, &dataset_id, kind, &temporary, format) {
            Ok(row_count) => row_count,
            Err(error) => {
                let _ = fs::remove_file(&temporary);
                return Err(error);
            }
        };
    replace_with_temporary(&temporary, output_path)?;
    describe_export(kind, output_path, format, row_count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::NewProviderDataset;
    use crate::models::{
        BallPosition, CanonicalEventType, CanonicalProviderEvent, ProviderBundleKind,
        ProviderFrameSample, ProviderPlayerMetadata, ProviderPlayerSample, ProviderTeamMetadata,
        RawProviderEvent,
    };
    use crate::parsers::provider::{
        detect_provider_bundle, merge_provider_game_identities, parse_provider_events,
        parse_provider_metadata, stream_provider_tracking,
    };
    use std::path::PathBuf;
    use tempfile::{tempdir, TempDir};

    fn fixture_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/provider")
    }

    fn write_utf16le_fixture(source: &Path, destination: &Path) {
        let xml = fs::read_to_string(source).unwrap();
        let mut bytes = vec![0xff, 0xfe];
        bytes.extend(xml.encode_utf16().flat_map(u16::to_le_bytes));
        fs::write(destination, bytes).unwrap();
    }

    fn materialize_sanitized_fixture(
        fixture_name: &str,
    ) -> (TempDir, DuckDb, MaterializedProviderExports) {
        let fixture = fixture_root().join(fixture_name);
        let input_directory = tempdir().unwrap();
        let bundle_path = if fixture_name == "match_tgv" {
            write_utf16le_fixture(
                &fixture.join("Match_fixture.xml.template"),
                &input_directory.path().join("Match_fixture.xml"),
            );
            fs::copy(
                fixture.join("tracking_tgv_10fps_fixture.txt"),
                input_directory
                    .path()
                    .join("tracking_tgv_10fps_fixture.txt"),
            )
            .unwrap();
            input_directory.path().to_path_buf()
        } else {
            fixture
        };
        let bundle = detect_provider_bundle(&[bundle_path]).unwrap();
        let metadata = parse_provider_metadata(&bundle).unwrap();
        let mut events = parse_provider_events(&bundle).unwrap();
        merge_provider_game_identities(&metadata, &mut events);
        let database = DuckDb::new();
        database.connect(":memory:").unwrap();
        database.init_schema().unwrap();
        database
            .begin_provider_dataset(NewProviderDataset {
                project_id: "project",
                dataset_id: "dataset",
                kind: bundle.kind,
                match_id: bundle.preflight.match_id.as_deref(),
                frame_rate: bundle.preflight.frame_rate,
                archive_path: "sources.zip",
                manifest_json: "{}",
            })
            .unwrap();
        database
            .insert_provider_metadata("project", "dataset", &metadata.teams, &metadata.players)
            .unwrap();
        database
            .insert_provider_game_structure(
                "project",
                "dataset",
                &metadata.periods,
                &metadata.roster,
                &metadata.identity_links,
                &metadata.transforms,
            )
            .unwrap();
        database
            .insert_provider_events("project", "dataset", &events.raw, &events.canonical)
            .unwrap();
        stream_provider_tracking(&bundle, |batch| {
            database.append_provider_frames("project", "dataset", batch)
        })
        .unwrap();
        match bundle.kind {
            ProviderBundleKind::OptaF24Tracab25 => database
                .synchronize_f24_tracab_events_needleman_wunsch("project", "dataset")
                .unwrap(),
            ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => database
                .synchronize_tgv_events_by_period_clock("project", "dataset")
                .unwrap(),
            ProviderBundleKind::CanonicalCsv => {}
        }
        let output_directory = tempdir().unwrap();
        let materialized =
            materialize_provider_csvs(&database, output_directory.path(), "project", "dataset")
                .unwrap();
        database
            .activate_provider_dataset(
                "project",
                "dataset",
                bundle.kind,
                events.unmapped_types,
                Vec::new(),
            )
            .unwrap();
        (output_directory, database, materialized)
    }

    fn assert_csv_golden_subset(path: &Path, expected_rows: &[Value]) {
        let mut reader = csv::Reader::from_path(path).unwrap();
        let headers = reader.headers().unwrap().clone();
        let rows = reader.records().collect::<Result<Vec<_>, _>>().unwrap();
        for (row_index, expected) in expected_rows.iter().enumerate() {
            for (header, expected_value) in expected.as_object().unwrap() {
                let column_index = headers
                    .iter()
                    .position(|candidate| candidate == header)
                    .unwrap_or_else(|| panic!("missing golden column {header}"));
                assert_eq!(
                    rows[row_index].get(column_index),
                    expected_value.as_str(),
                    "golden mismatch at row {row_index}, column {header}"
                );
            }
        }
    }

    fn assert_csv_json_round_trip(csv_path: &Path, json_rows: &[Value]) {
        let mut reader = csv::Reader::from_path(csv_path).unwrap();
        let headers = reader.headers().unwrap().clone();
        let rows = reader.records().collect::<Result<Vec<_>, _>>().unwrap();
        assert_eq!(rows.len(), json_rows.len());
        for (row_index, (csv_row, json_row)) in rows.iter().zip(json_rows).enumerate() {
            let object = json_row.as_object().unwrap();
            for (column_index, header) in headers.iter().enumerate() {
                assert_eq!(
                    csv_row.get(column_index),
                    object.get(header).map(csv_value).as_deref(),
                    "CSV/JSON mismatch at row {row_index}, column {header}"
                );
            }
        }
    }

    #[test]
    fn sanitized_native_exports_match_field_golden_and_csv_json_round_trip() {
        for fixture_name in ["f24_tracab", "match_tgv"] {
            MAX_TRACKING_EVENT_BUFFER.with(|maximum| maximum.set(0));
            let (directory, database, materialized) = materialize_sanitized_fixture(fixture_name);
            let golden: Value = serde_json::from_reader(
                File::open(fixture_root().join(fixture_name).join("export_golden.json")).unwrap(),
            )
            .unwrap();
            for file in &materialized.files {
                let key = match file.kind {
                    ProviderExportKind::Tracking => "tracking_rows",
                    ProviderExportKind::Events => "event_rows",
                };
                assert_csv_golden_subset(Path::new(&file.path), golden[key].as_array().unwrap());

                let json_path = directory.path().join(format!("{key}.json"));
                export_active_provider_data(&database, "project", &json_path, file.kind).unwrap();
                let json_rows: Value =
                    serde_json::from_reader(File::open(json_path).unwrap()).unwrap();
                assert_csv_json_round_trip(Path::new(&file.path), json_rows.as_array().unwrap());
            }
            MAX_TRACKING_EVENT_BUFFER.with(|maximum| {
                assert!(
                    maximum.get() <= 1,
                    "{fixture_name} tracking export buffered more than the current frame's events"
                );
            });
        }
    }

    fn canonical(
        ordinal: i64,
        source_event_id: &str,
        event_type: CanonicalEventType,
        period_time_ms: i64,
    ) -> CanonicalProviderEvent {
        CanonicalProviderEvent {
            canonical_event_id: format!("canonical-{ordinal}"),
            source_event_id: source_event_id.to_string(),
            event_type,
            subtype: None,
            period_id: 1,
            period_time_ms,
            team_id: Some("home-team".to_string()),
            player_id: Some("player-9".to_string()),
            opponent_id: None,
            receiver_id: None,
            start_x: Some(1.0),
            start_y: Some(2.0),
            end_x: Some(3.0),
            end_y: Some(4.0),
            outcome: Some(true),
            facets_json: r#"{"body_part":"foot"}"#.to_string(),
            provenance_json: r#"{"type":"provided"}"#.to_string(),
            frame_id: None,
            sync_offset_ms: None,
            sync_method: None,
            sync_confidence: None,
        }
    }

    /// A dataset whose team ids contradict the roster, plus two players who
    /// collide on the same column base.
    fn dataset_for_column_naming() -> DuckDb {
        let database = DuckDb::new();
        database.connect(":memory:").unwrap();
        database.init_schema().unwrap();
        database
            .begin_provider_dataset(NewProviderDataset {
                project_id: "project",
                dataset_id: "dataset",
                kind: ProviderBundleKind::OptaMatchTgv10,
                match_id: Some("match"),
                frame_rate: 10.0,
                archive_path: "sources.zip",
                manifest_json: "{}",
            })
            .unwrap();
        database
            .insert_provider_metadata(
                "project",
                "dataset",
                &[
                    // The club is called "Home United" and is playing away.
                    ProviderTeamMetadata {
                        team_id: "Home United".to_string(),
                        side: "away".to_string(),
                        name: Some("Home United".to_string()),
                    },
                    ProviderTeamMetadata {
                        team_id: "FC Away".to_string(),
                        side: "home".to_string(),
                        name: Some("FC Away".to_string()),
                    },
                ],
                &[],
            )
            .unwrap();
        let sample = ProviderFrameSample {
            frame_id: 0,
            provider_frame_id: "0".to_string(),
            timestamp_ms: 0,
            absolute_timestamp_ms: None,
            period_id: 1,
            period_time_ms: 0,
            ball_status: Some("alive".to_string()),
            ball_possession: None,
            is_gap_fill: false,
            players: vec![
                ProviderPlayerSample {
                    player_id: "visitor-9".to_string(),
                    team_id: "Home United".to_string(),
                    jersey: Some(9),
                    is_goalkeeper: false,
                    x: 1.0,
                    y: 2.0,
                },
                ProviderPlayerSample {
                    player_id: "host-9".to_string(),
                    team_id: "FC Away".to_string(),
                    jersey: Some(9),
                    is_goalkeeper: false,
                    x: -1.0,
                    y: -2.0,
                },
                // Same side, same jersey as the player above: a collision that
                // used to put both players in one column, the second
                // overwriting the first on every frame.
                ProviderPlayerSample {
                    player_id: "host-9-duplicate".to_string(),
                    team_id: "FC Away".to_string(),
                    jersey: Some(9),
                    is_goalkeeper: false,
                    x: -3.0,
                    y: -4.0,
                },
                // Jerseys 2 and 10 on one side: they insert in numeric order
                // but sort lexicographically the other way round, which is
                // what the header/index correspondence has to survive.
                ProviderPlayerSample {
                    player_id: "host-2".to_string(),
                    team_id: "FC Away".to_string(),
                    jersey: Some(2),
                    is_goalkeeper: false,
                    x: -5.0,
                    y: -6.0,
                },
                ProviderPlayerSample {
                    player_id: "host-10".to_string(),
                    team_id: "FC Away".to_string(),
                    jersey: Some(10),
                    is_goalkeeper: false,
                    x: -7.0,
                    y: -8.0,
                },
            ],
            ball: None,
        };
        database
            .append_provider_frames("project", "dataset", &[sample])
            .unwrap();
        database
    }

    #[test]
    fn column_names_come_from_the_roster_not_the_team_id() {
        let database = dataset_for_column_naming();
        database
            .with_conn(|conn| {
                let layout = player_column_layout(conn, "project", "dataset")?;

                // "Home United" plays away; the substring rule this replaced
                // would have named its player `home_9`.
                assert_eq!(layout.prefix_of("Home United", "visitor-9"), Some("away_9"));
                assert_eq!(layout.prefix_of("FC Away", "host-9"), Some("home_9"));

                // The fused export presents the roster's own side string
                // rather than the raw team id; same column either way.
                assert_eq!(layout.prefix_of("away", "visitor-9"), Some("away_9"));
                assert_eq!(layout.prefix_of("home", "host-9"), Some("home_9"));
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn header_names_line_up_with_the_column_indices() {
        // `headers[i]` names the column that `indices` maps to `i`, and
        // `write_provider_tracking` writes `player_values[index]` positionally
        // against that header. If the two orderings disagree, every player is
        // written under someone else's column name — silently, because the
        // file is still well-formed and still has the right column count.
        //
        // They disagree the moment a squad has two-digit jerseys: indices are
        // assigned in insertion order (side, then jersey numerically) while a
        // BTreeMap yields its keys lexicographically, so 10 and 11 sort
        // between 1 and 2.
        let database = dataset_for_column_naming();
        database
            .with_conn(|conn| {
                let layout = player_column_layout(conn, "project", "dataset")?;

                for (team_id, player_id, expected) in [
                    ("FC Away", "host-2", "home_2"),
                    ("FC Away", "host-9", "home_9"),
                    ("FC Away", "host-10", "home_10"),
                    ("Home United", "visitor-9", "away_9"),
                ] {
                    let index = layout.index_of(team_id, player_id).expect(player_id);
                    assert_eq!(
                        layout.headers[index], expected,
                        "{player_id} is written into column {index}, which is \
                         headed `{}` rather than `{expected}`",
                        layout.headers[index]
                    );
                    // `prefix_of` reads the same table, so the fused export
                    // and the provider export cannot drift apart here either.
                    assert_eq!(layout.prefix_of(team_id, player_id), Some(expected));
                }
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn colliding_players_get_separate_columns() {
        let database = dataset_for_column_naming();
        database
            .with_conn(|conn| {
                let layout = player_column_layout(conn, "project", "dataset")?;

                let first = layout.index_of("FC Away", "host-9").unwrap();
                let second = layout.index_of("FC Away", "host-9-duplicate").unwrap();
                assert_ne!(
                    first, second,
                    "two players sharing a column means the second overwrites \
                     the first's coordinates on every frame"
                );
                // Five players, five columns: the colliding pair does not
                // collapse into one.
                assert_eq!(layout.headers.len(), 5);
                Ok(())
            })
            .unwrap();
    }

    fn setup_provider_database() -> DuckDb {
        let database = DuckDb::new();
        database.connect(":memory:").unwrap();
        database.init_schema().unwrap();
        database
            .begin_provider_dataset(NewProviderDataset {
                project_id: "project",
                dataset_id: "dataset",
                kind: ProviderBundleKind::OptaMatchTgv10,
                match_id: Some("match"),
                frame_rate: 10.0,
                archive_path: "sources.zip",
                manifest_json: "{}",
            })
            .unwrap();
        database
            .insert_provider_metadata(
                "project",
                "dataset",
                &[ProviderTeamMetadata {
                    team_id: "home-team".to_string(),
                    side: "Home".to_string(),
                    name: Some("Home FC".to_string()),
                }],
                &[ProviderPlayerMetadata {
                    player_id: "player-9".to_string(),
                    team_id: "home-team".to_string(),
                    side: "Home".to_string(),
                    name: Some("Player Nine".to_string()),
                    jersey: Some(9),
                    is_goalkeeper: false,
                }],
            )
            .unwrap();
        let frames = (0..3)
            .map(|frame_id| ProviderFrameSample {
                frame_id,
                provider_frame_id: (1_700_000_000_000_i64 + frame_id * 100).to_string(),
                timestamp_ms: frame_id * 100,
                absolute_timestamp_ms: Some(1_700_000_000_000 + frame_id * 100),
                period_id: 1,
                period_time_ms: frame_id * 100,
                ball_status: Some("alive".to_string()),
                ball_possession: Some("home".to_string()),
                is_gap_fill: false,
                players: vec![ProviderPlayerSample {
                    player_id: "player-9".to_string(),
                    team_id: "Home".to_string(),
                    jersey: Some(9),
                    is_goalkeeper: false,
                    x: frame_id as f64,
                    y: 2.0,
                }],
                ball: Some(BallPosition {
                    x: frame_id as f64,
                    y: 0.0,
                    z: Some(0.0),
                }),
            })
            .collect::<Vec<_>>();
        database
            .append_provider_frames("project", "dataset", &frames)
            .unwrap();
        let raw_events = vec![
            RawProviderEvent {
                source_event_id: "raw-pass".to_string(),
                ordinal: 0,
                period_id: 1,
                period_time_ms: 100,
                original_type: "Pass".to_string(),
                team_id: Some("home-team".to_string()),
                player_id: Some("player-9".to_string()),
                raw_payload: r#"{"EventName":"Pass","custom":"kept"}"#.to_string(),
            },
            RawProviderEvent {
                source_event_id: "raw-carry".to_string(),
                ordinal: 1,
                period_id: 1,
                period_time_ms: 200,
                original_type: "Running with ball".to_string(),
                team_id: Some("home-team".to_string()),
                player_id: Some("player-9".to_string()),
                raw_payload: r#"{"EventName":"Running with ball"}"#.to_string(),
            },
        ];
        database
            .insert_provider_events(
                "project",
                "dataset",
                &raw_events,
                &[
                    canonical(0, "raw-pass", CanonicalEventType::Pass, 100),
                    canonical(1, "raw-carry", CanonicalEventType::Carry, 200),
                ],
            )
            .unwrap();
        database
            .synchronize_provider_events_by_clock(
                "project",
                "dataset",
                "period_clock_nearest_100ms",
                1.0,
            )
            .unwrap();
        database
    }

    #[test]
    fn materialized_csvs_use_consumer_projection_and_publish_as_a_set() {
        let directory = tempdir().unwrap();
        let database = setup_provider_database();
        let materialized =
            materialize_provider_csvs(&database, directory.path(), "project", "dataset").unwrap();
        assert_eq!(materialized.files[0].row_count, 3);
        assert_eq!(materialized.files[1].row_count, 2);

        let mut tracking =
            csv::Reader::from_path(&materialized.files[0].path).expect("tracking CSV");
        let tracking_headers = tracking.headers().unwrap().clone();
        assert!(tracking_headers.iter().any(|header| header == "home_9_x"));
        let rows = tracking.records().collect::<Result<Vec<_>, _>>().unwrap();
        let velocity_index = tracking_headers
            .iter()
            .position(|header| header == "ball_vx")
            .unwrap();
        assert_eq!(rows[1].get(velocity_index), Some("10.0"));

        let mut events = csv::Reader::from_path(&materialized.files[1].path).unwrap();
        let event_headers = events.headers().unwrap().clone();
        assert!(!event_headers.iter().any(|header| header == "dataset_id"));
        assert!(!event_headers
            .iter()
            .any(|header| header == "export_schema_version"));
        for removed in [
            "sync_method",
            "raw_payload_json",
            "semantic_profile",
            "normalization_version",
            "source_event_id",
        ] {
            assert!(!event_headers.iter().any(|header| header == removed));
        }
        assert!(event_headers
            .iter()
            .any(|header| header == "canonical_event_id"));
        assert_eq!(
            event_headers.get(event_headers.len() - 2),
            Some("facets_json")
        );
        assert_eq!(
            event_headers.get(event_headers.len() - 1),
            Some("provenance_json")
        );
        let databallpy_index = event_headers
            .iter()
            .position(|header| header == "databallpy_event")
            .unwrap();
        let databallpro_index = event_headers
            .iter()
            .position(|header| header == "databallpro_event")
            .unwrap();
        let rows = events.records().collect::<Result<Vec<_>, _>>().unwrap();
        assert_eq!(rows[0].get(databallpy_index), Some("pass"));
        assert_eq!(rows[1].get(databallpy_index), Some(""));
        assert_eq!(rows[1].get(databallpro_index), Some("carry"));

        let published = publish_provider_exports(directory.path(), &materialized).unwrap();
        assert_eq!(published.len(), 2);
        assert!(directory.path().join(TRACKING_EXPORT_FILENAME).is_file());
        assert!(directory.path().join(EVENT_EXPORT_FILENAME).is_file());
        assert!(directory.path().join(EXPORT_MANIFEST_FILENAME).is_file());

        let root_tracking = directory.path().join(TRACKING_EXPORT_FILENAME);
        let root_events = directory.path().join(EVENT_EXPORT_FILENAME);
        let tracking_bytes = fs::read(&root_tracking).unwrap();
        let event_bytes = fs::read(&root_events).unwrap();
        let event_source = materialized
            .files
            .iter()
            .find(|file| file.kind == ProviderExportKind::Events)
            .unwrap();
        fs::remove_file(&event_source.path).unwrap();
        assert!(publish_provider_exports(directory.path(), &materialized).is_err());
        assert_eq!(fs::read(&root_tracking).unwrap(), tracking_bytes);
        assert_eq!(fs::read(&root_events).unwrap(), event_bytes);
    }

    #[test]
    fn manual_json_uses_the_same_event_projection_and_json_types() {
        let directory = tempdir().unwrap();
        let database = setup_provider_database();
        database
            .activate_provider_dataset(
                "project",
                "dataset",
                ProviderBundleKind::OptaMatchTgv10,
                Vec::new(),
                Vec::new(),
            )
            .unwrap();
        let output = directory.path().join("events.json");
        let result =
            export_active_provider_data(&database, "project", &output, ProviderExportKind::Events)
                .unwrap();
        assert_eq!(result.row_count, 2);
        let rows: Value = serde_json::from_reader(File::open(output).unwrap()).unwrap();
        let rows = rows.as_array().unwrap();
        assert!(rows[0]["event_id"].is_number());
        assert_eq!(rows[0]["databallpy_event"], "pass");
        assert_eq!(rows[1]["databallpy_event"], Value::Null);
        assert_eq!(rows[1]["databallpro_event"], "carry");
        assert!(rows[0].get("dataset_id").is_none());
        assert!(rows[0].get("export_schema_version").is_none());
        for removed in [
            "sync_method",
            "raw_payload_json",
            "semantic_profile",
            "normalization_version",
            "source_event_id",
        ] {
            assert!(rows[0].get(removed).is_none());
        }
        assert_eq!(rows[0]["canonical_event_id"], "canonical-0");
        assert!(rows[0]["facets_json"].is_object());
        assert!(rows[0]["provenance_json"].is_object());

        let tracking_output = directory.path().join("tracking.json");
        let tracking_result = export_active_provider_data(
            &database,
            "project",
            &tracking_output,
            ProviderExportKind::Tracking,
        )
        .unwrap();
        assert_eq!(tracking_result.row_count, 3);
        let tracking_rows: Value =
            serde_json::from_reader(File::open(tracking_output).unwrap()).unwrap();
        let tracking_rows = tracking_rows.as_array().unwrap();
        assert!(tracking_rows[1]["home_9_x"].is_number());
        assert!(tracking_rows[1]["ball_vx"].is_number());
        assert_eq!(tracking_rows[1]["dataset_id"], "dataset");
    }

    fn materialize_licensed_sample(environment_key: &str) {
        let sample = std::env::var(environment_key)
            .unwrap_or_else(|_| panic!("{environment_key} must point to a provider sample"));
        let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
        let metadata = parse_provider_metadata(&bundle).unwrap();
        let events = parse_provider_events(&bundle).unwrap();
        let database = DuckDb::new();
        database.connect(":memory:").unwrap();
        database.init_schema().unwrap();
        database
            .begin_provider_dataset(NewProviderDataset {
                project_id: "project",
                dataset_id: "dataset",
                kind: bundle.kind,
                match_id: bundle.preflight.match_id.as_deref(),
                frame_rate: bundle.preflight.frame_rate,
                archive_path: "sources.zip",
                manifest_json: "{}",
            })
            .unwrap();
        database
            .insert_provider_metadata("project", "dataset", &metadata.teams, &metadata.players)
            .unwrap();
        database
            .insert_provider_events("project", "dataset", &events.raw, &events.canonical)
            .unwrap();
        stream_provider_tracking(&bundle, |batch| {
            database.append_provider_frames("project", "dataset", batch)
        })
        .unwrap();
        match bundle.kind {
            ProviderBundleKind::OptaF24Tracab25 => database
                .synchronize_f24_tracab_events_needleman_wunsch("project", "dataset")
                .unwrap(),
            ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => database
                .synchronize_tgv_events_by_period_clock("project", "dataset")
                .unwrap(),
            ProviderBundleKind::CanonicalCsv => {}
        }
        let directory = tempdir().unwrap();
        let materialized =
            materialize_provider_csvs(&database, directory.path(), "project", "dataset").unwrap();
        assert!(materialized.files[0].row_count > 50_000);
        assert_eq!(materialized.files[1].row_count, events.raw.len() as u64);
    }

    #[test]
    #[ignore = "requires the licensed F24/F7 provider sample"]
    fn materializes_full_f24_tracab_sample() {
        materialize_licensed_sample("DATABALLPRO_F24_SAMPLE_DIR");
    }

    #[test]
    #[ignore = "requires the licensed 16TGV provider sample"]
    fn materializes_full_match_tgv_sample() {
        materialize_licensed_sample("DATABALLPRO_TGV_SAMPLE_DIR");
    }
}
