//! FIFA EFI: event JSON Lines, a match metadata JSON and a zip of `.enriched`
//! tracking documents, one per minute of play.
//!
//! The three files are recognised by content, wherever in the selection they
//! lie. A tracking document is read twice: its head — the fields before
//! `samples`, and the first sample — gives the clock, the periods and each
//! period's playing direction ([`TrackingIndex`]); the whole document is then
//! streamed in time order. The feed's `frameCount` repeats and jumps, so a
//! frame is identified by the millisecond clock `t`.
//!
//! Events keep their own clock, which runs about a second behind the
//! tracking; synchronization measures and corrects that latency
//! (`DuckDb::synchronize_fifa_events_by_latency`).

use super::*;
use crate::models::{FifaTimelineSummary, TeamSide};
use crate::parsers::fifa_timeline;
use serde::Deserialize;
use std::collections::HashSet;
use zip::ZipArchive;

/// The feed states no pitch size. Event coordinates are fractions of it, so
/// another size would move them; the transforms record it as a fallback.
const PITCH: PitchDimensions = PitchDimensions {
    length_m: 105.0,
    width_m: 68.0,
};
const SOURCE_SYSTEM: &str = "fifa";
/// The feed's sample rate. Its clock steps 19–21 ms, so frames are timed by
/// the clock; this rate only sizes gap fills and the quality report.
const NOMINAL_FRAME_RATE: f64 = 50.0;
const FRAME_INTERVAL_MS: i64 = 20;
/// A step above one and a half frames within a period lost samples.
const GAP_THRESHOLD_MS: i64 = 30;
/// Bytes of a tracking document read for its head: `samples` follows the
/// header within a kilobyte, and a sample takes about eight.
const HEAD_BYTES: u64 = 64 * 1024;
/// Longest first line read when testing a JSON file for events.
const FIRST_LINE_BYTES: u64 = 1024 * 1024;
/// Largest JSON file tested for match metadata.
const METADATA_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// How far the metadata may put a period's start from the tracking segment's
/// before the import warns.
const PHASE_START_TOLERANCE_MS: i64 = 2_000;
/// A shot succeeds when its team's `goal` follows within this time.
const GOAL_AFTER_SHOT_MS: i64 = 5_000;
/// A `foul_against` takes its opponent from the other team's `foul_for`
/// within this time.
const FOUL_PAIR_MS: i64 = 1_000;

/// The three files of a FIFA bundle.
#[derive(Debug, Clone)]
pub struct FifaFiles {
    pub events: PathBuf,
    pub metadata: PathBuf,
    pub tracking: PathBuf,
}

/// The metadata fields the adapter reads. Read loosely from a `Value`, so a
/// delivery that writes a number as text is not rejected for it.
#[derive(Debug)]
struct MatchMetadata {
    match_id: Option<String>,
    home_team_id: String,
    away_team_id: String,
    home_team_name: Option<String>,
    away_team_name: Option<String>,
    players: Vec<RosterPlayer>,
    /// Period start on the tracking clock `t`, from `phases[].phase_start`.
    phase_starts: HashMap<i32, i64>,
    kickoff_utc: Option<String>,
}

#[derive(Debug)]
struct RosterPlayer {
    player_id: String,
    team_id: String,
    side: &'static str,
    name: Option<String>,
    jersey: Option<i32>,
}

#[derive(Debug, Deserialize)]
struct TrackingDocument {
    time: DocumentTime,
    segments: Option<Vec<Segment>>,
    details: Option<DocumentDetails>,
    #[serde(default)]
    samples: Vec<Sample>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentTime {
    frame_time_utc: String,
}

#[derive(Debug, Clone, Deserialize)]
struct Segment {
    segment: Option<i32>,
    #[serde(rename = "startTimeUTC")]
    start_time_utc: Option<String>,
    #[serde(rename = "endTimeUTC")]
    end_time_utc: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DocumentDetails {
    #[serde(rename = "match")]
    match_details: Option<Identified>,
    team: Option<Vec<TeamDetails>>,
}

#[derive(Debug, Deserialize)]
struct Identified {
    id: Option<FifaId>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FifaId {
    fifa_id: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TeamDetails {
    id: Option<FifaId>,
    play_direction: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    #[serde(default)]
    enriched_model: Vec<TrackedObject>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrackedObject {
    t: Option<i64>,
    half_id: Option<i32>,
    player_id: Option<Value>,
    team_id: Option<Value>,
    jersey_number: Option<i32>,
    position: Option<Position>,
    x: Option<f64>,
    y: Option<f64>,
    z: Option<f64>,
    attacking: Option<bool>,
    ball_alive: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
enum Position {
    Outfielder,
    Goalkeeper,
    #[serde(rename = "BALL")]
    Ball,
    /// The referee and the assistants, and any role this adapter does not know.
    #[serde(other)]
    Other,
}

/// A tracking document, located by its head.
#[derive(Debug)]
struct MemberHead {
    member: usize,
    /// The UTC instant of `t = 0`: the document's `frameTimeUtc` less its
    /// first `t`.
    clock_zero_utc_ms: i64,
    first_t: i64,
    period_id: i32,
    document: TrackingDocument,
    first_sample: Sample,
}

/// Where a period's clock starts and which way it is played.
#[derive(Debug, Clone, Copy)]
struct PeriodClock {
    /// The tracking clock `t` at the period's start.
    start_t: i64,
    end_t: Option<i64>,
    first_frame_t: i64,
    clock_zero_utc_ms: i64,
    from_segment: bool,
    flip: bool,
    direction_source: &'static str,
}

/// Everything the heads of the tracking documents tell.
#[derive(Debug)]
struct TrackingIndex {
    /// The tracking documents in time order. The zip keeps them in name
    /// order, which is not time order.
    members: Vec<MemberHead>,
    periods: BTreeMap<i32, PeriodClock>,
    goalkeepers: BTreeSet<String>,
    warnings: Vec<String>,
}

enum Found {
    Events(Option<String>),
    Metadata(Box<MatchMetadata>),
    Tracking(Option<String>),
    /// A coded timeline, and its player rows to place its team codes by.
    Timeline(Box<(FifaTimelineSummary, Vec<fifa_timeline::PlayerRow>)>),
}

/// The FIFA bundle among `files`: `Ok(None)` when no file is a FIFA file, an
/// error when one of the three is missing, repeated or names another match.
pub(super) fn detect_fifa(files: &[PathBuf]) -> AppResult<Option<DetectedProviderBundle>> {
    let mut events = Vec::new();
    let mut metadata = Vec::new();
    let mut tracking = Vec::new();
    let mut timelines = Vec::new();
    for path in files {
        match probe(path)? {
            Some(Found::Events(match_id)) => events.push((path.clone(), match_id)),
            Some(Found::Metadata(found)) => metadata.push((path.clone(), found)),
            Some(Found::Tracking(match_id)) => tracking.push((path.clone(), match_id)),
            Some(Found::Timeline(found)) => timelines.push(*found),
            None => {}
        }
    }
    if events.is_empty() && metadata.is_empty() && tracking.is_empty() {
        return Ok(None);
    }
    let (events_path, events_match) = only_one(events, "event JSON Lines file")?;
    let (metadata_path, metadata) = only_one(metadata, "metadata JSON file")?;
    let timelines = timelines
        .into_iter()
        .map(|(summary, rows)| with_sides(summary, &rows, &metadata))
        .collect();
    let (tracking_path, tracking_match) = only_one(tracking, "tracking zip")?;
    let named = [
        ("events", events_match),
        ("metadata", metadata.match_id.clone()),
        ("tracking", tracking_match),
    ]
    .into_iter()
    .filter_map(|(file, match_id)| match_id.map(|match_id| (file, match_id)))
    .collect::<Vec<_>>();
    if let Some((first_file, first_id)) = named.first() {
        if let Some((file, match_id)) = named.iter().find(|(_, id)| id != first_id) {
            return Err(AppError::Validation(format!(
                "FIFA files name different matches: the {first_file} {first_id}, the {file} {match_id}"
            )));
        }
    }
    let selected = vec![
        events_path.clone(),
        metadata_path.clone(),
        tracking_path.clone(),
    ];
    Ok(Some(DetectedProviderBundle {
        kind: ProviderBundleKind::Fifa,
        files: selected.clone(),
        csv: None,
        f24: None,
        f7: None,
        tracab_metadata: None,
        tracab_tracking: None,
        match_xml: None,
        tgv_tracking: None,
        fifa: Some(FifaFiles {
            events: events_path,
            metadata: metadata_path,
            tracking: tracking_path,
        }),
        preflight: ProviderBundlePreflight {
            kind: ProviderBundleKind::Fifa,
            match_id: metadata.match_id.clone(),
            home_team: metadata.home_team_name.clone(),
            away_team: metadata.away_team_name.clone(),
            match_date: metadata
                .kickoff_utc
                .as_deref()
                .and_then(|text| DateTime::parse_from_rfc3339(text).ok())
                .map(|instant| instant.date_naive().to_string()),
            frame_rate: NOMINAL_FRAME_RATE,
            files: summarize_files(&selected)?,
            warnings: Vec::new(),
            automatic_identity_matches: 0,
            identity_candidates: Vec::new(),
            csv_source_hint: None,
            timelines,
        },
    }))
}

/// The timeline's team codes, each on the side the bundle's roster places it
/// (`fifa_timeline::code_sides`).
fn with_sides(
    mut summary: FifaTimelineSummary,
    rows: &[fifa_timeline::PlayerRow],
    metadata: &MatchMetadata,
) -> FifaTimelineSummary {
    let roster = metadata
        .players
        .iter()
        .map(|player| fifa_timeline::RosterPlayer {
            player_id: player.player_id.clone(),
            team_id: player.team_id.clone(),
            jersey: player.jersey,
            name: player.name.clone(),
        })
        .collect::<Vec<_>>();
    let teams = [
        (
            &metadata.home_team_id,
            TeamSide::Home,
            &metadata.home_team_name,
        ),
        (
            &metadata.away_team_id,
            TeamSide::Away,
            &metadata.away_team_name,
        ),
    ]
    .map(|(team_id, side, name)| fifa_timeline::RosterTeam {
        team_id: team_id.clone(),
        side,
        name: name.clone(),
    });
    let codes = summary
        .teams
        .iter()
        .map(|team| team.code.clone())
        .collect::<Vec<_>>();
    let sides = fifa_timeline::code_sides(&codes, rows, &roster, &teams);
    for (team, side) in summary.teams.iter_mut().zip(sides) {
        team.side = side;
    }
    summary
}

fn only_one<T>(found: Vec<(PathBuf, T)>, what: &str) -> AppResult<(PathBuf, T)> {
    let count = found.len();
    match (count, found.into_iter().next()) {
        (1, Some(only)) => Ok(only),
        (0, _) => Err(AppError::InvalidFormat(format!(
            "The FIFA files are missing the {what}"
        ))),
        _ => Err(AppError::InvalidFormat(format!(
            "Selection holds {count} FIFA {what}s; select one match"
        ))),
    }
}

/// Which FIFA file `path` is, reading no more than a JSON file's first line,
/// a JSON file of at most `METADATA_MAX_BYTES`, or the head of a zip's first
/// tracking document. Such a JSON file can also be a coded timeline, listed
/// but not bundled.
fn probe(path: &Path) -> AppResult<Option<Found>> {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("json") => {
            let mut line = Vec::new();
            BufReader::new(File::open(path)?)
                .take(FIRST_LINE_BYTES)
                .read_until(b'\n', &mut line)?;
            if let Ok(first) = serde_json::from_slice::<Map<String, Value>>(without_bom(&line)) {
                if ["match_run_time_in_ms", "event_type", "category"]
                    .iter()
                    .all(|key| first.contains_key(*key))
                {
                    return Ok(Some(Found::Events(first.get("match_id").and_then(id_text))));
                }
            }
            let size = fs::metadata(path)?.len();
            if size > METADATA_MAX_BYTES {
                return Ok(None);
            }
            let bytes = fs::read(path)?;
            if let Some(metadata) = serde_json::from_slice::<Value>(without_bom(&bytes))
                .ok()
                .and_then(|value| metadata_from_value(&value))
            {
                return Ok(Some(Found::Metadata(Box::new(metadata))));
            }
            Ok(fifa_timeline::parse_timeline(&bytes).map(|timeline| {
                let summary = fifa_timeline::summarize_timeline(
                    path.to_string_lossy().into_owned(),
                    path.file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    size,
                    &timeline,
                );
                Found::Timeline(Box::new((summary, fifa_timeline::player_rows(&timeline))))
            }))
        }
        Some("zip") => {
            let Ok(mut archive) = ZipArchive::new(File::open(path)?) else {
                return Ok(None);
            };
            let Some(member) =
                (0..archive.len()).find(|member| is_tracking_member(&archive, *member))
            else {
                return Ok(None);
            };
            let mut head = Vec::new();
            archive
                .by_index(member)
                .map_err(zip_error)?
                .take(HEAD_BYTES)
                .read_to_end(&mut head)?;
            // A head this reader cannot split still names a tracking zip; it
            // only leaves the match id unchecked.
            let match_id = split_head(&head)
                .and_then(|(document, _)| fifa_id(document.details?.match_details?.id.as_ref()));
            Ok(Some(Found::Tracking(match_id)))
        }
        _ => Ok(None),
    }
}

/// Whether a zip member is a tracking document: an `.enriched` file, but not
/// a hidden one such as the `__MACOSX/…/._x.enriched` copy a macOS re-zip
/// adds for a file's attributes.
fn is_tracking_member(archive: &ZipArchive<File>, member: usize) -> bool {
    archive.name_for_index(member).is_some_and(|name| {
        name.ends_with(".enriched")
            && !name
                .split('/')
                .any(|part| part.starts_with('.') || part == "__MACOSX")
    })
}

fn without_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)
}

fn zip_error(error: zip::result::ZipError) -> AppError {
    AppError::InvalidFormat(format!("FIFA tracking zip cannot be read: {error}"))
}

/// An identifier as text, whether the feed wrote a number or a string. A
/// whole float, as a float column writes `7` (`7.0`), is the integer's text.
fn id_text(value: &Value) -> Option<String> {
    match value {
        Value::Number(number) => Some(match whole(value) {
            Some(integer) if number.is_f64() => integer.to_string(),
            _ => number.to_string(),
        }),
        Value::String(text) if !text.trim().is_empty() => Some(text.trim().to_string()),
        _ => None,
    }
}

/// A number the feed may write as an integer, a float or a numeric string.
fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    }
    .filter(|number| number.is_finite())
}

/// A whole number, however the feed wrote it.
fn whole(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| {
        number(value)
            .filter(|number| number.fract() == 0.0 && number.abs() < 9.0e15)
            .map(|number| number as i64)
    })
}

fn fifa_id(id: Option<&FifaId>) -> Option<String> {
    id?.fifa_id.as_ref().and_then(id_text)
}

fn small_int(value: &Value) -> Option<i32> {
    whole(value).and_then(|value| i32::try_from(value).ok())
}

fn parse_utc_ms(text: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|instant| instant.timestamp_millis())
}

/// `HH:MM:SS` (seconds may carry a fraction) in milliseconds.
fn clock_text_ms(text: &str) -> Option<i64> {
    let mut parts = text.trim().split(':');
    let hours = parts.next()?.parse::<i64>().ok()?;
    let minutes = parts.next()?.parse::<i64>().ok()?;
    let seconds = parts.next()?.parse::<f64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(hours * 3_600_000 + minutes * 60_000 + (seconds * 1_000.0).round() as i64)
}

fn metadata_from_value(value: &Value) -> Option<MatchMetadata> {
    let object = value.as_object()?;
    let home_players = object.get("home_team_players")?.as_array()?;
    let away_players = object.get("away_team_players")?.as_array()?;
    let match_id = object.get("match_id")?;
    let home_team_id = object.get("home_team_id").and_then(id_text)?;
    let away_team_id = object.get("away_team_id").and_then(id_text)?;
    let text = |key: &str| {
        object
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    };
    let players = [
        (home_players, &home_team_id, "Home"),
        (away_players, &away_team_id, "Away"),
    ]
    .into_iter()
    .flat_map(|(players, team_id, side)| {
        players.iter().filter_map(move |player| {
            Some(RosterPlayer {
                player_id: player.get("player_id").and_then(id_text)?,
                team_id: team_id.clone(),
                side,
                name: player
                    .get("player_name")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                jersey: player.get("player_shirt_number").and_then(small_int),
            })
        })
    })
    .collect();
    let phase_starts = object
        .get("phases")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|phase| {
            Some((
                phase.get("phase_id").and_then(small_int)?,
                clock_text_ms(phase.get("phase_start")?.as_str()?)?,
            ))
        })
        .collect();
    Some(MatchMetadata {
        match_id: id_text(match_id),
        home_team_name: text("home_team_name"),
        away_team_name: text("away_team_name"),
        kickoff_utc: text("kickoff_utc"),
        home_team_id,
        away_team_id,
        players,
        phase_starts,
    })
}

fn read_metadata(path: &Path) -> AppResult<MatchMetadata> {
    let value = serde_json::from_slice::<Value>(without_bom(&fs::read(path)?))?;
    metadata_from_value(&value).ok_or_else(|| {
        AppError::ParseError("FIFA metadata lacks its team ids or rosters".to_string())
    })
}

fn fifa_files(bundle: &DetectedProviderBundle) -> AppResult<&FifaFiles> {
    bundle
        .fifa
        .as_ref()
        .ok_or_else(|| AppError::InvalidFormat("The FIFA files are missing".to_string()))
}

fn sample_clock(sample: &Sample) -> Option<(i64, i32)> {
    sample
        .enriched_model
        .iter()
        .find_map(|object| object.t.zip(object.half_id))
}

/// The document's fields before `samples`, and its first sample, from the
/// first bytes of a tracking document; `None` unless the bytes hold both and
/// the sample is timed.
fn split_head(bytes: &[u8]) -> Option<(TrackingDocument, Sample)> {
    const KEY: &[u8] = b"\"samples\"";
    let key = bytes.windows(KEY.len()).position(|window| window == KEY)?;
    let mut header = bytes[..key].trim_ascii_end().to_vec();
    if header.last() == Some(&b',') {
        header.pop();
    }
    header.push(b'}');
    let document = serde_json::from_slice::<TrackingDocument>(&header).ok()?;
    let samples = bytes[key + KEY.len()..]
        .trim_ascii_start()
        .strip_prefix(b":")?
        .trim_ascii_start()
        .strip_prefix(b"[")?;
    let sample = serde_json::Deserializer::from_slice(samples)
        .into_iter::<Sample>()
        .next()?
        .ok()?;
    sample_clock(&sample)?;
    Some((document, sample))
}

/// The head of one tracking document; `None` for a document without timed
/// samples.
fn read_member_head(
    archive: &mut ZipArchive<File>,
    member: usize,
) -> AppResult<Option<MemberHead>> {
    let mut head = Vec::new();
    archive
        .by_index(member)
        .map_err(zip_error)?
        .take(HEAD_BYTES)
        .read_to_end(&mut head)?;
    let split = match split_head(&head) {
        Some(split) => Some(split),
        // Another key order or a larger first sample costs a full parse.
        None => {
            let mut document = read_document(archive, member)?;
            let first = std::mem::take(&mut document.samples)
                .into_iter()
                .find(|sample| sample_clock(sample).is_some());
            first.map(|first| (document, first))
        }
    };
    let Some((document, first_sample)) = split else {
        return Ok(None);
    };
    let Some((first_t, period_id)) = sample_clock(&first_sample) else {
        return Ok(None);
    };
    let frame_time_utc_ms = parse_utc_ms(&document.time.frame_time_utc).ok_or_else(|| {
        AppError::ParseError(format!(
            "FIFA tracking document {} has no UTC frame time",
            member + 1
        ))
    })?;
    Ok(Some(MemberHead {
        member,
        clock_zero_utc_ms: frame_time_utc_ms - first_t,
        first_t,
        period_id,
        document,
        first_sample,
    }))
}

/// A whole tracking document.
fn read_document(archive: &mut ZipArchive<File>, member: usize) -> AppResult<TrackingDocument> {
    let mut bytes = Vec::new();
    archive
        .by_index(member)
        .map_err(zip_error)?
        .read_to_end(&mut bytes)?;
    serde_json::from_slice(&bytes).map_err(|_| {
        AppError::ParseError(format!(
            "FIFA tracking document {} is not valid JSON",
            member + 1
        ))
    })
}

fn read_tracking_index(path: &Path, metadata: &MatchMetadata) -> AppResult<TrackingIndex> {
    let mut archive = ZipArchive::new(File::open(path)?).map_err(zip_error)?;
    let mut members = Vec::new();
    for member in 0..archive.len() {
        if is_tracking_member(&archive, member) {
            members.extend(read_member_head(&mut archive, member)?);
        }
    }
    if members.is_empty() {
        return Err(AppError::InvalidFormat(
            "FIFA tracking zip holds no timed samples".to_string(),
        ));
    }
    members.sort_by_key(|head| (head.clock_zero_utc_ms + head.first_t, head.member));

    // A document may list only its own period's segment, so the segments of
    // all documents are pooled.
    let segments = members
        .iter()
        .flat_map(|head| head.document.segments.iter().flatten())
        .filter_map(|segment| Some((segment.segment?, segment.clone())))
        .collect::<BTreeMap<_, _>>();
    // Each period's first document, and the first sample of each period that
    // begins inside a document. That can only be the last document or one
    // the next of which starts in another period, so only those are read
    // whole.
    let mut first_documents = BTreeMap::new();
    for (position, head) in members.iter().enumerate() {
        first_documents.entry(head.period_id).or_insert(position);
    }
    let mut inside = BTreeMap::<i32, (usize, i64, Sample)>::new();
    for (position, head) in members.iter().enumerate() {
        if members
            .get(position + 1)
            .is_some_and(|next| next.period_id == head.period_id)
        {
            continue;
        }
        for sample in read_document(&mut archive, head.member)?.samples {
            match sample_clock(&sample) {
                Some((t, period_id))
                    if period_id != head.period_id && !inside.contains_key(&period_id) =>
                {
                    inside.insert(period_id, (position, t, sample));
                }
                _ => {}
            }
        }
    }
    let period_ids = first_documents
        .keys()
        .chain(inside.keys())
        .copied()
        .collect::<BTreeSet<_>>();
    let mut periods = BTreeMap::new();
    let mut warnings = Vec::new();
    for period_id in period_ids {
        let at_head = first_documents.get(&period_id).map(|position| {
            let head = &members[*position];
            (*position, head.first_t, &head.first_sample)
        });
        let within = inside
            .get(&period_id)
            .map(|(position, t, sample)| (*position, *t, sample));
        let utc = |(position, t, _): (usize, i64, &Sample)| members[position].clock_zero_utc_ms + t;
        // The period's first sample: its kick-off, which decides its direction.
        let opening = match (at_head, within) {
            (Some(head), Some(inner)) => Some(if utc(inner) < utc(head) { inner } else { head }),
            (head, inner) => head.or(inner),
        };
        let Some((position, first_t, first_sample)) = opening else {
            continue;
        };
        let clock_zero_utc_ms = members[position].clock_zero_utc_ms;
        let segment = segments.get(&period_id);
        let on_clock = |text: Option<&String>| {
            text.and_then(|text| parse_utc_ms(text))
                .map(|utc_ms| utc_ms - clock_zero_utc_ms)
        };
        // A segment that starts after the period's first frame would give
        // that frame a negative period time; the frame itself is used then.
        let segment_start = on_clock(segment.and_then(|segment| segment.start_time_utc.as_ref()))
            .filter(|start| *start <= first_t);
        // The direction a document states is the one of the period it is in.
        let stated_in = first_documents
            .get(&period_id)
            .map(|position| &members[*position].document);
        let (flip, direction_source) = period_direction(
            period_id,
            first_sample,
            stated_in,
            &metadata.home_team_id,
            &mut warnings,
        );
        periods.insert(
            period_id,
            PeriodClock {
                start_t: segment_start.unwrap_or(first_t),
                end_t: on_clock(segment.and_then(|segment| segment.end_time_utc.as_ref())),
                first_frame_t: first_t,
                clock_zero_utc_ms,
                from_segment: segment_start.is_some(),
                flip,
                direction_source,
            },
        );
    }
    for (period_id, clock) in &periods {
        if let Some(phase_start) = metadata.phase_starts.get(period_id) {
            let difference_ms = phase_start - clock.start_t;
            if difference_ms.abs() > PHASE_START_TOLERANCE_MS {
                warnings.push(format!(
                    "FIFA metadata starts period {period_id} {:.1} s away from its \
                     tracking; the tracking decides",
                    difference_ms as f64 / 1_000.0
                ));
            }
        }
    }
    let goalkeepers = members
        .iter()
        .flat_map(|head| &head.first_sample.enriched_model)
        .filter(|object| object.position == Some(Position::Goalkeeper))
        .filter_map(|object| object.player_id.as_ref().and_then(id_text))
        .collect();
    Ok(TrackingIndex {
        members,
        periods,
        goalkeepers,
        warnings,
    })
}

/// Which way a period is played, from the home team's positions in its first
/// sample, which is the kick-off; the `playDirection` of a document in the
/// period decides only when the positions do not, and is otherwise checked
/// against them.
fn period_direction(
    period_id: i32,
    first_sample: &Sample,
    stated_in: Option<&TrackingDocument>,
    home_team_id: &str,
    warnings: &mut Vec<String>,
) -> (bool, &'static str) {
    let home_x = first_sample
        .enriched_model
        .iter()
        .filter(|object| {
            matches!(
                object.position,
                Some(Position::Outfielder | Position::Goalkeeper)
            )
        })
        .filter(|object| object.team_id.as_ref().and_then(id_text).as_deref() == Some(home_team_id))
        .filter_map(|object| object.x)
        .map(|x_cm| x_cm / 100.0 - PITCH.length_m / 2.0)
        .collect::<Vec<_>>();
    let stated = stated_in
        .and_then(|document| document.details.as_ref())
        .and_then(|details| details.team.as_ref())
        .into_iter()
        .flatten()
        .find(|team| fifa_id(team.id.as_ref()).as_deref() == Some(home_team_id))
        .and_then(|team| match team.play_direction.as_deref() {
            Some("L2R") => Some(false),
            Some("R2L") => Some(true),
            _ => None,
        });
    match (kickoff_direction_flip(&home_x), stated) {
        (Some(flip), stated) => {
            if stated.is_some_and(|stated| stated != flip) {
                warnings.push(format!(
                    "FIFA tracking states the home team's direction in period {period_id} \
                     against its kick-off positions; the positions decide"
                ));
            }
            (flip, direction_inference_provenance(true))
        }
        (None, Some(flip)) => (flip, "fifa_play_direction"),
        (None, None) => (
            assumed_period_direction_flip(period_id),
            direction_inference_provenance(false),
        ),
    }
}

fn direction_sign(flip: bool) -> f64 {
    if flip {
        -1.0
    } else {
        1.0
    }
}

/// An event location — fractions of the pitch from a corner — in metres from
/// the centre, mirrored for a flipped period.
fn event_point(x: Option<f64>, y: Option<f64>, flip: bool) -> Option<(f64, f64)> {
    let sign = direction_sign(flip);
    Some((
        sign * (x? * PITCH.length_m - PITCH.length_m / 2.0),
        sign * (y? * PITCH.width_m - PITCH.width_m / 2.0),
    ))
}

/// A tracked position — centimetres from a corner — in metres from the
/// centre, mirrored for a flipped period.
fn tracking_point(x_cm: f64, y_cm: f64, flip: bool) -> (f64, f64) {
    let sign = direction_sign(flip);
    (
        sign * (x_cm / 100.0 - PITCH.length_m / 2.0),
        sign * (y_cm / 100.0 - PITCH.width_m / 2.0),
    )
}

fn fifa_transforms(periods: &BTreeMap<i32, PeriodClock>) -> Vec<ProviderCoordinateTransform> {
    periods
        .iter()
        .flat_map(|(period_id, clock)| {
            let sign = direction_sign(clock.flip);
            let provenance = json!({
                "pitch_dimensions": "standard_pitch_fallback",
                "direction_inference": clock.direction_source
            });
            [
                affine_transform(AffineTransformSpec {
                    transform_id: format!("fifa-events-period-{period_id}"),
                    domain: "events",
                    period_id: Some(*period_id),
                    source_system: SOURCE_SYSTEM,
                    source_units: "pitch_fraction",
                    pitch: PITCH,
                    scale_x: sign * PITCH.length_m,
                    offset_x: -sign * PITCH.length_m / 2.0,
                    scale_y: sign * PITCH.width_m,
                    offset_y: -sign * PITCH.width_m / 2.0,
                    orientation_policy: "home_attacks_left_to_right",
                    provenance: provenance.clone(),
                }),
                affine_transform(AffineTransformSpec {
                    transform_id: format!("fifa-tracking-period-{period_id}"),
                    domain: "tracking",
                    period_id: Some(*period_id),
                    source_system: SOURCE_SYSTEM,
                    source_units: "centimetres",
                    pitch: PITCH,
                    scale_x: sign * 0.01,
                    offset_x: -sign * PITCH.length_m / 2.0,
                    scale_y: sign * 0.01,
                    offset_y: -sign * PITCH.width_m / 2.0,
                    orientation_policy: "home_attacks_left_to_right",
                    provenance,
                }),
            ]
        })
        .collect()
}

pub(super) fn parse_metadata(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderMetadata> {
    let files = fifa_files(bundle)?;
    let metadata = read_metadata(&files.metadata)?;
    let index = read_tracking_index(&files.tracking, &metadata)?;
    let teams = vec![
        ProviderTeamMetadata {
            team_id: metadata.home_team_id.clone(),
            side: "Home".to_string(),
            name: bundle.preflight.home_team.clone(),
        },
        ProviderTeamMetadata {
            team_id: metadata.away_team_id.clone(),
            side: "Away".to_string(),
            name: bundle.preflight.away_team.clone(),
        },
    ];
    let players = metadata
        .players
        .iter()
        .map(|player| ProviderPlayerMetadata {
            player_id: player.player_id.clone(),
            team_id: player.team_id.clone(),
            side: player.side.to_string(),
            name: player.name.clone(),
            jersey: player.jersey,
            is_goalkeeper: index.goalkeepers.contains(&player.player_id),
        })
        .collect::<Vec<_>>();
    let roster = roster_from_players(&players, SOURCE_SYSTEM, true);
    let periods = index
        .periods
        .iter()
        .map(|(period_id, clock)| ProviderPeriodMetadata {
            period_id: *period_id,
            source_period_id: period_id.to_string(),
            start_frame_id: None,
            end_frame_id: None,
            start_provider_frame_id: Some(clock.first_frame_t.to_string()),
            end_provider_frame_id: None,
            start_period_time_ms: 0,
            end_period_time_ms: clock.end_t.map(|end_t| end_t - clock.start_t),
            start_absolute_timestamp_ms: Some(clock.clock_zero_utc_ms + clock.start_t),
            end_absolute_timestamp_ms: clock.end_t.map(|end_t| clock.clock_zero_utc_ms + end_t),
            is_playing_period: true,
            provenance_json: json!({
                "source": if clock.from_segment {
                    "fifa_tracking_segment"
                } else {
                    "fifa_first_frame"
                }
            })
            .to_string(),
        })
        .collect();
    Ok(ParsedProviderMetadata {
        teams,
        players,
        periods,
        roster,
        identity_links: Vec::new(),
        transforms: fifa_transforms(&index.periods),
        warnings: index.warnings,
    })
}

pub(super) fn parse_events(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderEvents> {
    let files = fifa_files(bundle)?;
    let metadata = read_metadata(&files.metadata)?;
    let index = read_tracking_index(&files.tracking, &metadata)?;
    let text = fs::read_to_string(&files.events)?;
    let lines = text
        .lines()
        .map(|line| line.trim_start_matches('\u{feff}').trim())
        .filter(|line| !line.is_empty())
        .map(|line| -> AppResult<(&str, Map<String, Value>)> {
            Ok((line, serde_json::from_str(line)?))
        })
        .collect::<AppResult<Vec<_>>>()?;
    // Events use the tracking's period starts, so their period times and the
    // frames' share one zero; a period without tracking falls back to the
    // metadata's start.
    let mut periods = metadata
        .phase_starts
        .iter()
        .map(|(period_id, start)| {
            (
                *period_id,
                (*start, assumed_period_direction_flip(*period_id)),
            )
        })
        .collect::<HashMap<_, _>>();
    periods.extend(
        index
            .periods
            .iter()
            .map(|(period_id, clock)| (*period_id, (clock.start_t, clock.flip))),
    );
    Ok(build_events(&lines, &periods))
}

fn field_text<'a>(fields: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    fields
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
}

fn field_id(fields: &Map<String, Value>, key: &str) -> Option<String> {
    fields.get(key).and_then(id_text)
}

fn field_number(fields: &Map<String, Value>, key: &str) -> Option<f64> {
    fields.get(key).and_then(Value::as_f64)
}

fn field_time(fields: &Map<String, Value>) -> Option<i64> {
    let value = fields.get("match_run_time_in_ms")?;
    value
        .as_i64()
        .or_else(|| number(value).map(|ms| ms.round() as i64))
}

/// The canonical type of a FIFA `event`, with its subtype.
fn canonical_type(
    event: &str,
    style: Option<&str>,
) -> Option<(CanonicalEventType, Option<&'static str>)> {
    use CanonicalEventType as Type;
    Some(match event {
        "pass" => (Type::Pass, None),
        "cross" => (Type::Pass, Some("cross")),
        "throwin" => (Type::Pass, Some("throw_in")),
        "attempt_at_goal" => (Type::Shot, None),
        "ball_progression" => match style {
            Some(style) if style.starts_with("take_on") => (Type::Dribble, None),
            Some(style) if style.starts_with("step_in") => (Type::Carry, None),
            _ => return None,
        },
        "tackle" => (Type::Tackle, None),
        "reception" => (Type::Reception, None),
        "interception" => (Type::Recovery, Some("interception")),
        "clearance" => (Type::Clearance, None),
        "block" => (Type::Block, None),
        "aerial_duel" => (Type::Duel, Some("aerial")),
        "duel" => (Type::Duel, Some("ground")),
        "physical_duel" => (Type::Duel, Some("physical")),
        "take_on_against" => (Type::Duel, Some("take_on")),
        "foul_against" => (Type::Foul, None),
        "offside" => (Type::Offside, None),
        "freekick" => (Type::FreeKick, None),
        "corner" => (Type::Corner, None),
        "goalkick" => (Type::GoalKick, None),
        "kickoff" => (Type::KickOff, None),
        "goal_prevention" => (Type::Save, None),
        "pressing" => (Type::Pressure, Some("pressing")),
        "pushing_on" => (Type::Pressure, Some("pushing_on")),
        "offer" => (Type::Offer, None),
        _ => return None,
    })
}

/// `is_successful` from a FIFA `outcome`, which is stated from the actor's
/// team's side; an interrupted or unknown outcome says neither.
fn outcome_success(outcome: Option<&str>) -> Option<bool> {
    match outcome? {
        "possession_complete"
        | "teammate_reception"
        | "possession_won"
        | "possession_out_of_play_won"
        | "possession_retained"
        | "opposition_beaten"
        | "complete" => Some(true),
        "possession_incomplete"
        | "possession_out_of_play_lost"
        | "possession_lost"
        | "opposition_retained"
        | "defensive_intervention"
        | "incomplete" => Some(false),
        _ => None,
    }
}

/// Fields that are a qualifier rather than a column of the canonical event:
/// not an identifier, a clock value, a location held as the start or end, or
/// the event name.
fn is_qualifier(key: &str) -> bool {
    !(matches!(
        key,
        "event" | "x" | "y" | "half_time" | "event_order" | "match_run_time"
    ) || key.ends_with("_id")
        || key.ends_with("_ms")
        || key.ends_with("_mirrored")
        || key.contains("_location_"))
}

/// Raw and canonical events from the parsed lines. `periods` holds each
/// period's start on the tracking clock and whether it is mirrored.
fn build_events(
    lines: &[(&str, Map<String, Value>)],
    periods: &HashMap<i32, (i64, bool)>,
) -> ParsedProviderEvents {
    let goals = lines
        .iter()
        .map(|(_, fields)| fields)
        .filter(|fields| field_text(fields, "event") == Some("goal"))
        .filter_map(|fields| Some((field_id(fields, "team_id")?, field_time(fields)?)))
        .collect::<Vec<_>>();
    let fouled = lines
        .iter()
        .map(|(_, fields)| fields)
        .filter(|fields| field_text(fields, "event") == Some("foul_for"))
        .filter_map(|fields| {
            Some((
                field_id(fields, "team_id")?,
                field_time(fields)?,
                field_id(fields, "from_player_id")?,
            ))
        })
        .collect::<Vec<_>>();

    // Each goal counts for the last shot its team took within
    // `GOAL_AFTER_SHOT_MS` before it, so a saved shot followed by a scored
    // rebound stays unsuccessful.
    let shots = lines
        .iter()
        .enumerate()
        .filter(|(_, (_, fields))| {
            matches!(
                canonical_type(
                    field_text(fields, "event").unwrap_or_default(),
                    field_text(fields, "style")
                ),
                Some((CanonicalEventType::Shot, _))
            )
        })
        .filter_map(|(index, (_, fields))| {
            Some((index, field_id(fields, "team_id")?, field_time(fields)?))
        })
        .collect::<Vec<_>>();
    let scoring_shots = goals
        .iter()
        .filter_map(|(goal_team, goal_time)| {
            shots
                .iter()
                .filter(|(_, team, time)| {
                    team == goal_team && (0..=GOAL_AFTER_SHOT_MS).contains(&(goal_time - time))
                })
                .max_by_key(|(index, _, time)| (*time, *index))
                .map(|(index, ..)| *index)
        })
        .collect::<HashSet<_>>();

    let mut raw = Vec::with_capacity(lines.len());
    let mut canonical = Vec::new();
    let mut unmapped = BTreeSet::new();
    let mut source_ids = HashSet::new();
    for (index, (payload, fields)) in lines.iter().enumerate() {
        let ordinal = index as i64;
        let name = field_text(fields, "event").unwrap_or_default();
        let period_id = fields
            .get("half_time")
            .and_then(small_int)
            .unwrap_or_default();
        let (period_start, flip) = periods
            .get(&period_id)
            .copied()
            .unwrap_or((0, assumed_period_direction_flip(period_id)));
        let time = field_time(fields);
        let period_time_ms = time.map_or(0, |time| time - period_start);
        let team_id = field_id(fields, "team_id");
        let player_id = field_id(fields, "from_player_id");
        let mut source_event_id =
            field_id(fields, "event_id").unwrap_or_else(|| ordinal.to_string());
        if !source_ids.insert(source_event_id.clone()) {
            source_event_id = format!("{source_event_id}#{ordinal}");
        }
        raw.push(RawProviderEvent {
            source_event_id: source_event_id.clone(),
            ordinal,
            period_id,
            period_time_ms,
            original_type: name.to_string(),
            team_id: team_id.clone(),
            player_id: player_id.clone(),
            raw_payload: (*payload).to_string(),
        });

        let style = field_text(fields, "style");
        let Some((event_type, subtype)) = canonical_type(name, style) else {
            unmapped.insert(if name == "ball_progression" {
                format!("ball_progression ({})", style.unwrap_or("no style"))
            } else {
                name.to_string()
            });
            continue;
        };
        // An event without a clock has no place in its period: it stays a
        // raw row only.
        let Some(time) = time else {
            continue;
        };
        let location =
            |x: &str, y: &str| event_point(field_number(fields, x), field_number(fields, y), flip);
        // A take-on's `x`/`y` is where it ends; its start location is where
        // its actor is at the event time.
        let start = if name == "ball_progression" {
            location("x_location_start", "y_location_start").or_else(|| location("x", "y"))
        } else {
            location("x", "y")
        };
        let end = location("x_location_end", "y_location_end");
        let is_shot = matches!(event_type, CanonicalEventType::Shot);
        let is_pass = matches!(event_type, CanonicalEventType::Pass);
        let mut event = base_canonical(CanonicalSeed {
            ordinal,
            source_event_id,
            event_type,
            subtype: subtype.map(str::to_string),
            period_id,
            period_time_ms,
            team_id: team_id.clone(),
            player_id,
            start_x: start.map(|(x, _)| x),
            start_y: start.map(|(_, y)| y),
        });
        event.end_x = end.map(|(x, _)| x);
        event.end_y = end.map(|(_, y)| y);
        if is_pass {
            event.receiver_id = field_id(fields, "to_player_id");
        }
        if name == "foul_against" {
            event.opponent_id = team_id.as_ref().and_then(|team| {
                fouled
                    .iter()
                    .filter(|(other, ..)| other != team)
                    .map(|(_, fouled_time, player)| ((fouled_time - time).abs(), player))
                    .filter(|(gap, _)| *gap <= FOUL_PAIR_MS)
                    .min_by_key(|(gap, _)| *gap)
                    .map(|(_, player)| player.clone())
            });
        }
        event.outcome = if is_shot {
            Some(scoring_shots.contains(&index))
        } else {
            outcome_success(field_text(fields, "outcome"))
        };
        event.facets_json = Value::Object(
            fields
                .iter()
                .filter(|(key, value)| !value.is_null() && is_qualifier(key))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
        )
        .to_string();
        canonical.push(event);
    }
    ParsedProviderEvents {
        raw,
        canonical,
        unmapped_types: unmapped.into_iter().collect(),
    }
}

pub(super) fn stream_tracking<F>(
    bundle: &DetectedProviderBundle,
    mut append_batch: F,
) -> AppResult<TrackingStreamStats>
where
    F: FnMut(&[ProviderFrameSample]) -> AppResult<()>,
{
    let files = fifa_files(bundle)?;
    let metadata = read_metadata(&files.metadata)?;
    let index = read_tracking_index(&files.tracking, &metadata)?;
    let jerseys = metadata
        .players
        .iter()
        .filter_map(|player| Some((player.player_id.as_str(), player.jersey?)))
        .collect::<HashMap<_, _>>();
    let mut periods = index.periods.clone();
    let first_t = index.members[0].first_t;
    let mut archive = ZipArchive::new(File::open(&files.tracking)?).map_err(zip_error)?;
    let mut batch = Vec::with_capacity(FRAME_BATCH_SIZE);
    let mut stats = TrackingStreamStats::default();
    let mut previous: Option<(i32, i64)> = None;
    let mut repeated = 0_u64;
    for head in &index.members {
        let document = read_document(&mut archive, head.member)?;
        let mut at_document_start = true;
        for sample in &document.samples {
            let Some((t, period_id)) = sample_clock(sample) else {
                continue;
            };
            if let Some((previous_period, previous_t)) = previous {
                // A document that overlaps the one before it, or a sample
                // sent twice, adds nothing: the first copy is kept.
                if t <= previous_t && (at_document_start || t == previous_t) {
                    repeated += 1;
                    continue;
                }
                if t <= previous_t || period_id < previous_period {
                    return Err(AppError::Validation(format!(
                        "FIFA tracking clock steps back from {previous_t} ms in period \
                         {previous_period} to {t} ms in period {period_id}"
                    )));
                }
            }
            at_document_start = false;
            // A period the index did not find — one that begins inside a
            // document it does not read whole — starts at its first frame and
            // keeps the change-of-ends assumption.
            let clock = *periods.entry(period_id).or_insert_with(|| PeriodClock {
                start_t: t,
                end_t: None,
                first_frame_t: t,
                clock_zero_utc_ms: head.clock_zero_utc_ms,
                from_segment: false,
                flip: assumed_period_direction_flip(period_id),
                direction_source: direction_inference_provenance(false),
            });
            if let Some((previous_period, previous_t)) = previous {
                let step = t - previous_t;
                if period_id == previous_period && step > GAP_THRESHOLD_MS {
                    let missing = (step + FRAME_INTERVAL_MS / 2) / FRAME_INTERVAL_MS - 1;
                    if missing > MAX_GAP_FILL_FRAMES {
                        return Err(AppError::Validation(format!(
                            "FIFA tracking gap of {missing} frames exceeds the \
                             {MAX_GAP_FILL_FRAMES} frame limit"
                        )));
                    }
                    for filled in 1..=missing {
                        let fill_t = previous_t + filled * FRAME_INTERVAL_MS;
                        let gap_fill = ProviderFrameSample {
                            frame_id: stats.frame_count + batch.len() as i64,
                            provider_frame_id: fill_t.to_string(),
                            timestamp_ms: fill_t - first_t,
                            absolute_timestamp_ms: Some(head.clock_zero_utc_ms + fill_t),
                            period_id,
                            period_time_ms: fill_t - clock.start_t,
                            ball_status: None,
                            ball_possession: None,
                            is_gap_fill: true,
                            players: Vec::new(),
                            ball: None,
                        };
                        push_tracking_frame(gap_fill, &mut batch, &mut stats, &mut append_batch)?;
                    }
                }
            }
            previous = Some((period_id, t));
            let frame = tracking_frame(
                sample,
                FrameClock {
                    frame_id: stats.frame_count + batch.len() as i64,
                    t,
                    first_t,
                    period_id,
                    clock,
                    clock_zero_utc_ms: head.clock_zero_utc_ms,
                },
                &metadata,
                &jerseys,
            );
            push_tracking_frame(frame, &mut batch, &mut stats, &mut append_batch)?;
        }
    }
    if !batch.is_empty() {
        update_stats(&mut stats, &batch);
        append_batch(&batch)?;
    }
    if repeated > 0 {
        log::info!("FIFA tracking: {repeated} samples repeated an earlier one and were left out");
    }
    Ok(stats)
}

struct FrameClock {
    frame_id: i64,
    t: i64,
    first_t: i64,
    period_id: i32,
    clock: PeriodClock,
    clock_zero_utc_ms: i64,
}

fn tracking_frame(
    sample: &Sample,
    at: FrameClock,
    metadata: &MatchMetadata,
    jerseys: &HashMap<&str, i32>,
) -> ProviderFrameSample {
    let flip = at.clock.flip;
    let mut players = Vec::with_capacity(sample.enriched_model.len());
    let mut ball = None;
    let mut alive = None;
    let (mut home_attacking, mut away_attacking) = (false, false);
    for object in &sample.enriched_model {
        alive = alive.or(object.ball_alive);
        match object.position {
            Some(position @ (Position::Outfielder | Position::Goalkeeper)) => {
                let (Some(player_id), Some(team_id), Some(x), Some(y)) = (
                    object.player_id.as_ref().and_then(id_text),
                    object.team_id.as_ref().and_then(id_text),
                    object.x,
                    object.y,
                ) else {
                    continue;
                };
                if object.attacking == Some(true) {
                    home_attacking |= team_id == metadata.home_team_id;
                    away_attacking |= team_id == metadata.away_team_id;
                }
                let (x, y) = tracking_point(x, y, flip);
                players.push(ProviderPlayerSample {
                    jersey: jerseys
                        .get(player_id.as_str())
                        .copied()
                        .or(object.jersey_number),
                    player_id,
                    team_id,
                    is_goalkeeper: position == Position::Goalkeeper,
                    x,
                    y,
                });
            }
            Some(Position::Ball) if ball.is_none() => {
                if let (Some(x), Some(y)) = (object.x, object.y) {
                    let (x, y) = tracking_point(x, y, flip);
                    ball = Some(BallPosition {
                        x,
                        y,
                        z: object.z.map(|z_cm| z_cm / 100.0),
                    });
                }
            }
            _ => {}
        }
    }
    ProviderFrameSample {
        frame_id: at.frame_id,
        provider_frame_id: at.t.to_string(),
        timestamp_ms: at.t - at.first_t,
        absolute_timestamp_ms: Some(at.clock_zero_utc_ms + at.t),
        period_id: at.period_id,
        period_time_ms: at.t - at.clock.start_t,
        ball_status: alive.map(|alive| if alive { "alive" } else { "dead" }.to_string()),
        ball_possession: match (home_attacking, away_attacking) {
            (true, false) => Some("home".to_string()),
            (false, true) => Some("away".to_string()),
            _ => None,
        },
        is_gap_fill: false,
        players,
        ball,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{DuckDb, NewProviderDataset};
    use chrono::{SecondsFormat, Utc};
    use std::io::Write;
    use std::ops::Range;
    use tempfile::{tempdir, TempDir};
    use zip::write::SimpleFileOptions;

    /// Each period's start on the tracking clock `t`; the first sample follows
    /// 20 ms later, as in the sample delivery.
    const PERIOD_START_T: [i64; 2] = [1_000_000, 4_600_000];
    const SAMPLES_PER_PERIOD: i64 = 400;
    /// Samples missing from period 1: an 80 ms step, three frames to fill.
    const DROPPED: Range<i64> = 100..103;
    /// How far the event clock runs ahead of the tracking clock.
    const LATENCY_MS: i64 = 1_040;
    const MATCH_ID: i64 = 777;
    /// A foul's location lies this far from the fouler.
    const FOUL_OFFSET_CM: f64 = 150.0;

    #[derive(Clone, Copy)]
    struct Options {
        metadata_match_id: i64,
        period_one_home_direction: &'static str,
        period_one_phase_start: &'static str,
    }

    impl Default for Options {
        fn default() -> Self {
            Self {
                metadata_match_id: MATCH_ID,
                period_one_home_direction: "L2R",
                period_one_phase_start: "00:16:40",
            }
        }
    }

    struct Fixture {
        dir: TempDir,
        events: PathBuf,
        metadata: PathBuf,
        tracking: PathBuf,
    }

    fn clock_zero_utc_ms() -> i64 {
        parse_utc_ms("2026-05-02T19:00:00.000Z").unwrap() - PERIOD_START_T[0]
    }

    fn utc_text(t: i64) -> String {
        DateTime::<Utc>::from_timestamp_millis(clock_zero_utc_ms() + t)
            .unwrap()
            .to_rfc3339_opts(SecondsFormat::Millis, true)
    }

    fn period_start(period: i32) -> i64 {
        PERIOD_START_T[period as usize - 1]
    }

    /// The home runner (102), in centimetres from the corner at clock `t`:
    /// 5 m/s towards the away goal, which is +x in period 1 and -x in 2.
    fn runner_x_cm(period: i32, t: i64) -> f64 {
        let since = (t - period_start(period)) as f64;
        if period == 1 {
            3_000.0 + since / 2.0
        } else {
            7_500.0 - since / 2.0
        }
    }

    /// Where the other players stand all period, by id.
    fn standing_x_cm(period: i32, player: i64) -> f64 {
        let home_left = period == 1;
        match (player, home_left) {
            (101, true) | (201, false) => 500.0,
            (101, false) | (201, true) => 10_000.0,
            (202, true) => 7_500.0,
            _ => 3_000.0,
        }
    }

    fn sample_t(period: i32, k: i64) -> i64 {
        period_start(period) + 20 + 20 * k
    }

    fn sample(period: i32, k: i64) -> Value {
        let t = sample_t(period, k);
        // Nobody attacks in sample 5; the ball is dead every 50th sample and
        // missing in sample 7. The frame counter never moves.
        let home_attacking = k != 5;
        let object = |player: Value, team: Value, position: &str, x: f64, attacking: Value| {
            json!({
                "t": t, "frameCount": 7, "halfId": period, "playerId": player,
                "teamId": team, "jerseyNumber": 99, "position": position,
                "x": x, "y": 3_400, "z": 50, "attacking": attacking,
                "ballAlive": k % 50 != 49
            })
        };
        let mut objects = vec![
            object(
                json!(101),
                json!(10),
                "Goalkeeper",
                standing_x_cm(period, 101),
                json!(home_attacking),
            ),
            object(
                json!(102),
                json!(10),
                "Outfielder",
                runner_x_cm(period, t),
                json!(home_attacking),
            ),
            object(
                json!(201),
                json!(20),
                "Goalkeeper",
                standing_x_cm(period, 201),
                json!(false),
            ),
            object(
                json!(202),
                json!(20),
                "Outfielder",
                standing_x_cm(period, 202),
                json!(false),
            ),
            object(json!(9001), Value::Null, "REF", 5_000.0, Value::Null),
        ];
        if k != 7 {
            objects.push(object(
                Value::Null,
                Value::Null,
                "BALL",
                runner_x_cm(period, t),
                Value::Null,
            ));
        }
        json!({"details": {"ballTracked": true}, "enrichedModel": objects})
    }

    /// A tracking document in the delivery's key order, with `samples` after
    /// the header; `sorted_keys` puts `samples` before `segments` and `time`.
    fn document(period: i32, samples: Range<i64>, options: Options, sorted_keys: bool) -> String {
        document_of(&[(period, samples)], options, sorted_keys)
    }

    /// A tracking document holding each part's samples in turn, so a period
    /// can begin inside it; its header is the first part's period's.
    fn document_of(parts: &[(i32, Range<i64>)], options: Options, sorted_keys: bool) -> String {
        let period = parts[0].0;
        let samples = parts
            .iter()
            .flat_map(|(period, samples)| {
                samples
                    .clone()
                    .filter(|k| *period != 1 || !DROPPED.contains(k))
                    .map(|k| sample(*period, k))
            })
            .collect::<Vec<_>>();
        let first_t = samples[0]["enrichedModel"][0]["t"].as_i64().unwrap();
        let start = period_start(period);
        let (home, away) = match (period, options.period_one_home_direction) {
            (1, direction) => (direction, if direction == "L2R" { "R2L" } else { "L2R" }),
            _ => ("R2L", "L2R"),
        };
        let parts = [
            ("uuid", json!("fixture")),
            (
                "time",
                json!({"frameTimeUtc": utc_text(first_t), "offset": "+00:00"}),
            ),
            (
                "segments",
                json!([{"segment": period, "startTimeUTC": utc_text(start),
                        "endTimeUTC": utc_text(start + 2_700_000)}]),
            ),
            (
                "details",
                json!({"match": {"id": {"fifaId": MATCH_ID}}, "team": [
                    {"id": {"fifaId": 10}, "home": true, "playDirection": home},
                    {"id": {"fifaId": 20}, "home": false, "playDirection": away}]}),
            ),
            ("samples", Value::Array(samples)),
            ("message", Value::Null),
        ];
        if sorted_keys {
            Value::Object(parts.into_iter().map(|(k, v)| (k.to_string(), v)).collect()).to_string()
        } else {
            let fields = parts
                .iter()
                .map(|(key, value)| format!("\"{key}\":{value}"))
                .collect::<Vec<_>>();
            format!("{{{}}}", fields.join(","))
        }
    }

    fn event(id: i64, name: &str, period: i32, true_t: i64, player: i64) -> Map<String, Value> {
        let team = if player < 200 { 10 } else { 20 };
        let x_cm = if player == 102 {
            runner_x_cm(period, true_t)
        } else {
            standing_x_cm(period, player)
        };
        let fields = json!({
            "event_id": id, "match_id": MATCH_ID, "event": name,
            "event_type": "fixture_type", "category": "fixture_category",
            "match_run_time_in_ms": true_t + LATENCY_MS, "half_time": period,
            "team_id": team, "from_player_id": player, "to_player_id": null,
            "x": x_cm / 10_500.0, "y": 0.5, "x_mirrored": 0.5, "y_mirrored": 0.5,
            "pressure": null, "game_state": "drawing", "event_order": id
        });
        fields.as_object().unwrap().clone()
    }

    /// Period 1's special events, `true` times on the tracking clock.
    fn special_events() -> Vec<Map<String, Value>> {
        let at = |seconds: f64| PERIOD_START_T[0] + (seconds * 1_000.0) as i64;
        let with = |mut fields: Map<String, Value>, extra: Value| {
            fields.extend(extra.as_object().unwrap().clone());
            fields
        };
        let take_on_t = at(3.31);
        vec![
            event(1, "kickoff", 1, PERIOD_START_T[0] - 20, 102),
            with(
                event(200, "cross", 1, at(3.05), 102),
                json!({"outcome": "possession_incomplete"}),
            ),
            with(
                event(201, "throwin", 1, at(3.11), 102),
                json!({"outcome": "teammate_reception", "to_player_id": 101}),
            ),
            with(
                event(202, "interception", 1, at(3.17), 202),
                json!({"outcome": "possession_won"}),
            ),
            with(
                event(203, "ball_progression", 1, take_on_t, 102),
                json!({"style": "take_on_1v1", "outcome": "opposition_beaten",
                       "x": 0.9, "y": 0.1,
                       "x_location_start": runner_x_cm(1, take_on_t) / 10_500.0,
                       "y_location_start": 0.5,
                       "x_location_end": 0.9, "y_location_end": 0.1}),
            ),
            with(
                event(204, "ball_progression", 1, at(3.37), 102),
                json!({"style": "step_in_opposed"}),
            ),
            with(
                event(205, "ball_progression", 1, at(3.41), 102),
                json!({"style": "other_style"}),
            ),
            with(
                event(206, "possession_outcome", 1, at(3.43), 102),
                json!({"outcome": "possession_complete"}),
            ),
            with(
                event(207, "foul_against", 1, at(4.03), 202),
                json!({"outcome": "possession_out_of_play_lost",
                       "x": (standing_x_cm(1, 202) + FOUL_OFFSET_CM) / 10_500.0}),
            ),
            event(208, "foul_for", 1, at(4.33), 102),
            with(
                event(209, "attempt_at_goal", 1, at(5.01), 102),
                json!({"outcome": "on_target"}),
            ),
            event(210, "goal", 1, at(5.71), 102),
            with(
                event(211, "attempt_at_goal", 1, at(6.01), 202),
                json!({"outcome": "on_target"}),
            ),
            event(212, "pressing", 1, at(6.07), 202),
            event(213, "duel", 1, at(6.13), 202),
        ]
    }

    fn all_events() -> Vec<Map<String, Value>> {
        let mut events = special_events();
        for period in [1, 2] {
            for k in 0..60 {
                let true_t = period_start(period) + 2_000 + 100 * k;
                let mut pass = event(1_000 * i64::from(period) + k, "pass", period, true_t, 102);
                pass.insert("to_player_id".to_string(), json!(101));
                pass.insert(
                    "outcome".to_string(),
                    json!(if k % 2 == 0 {
                        "possession_complete"
                    } else {
                        "possession_incomplete"
                    }),
                );
                events.push(pass);
            }
        }
        events.sort_by_key(|fields| fields["match_run_time_in_ms"].as_i64());
        events
    }

    fn metadata(options: Options) -> Value {
        json!({
            "match_id": options.metadata_match_id,
            "home_team_id": 10, "away_team_id": 20,
            "home_team_name": "Home Fixture", "away_team_name": "Away Fixture",
            "home_team_players": [
                {"player_id": 101, "player_name": "Home Keeper", "player_shirt_number": 1},
                {"player_id": 102, "player_name": "Home Runner", "player_shirt_number": 7}],
            "away_team_players": [
                {"player_id": 201, "player_name": "Away Keeper", "player_shirt_number": 1},
                {"player_id": 202, "player_name": "Away Player", "player_shirt_number": 9}],
            "phases": [
                {"phase_id": 1, "phase_start": options.period_one_phase_start, "phase_end": "01:01:40"},
                {"phase_id": 2, "phase_start": "01:16:40", "phase_end": "02:01:40"}],
            "kickoff_utc": "2026-05-02T18:57:20.000Z"
        })
    }

    fn write_zip(path: &Path, members: &[(&str, String)]) {
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        for (name, text) in members {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }

    /// A delivery folder: the video at the top; events, metadata and
    /// tracking in subfolders beside a coded timeline and a CSV; and a second
    /// tracking zip two levels down, which detection must not see.
    fn write_fixture(options: Options) -> Fixture {
        let dir = tempdir().unwrap();
        let root = dir.path();
        for folder in ["events", "meta", "track", "deep/deeper"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        // Bytes that pass the UTF-16 shape test.
        fs::write(root.join("match.mp4"), [0x00, 0x41].repeat(4_096)).unwrap();
        let events = root.join("events/events.json");
        let lines = all_events()
            .into_iter()
            .map(|fields| Value::Object(fields).to_string() + "\n")
            .collect::<String>();
        fs::write(&events, lines).unwrap();
        fs::write(root.join("events/timeline.json"), r#"{"clips": [1, 2, 3]}"#).unwrap();
        let metadata_path = root.join("meta/meta.json");
        fs::write(
            &metadata_path,
            serde_json::to_vec_pretty(&metadata(options)).unwrap(),
        )
        .unwrap();
        fs::write(root.join("meta/physical.csv"), "player,distance\n1,2\n").unwrap();
        // Zip order is not time order, and one document has another key order.
        let tracking = root.join("track/tracking.zip");
        write_zip(
            &tracking,
            &[
                ("match_1.enriched", document(1, 200..400, options, false)),
                (
                    "match_10.enriched",
                    document(2, 0..SAMPLES_PER_PERIOD, options, true),
                ),
                ("match_2.enriched", document(1, 0..200, options, false)),
            ],
        );
        fs::copy(&tracking, root.join("deep/deeper/tracking.zip")).unwrap();
        Fixture {
            dir,
            events,
            metadata: metadata_path,
            tracking,
        }
    }

    fn stream(bundle: &DetectedProviderBundle) -> (Vec<ProviderFrameSample>, TrackingStreamStats) {
        let mut frames = Vec::new();
        let stats = stream_tracking(bundle, |batch| {
            frames.extend_from_slice(batch);
            Ok(())
        })
        .unwrap();
        (frames, stats)
    }

    #[test]
    fn a_dropped_delivery_folder_is_found_in_its_subfolders() {
        let fixture = write_fixture(Options::default());
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();
        assert_eq!(bundle.kind, ProviderBundleKind::Fifa);
        assert_eq!(
            bundle.files,
            vec![
                fixture.events.clone(),
                fixture.metadata.clone(),
                fixture.tracking.clone()
            ]
        );
        let preflight = &bundle.preflight;
        assert_eq!(preflight.match_id.as_deref(), Some("777"));
        assert_eq!(preflight.home_team.as_deref(), Some("Home Fixture"));
        assert_eq!(preflight.away_team.as_deref(), Some("Away Fixture"));
        assert_eq!(preflight.match_date.as_deref(), Some("2026-05-02"));
        assert_eq!(preflight.frame_rate, NOMINAL_FRAME_RATE);
        assert!(preflight.timelines.is_empty());
    }

    #[test]
    fn coded_timelines_beside_the_events_are_listed_but_not_bundled() {
        let fixture = write_fixture(Options::default());
        let folder = fixture.events.parent().unwrap();
        let timeline = |attributes: usize| {
            let attributes = (0..attributes)
                .map(|index| json!({ "category": format!("A{index}"), "name": "x" }))
                .collect::<Vec<_>>();
            json!({ "row_count": 2, "rows": [
                { "row_name": "AAA_PRESS", "clips": [{ "time_start": 1.0, "time_end": 9.0 }] },
                // Number and a name word of the home roster: AAA is the home team.
                { "row_name": "AAA_7 H. Runner", "clips": [{ "time_start": 1.0, "time_end": 9.0,
                    "qualifiers": { "qualifiers_array": [
                        { "category": "PASS", "name": "Done", "time": 4.0,
                          "qualifier_attributes": attributes }
                    ] } }] }
            ] })
            .to_string()
        };
        fs::write(folder.join("full timeline.json"), timeline(5)).unwrap();
        fs::write(folder.join("lite timeline.json"), timeline(1)).unwrap();
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();
        assert_eq!(
            bundle.files,
            vec![
                fixture.events.clone(),
                fixture.metadata.clone(),
                fixture.tracking.clone()
            ]
        );
        let mut timelines = bundle
            .preflight
            .timelines
            .iter()
            .map(|summary| {
                (
                    summary.name.as_str(),
                    summary.attribute_count,
                    summary.clip_count,
                )
            })
            .collect::<Vec<_>>();
        timelines.sort();
        assert_eq!(
            timelines,
            vec![("full timeline.json", 5, 2), ("lite timeline.json", 1, 2)]
        );
        assert_eq!(
            bundle.preflight.timelines[0].teams,
            vec![crate::models::FifaTimelineTeam {
                code: "AAA".into(),
                side: Some(TeamSide::Home),
            }]
        );
    }

    #[test]
    fn picked_files_are_a_bundle_and_a_missing_one_is_named() {
        let fixture = write_fixture(Options::default());
        let picked = [
            fixture.tracking.clone(),
            fixture.metadata.clone(),
            fixture.events.clone(),
        ];
        let bundle = detect_provider_bundle(&picked).unwrap();
        assert_eq!(bundle.kind, ProviderBundleKind::Fifa);
        let error = detect_provider_bundle(&picked[..2])
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("missing the event JSON Lines file"),
            "{error}"
        );
    }

    #[test]
    fn files_of_another_match_are_rejected() {
        let fixture = write_fixture(Options {
            metadata_match_id: 778,
            ..Options::default()
        });
        let error = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap_err();
        assert!(matches!(error, AppError::Validation(_)), "{error}");
        assert!(error.to_string().contains("778"));
    }

    #[test]
    fn a_folder_that_is_a_bundle_on_its_own_ignores_its_subfolders() {
        let fixture = write_fixture(Options::default());
        let csv = fixture.dir.path().join("tracking-25fps.csv");
        fs::write(&csv, "frame,home_1_x,home_1_y\n0,0,0\n1,1,1\n").unwrap();
        fs::remove_file(fixture.dir.path().join("match.mp4")).unwrap();
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();
        assert_eq!(bundle.kind, ProviderBundleKind::CanonicalCsv);
        assert_eq!(bundle.files, vec![csv]);
    }

    #[test]
    fn only_an_xml_file_is_read_as_match_xml() {
        let dir = tempdir().unwrap();
        let xml = r#"<Match IdMatch="1"><Events/></Match>"#;
        let bytes = xml
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>();
        let video = dir.path().join("match.mp4");
        let match_xml = dir.path().join("match.xml");
        fs::write(&video, &bytes).unwrap();
        fs::write(&match_xml, &bytes).unwrap();
        assert!(!is_utf16_match_xml(&video));
        assert!(is_utf16_match_xml(&match_xml));
    }

    #[test]
    fn metadata_holds_rosters_periods_and_mirrored_transforms() {
        let fixture = write_fixture(Options::default());
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();
        let metadata = parse_metadata(&bundle).unwrap();
        assert!(metadata.warnings.is_empty(), "{:?}", metadata.warnings);
        let keepers = metadata
            .players
            .iter()
            .filter(|player| player.is_goalkeeper)
            .map(|player| player.player_id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(keepers, ["101", "201"]);
        assert!(metadata
            .roster
            .iter()
            .all(|entry| entry.source_system == "fifa"));
        let starts = metadata
            .periods
            .iter()
            .map(|period| {
                (
                    period.period_id,
                    period.start_absolute_timestamp_ms,
                    period.end_period_time_ms,
                )
            })
            .collect::<Vec<_>>();
        let zero = clock_zero_utc_ms();
        assert_eq!(
            starts,
            [
                (1, Some(zero + PERIOD_START_T[0]), Some(2_700_000)),
                (2, Some(zero + PERIOD_START_T[1]), Some(2_700_000)),
            ]
        );
        let scale = |transform_id: &str| {
            let transform = metadata
                .transforms
                .iter()
                .find(|transform| transform.transform_id == transform_id)
                .unwrap();
            let json = serde_json::from_str::<Value>(&transform.source_to_canonical_json).unwrap();
            json["x"]["scale"].as_f64().unwrap()
        };
        assert_eq!(scale("fifa-events-period-1"), 105.0);
        assert_eq!(scale("fifa-tracking-period-1"), 0.01);
        assert_eq!(scale("fifa-events-period-2"), -105.0);
        assert_eq!(scale("fifa-tracking-period-2"), -0.01);
    }

    #[test]
    fn a_stated_direction_or_phase_start_that_disagrees_is_a_warning() {
        let fixture = write_fixture(Options {
            period_one_home_direction: "R2L",
            period_one_phase_start: "00:10:00",
            ..Options::default()
        });
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();
        let metadata = parse_metadata(&bundle).unwrap();
        assert_eq!(metadata.warnings.len(), 2, "{:?}", metadata.warnings);
        assert!(metadata.warnings[0].contains("direction in period 1"));
        assert!(metadata.warnings[1].contains("period 1 -400.0 s"));
        // The positions still decide: period 1 is not mirrored.
        assert!(metadata
            .transforms
            .iter()
            .any(
                |transform| transform.transform_id == "fifa-tracking-period-1"
                    && transform
                        .source_to_canonical_json
                        .contains("\"scale\":0.01")
            ));
    }

    #[test]
    fn tracking_streams_in_clock_order_in_metres() {
        let fixture = write_fixture(Options::default());
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();
        let (frames, stats) = stream(&bundle);
        assert_eq!(stats.frame_count, 2 * SAMPLES_PER_PERIOD);
        assert_eq!(stats.gap_filled_frames, DROPPED.end - DROPPED.start);
        assert!(frames
            .iter()
            .enumerate()
            .all(|(index, frame)| frame.frame_id == index as i64));
        assert!(frames
            .windows(2)
            .all(|pair| pair[0].timestamp_ms < pair[1].timestamp_ms));

        let first = &frames[0];
        assert_eq!(first.provider_frame_id, sample_t(1, 0).to_string());
        assert_eq!(first.period_time_ms, 20);
        assert_eq!(first.timestamp_ms, 0);
        assert_eq!(
            first.absolute_timestamp_ms,
            Some(clock_zero_utc_ms() + sample_t(1, 0))
        );
        assert_eq!(first.ball_status.as_deref(), Some("alive"));
        assert_eq!(first.ball_possession.as_deref(), Some("home"));
        assert_eq!(first.players.len(), 4, "the referee is left out");
        let runner = first
            .players
            .iter()
            .find(|player| player.player_id == "102")
            .unwrap();
        assert_eq!(runner.jersey, Some(7), "the roster's shirt number wins");
        assert!(!runner.is_goalkeeper);
        assert!((runner.x - (runner_x_cm(1, sample_t(1, 0)) / 100.0 - 52.5)).abs() < 1e-9);
        assert!((runner.y - 0.0).abs() < 1e-9);
        let ball = first.ball.as_ref().unwrap();
        assert_eq!(ball.z, Some(0.5));
        assert!(first
            .players
            .iter()
            .filter(|player| player.is_goalkeeper)
            .map(|player| player.player_id.as_str())
            .eq(["101", "201"]));

        assert_eq!(frames[5].ball_possession, None, "nobody attacks");
        assert!(frames[7].ball.is_none(), "no ball object");
        assert_eq!(frames[49].ball_status.as_deref(), Some("dead"));
        let gap = &frames[DROPPED.start as usize..DROPPED.end as usize];
        assert!(gap
            .iter()
            .all(|frame| frame.is_gap_fill && frame.players.is_empty()));
        assert_eq!(
            gap[0].provider_frame_id,
            sample_t(1, DROPPED.start).to_string()
        );

        let second_half = frames.iter().find(|frame| frame.period_id == 2).unwrap();
        assert_eq!(second_half.period_time_ms, 20);
        let runner = second_half
            .players
            .iter()
            .find(|player| player.player_id == "102")
            .unwrap();
        let source_x = runner_x_cm(2, sample_t(2, 0)) / 100.0 - 52.5;
        assert!((runner.x + source_x).abs() < 1e-9, "period 2 is mirrored");
    }

    #[test]
    fn events_map_to_canonical_types_with_their_details() {
        let fixture = write_fixture(Options::default());
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();
        let events = parse_events(&bundle).unwrap();
        assert_eq!(events.raw.len(), all_events().len());
        assert_eq!(
            events.unmapped_types,
            [
                "ball_progression (other_style)",
                "foul_for",
                "goal",
                "possession_outcome"
            ]
        );
        let by_source = |source_event_id: &str| {
            events
                .canonical
                .iter()
                .find(|event| event.source_event_id == source_event_id)
                .unwrap()
        };
        let kinds = |source_event_id: &str| {
            let event = by_source(source_event_id);
            (
                event.event_type.as_str(),
                event.subtype.as_deref(),
                event.outcome,
            )
        };
        assert_eq!(kinds("200"), ("pass", Some("cross"), Some(false)));
        assert_eq!(kinds("201"), ("pass", Some("throw_in"), Some(true)));
        assert_eq!(kinds("202"), ("recovery", Some("interception"), Some(true)));
        assert_eq!(kinds("203"), ("dribble", None, Some(true)));
        assert_eq!(kinds("204"), ("carry", None, None));
        assert_eq!(kinds("207"), ("foul", None, Some(false)));
        assert_eq!(kinds("209"), ("shot", None, Some(true)));
        assert_eq!(kinds("211"), ("shot", None, Some(false)));
        assert_eq!(kinds("212"), ("pressure", Some("pressing"), None));
        assert_eq!(kinds("213"), ("duel", Some("ground"), None));
        assert_eq!(kinds("1"), ("kick_off", None, None));

        let throw_in = by_source("201");
        assert_eq!(throw_in.receiver_id.as_deref(), Some("101"));
        assert_eq!(throw_in.period_time_ms, 3_110 + LATENCY_MS);
        assert_eq!(by_source("207").opponent_id.as_deref(), Some("102"));
        // A take-on starts at its start location, not at `x`/`y`.
        let take_on = by_source("203");
        let take_on_x = runner_x_cm(1, PERIOD_START_T[0] + 3_310) / 100.0 - 52.5;
        assert!((take_on.start_x.unwrap() - take_on_x).abs() < 1e-9);
        assert!((take_on.end_x.unwrap() - (0.9 * 105.0 - 52.5)).abs() < 1e-9);
        let facets = serde_json::from_str::<Value>(&by_source("200").facets_json).unwrap();
        assert_eq!(
            facets,
            json!({"category": "fixture_category", "event_type": "fixture_type",
                   "game_state": "drawing", "outcome": "possession_incomplete"})
        );
        // Period 2 is mirrored.
        let pass = by_source("2000");
        let source_x = runner_x_cm(2, PERIOD_START_T[1] + 2_000) / 100.0 - 52.5;
        assert!((pass.start_x.unwrap() + source_x).abs() < 1e-9);
    }

    #[test]
    fn events_link_to_frames_after_their_latency_is_measured() {
        let fixture = write_fixture(Options::default());
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();
        let metadata = parse_metadata(&bundle).unwrap();
        let events = parse_events(&bundle).unwrap();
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
        stream_tracking(&bundle, |batch| {
            database.append_provider_frames("project", "dataset", batch)
        })
        .unwrap();

        let warnings = database
            .synchronize_fifa_events_by_latency("project", "dataset")
            .unwrap();
        assert_eq!(warnings.len(), 1, "{warnings:?}");
        assert!(warnings[0].contains("FIFA foul events"), "{warnings:?}");

        let links = database
            .with_conn(|conn| {
                let mut statement = conn
                    .prepare(
                        "SELECT source_event_id, event_type, frame_id, sync_offset_ms,
                                sync_method, sync_confidence
                           FROM provider_events
                          WHERE project_id = 'project' AND dataset_id = 'dataset'",
                    )
                    .unwrap();
                let rows = statement
                    .query_map([], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, Option<i64>>(2)?,
                            row.get::<_, Option<i64>>(3)?,
                            row.get::<_, Option<String>>(4)?,
                            row.get::<_, Option<f64>>(5)?,
                        ))
                    })
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap();
                Ok(rows)
            })
            .unwrap();
        assert_eq!(links.len(), events.canonical.len());
        assert!(links
            .iter()
            .all(|link| link.2.is_some() && link.4.as_deref() == Some("fifa_latency_v1")));
        let passes = links
            .iter()
            .filter(|link| link.1 == "pass" && link.0.len() == 4)
            .collect::<Vec<_>>();
        assert_eq!(passes.len(), 120);
        assert!(passes
            .iter()
            .all(|link| link.3 == Some(-LATENCY_MS) && link.5.is_some_and(|c| c > 1.0 - 1e-9)));
        let link =
            |source_event_id: &str| links.iter().find(|link| link.0 == source_event_id).unwrap();
        // The kick-off, 20 ms before the period's first frame once corrected,
        // links to that frame.
        let kickoff = link("1");
        assert_eq!((kickoff.2, kickoff.3), (Some(0), Some(-1_000)));
        assert!((kickoff.5.unwrap() - 0.9).abs() < 1e-9);
        let foul = link("207");
        let expected = 1.0 - FOUL_OFFSET_CM / 100.0 / 2.0;
        assert!((foul.5.unwrap() - expected).abs() < 1e-9);

        // The export: the detail columns, a UTC clock, and the new types in
        // `databallpro_event` only.
        let exports = tempdir().unwrap();
        let materialized = crate::provider_export::materialize_provider_csvs(
            &database,
            exports.path(),
            "project",
            "dataset",
        )
        .unwrap();
        let mut event_file = csv::Reader::from_path(&materialized.files[1].path).unwrap();
        let headers = event_file.headers().unwrap().clone();
        for column in ["opponent_id", "receiver_id", "facets_json"] {
            assert!(headers.iter().any(|header| header == column), "{column}");
        }
        let manifest =
            serde_json::from_slice::<Value>(&fs::read(&materialized.manifest_path).unwrap())
                .unwrap();
        assert_eq!(manifest["datetime_reference"], "utc");
        assert_eq!(
            manifest["synchronization_methods"][0]["method"],
            "fifa_latency_v1"
        );
        let mut tracking_file = csv::Reader::from_path(&materialized.files[0].path).unwrap();
        let headers = tracking_file.headers().unwrap().clone();
        let column = |name: &str| headers.iter().position(|header| header == name).unwrap();
        let (databallpy, databallpro) = (column("databallpy_event"), column("databallpro_event"));
        let mut extended = BTreeSet::new();
        for record in tracking_file.records() {
            let record = record.unwrap();
            assert!(record[databallpy]
                .split(';')
                .all(|event| event.is_empty() || ["pass", "shot", "dribble"].contains(&event)));
            extended.extend(record[databallpro].split(';').map(str::to_string));
        }
        for event_type in ["foul", "kick_off", "pressure", "duel", "recovery"] {
            assert!(extended.contains(event_type), "{event_type}");
        }
    }

    #[test]
    fn a_period_that_kicks_off_inside_a_document_starts_at_its_kick_off() {
        let fixture = write_fixture(Options::default());
        let options = Options::default();
        let without_segments = |text: String| {
            let mut document = serde_json::from_str::<Value>(&text).unwrap();
            document.as_object_mut().unwrap().remove("segments");
            document
        };
        // Period 2 kicks off inside the document that ends period 1. The next
        // document opens mid-play with the home keeper far up the other half,
        // so its first sample would decide the direction wrongly.
        let mut mid_play = without_segments(document(2, 50..SAMPLES_PER_PERIOD, options, false));
        mid_play["samples"][0]["enrichedModel"][0]["x"] = json!(500.0);
        write_zip(
            &fixture.tracking,
            &[
                (
                    "match_1.enriched",
                    without_segments(document(1, 0..200, options, false)).to_string(),
                ),
                (
                    "match_2.enriched",
                    without_segments(document_of(
                        &[(1, 200..SAMPLES_PER_PERIOD), (2, 0..50)],
                        options,
                        false,
                    ))
                    .to_string(),
                ),
                ("match_3.enriched", mid_play.to_string()),
            ],
        );
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();

        let metadata = parse_metadata(&bundle).unwrap();
        assert!(metadata.warnings.is_empty(), "{:?}", metadata.warnings);
        let period_two = metadata
            .periods
            .iter()
            .find(|period| period.period_id == 2)
            .unwrap();
        assert_eq!(
            period_two.start_provider_frame_id,
            Some(sample_t(2, 0).to_string())
        );
        assert!(metadata
            .transforms
            .iter()
            .any(
                |transform| transform.transform_id == "fifa-tracking-period-2"
                    && transform
                        .source_to_canonical_json
                        .contains("\"scale\":-0.01")
            ));

        let (frames, stats) = stream(&bundle);
        assert_eq!(stats.frame_count, 2 * SAMPLES_PER_PERIOD);
        assert!(frames.iter().all(|frame| frame.period_time_ms >= 0));
        let kick_off = frames.iter().find(|frame| frame.period_id == 2).unwrap();
        assert_eq!(kick_off.provider_frame_id, sample_t(2, 0).to_string());
        assert_eq!(kick_off.period_time_ms, 0);
    }

    #[test]
    fn samples_already_streamed_are_left_out_and_a_step_back_is_refused() {
        let fixture = write_fixture(Options::default());
        let options = Options::default();
        let mut twice =
            serde_json::from_str::<Value>(&document(2, 0..SAMPLES_PER_PERIOD, options, true))
                .unwrap();
        let samples = twice["samples"].as_array_mut().unwrap();
        let repeated = samples[10].clone();
        samples.insert(10, repeated);
        // A copy of the end of one document and the start of the next, a
        // sample sent twice, and the attribute file a macOS re-zip adds.
        write_zip(
            &fixture.tracking,
            &[
                ("match_1.enriched", document(1, 0..200, options, false)),
                (
                    "match_1_copy.enriched",
                    document(1, 150..250, options, false),
                ),
                (
                    "match_2.enriched",
                    document(1, 200..SAMPLES_PER_PERIOD, options, false),
                ),
                ("match_10.enriched", twice.to_string()),
                (
                    "__MACOSX/track/._match_1.enriched",
                    "\u{0}\u{5}\u{16}\u{7}Mac OS X".to_string(),
                ),
            ],
        );
        let bundle = detect_provider_bundle(&[fixture.dir.path().to_path_buf()]).unwrap();
        let (frames, stats) = stream(&bundle);
        assert_eq!(stats.frame_count, 2 * SAMPLES_PER_PERIOD);
        assert_eq!(stats.gap_filled_frames, DROPPED.end - DROPPED.start);
        assert!(frames
            .windows(2)
            .all(|pair| pair[0].timestamp_ms < pair[1].timestamp_ms));

        let mut back =
            serde_json::from_str::<Value>(&document(2, 0..SAMPLES_PER_PERIOD, options, true))
                .unwrap();
        back["samples"].as_array_mut().unwrap().swap(20, 21);
        write_zip(
            &fixture.tracking,
            &[
                (
                    "match_1.enriched",
                    document(1, 0..SAMPLES_PER_PERIOD, options, false),
                ),
                ("match_10.enriched", back.to_string()),
            ],
        );
        let error = stream_tracking(&bundle, |_| Ok(())).unwrap_err();
        assert!(error.to_string().contains("steps back"), "{error}");
    }

    #[test]
    fn a_goal_counts_for_its_last_shot_and_loosely_written_numbers_still_read() {
        let lines = [
            json!({"event": "attempt_at_goal", "half_time": 1, "match_run_time_in_ms": 1_000,
                   "team_id": 10, "from_player_id": 102}),
            // The scored rebound.
            json!({"event": "attempt_at_goal", "half_time": 1, "match_run_time_in_ms": 2_000,
                   "team_id": 10, "from_player_id": 101}),
            json!({"event": "attempt_at_goal", "half_time": 1, "match_run_time_in_ms": 2_500,
                   "team_id": 20, "from_player_id": 202}),
            json!({"event": "goal", "half_time": 1, "match_run_time_in_ms": 3_000, "team_id": 10}),
            // Numbers as a float column or a text export writes them.
            json!({"event": "pass", "event_id": 7.0, "half_time": 1.0,
                   "match_run_time_in_ms": "4000", "team_id": 10.0,
                   "from_player_id": 102.0, "to_player_id": "101"}),
            // A tackle without a clock.
            json!({"event": "tackle", "half_time": 1, "team_id": 20, "from_player_id": 202}),
        ]
        .map(|line| (line.to_string(), line.as_object().unwrap().clone()));
        let lines = lines
            .iter()
            .map(|(payload, fields)| (payload.as_str(), fields.clone()))
            .collect::<Vec<_>>();
        let events = build_events(&lines, &HashMap::from([(1, (0, false))]));

        assert_eq!(events.raw.len(), 6);
        let by_source = |source_event_id: &str| {
            events
                .canonical
                .iter()
                .find(|event| event.source_event_id == source_event_id)
        };
        let outcome = |source_event_id: &str| by_source(source_event_id).unwrap().outcome;
        assert_eq!(outcome("0"), Some(false), "saved before the rebound");
        assert_eq!(outcome("1"), Some(true));
        assert_eq!(outcome("2"), Some(false));
        let pass = by_source("7").unwrap();
        assert_eq!((pass.period_id, pass.period_time_ms), (1, 4_000));
        assert_eq!(pass.team_id.as_deref(), Some("10"));
        assert_eq!(pass.player_id.as_deref(), Some("102"));
        assert_eq!(pass.receiver_id.as_deref(), Some("101"));
        assert!(by_source("5").is_none(), "no clock, no canonical event");
        assert_eq!(events.canonical.len(), 4);
    }

    #[test]
    fn events_and_tracking_put_a_spot_off_the_centre_line_in_one_place() {
        // A spot a quarter of the length and a tenth of the width from the
        // corner, as an event fraction and as tracked centimetres. Which side
        // of the screen positive y is on is for the check against video.
        for flip in [false, true] {
            let (event_x, event_y) = event_point(Some(0.25), Some(0.1), flip).unwrap();
            let (tracked_x, tracked_y) = tracking_point(2_625.0, 680.0, flip);
            assert!((event_x - tracked_x).abs() < 1e-9, "x, flip {flip}");
            assert!((event_y - tracked_y).abs() < 1e-9, "y, flip {flip}");
            let sign = if flip { -1.0 } else { 1.0 };
            assert!((tracked_y - sign * (6.8 - 34.0)).abs() < 1e-9);
        }
    }
}
