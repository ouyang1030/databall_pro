use crate::db::{DuckDb, BALL_SPEED_MAX_MS};
use crate::error::{AppError, AppResult};
use crate::models::{
    period_start_minutes, ProviderBundleKind, ProviderExportFile, ProviderExportKind,
    DATABALLPRO_PROFILE, DATABALLPY_PROFILE, PROVIDER_EXPORT_SCHEMA_VERSION,
};
use crate::utils::fs as fs_atomic;
use chrono::{TimeZone, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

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
    event_id: i64,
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

/// A frame's wall-clock time. A source whose clock is UTC is written with its
/// offset; one that only has a local clock is written without, so nothing
/// downstream can mistake it for an instant.
fn format_datetime(timestamp_ms: Option<i64>, utc_wall_clock: bool) -> Option<String> {
    timestamp_ms.and_then(|timestamp| {
        Utc.timestamp_millis_opt(timestamp).single().map(|value| {
            if utc_wall_clock {
                value.to_rfc3339()
            } else {
                value.format("%Y-%m-%dT%H:%M:%S%.f").to_string()
            }
        })
    })
}

/// Whether a dataset's absolute timestamps are instants in UTC.
///
/// Match XML + TGV stamps frames with the *local* kick-off time and starts
/// the second half on the nominal hour whatever the first half ran to, and
/// nothing in the bundle names a time zone. Its timestamps place frames within
/// the match; they do not say when they happened. A CSV keeps absolute time
/// only when its clock was an instant to begin with (see
/// `canonical_csv::stream_tracking`). A format this build does not know is
/// not credited with a clock it may not have.
pub(crate) fn has_utc_wall_clock(
    conn: &duckdb::Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<bool> {
    Ok(match dataset_kind(conn, project_id, dataset_id)? {
        Some(
            ProviderBundleKind::CanonicalCsv
            | ProviderBundleKind::OptaF24Tracab25
            | ProviderBundleKind::Fifa,
        ) => true,
        Some(ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25) | None => {
            false
        }
    })
}

/// Whether a dataset's adapter fills an opponent, a receiver and facets. In
/// any other dataset's file they would be three empty columns.
fn has_event_detail_columns(
    conn: &duckdb::Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<bool> {
    Ok(match dataset_kind(conn, project_id, dataset_id)? {
        Some(
            ProviderBundleKind::OptaMatchTgv10
            | ProviderBundleKind::OptaMatchTgv25
            | ProviderBundleKind::Fifa,
        ) => true,
        Some(ProviderBundleKind::CanonicalCsv | ProviderBundleKind::OptaF24Tracab25) | None => {
            false
        }
    })
}

/// The adapter a dataset was imported through; `None` when its stored format
/// is one this build does not know.
fn dataset_kind(
    conn: &duckdb::Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<Option<ProviderBundleKind>> {
    let format: String = conn
        .query_row(
            "SELECT format FROM provider_datasets WHERE project_id = ? AND dataset_id = ?",
            duckdb::params![project_id, dataset_id],
            |row| row.get(0),
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    Ok(ProviderBundleKind::parse_kind(&format))
}

/// The same question for the project's active provider dataset; `None` when
/// the project has none.
pub(crate) fn active_dataset_has_utc_wall_clock(
    project_db: &crate::db::DuckDb,
    project_id: &str,
) -> AppResult<Option<bool>> {
    let Some(dataset_id) = project_db.active_provider_dataset_id(project_id)? else {
        return Ok(None);
    };
    project_db.with_conn(|conn| has_utc_wall_clock(conn, project_id, &dataset_id).map(Some))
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
        let utc_wall_clock = has_utc_wall_clock(conn, project_id, dataset_id)?;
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
                "SELECT event.frame_id, event.event_id, event.event_type,
                        event.sync_confidence
                 FROM provider_events AS event
                 WHERE event.project_id = ? AND event.dataset_id = ?
                   AND event.frame_id IS NOT NULL
                 ORDER BY event.frame_id, event.event_id",
            )
            .map_err(|error| AppError::Database(error.to_string()))?;
        let event_rows = event_statement
            .query_map(duckdb::params![project_id, dataset_id], |row| {
                Ok(FrameEventRow {
                    frame_id: row.get(0)?,
                    link: FrameEventLink {
                        event_id: row.get(1)?,
                        event_type: row.get(2)?,
                        sync_confidence: row.get(3)?,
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
                    // A jump no kick explains is a swapped or re-placed ball.
                    // Its speed stays empty, and with it the accelerations
                    // into and out of the jump.
                    if vx.hypot(vy) <= BALL_SPEED_MAX_MS {
                        velocity = (Some(vx), Some(vy), Some(vx.hypot(vy)));
                        if let (Some(previous_vx), Some(previous_vy)) = (previous.vx, previous.vy) {
                            let ax = (vx - previous_vx) / seconds;
                            let ay = (vy - previous_vy) / seconds;
                            acceleration = (Some(ax), Some(ay), Some(ax.hypot(ay)));
                        }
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
            let event_ids = joined_event_ids(events.iter().map(|event| event.event_id));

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
                optional_value(format_datetime(absolute_timestamp_ms, utc_wall_clock)),
                optional_value(velocity.0),
                optional_value(velocity.1),
                optional_value(velocity.2),
                optional_value(acceleration.0),
                optional_value(acceleration.1),
                optional_value(acceleration.2),
                optional_value((!databallpy_events.is_empty()).then_some(databallpy_events)),
                optional_value(databallpy_link.map(|event| event.event_id)),
                optional_value(databallpy_link.and_then(|event| event.sync_confidence)),
                optional_value((!databallpro_events.is_empty()).then_some(databallpro_events)),
                optional_value(event_ids),
                json!(frame_id),
                json!(timestamp_ms),
                json!(period_time_ms),
            ]);
            writer.write_row(&headers, &values)?;
            row_count += 1;
        }
        writer.finish()?;
        Ok(row_count)
    })
}

/// The `event_id`s of the events on one frame, `;`-separated in the order
/// their types are listed, so the two columns read side by side.
pub(crate) fn joined_event_ids(event_ids: impl Iterator<Item = i64>) -> Option<String> {
    let ids = event_ids.map(|id| id.to_string()).collect::<Vec<_>>();
    (!ids.is_empty()).then(|| ids.join(";"))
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
        let detail_columns = has_event_detail_columns(conn, project_id, dataset_id)?;
        let mut headers = [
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
            "original_annotation_id",
            "original_event",
            "event_type_id",
            "team_name",
            "tracking_frame",
            "sync_certainty",
            "databallpro_event",
            "subtype",
        ]
        .into_iter()
        .map(str::to_string)
        .collect::<Vec<_>>();
        if detail_columns {
            headers.extend(["opponent_id", "receiver_id"].map(str::to_string));
        }
        headers.extend(["end_x", "end_y", "sync_offset_ms"].map(str::to_string));
        if detail_columns {
            headers.push("facets_json".to_string());
        }
        let mut writer = ProjectionWriter::create(output_path, format, &headers)?;
        // `event_id` is the number a tracking row names the event by in
        // `databallpro_event_ids`. A raw event with no canonical one has only
        // its ordinal, which is the same number for a native bundle.
        let mut statement = conn
            .prepare(
                "SELECT COALESCE(event.event_id, raw.ordinal), raw.source_event_id,
                        raw.period_id,
                        raw.period_time_ms, raw.original_type, raw.team_id,
                        raw.player_id, raw.raw_payload, event.event_type,
                        event.subtype, event.player_id, event.team_id,
                        event.opponent_id, event.receiver_id,
                        event.start_x, event.start_y, event.end_x, event.end_y,
                        event.outcome, event.facets_json,
                        event.frame_id, event.sync_offset_ms,
                        event.sync_confidence, player.name, team.name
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
                    row.get::<_, Option<f64>>(14)?,
                    row.get::<_, Option<f64>>(15)?,
                    row.get::<_, Option<f64>>(16)?,
                    row.get::<_, Option<f64>>(17)?,
                    row.get::<_, Option<bool>>(18)?,
                    row.get::<_, Option<String>>(19)?,
                    row.get::<_, Option<i64>>(20)?,
                    row.get::<_, Option<i64>>(21)?,
                    row.get::<_, Option<f64>>(22)?,
                    row.get::<_, Option<String>>(23)?,
                    row.get::<_, Option<String>>(24)?,
                ))
            })
            .map_err(|error| AppError::Database(error.to_string()))?;

        let mut row_count = 0_u64;
        for row in rows {
            let (
                event_id,
                source_event_id,
                period_id,
                period_time_ms,
                original_type,
                raw_team_id,
                raw_player_id,
                raw_payload,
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
                frame_id,
                sync_offset_ms,
                sync_confidence,
                player_name,
                team_name,
            ) = row.map_err(|error| AppError::Database(error.to_string()))?;
            let raw_payload_value =
                serde_json::from_str::<Value>(&raw_payload).unwrap_or_else(|_| json!({}));
            let databallpy_event = event_type
                .as_deref()
                .filter(|event_type| is_databallpy_type(event_type))
                .map(str::to_string);
            // The match clock, as the source feeds and DataBallPy count it:
            // the second half starts at 45:00, not 0:00.
            let match_clock_ms = period_time_ms + period_start_minutes(period_id) * 60_000;
            let minutes = match_clock_ms / 60_000;
            let seconds = (match_clock_ms % 60_000) as f64 / 1_000.0;
            let mut values = vec![
                json!(event_id),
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
                json!(source_event_id),
                json!(original_type),
                raw_payload_field(&raw_payload_value, "type_id"),
                optional_value(team_name),
                optional_value(frame_id),
                optional_value(sync_confidence),
                optional_value(event_type),
                optional_value(subtype),
            ];
            if detail_columns {
                values.extend([optional_value(opponent_id), optional_value(receiver_id)]);
            }
            values.extend([
                optional_value(end_x),
                optional_value(end_y),
                optional_value(sync_offset_ms),
            ]);
            if detail_columns {
                values.push(optional_json(facets_json));
            }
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
struct SynchronizationMethodCount {
    method: String,
    event_count: i64,
}

/// The methods behind a dataset's event-to-frame links, counted from the
/// event rows themselves.
fn synchronization_methods(
    conn: &duckdb::Connection,
    project_id: &str,
    dataset_id: &str,
) -> AppResult<Vec<SynchronizationMethodCount>> {
    let mut statement = conn
        .prepare(
            "SELECT sync_method, COUNT(*)
               FROM provider_events
              WHERE project_id = ? AND dataset_id = ?
                AND frame_id IS NOT NULL AND sync_method IS NOT NULL
              GROUP BY sync_method
              ORDER BY sync_method",
        )
        .map_err(|error| AppError::Database(error.to_string()))?;
    let rows = statement
        .query_map(duckdb::params![project_id, dataset_id], |row| {
            Ok(SynchronizationMethodCount {
                method: row.get(0)?,
                event_count: row.get(1)?,
            })
        })
        .map_err(|error| AppError::Database(error.to_string()))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| AppError::Database(error.to_string()))
}

#[derive(Debug, Serialize)]
struct ProviderExportManifest<'a> {
    dataset_id: &'a str,
    schema_version: &'static str,
    normalization_profile: &'static str,
    compatibility_profile: &'static str,
    ball_motion_method: &'static str,
    /// Speeds above this are left empty in the tracking file.
    ball_speed_limit_m_per_s: f64,
    /// `utc` when `datetime` is an instant, `provider_local_clock` when the
    /// source only knows its own local time.
    datetime_reference: &'static str,
    /// What chose each `tracking_frame`; the event file carries the frame but
    /// not the method. Empty when no event was linked.
    synchronization_methods: &'a [SynchronizationMethodCount],
    generated_at: String,
    files: &'a [ProviderExportFile],
}

fn write_manifest(
    path: &Path,
    dataset_id: &str,
    utc_wall_clock: bool,
    synchronization_methods: &[SynchronizationMethodCount],
    files: &[ProviderExportFile],
) -> AppResult<()> {
    let manifest = ProviderExportManifest {
        dataset_id,
        schema_version: PROVIDER_EXPORT_SCHEMA_VERSION,
        normalization_profile: DATABALLPRO_PROFILE,
        compatibility_profile: DATABALLPY_PROFILE,
        ball_motion_method: "previous_frame_finite_difference",
        ball_speed_limit_m_per_s: BALL_SPEED_MAX_MS,
        datetime_reference: if utc_wall_clock {
            "utc"
        } else {
            "provider_local_clock"
        },
        synchronization_methods,
        generated_at: Utc::now().to_rfc3339(),
        files,
    };
    fs_atomic::write_atomically(path, |writer| {
        serde_json::to_writer_pretty(writer, &manifest)?;
        Ok(())
    })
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
    let tracking_part = fs_atomic::temporary_sibling(&tracking_path);
    let events_part = fs_atomic::temporary_sibling(&events_path);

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
    if let Err(error) = fs_atomic::replace(&tracking_part, &tracking_path) {
        let _ = fs::remove_file(&events_part);
        return Err(error);
    }
    fs_atomic::replace(&events_part, &events_path)?;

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
    let (utc_wall_clock, synchronization_methods) = database.with_conn(|conn| {
        Ok((
            has_utc_wall_clock(conn, project_id, dataset_id)?,
            synchronization_methods(conn, project_id, dataset_id)?,
        ))
    })?;
    write_manifest(
        &manifest_path,
        dataset_id,
        utc_wall_clock,
        &synchronization_methods,
        &files,
    )?;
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
        let temporary = fs_atomic::temporary_sibling(destination);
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
        let backup = fs_atomic::temporary_sibling(destination).with_extension("backup");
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
    let temporary = fs_atomic::temporary_sibling(output_path);
    let row_count =
        match write_projection(database, project_id, &dataset_id, kind, &temporary, format) {
            Ok(row_count) => row_count,
            Err(error) => {
                let _ = fs::remove_file(&temporary);
                return Err(error);
            }
        };
    fs_atomic::replace(&temporary, output_path)?;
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
            ProviderBundleKind::Fifa => {
                database
                    .synchronize_fifa_events_by_latency("project", "dataset")
                    .unwrap();
            }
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
            event_id: ordinal,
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

    /// Five frames 100 ms apart with the ball at `ball_x`, and one pass two
    /// seconds into each of periods 1, 2 and 3.
    fn clock_dataset(kind: ProviderBundleKind, ball_x: [f64; 5]) -> DuckDb {
        let database = DuckDb::new();
        database.connect(":memory:").unwrap();
        database.init_schema().unwrap();
        database
            .begin_provider_dataset(NewProviderDataset {
                project_id: "project",
                dataset_id: "dataset",
                kind,
                match_id: Some("match"),
                frame_rate: 10.0,
                archive_path: "sources.zip",
                manifest_json: "{}",
            })
            .unwrap();
        let frames = (0..5_i64)
            .map(|frame_id| ProviderFrameSample {
                frame_id,
                provider_frame_id: frame_id.to_string(),
                timestamp_ms: frame_id * 100,
                absolute_timestamp_ms: Some(1_700_000_000_000 + frame_id * 100),
                period_id: 1,
                period_time_ms: frame_id * 100,
                ball_status: None,
                ball_possession: None,
                is_gap_fill: false,
                players: Vec::new(),
                ball: Some(BallPosition {
                    x: ball_x[frame_id as usize],
                    y: 0.0,
                    z: Some(0.0),
                }),
            })
            .collect::<Vec<_>>();
        database
            .append_provider_frames("project", "dataset", &frames)
            .unwrap();
        let (raw, events): (Vec<_>, Vec<_>) = (1..=3)
            .map(|period_id| {
                let source_event_id = format!("raw-{period_id}");
                let mut event = canonical(
                    i64::from(period_id) - 1,
                    &source_event_id,
                    CanonicalEventType::Pass,
                    2_000,
                );
                event.period_id = period_id;
                let raw = RawProviderEvent {
                    source_event_id,
                    ordinal: i64::from(period_id) - 1,
                    period_id,
                    period_time_ms: 2_000,
                    original_type: "Pass".to_string(),
                    team_id: None,
                    player_id: None,
                    raw_payload: "{}".to_string(),
                };
                (raw, event)
            })
            .unzip();
        database
            .insert_provider_events("project", "dataset", &raw, &events)
            .unwrap();
        database
    }

    fn projected_rows(database: &DuckDb, kind: ProviderExportKind) -> Vec<Value> {
        let directory = tempdir().unwrap();
        let path = directory.path().join("rows.json");
        write_projection(
            database,
            "project",
            "dataset",
            kind,
            &path,
            SerializationFormat::Json,
        )
        .unwrap();
        serde_json::from_reader(File::open(path).unwrap()).unwrap()
    }

    #[test]
    fn a_ball_jump_no_kick_explains_leaves_speed_and_acceleration_empty() {
        // One metre a frame is 10 m/s. The ten-metre step into the fourth
        // frame would be 100 m/s: a re-placed ball, not a kick.
        let database = clock_dataset(
            ProviderBundleKind::OptaF24Tracab25,
            [0.0, 1.0, 2.0, 12.0, 13.0],
        );
        let rows = projected_rows(&database, ProviderExportKind::Tracking);
        let speed = |row: usize| rows[row]["ball_velocity"].as_f64();
        let acceleration = |row: usize| rows[row]["ball_acceleration"].as_f64();
        assert_eq!(speed(1), Some(10.0));
        assert!((speed(2).unwrap() - 10.0).abs() < 1e-9);
        assert!(acceleration(2).unwrap().abs() < 1e-9);
        // The jump itself, then the frame whose acceleration would need it.
        assert_eq!((speed(3), acceleration(3)), (None, None));
        assert!(rows[3]["ball_vx"].is_null() && rows[3]["ball_ax"].is_null());
        assert!((speed(4).unwrap() - 10.0).abs() < 1e-9);
        assert_eq!(acceleration(4), None);
    }

    #[test]
    fn event_minutes_run_on_the_match_clock() {
        let database = clock_dataset(ProviderBundleKind::OptaF24Tracab25, [0.0; 5]);
        let rows = projected_rows(&database, ProviderExportKind::Events);
        let clock = |row: usize| {
            (
                rows[row]["period_id"].as_i64().unwrap(),
                rows[row]["minutes"].as_i64().unwrap(),
                rows[row]["seconds"].as_f64().unwrap(),
            )
        };
        // Two seconds into each period: 0:02, 45:02 and 90:02.
        assert_eq!(clock(0), (1, 0, 2.0));
        assert_eq!(clock(1), (2, 45, 2.0));
        assert_eq!(clock(2), (3, 90, 2.0));
        // The frame an event is linked to carries the time; the event row no
        // longer repeats it.
        assert!(rows[0].get("datetime").is_none());
    }

    #[test]
    fn a_local_clock_is_exported_without_an_offset() {
        for (kind, first, second, reference) in [
            (
                ProviderBundleKind::OptaF24Tracab25,
                "2023-11-14T22:13:20+00:00",
                "2023-11-14T22:13:20.100+00:00",
                "utc",
            ),
            // Match XML + TGV stamps frames with the local kick-off time.
            (
                ProviderBundleKind::OptaMatchTgv10,
                "2023-11-14T22:13:20",
                "2023-11-14T22:13:20.100",
                "provider_local_clock",
            ),
        ] {
            let database = clock_dataset(kind, [0.0; 5]);
            let rows = projected_rows(&database, ProviderExportKind::Tracking);
            assert_eq!(rows[0]["datetime"], first);
            assert_eq!(rows[1]["datetime"], second);

            let directory = tempdir().unwrap();
            let materialized =
                materialize_provider_csvs(&database, directory.path(), "project", "dataset")
                    .unwrap();
            let manifest: Value =
                serde_json::from_reader(File::open(&materialized.manifest_path).unwrap()).unwrap();
            assert_eq!(manifest["datetime_reference"], reference);
            assert_eq!(manifest["ball_speed_limit_m_per_s"], 50.0);
        }
    }

    fn csv_headers(path: &str) -> Vec<String> {
        csv::Reader::from_path(path)
            .unwrap()
            .headers()
            .unwrap()
            .iter()
            .map(str::to_string)
            .collect()
    }

    #[test]
    fn only_a_match_tgv_event_file_has_the_columns_only_that_feed_fills() {
        let tgv_only = ["opponent_id", "receiver_id", "facets_json"];
        for (fixture_name, expected) in [("f24_tracab", false), ("match_tgv", true)] {
            let (_directory, _database, materialized) = materialize_sanitized_fixture(fixture_name);
            let headers = csv_headers(&materialized.files[1].path);
            for column in tgv_only {
                assert_eq!(
                    headers.iter().any(|header| header == column),
                    expected,
                    "{fixture_name}: {column}"
                );
            }
            assert!(!headers.iter().any(|header| header == "canonical_event_id"));
            // The columns every adapter fills keep their order around them.
            let position = |name: &str| headers.iter().position(|header| header == name).unwrap();
            assert!(position("subtype") < position("end_x"));
            assert_eq!(position("sync_offset_ms"), position("end_y") + 1);
        }
    }

    #[test]
    fn a_frame_lists_its_events_by_the_event_files_own_id() {
        let (_directory, _database, materialized) = materialize_sanitized_fixture("match_tgv");
        let mut events = csv::Reader::from_path(&materialized.files[1].path).unwrap();
        let event_headers = events.headers().unwrap().clone();
        let column = |name: &str| {
            event_headers
                .iter()
                .position(|header| header == name)
                .unwrap()
        };
        let linked = events
            .records()
            .map(Result::unwrap)
            .filter(|record| !record[column("tracking_frame")].is_empty())
            .map(|record| {
                (
                    record[column("tracking_frame")].to_string(),
                    record[column("event_id")].to_string(),
                )
            })
            .collect::<Vec<_>>();
        assert!(!linked.is_empty());

        let mut tracking = csv::Reader::from_path(&materialized.files[0].path).unwrap();
        let tracking_headers = tracking.headers().unwrap().clone();
        let column = |name: &str| {
            tracking_headers
                .iter()
                .position(|header| header == name)
                .unwrap()
        };
        let ids_by_frame = tracking
            .records()
            .map(Result::unwrap)
            .map(|record| {
                (
                    record[column("canonical_frame_id")].to_string(),
                    record[column("databallpro_event_ids")].to_string(),
                )
            })
            .collect::<HashMap<_, _>>();
        for (frame, event_id) in linked {
            assert!(
                ids_by_frame[&frame].split(';').any(|id| id == event_id),
                "frame {frame} lists {:?}, not event {event_id}",
                ids_by_frame[&frame]
            );
        }
    }

    #[test]
    fn event_ids_on_a_frame_are_joined_in_order() {
        assert_eq!(
            joined_event_ids([4, 12].into_iter()),
            Some("4;12".to_string())
        );
        assert_eq!(joined_event_ids(std::iter::empty()), None);
    }

    fn manifest_synchronization_methods(database: &DuckDb) -> Value {
        let directory = tempdir().unwrap();
        let materialized =
            materialize_provider_csvs(database, directory.path(), "project", "dataset").unwrap();
        let mut manifest: Value =
            serde_json::from_reader(File::open(&materialized.manifest_path).unwrap()).unwrap();
        manifest["synchronization_methods"].take()
    }

    #[test]
    fn the_manifest_names_the_methods_stored_on_the_linked_events() {
        let database = setup_provider_database();
        let rewrite = |sql: &str| {
            database
                .with_conn(|conn| {
                    conn.execute(sql, [])
                        .map_err(|error| AppError::Database(error.to_string()))
                })
                .unwrap();
        };
        assert_eq!(
            manifest_synchronization_methods(&database),
            json!([{"method": "period_clock_nearest_100ms", "event_count": 2}])
        );

        // A dataset imported before the f64 recurrence keeps the old name on
        // its rows, and a second step may have linked other events.
        rewrite(
            "UPDATE provider_events SET sync_method = 'databallpy_0_7_3_needleman_wunsch'
              WHERE event_type = 'pass'",
        );
        rewrite(
            "UPDATE provider_events SET sync_method = 'databallpro_v1' WHERE event_type = 'carry'",
        );
        assert_eq!(
            manifest_synchronization_methods(&database),
            json!([
                {"method": "databallpro_v1", "event_count": 1},
                {"method": "databallpy_0_7_3_needleman_wunsch", "event_count": 1}
            ])
        );

        rewrite("UPDATE provider_events SET frame_id = NULL, sync_method = NULL");
        assert_eq!(manifest_synchronization_methods(&database), json!([]));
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
            "original_event_id",
            "provenance_json",
        ] {
            assert!(!event_headers.iter().any(|header| header == removed));
        }
        // Constant per file, and already in the manifest beside it.
        for removed in ["gametime_td", "dataset_id", "export_schema_version"] {
            assert!(!tracking_headers.iter().any(|header| header == removed));
        }
        // `event_id` is the same number without the `event-` prefix.
        assert!(!event_headers
            .iter()
            .any(|header| header == "canonical_event_id"));
        assert_eq!(
            event_headers.get(event_headers.len() - 1),
            Some("facets_json")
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
            "original_event_id",
            "provenance_json",
        ] {
            assert!(rows[0].get(removed).is_none());
        }
        assert!(rows[0].get("canonical_event_id").is_none());
        assert!(rows[0]["facets_json"].is_object());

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
        for removed in ["gametime_td", "dataset_id", "export_schema_version"] {
            assert!(tracking_rows[1].get(removed).is_none());
        }
        assert_eq!(tracking_rows[1]["canonical_frame_id"], 1);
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
            ProviderBundleKind::Fifa => {
                database
                    .synchronize_fifa_events_by_latency("project", "dataset")
                    .unwrap();
            }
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
