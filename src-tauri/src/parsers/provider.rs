use crate::error::{AppError, AppResult};
use crate::models::{
    BallPosition, CanonicalEventType, CanonicalProviderEvent, ProviderBundleKind,
    ProviderBundlePreflight, ProviderCoordinateTransform, ProviderFileSummary, ProviderFrameSample,
    ProviderIdentityCandidate, ProviderIdentityLink, ProviderIdentityResolution,
    ProviderPeriodMetadata, ProviderPlayerMetadata, ProviderPlayerSample, ProviderRosterEntry,
    ProviderTeamMetadata, RawProviderEvent, PROVIDER_NORMALIZATION_VERSION,
};
use chrono::{DateTime, NaiveDate};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;

const FRAME_BATCH_SIZE: usize = 1_000;
/// Upper bound on frames synthesized for a single tracking gap. Real feeds drop
/// seconds, not minutes; a larger jump means a corrupt frame counter or clock,
/// and materializing it would allocate an unbounded dataset from one bad line.
const MAX_GAP_FILL_FRAMES: i64 = 30_000;
/// Highest period a TGV feed may declare: 1-2 regulation, 3-4 extra time,
/// 5 penalties.
const MAX_TGV_PERIOD_ID: i32 = 5;
/// How far from the centre line a team's mean x must sit before it counts as
/// evidence of which way that team attacks.
const MIN_KICKOFF_HALF_MARGIN_M: f64 = 5.0;
/// How far from the halfway line an own goal must sit before its position is
/// treated as evidence of which goal it went into. A deflection near the centre
/// circle is not a real own-goal location and is left exactly as provided.
const OWN_GOAL_END_MARGIN_M: f64 = 5.0;
type EventAttributes = HashMap<String, String>;
type F24EventBuffer = (EventAttributes, Vec<EventAttributes>);

#[derive(Debug, Default)]
struct PreflightMetadata {
    match_id: Option<String>,
    home_team: Option<String>,
    away_team: Option<String>,
    match_date: Option<String>,
}

struct CanonicalSeed {
    ordinal: i64,
    source_event_id: String,
    event_type: CanonicalEventType,
    subtype: Option<String>,
    period_id: i32,
    period_time_ms: i64,
    team_id: Option<String>,
    player_id: Option<String>,
    start_x: Option<f64>,
    start_y: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct DetectedProviderBundle {
    pub kind: ProviderBundleKind,
    pub files: Vec<PathBuf>,
    pub csv: Option<PathBuf>,
    pub f24: Option<PathBuf>,
    pub f7: Option<PathBuf>,
    pub tracab_metadata: Option<PathBuf>,
    pub tracab_tracking: Option<PathBuf>,
    pub match_xml: Option<PathBuf>,
    pub tgv_tracking: Option<PathBuf>,
    pub preflight: ProviderBundlePreflight,
}

#[derive(Debug)]
pub struct ParsedProviderEvents {
    pub raw: Vec<RawProviderEvent>,
    pub canonical: Vec<CanonicalProviderEvent>,
    pub unmapped_types: Vec<String>,
}

#[derive(Debug, Default)]
pub struct ParsedProviderMetadata {
    pub teams: Vec<ProviderTeamMetadata>,
    pub players: Vec<ProviderPlayerMetadata>,
    pub periods: Vec<ProviderPeriodMetadata>,
    pub roster: Vec<ProviderRosterEntry>,
    pub identity_links: Vec<ProviderIdentityLink>,
    pub transforms: Vec<ProviderCoordinateTransform>,
}

#[derive(Debug, Default)]
pub struct TrackingStreamStats {
    pub frame_count: i64,
    pub player_rows: i64,
    pub ball_frames: i64,
    pub gap_filled_frames: i64,
}

#[derive(Debug, Default)]
struct TracabMetadata {
    match_id: Option<String>,
    frame_rate: f64,
    pitch_x: f64,
    pitch_y: f64,
    periods: Vec<(i32, i64, i64)>,
    home_team_id: Option<String>,
    away_team_id: Option<String>,
    home_by_jersey: HashMap<i32, String>,
    away_by_jersey: HashMap<i32, String>,
}

#[derive(Debug)]
struct F7RosterSeed {
    player_id: String,
    team_id: String,
    jersey: Option<i32>,
    position: Option<String>,
    status: Option<String>,
    active_from_period_id: Option<i32>,
    active_from_ms: Option<i64>,
    active_to_period_id: Option<i32>,
    active_to_ms: Option<i64>,
}

#[derive(Debug, Clone, Copy)]
struct PitchDimensions {
    length_m: f64,
    width_m: f64,
}

struct AffineTransformSpec<'a> {
    transform_id: String,
    domain: &'a str,
    period_id: Option<i32>,
    source_system: &'a str,
    source_units: &'a str,
    pitch: PitchDimensions,
    scale_x: f64,
    offset_x: f64,
    scale_y: f64,
    offset_y: f64,
    orientation_policy: &'a str,
    provenance: Value,
}

fn attr_map(start: &BytesStart<'_>) -> HashMap<String, String> {
    start
        .attributes()
        .flatten()
        .map(|attr| {
            (
                String::from_utf8_lossy(attr.key.as_ref()).into_owned(),
                String::from_utf8_lossy(attr.value.as_ref()).into_owned(),
            )
        })
        .collect()
}

fn read_xml_text(path: &Path) -> AppResult<String> {
    let bytes = fs::read(path)?;
    if bytes.starts_with(&[0xff, 0xfe]) {
        let words = bytes[2..]
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect::<Vec<_>>();
        return Ok(String::from_utf16_lossy(&words));
    }
    if bytes.starts_with(&[0xfe, 0xff]) {
        let words = bytes[2..]
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
            .collect::<Vec<_>>();
        return Ok(String::from_utf16_lossy(&words));
    }
    if bytes.len() >= 4
        && bytes
            .iter()
            .skip(1)
            .step_by(2)
            .take(64)
            .filter(|byte| **byte == 0)
            .count()
            > 24
    {
        let words = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect::<Vec<_>>();
        return Ok(String::from_utf16_lossy(&words));
    }
    if bytes.len() >= 4
        && bytes
            .iter()
            .step_by(2)
            .take(64)
            .filter(|byte| **byte == 0)
            .count()
            > 24
    {
        let words = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
            .collect::<Vec<_>>();
        return Ok(String::from_utf16_lossy(&words));
    }
    String::from_utf8(bytes).map_err(|e| AppError::ParseError(e.to_string()))
}

fn expand_paths(paths: &[PathBuf]) -> AppResult<Vec<PathBuf>> {
    let mut files = BTreeSet::new();
    for path in paths {
        if path.is_dir() {
            for entry in fs::read_dir(path)? {
                let entry = entry?;
                if entry.file_type()?.is_file() && entry.file_name() != ".DS_Store" {
                    files.insert(entry.path());
                }
            }
        } else if path.is_file() {
            files.insert(path.clone());
        }
    }
    if files.is_empty() {
        return Err(AppError::InvalidFormat(
            "No provider files were found in the selection".to_string(),
        ));
    }
    Ok(files.into_iter().collect())
}

fn file_prefix(path: &Path, limit: usize) -> AppResult<Vec<u8>> {
    let mut file = File::open(path)?;
    let mut bytes = vec![0; limit];
    let read = file.read(&mut bytes)?;
    bytes.truncate(read);
    Ok(bytes)
}

fn is_utf16_match_xml(path: &Path) -> bool {
    let Ok(bytes) = file_prefix(path, 4096) else {
        return false;
    };
    let has_utf16_shape = bytes.starts_with(&[0xff, 0xfe])
        || bytes.starts_with(&[0xfe, 0xff])
        || bytes
            .iter()
            .skip(1)
            .step_by(2)
            .take(64)
            .filter(|byte| **byte == 0)
            .count()
            > 24
        || bytes
            .iter()
            .step_by(2)
            .take(64)
            .filter(|byte| **byte == 0)
            .count()
            > 24;
    if !has_utf16_shape {
        return false;
    }
    read_xml_text(path)
        .map(|text| text.contains("<Match ") && text.contains("<Events"))
        .unwrap_or(false)
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct TgvCadence {
    kind: ProviderBundleKind,
    frame_rate: f64,
    interval_ms: i64,
}

fn parse_tgv_clock(line: &str) -> AppResult<(i64, i64, i32)> {
    let prefix = line.split(':').next().unwrap_or_default();
    let mut prefix_parts = prefix.split(';');
    let epoch = prefix_parts
        .next()
        .and_then(|value| value.parse::<i64>().ok())
        .ok_or_else(|| AppError::ParseError("Invalid TGV epoch".to_string()))?;
    let clock_fields = prefix_parts
        .next()
        .unwrap_or_default()
        .split(',')
        .collect::<Vec<_>>();
    let period_time_ms = clock_fields
        .first()
        .and_then(|value| value.parse::<i64>().ok())
        .ok_or_else(|| AppError::ParseError("Invalid TGV period clock".to_string()))?;
    let period_id = clock_fields
        .get(1)
        .and_then(|value| value.parse::<i32>().ok())
        .ok_or_else(|| AppError::ParseError("Invalid TGV period ID".to_string()))?;
    Ok((epoch, period_time_ms, period_id))
}

fn filename_tgv_interval_ms(path: &Path) -> AppResult<Option<i64>> {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let declares_10 = name.contains("10fps");
    let declares_25 = name.contains("25fps");
    match (declares_10, declares_25) {
        (true, true) => Err(AppError::Validation(format!(
            "TGV filename declares both 10 and 25 FPS: {}",
            path.display()
        ))),
        (true, false) => Ok(Some(100)),
        (false, true) => Ok(Some(40)),
        (false, false) => Ok(None),
    }
}

fn filename_tgv_match_id(path: &Path) -> Option<String> {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .split(|character: char| !character.is_ascii_digit())
        .rfind(|segment| segment.len() >= 6)
        .map(str::to_string)
}

fn probe_tgv_cadence(path: &Path) -> AppResult<TgvCadence> {
    let file = File::open(path)?;
    let mut previous = None;
    let mut measured_interval = None;
    let mut measured_samples = 0_usize;

    // A dropped frame shows up as a delta that is an exact multiple of the
    // cadence, so the probe keeps the smallest observed delta as the interval
    // and only rejects deltas that are not multiples of it.
    let mut deltas = Vec::new();
    for line in BufReader::new(file).lines().take(512) {
        let line = line?;
        let current = parse_tgv_clock(&line)?;
        if let Some((previous_epoch, previous_clock, previous_period)) = previous {
            if current.2 == previous_period {
                let epoch_delta = current.0 - previous_epoch;
                let clock_delta = current.1 - previous_clock;
                if epoch_delta <= 0 || clock_delta <= 0 || epoch_delta != clock_delta {
                    return Err(AppError::Validation(format!(
                        "TGV cadence probe mismatch: epoch delta {epoch_delta} ms, \
                         period-clock delta {clock_delta} ms"
                    )));
                }
                deltas.push(epoch_delta);
                measured_interval = Some(
                    measured_interval
                        .map_or(epoch_delta, |smallest: i64| smallest.min(epoch_delta)),
                );
                measured_samples += 1;
                if measured_samples >= 32 {
                    break;
                }
            }
        }
        previous = Some(current);
    }
    if let Some(interval) = measured_interval {
        if let Some(irregular) = deltas.iter().find(|delta| *delta % interval != 0) {
            return Err(AppError::Validation(format!(
                "TGV cadence probe found a {irregular} ms step that is not a multiple \
                 of the {interval} ms cadence"
            )));
        }
    }

    let interval_ms = measured_interval.ok_or_else(|| {
        AppError::Validation(
            "TGV cadence requires at least two consecutive frames in one period".to_string(),
        )
    })?;
    let cadence = match interval_ms {
        100 => TgvCadence {
            kind: ProviderBundleKind::OptaMatchTgv10,
            frame_rate: 10.0,
            interval_ms,
        },
        40 => TgvCadence {
            kind: ProviderBundleKind::OptaMatchTgv25,
            frame_rate: 25.0,
            interval_ms,
        },
        _ => {
            return Err(AppError::Validation(format!(
                "Unsupported TGV cadence {interval_ms} ms; expected 100 ms (10 Hz) or 40 ms (25 Hz)"
            )));
        }
    };
    if let Some(declared_interval) = filename_tgv_interval_ms(path)? {
        if declared_interval != cadence.interval_ms {
            return Err(AppError::Validation(format!(
                "TGV filename cadence is {} ms but measured clocks use {} ms",
                declared_interval, cadence.interval_ms
            )));
        }
    }
    Ok(cadence)
}

pub fn detect_provider_bundle(paths: &[PathBuf]) -> AppResult<DetectedProviderBundle> {
    let files = expand_paths(paths)?;
    let csvs = files
        .iter()
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("csv"))
        })
        .cloned()
        .collect::<Vec<_>>();
    if files.len() == 1 && csvs.len() == 1 {
        let csv = csvs[0].clone();
        let size = fs::metadata(&csv)?.len();
        let probe = crate::parsers::csv::probe_csv_preflight(&csv);
        return Ok(DetectedProviderBundle {
            kind: ProviderBundleKind::CanonicalCsv,
            files: files.clone(),
            csv: Some(csv.clone()),
            f24: None,
            f7: None,
            tracab_metadata: None,
            tracab_tracking: None,
            match_xml: None,
            tgv_tracking: None,
            preflight: ProviderBundlePreflight {
                kind: ProviderBundleKind::CanonicalCsv,
                match_id: None,
                home_team: None,
                away_team: None,
                match_date: None,
                frame_rate: probe.inferred_frame_rate.unwrap_or(0.0),
                files: vec![ProviderFileSummary {
                    name: csv
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    size_bytes: size,
                }],
                warnings: vec!["CSV import has no byte-complete upstream event bundle".to_string()],
                automatic_identity_matches: 0,
                identity_candidates: Vec::new(),
                csv_source_hint: probe.source_hint,
            },
        });
    }

    let lower_names = files
        .iter()
        .map(|path| {
            (
                path,
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_lowercase(),
            )
        })
        .collect::<Vec<_>>();
    let match_xml = files.iter().find(|path| is_utf16_match_xml(path)).cloned();
    let tgv_tracking = lower_names
        .iter()
        .find(|(_, name)| name.contains("tgv") && name.ends_with(".txt"))
        .map(|(path, _)| (*path).clone());
    if let (Some(match_xml), Some(tgv_tracking)) = (match_xml, tgv_tracking) {
        let metadata = parse_match_preflight(&match_xml)?;
        let cadence = probe_tgv_cadence(&tgv_tracking)?;
        if let (Some(xml_match_id), Some(tracking_match_id)) = (
            metadata.match_id.as_deref(),
            filename_tgv_match_id(&tgv_tracking).as_deref(),
        ) {
            if xml_match_id != tracking_match_id {
                return Err(AppError::Validation(format!(
                    "Match XML ID {xml_match_id} does not match TGV filename ID \
                     {tracking_match_id}"
                )));
            }
        }
        let selected = vec![match_xml.clone(), tgv_tracking.clone()];
        return Ok(DetectedProviderBundle {
            kind: cadence.kind,
            files: selected.clone(),
            csv: None,
            f24: None,
            f7: None,
            tracab_metadata: None,
            tracab_tracking: None,
            match_xml: Some(match_xml),
            tgv_tracking: Some(tgv_tracking),
            preflight: ProviderBundlePreflight {
                kind: cadence.kind,
                match_id: metadata.match_id,
                home_team: metadata.home_team,
                away_team: metadata.away_team,
                match_date: metadata.match_date,
                frame_rate: cadence.frame_rate,
                files: summarize_files(&selected)?,
                warnings: Vec::new(),
                automatic_identity_matches: 0,
                identity_candidates: Vec::new(),
                csv_source_hint: None,
            },
        });
    }

    let f24 = lower_names
        .iter()
        .find(|(_, name)| name.contains("f24") && name.ends_with(".xml"))
        .map(|(path, _)| (*path).clone());
    let f7 = lower_names
        .iter()
        .find(|(_, name)| name.contains("f7") && name.ends_with(".xml"))
        .map(|(path, _)| (*path).clone());
    let tracab_metadata = lower_names
        .iter()
        .find(|(_, name)| name.contains("metadata") && name.ends_with(".xml"))
        .map(|(path, _)| (*path).clone());
    let tracab_tracking = lower_names
        .iter()
        .find(|(_, name)| name.ends_with(".dat"))
        .map(|(path, _)| (*path).clone());
    if let (Some(f24), Some(f7), Some(tracab_metadata), Some(tracab_tracking)) =
        (f24, f7, tracab_metadata, tracab_tracking)
    {
        let metadata = parse_tracab_metadata(&tracab_metadata)?;
        let f24_meta = parse_f24_preflight(&f24)?;
        let f7_match_id = parse_f7_match_id(&f7)?;
        if metadata.match_id.is_some()
            && f24_meta.match_id.is_some()
            && metadata.match_id != f24_meta.match_id
        {
            return Err(AppError::Validation(format!(
                "F24 match ID {:?} does not match TRACAB match ID {:?}",
                f24_meta.match_id, metadata.match_id
            )));
        }
        if let (Some(f24_match_id), Some(f7_match_id)) = (&f24_meta.match_id, &f7_match_id) {
            if f24_match_id != f7_match_id {
                return Err(AppError::Validation(format!(
                    "F24 match ID {f24_match_id} does not match F7 match ID {f7_match_id}"
                )));
            }
        }
        let selected = vec![
            f24.clone(),
            f7.clone(),
            tracab_metadata.clone(),
            tracab_tracking.clone(),
        ];
        return Ok(DetectedProviderBundle {
            kind: ProviderBundleKind::OptaF24Tracab25,
            files: selected.clone(),
            csv: None,
            f24: Some(f24),
            f7: Some(f7),
            tracab_metadata: Some(tracab_metadata),
            tracab_tracking: Some(tracab_tracking),
            match_xml: None,
            tgv_tracking: None,
            preflight: ProviderBundlePreflight {
                kind: ProviderBundleKind::OptaF24Tracab25,
                match_id: metadata.match_id,
                home_team: f24_meta.home_team,
                away_team: f24_meta.away_team,
                match_date: f24_meta.match_date,
                frame_rate: metadata.frame_rate,
                files: summarize_files(&selected)?,
                warnings: Vec::new(),
                automatic_identity_matches: 0,
                identity_candidates: Vec::new(),
                csv_source_hint: None,
            },
        });
    }

    Err(AppError::InvalidFormat(
        "Selection is not a complete supported provider bundle".to_string(),
    ))
}

fn parse_f7_match_id(path: &Path) -> AppResult<Option<String>> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"SoccerDocument" =>
            {
                return Ok(attr_map(&event)
                    .get("uID")
                    .map(|value| value.trim_start_matches('f').to_string()));
            }
            Ok(Event::Eof) => return Ok(None),
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
}

fn summarize_files(files: &[PathBuf]) -> AppResult<Vec<ProviderFileSummary>> {
    files
        .iter()
        .map(|path| {
            Ok(ProviderFileSummary {
                name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                size_bytes: fs::metadata(path)?.len(),
            })
        })
        .collect()
}

fn parse_f24_preflight(path: &Path) -> AppResult<PreflightMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"Game" =>
            {
                let attrs = attr_map(&event);
                return Ok(PreflightMetadata {
                    match_id: attrs.get("id").cloned(),
                    home_team: attrs.get("home_team_name").cloned(),
                    away_team: attrs.get("away_team_name").cloned(),
                    match_date: attrs.get("game_date_local").cloned(),
                });
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
    Err(AppError::InvalidFormat(
        "F24 Game metadata was not found".to_string(),
    ))
}

fn parse_match_preflight(path: &Path) -> AppResult<PreflightMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut result = PreflightMetadata::default();
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) if event.name().as_ref() == b"Match" => {
                let attrs = attr_map(&event);
                result.match_id = attrs.get("IdMatch").cloned();
                result.match_date = attrs.get("DateAndTime").cloned();
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"Team" => {
                let attrs = attr_map(&event);
                match attrs.get("Type").map(String::as_str) {
                    Some("HomeTeam") => result.home_team = attrs.get("Name").cloned(),
                    Some("AwayTeam") => result.away_team = attrs.get("Name").cloned(),
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
    Ok(result)
}

fn parse_tracab_metadata(path: &Path) -> AppResult<TracabMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut result = TracabMetadata {
        frame_rate: 25.0,
        pitch_x: 105.0,
        pitch_y: 68.0,
        ..TracabMetadata::default()
    };
    let mut team = "";
    let mut player_id = None;
    let mut jersey = None;
    let mut current_text_target = "";
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => match event.name().as_ref() {
                b"match" => {
                    let attrs = attr_map(&event);
                    result.match_id = attrs.get("iId").cloned();
                    result.frame_rate = attrs
                        .get("iFrameRateFps")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(25.0);
                    result.pitch_x = attrs
                        .get("fPitchXSizeMeters")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(105.0);
                    result.pitch_y = attrs
                        .get("fPitchYSizeMeters")
                        .and_then(|value| value.parse().ok())
                        .unwrap_or(68.0);
                }
                b"HomeTeam" => team = "Home",
                b"AwayTeam" => team = "Away",
                b"Player" => {
                    player_id = None;
                    jersey = None;
                }
                b"PlayerId" => current_text_target = "id",
                b"JerseyNo" => current_text_target = "jersey",
                b"TeamId" => current_text_target = "team_id",
                _ => {}
            },
            Ok(Event::Empty(event)) if event.name().as_ref() == b"period" => {
                let attrs = attr_map(&event);
                let id = attrs
                    .get("iId")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                let start = attrs
                    .get("iStartFrame")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                let end = attrs
                    .get("iEndFrame")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                if start > 0 && end >= start {
                    result.periods.push((id, start, end));
                }
            }
            Ok(Event::Text(text)) => {
                let value = String::from_utf8_lossy(text.as_ref()).into_owned();
                if current_text_target == "id" {
                    player_id = Some(value);
                } else if current_text_target == "jersey" {
                    jersey = value.parse().ok();
                } else if current_text_target == "team_id" {
                    if team == "Home" {
                        result.home_team_id = Some(value);
                    } else if team == "Away" {
                        result.away_team_id = Some(value);
                    }
                }
            }
            Ok(Event::End(event)) => match event.name().as_ref() {
                b"Player" => {
                    if let (Some(id), Some(number)) = (player_id.take(), jersey.take()) {
                        if team == "Home" {
                            result.home_by_jersey.insert(number, id);
                        } else if team == "Away" {
                            result.away_by_jersey.insert(number, id);
                        }
                    }
                }
                b"HomeTeam" | b"AwayTeam" => team = "",
                b"PlayerId" | b"JerseyNo" | b"TeamId" => current_text_target = "",
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
    Ok(result)
}

/// Decides a period's orientation from the home team's shape in a single frame,
/// given their x positions in **metres relative to the pitch centre**.
///
/// A team lined up in its own half sits tens of metres from the centre, so a
/// frame that puts them closer describes something other than a kick-off shape
/// and must not be allowed to pick a direction — the caller keeps looking at
/// later frames instead of letting noise decide. Both tracking adapters share
/// this rule so a TRACAB bundle is judged exactly as strictly as a TGV one.
fn kickoff_direction_flip(home_x_from_centre_m: &[f64]) -> Option<bool> {
    if home_x_from_centre_m.is_empty() {
        return None;
    }
    let mean_x = home_x_from_centre_m.iter().sum::<f64>() / home_x_from_centre_m.len() as f64;
    (mean_x.abs() >= MIN_KICKOFF_HALF_MARGIN_M).then_some(mean_x > 0.0)
}

fn tracab_period_direction_flips(
    tracking_path: &Path,
    metadata: &TracabMetadata,
) -> AppResult<HashMap<i32, bool>> {
    let file = File::open(tracking_path)?;
    let mut flips = HashMap::new();
    for line in BufReader::new(file).lines() {
        let line = line?;
        let mut sections = line.split(':');
        let Some(source_frame) = sections.next().and_then(|value| value.parse::<i64>().ok()) else {
            continue;
        };
        let Some((period_id, _, _)) = metadata
            .periods
            .iter()
            .find(|(_, start, end)| source_frame >= *start && source_frame <= *end)
        else {
            continue;
        };
        if flips.contains_key(period_id) {
            continue;
        }
        let objects = sections.next().unwrap_or_default();
        // TRACAB positions are centimetres already centred on the pitch centre.
        let home_x = objects
            .split(';')
            .filter(|object| !object.is_empty())
            .filter_map(|object| {
                // Reading the two fields off the iterator keeps this loop
                // allocation-free; it runs once per object per line.
                let mut fields = object.split(',');
                (fields.next() == Some("1"))
                    .then(|| fields.nth(2)?.parse::<f64>().ok())
                    .flatten()
            })
            .map(|centimetres| centimetres / 100.0)
            .collect::<Vec<_>>();
        if let Some(flip) = kickoff_direction_flip(&home_x) {
            flips.insert(*period_id, flip);
        }
        if flips.len() == metadata.periods.len() {
            break;
        }
    }
    Ok(flips)
}

/// Fallback orientation when the tracking data cannot settle a period's
/// direction: teams change ends at half-time, so even periods are mirrored.
/// This is the rule the Match/TGV adapter previously applied unconditionally,
/// extended to extra time.
///
/// Period 0 is not a playing period — TRACAB frames outside every declared
/// period land there — so it must stay unmirrored rather than fall into the
/// "even period" branch.
fn assumed_period_direction_flip(period_id: i32) -> bool {
    period_id >= 1 && period_id % 2 == 0
}

/// The orientation a period is normalized with, and where that decision came
/// from. Recording the provenance is what makes an inferred flip auditable
/// against the assumed one in `provider_coordinate_transforms`.
fn period_direction_flip(direction_flips: &HashMap<i32, bool>, period_id: i32) -> (bool, bool) {
    match direction_flips.get(&period_id).copied() {
        Some(flip) => (flip, true),
        None => (assumed_period_direction_flip(period_id), false),
    }
}

fn direction_inference_provenance(inferred: bool) -> &'static str {
    if inferred {
        "home_mean_x_at_period_start"
    } else {
        "even_period_change_of_ends_assumption"
    }
}

/// Per-period orientation for a Match/TGV bundle, read from the tracking data
/// the same way the TRACAB adapter does it: at a period's first tracked frame
/// both teams stand in their own half, so the sign of the home side's mean x
/// says which way they attack.
///
/// This replaces an *assumption* rather than a known defect. The adapter used
/// to hard-code "period 2 is mirrored", which is correct only if the source
/// always presents the first half with the home team attacking +x — something
/// this codebase never verified, and which the TRACAB adapter pointedly does
/// not assume for its own feed. Inference only overrides the assumption on
/// clear evidence (`MIN_KICKOFF_HALF_MARGIN_M`), so a well-formed feed that did
/// satisfy the assumption reads back exactly as before; the recorded transform
/// provenance says which of the two decided each period.
///
/// Only the first usable frame of each period decides anything, so a caller
/// that already knows how many periods the file declares passes `period_count`
/// and the scan stops as soon as all of them are answered — everything after
/// the last kick-off, most of a full match, is dead weight. Callers that would
/// have to scan the file to learn that count pass `None` and read to the end,
/// which is what a second pass would have cost anyway.
fn tgv_period_direction_flips(
    tracking_path: &Path,
    pitch_length_m: f64,
    period_count: Option<usize>,
) -> AppResult<HashMap<i32, bool>> {
    let file = File::open(tracking_path)?;
    let mut flips = HashMap::new();
    for line in BufReader::new(file).lines() {
        let line = line?;
        let Ok((_, _, period_id)) = parse_tgv_clock(&line) else {
            continue;
        };
        if flips.contains_key(&period_id) {
            continue;
        }
        let mut sections = line.split(':');
        let _prefix = sections.next();
        let actors = sections.next().unwrap_or_default();
        let home_x = actors
            .split(';')
            .filter(|actor| !actor.is_empty())
            .filter_map(|actor| {
                // Actor codes 0 and 3 are the home outfielders and keeper.
                // Reading the two fields off the iterator keeps this loop
                // allocation-free; it runs once per actor per line.
                let mut fields = actor.split(',');
                matches!(fields.next(), Some("0") | Some("3"))
                    .then(|| fields.nth(2)?.parse::<f64>().ok())
                    .flatten()
            })
            .map(|x| x - pitch_length_m / 2.0)
            .collect::<Vec<_>>();
        if let Some(flip) = kickoff_direction_flip(&home_x) {
            flips.insert(period_id, flip);
        }
        if period_count.is_some_and(|count| flips.len() == count) {
            break;
        }
    }
    Ok(flips)
}

pub fn parse_provider_metadata(
    bundle: &DetectedProviderBundle,
) -> AppResult<ParsedProviderMetadata> {
    match bundle.kind {
        ProviderBundleKind::CanonicalCsv => {
            let mut teams = Vec::new();
            let mut players = Vec::new();

            let home_name = bundle.preflight.home_team.clone();
            let away_name = bundle.preflight.away_team.clone();

            teams.push(ProviderTeamMetadata {
                team_id: "Home".to_string(),
                side: "home".to_string(),
                name: home_name.clone(),
            });
            teams.push(ProviderTeamMetadata {
                team_id: "Away".to_string(),
                side: "away".to_string(),
                name: away_name.clone(),
            });

            if let Some(csv_path) = &bundle.csv {
                if let Ok(frames) = crate::parsers::csv::parse_csv_tracking(csv_path) {
                    let mut seen_players = std::collections::HashSet::new();
                    for frame in &frames {
                        for p in &frame.players {
                            if seen_players.insert(p.player_id.clone()) {
                                let side = if p.team_id.eq_ignore_ascii_case("home") {
                                    "home"
                                } else {
                                    "away"
                                };
                                let team_name = if side == "home" {
                                    home_name.as_deref()
                                } else {
                                    away_name.as_deref()
                                };
                                let jersey = p
                                    .player_id
                                    .split('_')
                                    .last()
                                    .and_then(|s| s.parse::<i32>().ok());
                                let name = team_name.map(|tn| {
                                    if let Some(j) = jersey {
                                        format!("{tn}_{j}")
                                    } else {
                                        format!("{tn}_{}", p.player_id)
                                    }
                                });

                                players.push(ProviderPlayerMetadata {
                                    player_id: p.player_id.clone(),
                                    team_id: p.team_id.clone(),
                                    side: side.to_string(),
                                    name,
                                    jersey,
                                    is_goalkeeper: false,
                                });
                            }
                        }
                    }
                }
            }

            Ok(ParsedProviderMetadata {
                teams,
                players,
                periods: Vec::new(),
                roster: Vec::new(),
                identity_links: Vec::new(),
                transforms: Vec::new(),
            })
        }
        ProviderBundleKind::OptaF24Tracab25 => {
            let metadata_path = bundle
                .tracab_metadata
                .as_deref()
                .ok_or_else(|| AppError::InvalidFormat("TRACAB metadata is missing".to_string()))?;
            let tracab = parse_tracab_metadata(metadata_path)?;
            let mut result = parse_tracab_roster(metadata_path, &tracab)?;
            if result.roster.is_empty() {
                result.roster = roster_from_players(&result.players, "tracab", true);
            }

            let f7 = parse_f7_roster(
                bundle
                    .f7
                    .as_deref()
                    .ok_or_else(|| AppError::InvalidFormat("F7 file is missing".to_string()))?,
            )?;
            for team in &mut result.teams {
                if let Some(f7_team) = f7
                    .teams
                    .iter()
                    .find(|candidate| candidate.side == team.side)
                {
                    if f7_team.name.is_some() {
                        team.name.clone_from(&f7_team.name);
                    }
                }
            }
            result.roster.extend(f7.roster);
            result.identity_links = match_f7_tracab_identities(&mut result.roster);

            let midnight = tracab_local_midnight_ms(bundle);
            result.periods = tracab
                .periods
                .iter()
                .map(|(period_id, start, end)| ProviderPeriodMetadata {
                    period_id: *period_id,
                    source_period_id: period_id.to_string(),
                    start_frame_id: None,
                    end_frame_id: None,
                    start_provider_frame_id: Some(start.to_string()),
                    end_provider_frame_id: Some(end.to_string()),
                    start_period_time_ms: 0,
                    end_period_time_ms: Some(
                        (((end - start) as f64 / tracab.frame_rate) * 1000.0).round() as i64,
                    ),
                    start_absolute_timestamp_ms: midnight.map(|value| {
                        value + ((*start as f64 / tracab.frame_rate) * 1000.0).round() as i64
                    }),
                    end_absolute_timestamp_ms: midnight.map(|value| {
                        value + ((*end as f64 / tracab.frame_rate) * 1000.0).round() as i64
                    }),
                    is_playing_period: true,
                    provenance_json: json!({"source": "tracab_metadata"}).to_string(),
                })
                .collect();
            let direction_flips = tracab_period_direction_flips(
                bundle.tracab_tracking.as_deref().ok_or_else(|| {
                    AppError::InvalidFormat("TRACAB tracking is missing".to_string())
                })?,
                &tracab,
            )?;
            result.transforms = f24_tracab_transforms(
                tracab.pitch_x,
                tracab.pitch_y,
                &tracab.periods,
                &direction_flips,
            );
            Ok(result)
        }
        ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => {
            let match_path = bundle
                .match_xml
                .as_deref()
                .ok_or_else(|| AppError::InvalidFormat("Match XML is missing".to_string()))?;
            let mut result = parse_match_roster(match_path)?;
            if result.roster.is_empty() {
                result.roster = roster_from_players(&result.players, "opta_match", true);
            }
            let tracking_path = bundle
                .tgv_tracking
                .as_deref()
                .ok_or_else(|| AppError::InvalidFormat("TGV tracking is missing".to_string()))?;
            result.periods = parse_tgv_periods(tracking_path)?;
            let (pitch_length, pitch_width, provided) = parse_match_pitch_dimensions(match_path)?;
            let direction_flips = tgv_period_direction_flips(
                tracking_path,
                pitch_length,
                Some(result.periods.len()),
            )?;
            result.transforms = match_tgv_transforms(
                pitch_length,
                pitch_width,
                &result.periods,
                provided,
                &direction_flips,
            );
            Ok(result)
        }
    }
}

fn roster_from_players(
    players: &[ProviderPlayerMetadata],
    source_system: &str,
    canonical_identity: bool,
) -> Vec<ProviderRosterEntry> {
    players
        .iter()
        .map(|player| ProviderRosterEntry {
            roster_entry_id: format!("{source_system}:{}", player.player_id),
            source_system: source_system.to_string(),
            source_player_id: player.player_id.clone(),
            canonical_player_id: canonical_identity.then(|| player.player_id.clone()),
            team_id: player.team_id.clone(),
            side: player.side.clone(),
            display_name: player.name.clone(),
            jersey: player.jersey,
            position: player.is_goalkeeper.then(|| "Goalkeeper".to_string()),
            is_starting: None,
            is_goalkeeper: player.is_goalkeeper,
            active_from_period_id: None,
            active_from_ms: None,
            active_to_period_id: None,
            active_to_ms: None,
            provenance_json: json!({"source": source_system}).to_string(),
        })
        .collect()
}

fn match_f7_tracab_identities(roster: &mut [ProviderRosterEntry]) -> Vec<ProviderIdentityLink> {
    let tracab = roster
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.source_system == "tracab")
        .map(|(index, entry)| (index, entry.clone()))
        .collect::<Vec<_>>();
    let f7 = roster
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.source_system == "opta_f7")
        .map(|(index, entry)| (index, entry.clone()))
        .collect::<Vec<_>>();
    let mut links = Vec::new();

    for (f7_index, source) in f7 {
        let same_side = tracab
            .iter()
            .filter(|(_, candidate)| candidate.side == source.side)
            .collect::<Vec<_>>();
        let direct = same_side
            .iter()
            .filter(|(_, candidate)| {
                normalized_provider_id(&candidate.source_player_id)
                    == normalized_provider_id(&source.source_player_id)
            })
            .copied()
            .collect::<Vec<_>>();
        let jersey = same_side
            .iter()
            .filter(|(_, candidate)| source.jersey.is_some() && candidate.jersey == source.jersey)
            .copied()
            .collect::<Vec<_>>();
        let exact_name = same_side
            .iter()
            .filter(|(_, candidate)| {
                source
                    .display_name
                    .as_deref()
                    .zip(candidate.display_name.as_deref())
                    .is_some_and(|(left, right)| {
                        normalized_player_name(left) == normalized_player_name(right)
                    })
            })
            .copied()
            .collect::<Vec<_>>();

        let (candidates, method, confidence, automatic) = if !direct.is_empty() {
            let automatic = direct.len() == 1;
            (direct, "provider_id", 1.0, automatic)
        } else if !jersey.is_empty() {
            (jersey, "jersey", 0.9, false)
        } else if !exact_name.is_empty() {
            (exact_name, "exact_name", 0.85, false)
        } else {
            let fuzzy = best_fuzzy_name_candidates(&source, &same_side);
            if fuzzy.is_empty() {
                continue;
            }
            (fuzzy, "fuzzy_name", 0.75, false)
        };
        let status = if automatic {
            "automatic"
        } else if candidates.len() == 1 {
            "proposed"
        } else {
            "ambiguous"
        };

        for (_, candidate) in candidates {
            let canonical_player_id = candidate.source_player_id.clone();
            links.push(ProviderIdentityLink {
                identity_link_id: format!(
                    "opta_f7:{}--tracab:{}",
                    source.source_player_id, candidate.source_player_id
                ),
                left_source_system: "opta_f7".to_string(),
                left_player_id: source.source_player_id.clone(),
                right_source_system: "tracab".to_string(),
                right_player_id: candidate.source_player_id.clone(),
                canonical_player_id: Some(canonical_player_id.clone()),
                team_id: Some(candidate.team_id.clone()),
                method: method.to_string(),
                confidence: Some(if method == "fuzzy_name" {
                    player_name_similarity(
                        source.display_name.as_deref().unwrap_or_default(),
                        candidate.display_name.as_deref().unwrap_or_default(),
                    )
                } else {
                    confidence
                }),
                status: status.to_string(),
                user_confirmed: false,
                evidence_json: json!({
                    "left_jersey": source.jersey,
                    "right_jersey": candidate.jersey,
                    "left_name": source.display_name.as_deref(),
                    "right_name": candidate.display_name.as_deref()
                })
                .to_string(),
            });
            if automatic {
                roster[f7_index].canonical_player_id = Some(canonical_player_id);
            }
        }
    }

    links
}

pub fn provider_identity_candidates(
    metadata: &ParsedProviderMetadata,
) -> Vec<ProviderIdentityCandidate> {
    metadata
        .identity_links
        .iter()
        .filter(|link| link.status != "automatic")
        .filter_map(|link| {
            let left = metadata.roster.iter().find(|entry| {
                entry.source_system == link.left_source_system
                    && entry.source_player_id == link.left_player_id
            })?;
            let right = metadata.roster.iter().find(|entry| {
                entry.source_system == link.right_source_system
                    && entry.source_player_id == link.right_player_id
            })?;
            Some(ProviderIdentityCandidate {
                identity_link_id: link.identity_link_id.clone(),
                left_player_id: left.source_player_id.clone(),
                left_name: left.display_name.clone(),
                left_jersey: left.jersey,
                left_team_id: left.team_id.clone(),
                right_player_id: right.source_player_id.clone(),
                right_name: right.display_name.clone(),
                right_jersey: right.jersey,
                right_team_id: right.team_id.clone(),
                method: link.method.clone(),
                confidence: link.confidence,
                status: link.status.clone(),
            })
        })
        .collect()
}

pub fn apply_provider_identity_resolutions(
    metadata: &mut ParsedProviderMetadata,
    resolutions: &[ProviderIdentityResolution],
) -> AppResult<()> {
    let required_players = metadata
        .identity_links
        .iter()
        .filter(|link| link.status != "automatic")
        .map(|link| link.left_player_id.clone())
        .collect::<BTreeSet<_>>();
    let mut selected = HashMap::<String, Option<String>>::new();
    for resolution in resolutions {
        if selected
            .insert(
                resolution.left_player_id.clone(),
                resolution.right_player_id.clone(),
            )
            .is_some()
        {
            return Err(AppError::Validation(format!(
                "Player {} has more than one identity resolution",
                resolution.left_player_id
            )));
        }
    }
    for player_id in &required_players {
        if !selected.contains_key(player_id) {
            return Err(AppError::Validation(format!(
                "Player {player_id} requires identity confirmation"
            )));
        }
        if let Some(right_player_id) = selected.get(player_id).and_then(Option::as_ref) {
            let valid = metadata.identity_links.iter().any(|link| {
                link.left_player_id == *player_id && link.right_player_id == *right_player_id
            });
            if !valid {
                return Err(AppError::Validation(format!(
                    "Player {player_id} cannot be matched to {right_player_id}"
                )));
            }
        }
    }

    for link in &mut metadata.identity_links {
        if link.status == "automatic" {
            continue;
        }
        let chosen = selected
            .get(&link.left_player_id)
            .and_then(Option::as_ref)
            .is_some_and(|right_player_id| right_player_id == &link.right_player_id);
        link.status = if chosen { "confirmed" } else { "rejected" }.to_string();
        link.user_confirmed = chosen;
        if !chosen {
            link.canonical_player_id = None;
        }
    }
    for entry in &mut metadata.roster {
        if entry.source_system != "opta_f7" {
            continue;
        }
        entry.canonical_player_id = metadata
            .identity_links
            .iter()
            .find(|link| {
                link.left_player_id == entry.source_player_id
                    && (link.status == "automatic" || link.user_confirmed)
            })
            .and_then(|link| link.canonical_player_id.clone());
    }
    Ok(())
}

fn normalized_provider_id(value: &str) -> String {
    let trimmed = value.trim();
    let without_prefix = trimmed
        .strip_prefix('p')
        .or_else(|| trimmed.strip_prefix('t'))
        .filter(|rest| rest.chars().all(|character| character.is_ascii_digit()))
        .unwrap_or(trimmed);
    without_prefix.to_lowercase()
}

fn normalized_player_name(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn best_fuzzy_name_candidates<'a>(
    source: &ProviderRosterEntry,
    candidates: &[&'a (usize, ProviderRosterEntry)],
) -> Vec<&'a (usize, ProviderRosterEntry)> {
    let Some(source_name) = source.display_name.as_deref() else {
        return Vec::new();
    };
    let mut scored = candidates
        .iter()
        .filter_map(|candidate| {
            let name = candidate.1.display_name.as_deref()?;
            Some((*candidate, player_name_similarity(source_name, name)))
        })
        .filter(|(_, score)| *score >= 0.72)
        .collect::<Vec<_>>();
    scored.sort_by(|left, right| right.1.total_cmp(&left.1));
    let Some(best) = scored.first().map(|(_, score)| *score) else {
        return Vec::new();
    };
    scored
        .into_iter()
        .take_while(|(_, score)| best - score <= 0.03)
        .map(|(candidate, _)| candidate)
        .collect()
}

fn player_name_similarity(left: &str, right: &str) -> f64 {
    let left = normalized_player_name(left);
    let right = normalized_player_name(right);
    let maximum = left.chars().count().max(right.chars().count());
    if maximum == 0 {
        return 0.0;
    }
    1.0 - levenshtein_distance(&left, &right) as f64 / maximum as f64
}

fn levenshtein_distance(left: &str, right: &str) -> usize {
    let right = right.chars().collect::<Vec<_>>();
    let mut previous = (0..=right.len()).collect::<Vec<_>>();
    for (left_index, left_character) in left.chars().enumerate() {
        let mut current = vec![left_index + 1];
        for (right_index, right_character) in right.iter().enumerate() {
            current.push(
                (current[right_index] + 1)
                    .min(previous[right_index + 1] + 1)
                    .min(previous[right_index] + usize::from(left_character != *right_character)),
            );
        }
        previous = current;
    }
    previous[right.len()]
}

fn parse_tracab_roster(
    path: &Path,
    metadata: &TracabMetadata,
) -> AppResult<ParsedProviderMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut result = ParsedProviderMetadata::default();
    let mut side = String::new();
    let mut team_id = String::new();
    let mut team_name = None;
    let mut player_id = None;
    let mut jersey = None;
    let mut first_name = None;
    let mut last_name = None;
    let mut start_frame = None;
    let mut end_frame = None;
    let mut text_target = "";

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => match event.name().as_ref() {
                b"HomeTeam" => {
                    side = "Home".to_string();
                    team_id.clear();
                    team_name = None;
                }
                b"AwayTeam" => {
                    side = "Away".to_string();
                    team_id.clear();
                    team_name = None;
                }
                b"Player" => {
                    player_id = None;
                    jersey = None;
                    first_name = None;
                    last_name = None;
                    start_frame = None;
                    end_frame = None;
                }
                b"TeamId" => text_target = "team_id",
                b"LongName" => text_target = "team_name",
                b"PlayerId" => text_target = "player_id",
                b"JerseyNo" => text_target = "jersey",
                b"FirstName" => text_target = "first_name",
                b"LastName" => text_target = "last_name",
                b"StartFrameCount" => text_target = "start_frame",
                b"EndFrameCount" => text_target = "end_frame",
                _ => {}
            },
            Ok(Event::Text(text)) => {
                let value = String::from_utf8_lossy(text.as_ref()).trim().to_string();
                match text_target {
                    "team_id" => team_id = value,
                    "team_name" => {
                        if !value.is_empty() {
                            team_name = Some(value);
                        }
                    }
                    "player_id" => player_id = Some(value),
                    "jersey" => jersey = value.parse().ok(),
                    "first_name" => {
                        if !value.is_empty() {
                            first_name = Some(value);
                        }
                    }
                    "last_name" => {
                        if !value.is_empty() {
                            last_name = Some(value);
                        }
                    }
                    "start_frame" => start_frame = value.parse().ok(),
                    "end_frame" => end_frame = value.parse().ok(),
                    _ => {}
                }
            }
            Ok(Event::End(event)) => match event.name().as_ref() {
                b"Player" => {
                    if let Some(player_id) = player_id.take() {
                        let name = [first_name.take(), last_name.take()]
                            .into_iter()
                            .flatten()
                            .collect::<Vec<_>>()
                            .join(" ");
                        result.players.push(ProviderPlayerMetadata {
                            player_id: player_id.clone(),
                            team_id: team_id.clone(),
                            side: side.clone(),
                            name: (!name.is_empty()).then_some(name.clone()),
                            jersey,
                            is_goalkeeper: false,
                        });
                        let active_from =
                            start_frame.and_then(|frame| tracab_frame_period_time(metadata, frame));
                        let active_to =
                            end_frame.and_then(|frame| tracab_frame_period_time(metadata, frame));
                        result.roster.push(ProviderRosterEntry {
                            roster_entry_id: format!("tracab:{player_id}"),
                            source_system: "tracab".to_string(),
                            source_player_id: player_id.clone(),
                            canonical_player_id: Some(player_id),
                            team_id: team_id.clone(),
                            side: side.clone(),
                            display_name: (!name.is_empty()).then_some(name),
                            jersey,
                            position: None,
                            is_starting: start_frame.map(|frame| {
                                metadata
                                    .periods
                                    .first()
                                    .is_some_and(|(_, start, _)| frame <= *start)
                            }),
                            is_goalkeeper: false,
                            active_from_period_id: active_from.map(|(period, _)| period),
                            active_from_ms: active_from.map(|(_, time)| time),
                            active_to_period_id: active_to.map(|(period, _)| period),
                            active_to_ms: active_to.map(|(_, time)| time),
                            provenance_json: json!({
                                "source": "tracab_metadata",
                                "start_frame": start_frame,
                                "end_frame": end_frame
                            })
                            .to_string(),
                        });
                    }
                }
                b"HomeTeam" | b"AwayTeam" => {
                    if !team_id.is_empty() {
                        result.teams.push(ProviderTeamMetadata {
                            team_id: team_id.clone(),
                            side: side.clone(),
                            name: team_name.take(),
                        });
                    }
                    side.clear();
                }
                b"TeamId" | b"LongName" | b"PlayerId" | b"JerseyNo" | b"FirstName"
                | b"LastName" | b"StartFrameCount" | b"EndFrameCount" => text_target = "",
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }

    Ok(result)
}

fn tracab_frame_period_time(metadata: &TracabMetadata, frame: i64) -> Option<(i32, i64)> {
    metadata
        .periods
        .iter()
        .find(|(_, start, end)| frame >= *start && frame <= *end)
        .map(|(period_id, start, _)| {
            (
                *period_id,
                (((frame - start) as f64 / metadata.frame_rate) * 1000.0).round() as i64,
            )
        })
}

fn parse_match_roster(path: &Path) -> AppResult<ParsedProviderMetadata> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut result = ParsedProviderMetadata::default();
    let mut current_team: Option<ProviderTeamMetadata> = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) if event.name().as_ref() == b"Team" => {
                let attrs = attr_map(&event);
                let side = match attrs.get("Type").map(String::as_str) {
                    Some("HomeTeam") => Some("Home"),
                    Some("AwayTeam") => Some("Away"),
                    _ => None,
                };
                current_team = side.map(|side| ProviderTeamMetadata {
                    team_id: attrs.get("IdTeam").cloned().unwrap_or_default(),
                    side: side.to_string(),
                    name: attrs.get("Name").filter(|value| !value.is_empty()).cloned(),
                });
                if let Some(team) = current_team.as_ref() {
                    result.teams.push(team.clone());
                }
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Actor" => {
                let Some(team) = current_team.as_ref() else {
                    continue;
                };
                let attrs = attr_map(&event);
                if attrs
                    .get("Occupation")
                    .is_none_or(|value| value != "Player")
                {
                    continue;
                }
                let Some(player_id) = attrs.get("IdActor").cloned() else {
                    continue;
                };
                let name = [
                    attrs
                        .get("UsualFirstName")
                        .filter(|value| !value.is_empty()),
                    attrs.get("NickName").filter(|value| !value.is_empty()),
                ]
                .into_iter()
                .flatten()
                .cloned()
                .collect::<Vec<_>>()
                .join(" ");
                let position = attrs.get("Position").cloned();
                let jersey = attrs
                    .get("JerseyNumber")
                    .and_then(|value| value.parse().ok());
                let is_goalkeeper = position
                    .as_ref()
                    .is_some_and(|value| value.to_lowercase().contains("goalkeeper"));
                result.players.push(ProviderPlayerMetadata {
                    player_id: player_id.clone(),
                    team_id: team.team_id.clone(),
                    side: team.side.clone(),
                    name: (!name.is_empty()).then_some(name.clone()),
                    jersey,
                    is_goalkeeper,
                });
                result.roster.push(ProviderRosterEntry {
                    roster_entry_id: format!("opta_match:{player_id}"),
                    source_system: "opta_match".to_string(),
                    source_player_id: player_id.clone(),
                    canonical_player_id: Some(player_id),
                    team_id: team.team_id.clone(),
                    side: team.side.clone(),
                    display_name: (!name.is_empty()).then_some(name),
                    jersey,
                    position,
                    is_starting: attrs
                        .get("Status")
                        .map(|value| value.eq_ignore_ascii_case("Start")),
                    is_goalkeeper,
                    active_from_period_id: None,
                    active_from_ms: None,
                    active_to_period_id: None,
                    active_to_ms: None,
                    provenance_json: json!({"source": "opta_match"}).to_string(),
                });
            }
            Ok(Event::End(event)) if event.name().as_ref() == b"Team" => {
                current_team = None;
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }

    Ok(result)
}

fn parse_f7_roster(path: &Path) -> AppResult<ParsedProviderMetadata> {
    let mut reader = Reader::from_reader(BufReader::new(File::open(path)?));
    reader.config_mut().trim_text(true);
    let mut buffer = Vec::new();
    let mut team_sides = HashMap::<String, String>::new();
    let mut team_names = HashMap::<String, String>::new();
    let mut player_teams = HashMap::<String, String>::new();
    let mut player_names = HashMap::<String, String>::new();
    let mut roster = Vec::<F7RosterSeed>::new();
    let mut substitutions = Vec::<HashMap<String, String>>::new();
    let mut current_team_id = None;
    let mut current_match_team_id = None;
    let mut current_player_id = None;
    let mut player_name_parts = Vec::<String>::new();
    let mut text_target = "";

    loop {
        match reader.read_event_into(&mut buffer) {
            Ok(Event::Start(event)) if event.name().as_ref() == b"TeamData" => {
                let attrs = attr_map(&event);
                if let Some(team_id) = attrs.get("TeamRef").cloned() {
                    let side = attrs
                        .get("Side")
                        .map(|value| match value.to_lowercase().as_str() {
                            "home" | "hometeam" => "Home".to_string(),
                            "away" | "awayteam" => "Away".to_string(),
                            _ => value.clone(),
                        })
                        .unwrap_or_default();
                    if !side.is_empty() {
                        team_sides.insert(team_id.clone(), side);
                    }
                    current_match_team_id = Some(team_id);
                }
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"TeamData" => {
                let attrs = attr_map(&event);
                if let Some(team_id) = attrs.get("TeamRef").cloned() {
                    let side = attrs
                        .get("Side")
                        .map(|value| match value.to_lowercase().as_str() {
                            "home" | "hometeam" => "Home".to_string(),
                            "away" | "awayteam" => "Away".to_string(),
                            _ => value.clone(),
                        })
                        .unwrap_or_default();
                    if !side.is_empty() {
                        team_sides.insert(team_id, side);
                    }
                }
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"Team" => {
                current_team_id = attr_map(&event).get("uID").cloned();
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Team" => {
                let attrs = attr_map(&event);
                if let Some(team_id) = attrs.get("uID") {
                    if let Some(name) = attrs.get("Name").filter(|value| !value.is_empty()) {
                        team_names.insert(team_id.clone(), name.clone());
                    }
                }
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"Player" => {
                current_player_id = attr_map(&event).get("uID").cloned();
                player_name_parts.clear();
                if let (Some(team_id), Some(player_id)) =
                    (current_team_id.as_ref(), current_player_id.as_ref())
                {
                    player_teams.insert(player_id.clone(), team_id.clone());
                }
            }
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"MatchPlayer" =>
            {
                let attrs = attr_map(&event);
                if let (Some(player_id), Some(team_id)) = (
                    attrs.get("PlayerRef").cloned(),
                    attrs.get("TeamRef").cloned(),
                ) {
                    player_teams.entry(player_id).or_insert(team_id);
                }
                if let Some(player_id) = attrs.get("PlayerRef").cloned() {
                    let team_id = attrs
                        .get("TeamRef")
                        .cloned()
                        .or_else(|| current_match_team_id.clone())
                        .or_else(|| player_teams.get(&player_id).cloned())
                        .unwrap_or_default();
                    roster.push(F7RosterSeed {
                        player_id,
                        team_id,
                        jersey: attrs
                            .get("ShirtNumber")
                            .or_else(|| attrs.get("JerseyNumber"))
                            .and_then(|value| value.parse().ok()),
                        position: attrs.get("Position").cloned(),
                        status: attrs.get("Status").cloned(),
                        active_from_period_id: None,
                        active_from_ms: None,
                        active_to_period_id: None,
                        active_to_ms: None,
                    });
                }
            }
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"Substitution" =>
            {
                substitutions.push(attr_map(&event));
            }
            Ok(Event::Start(event)) => match event.name().as_ref() {
                b"Name" if current_player_id.is_none() => text_target = "team_name",
                b"First" | b"Last" | b"Known" if current_player_id.is_some() => {
                    text_target = "player_name"
                }
                _ => {}
            },
            Ok(Event::Text(text)) => {
                let value = String::from_utf8_lossy(text.as_ref()).trim().to_string();
                if !value.is_empty() {
                    match text_target {
                        "team_name" => {
                            if let Some(team_id) = current_team_id.as_ref() {
                                team_names.insert(team_id.clone(), value);
                            }
                        }
                        "player_name" => player_name_parts.push(value),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(event)) => match event.name().as_ref() {
                b"TeamData" => current_match_team_id = None,
                b"Player" => {
                    if let Some(player_id) = current_player_id.take() {
                        let name = player_name_parts.join(" ");
                        if !name.is_empty() {
                            player_names.insert(player_id, name);
                        }
                    }
                    text_target = "";
                }
                b"Team" => {
                    current_team_id = None;
                    text_target = "";
                }
                b"Name" | b"First" | b"Last" | b"Known" => text_target = "",
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
        buffer.clear();
    }

    for substitution in substitutions {
        let period_id = substitution
            .get("Period")
            .or_else(|| substitution.get("PeriodId"))
            .and_then(|value| value.parse().ok())
            .unwrap_or(2);
        let raw_minutes = substitution
            .get("Min")
            .or_else(|| substitution.get("Time"))
            .and_then(|value| value.parse::<f64>().ok())
            .unwrap_or(0.0);
        let seconds = substitution
            .get("Sec")
            .and_then(|value| value.parse::<f64>().ok())
            .unwrap_or(0.0);
        let period_start_minutes = f24_period_start_minutes(period_id);
        let period_minutes = if raw_minutes >= period_start_minutes {
            raw_minutes - period_start_minutes
        } else {
            raw_minutes
        };
        let period_time_ms = (period_minutes * 60_000.0 + seconds * 1000.0).round() as i64;
        if let Some(player_id) = substitution
            .get("SubOn")
            .or_else(|| substitution.get("PlayerOnRef"))
        {
            if let Some(entry) = roster
                .iter_mut()
                .find(|entry| &entry.player_id == player_id)
            {
                entry.active_from_period_id = Some(period_id);
                entry.active_from_ms = Some(period_time_ms);
            }
        }
        if let Some(player_id) = substitution
            .get("SubOff")
            .or_else(|| substitution.get("PlayerOffRef"))
        {
            if let Some(entry) = roster
                .iter_mut()
                .find(|entry| &entry.player_id == player_id)
            {
                entry.active_to_period_id = Some(period_id);
                entry.active_to_ms = Some(period_time_ms);
            }
        }
    }

    let teams = team_sides
        .iter()
        .map(|(team_id, side)| ProviderTeamMetadata {
            team_id: team_id.clone(),
            side: side.clone(),
            name: team_names.get(team_id).cloned(),
        })
        .collect::<Vec<_>>();
    let roster = roster
        .into_iter()
        .map(|entry| {
            let side = team_sides.get(&entry.team_id).cloned().unwrap_or_default();
            let is_starting = entry.status.as_ref().map(|status| {
                matches!(
                    status.to_lowercase().as_str(),
                    "start" | "starter" | "starting"
                )
            });
            let active_from_period_id = entry
                .active_from_period_id
                .or_else(|| is_starting.is_some_and(|starting| starting).then_some(1));
            let active_from_ms = entry
                .active_from_ms
                .or_else(|| is_starting.is_some_and(|starting| starting).then_some(0));
            let is_goalkeeper = entry
                .position
                .as_ref()
                .is_some_and(|position| position.to_lowercase().contains("goalkeeper"));
            ProviderRosterEntry {
                roster_entry_id: format!("opta_f7:{}", entry.player_id),
                source_system: "opta_f7".to_string(),
                source_player_id: entry.player_id.clone(),
                canonical_player_id: None,
                team_id: entry.team_id,
                side,
                display_name: player_names.get(&entry.player_id).cloned(),
                jersey: entry.jersey,
                position: entry.position,
                is_starting,
                is_goalkeeper,
                active_from_period_id,
                active_from_ms,
                active_to_period_id: entry.active_to_period_id,
                active_to_ms: entry.active_to_ms,
                provenance_json: json!({"source": "opta_f7"}).to_string(),
            }
        })
        .collect();

    Ok(ParsedProviderMetadata {
        teams,
        roster,
        ..ParsedProviderMetadata::default()
    })
}

/// Period bounds in the source's own clock. Canonical frame ids are deliberately
/// absent: `stream_tgv` inserts gap-fill frames for dropped source frames, so a
/// line index is not a canonical frame id once a feed drops anything. The import
/// pipeline backfills the ids from the frames it actually persisted
/// (`reconcile_provider_period_frame_bounds`), exactly as the TRACAB adapter,
/// which has always left them empty here.
fn parse_tgv_periods(path: &Path) -> AppResult<Vec<ProviderPeriodMetadata>> {
    #[derive(Debug)]
    struct Bounds {
        start_epoch: i64,
        end_epoch: i64,
        start_period_time_ms: i64,
        end_period_time_ms: i64,
    }

    let file = File::open(path)?;
    let mut periods = BTreeMap::<i32, Bounds>::new();
    for line in BufReader::new(file).lines() {
        let line = line?;
        let prefix = line.split(':').next().unwrap_or_default();
        let mut prefix_parts = prefix.split(';');
        let epoch = prefix_parts
            .next()
            .and_then(|value| value.parse::<i64>().ok())
            .ok_or_else(|| AppError::ParseError("Invalid TGV epoch".to_string()))?;
        let clock = prefix_parts.next().unwrap_or_default();
        let mut clock_fields = clock.split(',');
        let period_time_ms = clock_fields
            .next()
            .and_then(|value| value.parse::<i64>().ok())
            .ok_or_else(|| AppError::ParseError("Invalid TGV period clock".to_string()))?;
        let period_id = clock_fields
            .next()
            .and_then(|value| value.parse::<i32>().ok())
            .ok_or_else(|| AppError::ParseError("Invalid TGV period ID".to_string()))?;
        periods
            .entry(period_id)
            .and_modify(|bounds| {
                bounds.end_epoch = epoch;
                bounds.end_period_time_ms = period_time_ms;
            })
            .or_insert(Bounds {
                start_epoch: epoch,
                end_epoch: epoch,
                start_period_time_ms: period_time_ms,
                end_period_time_ms: period_time_ms,
            });
    }

    Ok(periods
        .into_iter()
        .map(|(period_id, bounds)| ProviderPeriodMetadata {
            period_id,
            source_period_id: period_id.to_string(),
            start_frame_id: None,
            end_frame_id: None,
            start_provider_frame_id: Some(bounds.start_epoch.to_string()),
            end_provider_frame_id: Some(bounds.end_epoch.to_string()),
            start_period_time_ms: bounds.start_period_time_ms,
            end_period_time_ms: Some(bounds.end_period_time_ms),
            start_absolute_timestamp_ms: Some(bounds.start_epoch),
            end_absolute_timestamp_ms: Some(bounds.end_epoch),
            is_playing_period: true,
            provenance_json: json!({"source": "tgv_period_clock"}).to_string(),
        })
        .collect())
}

fn parse_match_pitch_dimensions(path: &Path) -> AppResult<(f64, f64, bool)> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"Match" =>
            {
                let attrs = attr_map(&event);
                let length = ["PitchLength", "FieldLength", "PitchSizeX"]
                    .iter()
                    .find_map(|key| attrs.get(*key).and_then(|value| value.parse().ok()));
                let width = ["PitchWidth", "FieldWidth", "PitchSizeY"]
                    .iter()
                    .find_map(|key| attrs.get(*key).and_then(|value| value.parse().ok()));
                return Ok(match (length, width) {
                    (Some(length), Some(width)) => {
                        let dimensions_are_centimetres = length > 1_000.0 && width > 1_000.0;
                        let dimensions_are_metres = length <= 200.0 && width <= 200.0;
                        if !dimensions_are_centimetres && !dimensions_are_metres {
                            return Err(AppError::Validation(format!(
                                "Ambiguous Match pitch dimensions {length} x {width}"
                            )));
                        }
                        let (length_m, width_m) = if dimensions_are_centimetres {
                            (length / 100.0, width / 100.0)
                        } else {
                            (length, width)
                        };
                        if !(80.0..=130.0).contains(&length_m) || !(40.0..=100.0).contains(&width_m)
                        {
                            return Err(AppError::Validation(format!(
                                "Invalid Match pitch dimensions {length_m} x {width_m} m"
                            )));
                        }
                        (length_m, width_m, true)
                    }
                    _ => (105.0, 68.0, false),
                });
            }
            Ok(Event::Eof) => return Ok((105.0, 68.0, false)),
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }
}

fn affine_transform(spec: AffineTransformSpec<'_>) -> ProviderCoordinateTransform {
    ProviderCoordinateTransform {
        transform_id: spec.transform_id,
        domain: spec.domain.to_string(),
        period_id: spec.period_id,
        source_system: spec.source_system.to_string(),
        source_units: spec.source_units.to_string(),
        source_origin: if spec.offset_x == 0.0 && spec.offset_y == 0.0 {
            "pitch_centre"
        } else {
            "provider_origin"
        }
        .to_string(),
        target_origin: "pitch_centre".to_string(),
        pitch_length_m: spec.pitch.length_m,
        pitch_width_m: spec.pitch.width_m,
        source_to_canonical_json: json!({
            "x": {"scale": spec.scale_x, "offset": spec.offset_x},
            "y": {"scale": spec.scale_y, "offset": spec.offset_y}
        })
        .to_string(),
        canonical_to_source_json: json!({
            "x": {
                "scale": 1.0 / spec.scale_x,
                "offset": -spec.offset_x / spec.scale_x
            },
            "y": {
                "scale": 1.0 / spec.scale_y,
                "offset": -spec.offset_y / spec.scale_y
            }
        })
        .to_string(),
        orientation_policy: spec.orientation_policy.to_string(),
        normalization_version: PROVIDER_NORMALIZATION_VERSION.to_string(),
        provenance_json: spec.provenance.to_string(),
    }
}

fn f24_tracab_transforms(
    pitch_length_m: f64,
    pitch_width_m: f64,
    periods: &[(i32, i64, i64)],
    direction_flips: &HashMap<i32, bool>,
) -> Vec<ProviderCoordinateTransform> {
    let pitch = PitchDimensions {
        length_m: pitch_length_m,
        width_m: pitch_width_m,
    };
    let mut transforms = vec![
        affine_transform(AffineTransformSpec {
            transform_id: "f24-events-home".to_string(),
            domain: "events_home",
            period_id: None,
            source_system: "opta_f24",
            source_units: "percentage",
            pitch,
            scale_x: pitch_length_m / 100.0,
            offset_x: -pitch_length_m / 2.0,
            scale_y: pitch_width_m / 100.0,
            offset_y: -pitch_width_m / 2.0,
            orientation_policy: "home_attacks_left_to_right",
            provenance: json!({"pitch_dimensions": "tracab_metadata"}),
        }),
        affine_transform(AffineTransformSpec {
            transform_id: "f24-events-away".to_string(),
            domain: "events_away",
            period_id: None,
            source_system: "opta_f24",
            source_units: "percentage",
            pitch,
            scale_x: -pitch_length_m / 100.0,
            offset_x: pitch_length_m / 2.0,
            scale_y: -pitch_width_m / 100.0,
            offset_y: pitch_width_m / 2.0,
            orientation_policy: "home_attacks_left_to_right",
            provenance: json!({"pitch_dimensions": "tracab_metadata"}),
        }),
    ];
    transforms.extend(periods.iter().map(|(period_id, _, _)| {
        let (flip, inferred) = period_direction_flip(direction_flips, *period_id);
        let sign = if flip { -1.0 } else { 1.0 };
        affine_transform(AffineTransformSpec {
            transform_id: format!("tracab-tracking-period-{period_id}"),
            domain: "tracking",
            period_id: Some(*period_id),
            source_system: "tracab",
            source_units: "centimetres",
            pitch,
            scale_x: sign * 0.01,
            offset_x: 0.0,
            scale_y: sign * 0.01,
            offset_y: 0.0,
            orientation_policy: "home_attacks_left_to_right",
            provenance: json!({
                "pitch_dimensions": "tracab_metadata",
                "direction_inference": direction_inference_provenance(inferred)
            }),
        })
    }));
    transforms
}

fn match_tgv_transforms(
    pitch_length_m: f64,
    pitch_width_m: f64,
    periods: &[ProviderPeriodMetadata],
    pitch_dimensions_provided: bool,
    direction_flips: &HashMap<i32, bool>,
) -> Vec<ProviderCoordinateTransform> {
    let pitch = PitchDimensions {
        length_m: pitch_length_m,
        width_m: pitch_width_m,
    };
    let pitch_provenance = if pitch_dimensions_provided {
        "match_xml"
    } else {
        "standard_pitch_fallback"
    };
    periods
        .iter()
        .flat_map(|period| {
            let (flip, inferred) = period_direction_flip(direction_flips, period.period_id);
            let sign = if flip { -1.0 } else { 1.0 };
            let provenance = json!({
                "pitch_dimensions": pitch_provenance,
                "direction_inference": direction_inference_provenance(inferred)
            });
            [
                affine_transform(AffineTransformSpec {
                    transform_id: format!("match-events-period-{}", period.period_id),
                    domain: "events",
                    period_id: Some(period.period_id),
                    source_system: "opta_match",
                    source_units: "centimetres",
                    pitch,
                    scale_x: sign * 0.01,
                    offset_x: 0.0,
                    scale_y: sign * 0.01,
                    offset_y: 0.0,
                    orientation_policy: "home_attacks_left_to_right",
                    provenance: provenance.clone(),
                }),
                affine_transform(AffineTransformSpec {
                    transform_id: format!("tgv-tracking-period-{}", period.period_id),
                    domain: "tracking",
                    period_id: Some(period.period_id),
                    source_system: "tgv",
                    source_units: "metres",
                    pitch,
                    scale_x: sign,
                    offset_x: -sign * pitch_length_m / 2.0,
                    scale_y: sign,
                    offset_y: -sign * pitch_width_m / 2.0,
                    orientation_policy: "home_attacks_left_to_right",
                    provenance: provenance.clone(),
                }),
            ]
        })
        .collect()
}

fn tracab_local_midnight_ms(bundle: &DetectedProviderBundle) -> Option<i64> {
    let f24 = bundle.f24.as_deref()?;
    let xml = read_xml_text(f24).ok()?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) | Ok(Event::Empty(event))
                if event.name().as_ref() == b"Game" =>
            {
                let attrs = attr_map(&event);
                let local = attrs.get("game_date_local")?;
                let date = NaiveDate::parse_from_str(local.get(..10)?, "%Y-%m-%d").ok()?;
                let offset = attrs
                    .get("game_date_local_offset")
                    .map(String::as_str)
                    .unwrap_or("+00:00");
                let timestamp = format!("{}T00:00:00{offset}", date.format("%Y-%m-%d"));
                return DateTime::parse_from_rfc3339(&timestamp)
                    .ok()
                    .map(|value| value.timestamp_millis());
            }
            Ok(Event::Eof) | Err(_) => return None,
            _ => {}
        }
    }
}

pub fn archive_provider_bundle(
    bundle: &DetectedProviderBundle,
    archive_path: &Path,
) -> AppResult<String> {
    if let Some(parent) = archive_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file = File::create(archive_path)?;
    let mut zip = zip::ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut manifest = Vec::new();
    let mut expected = Vec::new();
    for source in &bundle.files {
        let name = source
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let mut hasher = Sha256::new();
        let mut hash_file = File::open(source)?;
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            let read = hash_file.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
        }
        let hash = format!("{:x}", hasher.finalize());
        let size_bytes = fs::metadata(source)?.len();
        zip.start_file(&name, options)
            .map_err(|e| AppError::Io(e.to_string()))?;
        let mut source_file = File::open(source)?;
        std::io::copy(&mut source_file, &mut zip)?;
        expected.push((name.clone(), size_bytes, hash.clone()));
        manifest.push(json!({
            "name": name,
            "size_bytes": size_bytes,
            "sha256": hash,
            "encoding": source_encoding(source)?,
        }));
    }
    zip.finish().map_err(|e| AppError::Io(e.to_string()))?;
    verify_provider_archive(archive_path, &expected)?;
    Ok(json!({
        "format": bundle.kind.as_str(),
        "adapter": bundle.kind.as_str(),
        "parser_version": 1,
        "normalization_ruleset": "databallpro",
        "files": manifest,
    })
    .to_string())
}

fn source_encoding(path: &Path) -> AppResult<&'static str> {
    let prefix = file_prefix(path, 256)?;
    if prefix.starts_with(&[0xff, 0xfe])
        || prefix
            .iter()
            .skip(1)
            .step_by(2)
            .filter(|byte| **byte == 0)
            .count()
            > 32
    {
        Ok("utf-16le")
    } else if prefix.starts_with(&[0xfe, 0xff])
        || prefix.iter().step_by(2).filter(|byte| **byte == 0).count() > 32
    {
        Ok("utf-16be")
    } else if std::str::from_utf8(&prefix).is_ok() {
        Ok("utf-8")
    } else {
        Ok("binary")
    }
}

fn verify_provider_archive(
    archive_path: &Path,
    expected: &[(String, u64, String)],
) -> AppResult<()> {
    let file = File::open(archive_path)?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|error| AppError::Io(error.to_string()))?;
    for (name, size, hash) in expected {
        let mut entry = archive
            .by_name(name)
            .map_err(|error| AppError::Io(error.to_string()))?;
        let mut hasher = Sha256::new();
        let copied = std::io::copy(&mut entry, &mut HashingWriter(&mut hasher))?;
        let archive_hash = format!("{:x}", hasher.finalize());
        if copied != *size || archive_hash != *hash {
            return Err(AppError::Validation(format!(
                "Archived source verification failed for {name}"
            )));
        }
    }
    Ok(())
}

struct HashingWriter<'a>(&'a mut Sha256);

impl std::io::Write for HashingWriter<'_> {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        self.0.update(buffer);
        Ok(buffer.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

pub fn parse_provider_events(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderEvents> {
    match bundle.kind {
        ProviderBundleKind::CanonicalCsv => {
            let mut canonical = Vec::new();
            if let Some(csv_path) = &bundle.csv {
                if let Ok(frames) = crate::parsers::csv::parse_csv_tracking(csv_path) {
                    let mut event_ordinal = 1;
                    for frame in &frames {
                        let databallpy_val = frame
                            .attributes
                            .get("databallpy_event")
                            .or_else(|| frame.attributes.get("databallpro_event"));
                        if let Some(event_str) = databallpy_val {
                            let trimmed = event_str.trim();
                            if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("nan") {
                                for raw_type in trimmed.split([';', ',']) {
                                    let raw_type = raw_type.trim().to_lowercase();
                                    if raw_type.is_empty() {
                                        continue;
                                    }
                                    let canonical_type = match raw_type.as_str() {
                                        "pass" => CanonicalEventType::Pass,
                                        "shot" => CanonicalEventType::Shot,
                                        "own_goal" | "own goal" | "owngoal" => {
                                            CanonicalEventType::OwnGoal
                                        }
                                        "dribble" => CanonicalEventType::Dribble,
                                        "tackle" => CanonicalEventType::Tackle,
                                        "carry" => CanonicalEventType::Carry,
                                        "reception" => CanonicalEventType::Reception,
                                        "recovery" => CanonicalEventType::Recovery,
                                        "clearance" => CanonicalEventType::Clearance,
                                        _ => continue,
                                    };

                                    let period_id = frame
                                        .attributes
                                        .get("period_id")
                                        .and_then(|s| s.parse().ok())
                                        .unwrap_or(1);
                                    let period_time_ms =
                                        (frame.timestamp * 1000.0).round() as i64;
                                    let event_id_attr =
                                        frame.attributes.get("event_id").cloned();

                                    canonical.push(CanonicalProviderEvent {
                                        canonical_event_id: uuid::Uuid::new_v4().to_string(),
                                        source_event_id: event_id_attr.unwrap_or_else(|| {
                                            format!("csv-{event_ordinal}")
                                        }),
                                        event_type: canonical_type,
                                        subtype: None,
                                        period_id,
                                        period_time_ms,
                                        team_id: None,
                                        player_id: None,
                                        opponent_id: None,
                                        receiver_id: None,
                                        start_x: frame.ball.as_ref().map(|b| b.x),
                                        start_y: frame.ball.as_ref().map(|b| b.y),
                                        end_x: None,
                                        end_y: None,
                                        outcome: Some(true),
                                        facets_json: "{}".to_string(),
                                        provenance_json: "{}".to_string(),
                                        frame_id: Some(frame.frame_id as i64),
                                        sync_offset_ms: Some(0),
                                        sync_method: Some("csv_direct".to_string()),
                                        sync_confidence: Some(1.0),
                                    });
                                    event_ordinal += 1;
                                }
                            }
                        }
                    }
                }
            }
            Ok(ParsedProviderEvents {
                raw: Vec::new(),
                canonical,
                unmapped_types: Vec::new(),
            })
        }
        ProviderBundleKind::OptaF24Tracab25 => {
            let metadata =
                parse_tracab_metadata(bundle.tracab_metadata.as_deref().ok_or_else(|| {
                    AppError::InvalidFormat("TRACAB metadata is missing".to_string())
                })?)?;
            parse_f24_events(
                bundle
                    .f24
                    .as_deref()
                    .ok_or_else(|| AppError::InvalidFormat("F24 file is missing".to_string()))?,
                metadata.pitch_x,
                metadata.pitch_y,
            )
        }
        ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => {
            let match_path = bundle
                .match_xml
                .as_deref()
                .ok_or_else(|| AppError::InvalidFormat("Match XML is missing".to_string()))?;
            let tracking_path = bundle
                .tgv_tracking
                .as_deref()
                .ok_or_else(|| AppError::InvalidFormat("TGV tracking is missing".to_string()))?;
            let (pitch_length, _, _) = parse_match_pitch_dimensions(match_path)?;
            // Events and tracking must share one orientation, so both read the
            // same inferred per-period flips instead of assuming period 2.
            let direction_flips = tgv_period_direction_flips(tracking_path, pitch_length, None)?;
            parse_match_events(match_path, &direction_flips)
        }
    }
}

pub fn merge_provider_game_identities(
    metadata: &ParsedProviderMetadata,
    events: &mut ParsedProviderEvents,
) {
    let accepted_links = metadata
        .identity_links
        .iter()
        .filter(|link| link.status == "automatic" || link.user_confirmed)
        .filter_map(|link| {
            link.canonical_player_id
                .as_ref()
                .map(|canonical| (link, canonical))
        })
        .collect::<Vec<_>>();
    let mut player_crosswalk = HashMap::new();
    for (link, canonical) in &accepted_links {
        player_crosswalk.insert(link.left_player_id.clone(), (*canonical).clone());
        player_crosswalk.insert(
            normalized_provider_id(&link.left_player_id),
            (*canonical).clone(),
        );
    }
    let mut team_crosswalk = HashMap::<String, String>::new();
    for (link, _) in accepted_links {
        let left_team = metadata
            .roster
            .iter()
            .find(|entry| {
                entry.source_system == link.left_source_system
                    && entry.source_player_id == link.left_player_id
            })
            .map(|entry| entry.team_id.clone());
        let right_team = metadata
            .roster
            .iter()
            .find(|entry| {
                entry.source_system == link.right_source_system
                    && entry.source_player_id == link.right_player_id
            })
            .map(|entry| entry.team_id.clone());
        if let (Some(left_team), Some(right_team)) = (left_team, right_team) {
            team_crosswalk.insert(left_team, right_team);
        }
    }

    for event in &mut events.canonical {
        if let Some(team_id) = event.team_id.as_mut() {
            if let Some(canonical) = team_crosswalk.get(team_id) {
                team_id.clone_from(canonical);
            }
        }
        for player_id in [
            &mut event.player_id,
            &mut event.opponent_id,
            &mut event.receiver_id,
        ]
        .into_iter()
        .flatten()
        {
            if let Some(canonical) = player_crosswalk.get(player_id) {
                player_id.clone_from(canonical);
            } else if let Some(canonical) = player_crosswalk.get(&normalized_provider_id(player_id))
            {
                player_id.clone_from(canonical);
            }
        }
    }
}

fn value_f64(attrs: &HashMap<String, String>, key: &str) -> Option<f64> {
    attrs.get(key).and_then(|value| value.parse().ok())
}

fn base_canonical(seed: CanonicalSeed) -> CanonicalProviderEvent {
    let start_known = seed.start_x.is_some() && seed.start_y.is_some();
    CanonicalProviderEvent {
        canonical_event_id: format!("event-{}", seed.ordinal),
        source_event_id: seed.source_event_id,
        event_type: seed.event_type,
        subtype: seed.subtype,
        period_id: seed.period_id,
        period_time_ms: seed.period_time_ms,
        team_id: seed.team_id,
        player_id: seed.player_id,
        opponent_id: None,
        receiver_id: None,
        start_x: seed.start_x,
        start_y: seed.start_y,
        end_x: None,
        end_y: None,
        outcome: None,
        facets_json: "{}".to_string(),
        provenance_json: json!({
            "type": "provided",
            "time": "provided",
            "start": if start_known { "provided" } else { "unknown" }
        })
        .to_string(),
        frame_id: None,
        sync_offset_ms: None,
        sync_method: None,
        sync_confidence: None,
    }
}

fn parse_f24_events(
    path: &Path,
    pitch_length_m: f64,
    pitch_width_m: f64,
) -> AppResult<ParsedProviderEvents> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let pitch = PitchDimensions {
        length_m: pitch_length_m,
        width_m: pitch_width_m,
    };
    let mut away_team_id = String::new();
    let mut current: Option<F24EventBuffer> = None;
    let mut raw = Vec::new();
    let mut canonical = Vec::new();
    let mut unmapped = BTreeSet::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) if event.name().as_ref() == b"Game" => {
                away_team_id = attr_map(&event)
                    .get("away_team_id")
                    .cloned()
                    .unwrap_or_default();
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"Event" => {
                current = Some((attr_map(&event), Vec::new()));
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Event" => {
                finalize_f24_event(
                    attr_map(&event),
                    Vec::new(),
                    &away_team_id,
                    pitch,
                    &mut raw,
                    &mut canonical,
                    &mut unmapped,
                )?;
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Q" => {
                if let Some((_, qualifiers)) = current.as_mut() {
                    qualifiers.push(attr_map(&event));
                }
            }
            Ok(Event::End(event)) if event.name().as_ref() == b"Event" => {
                if let Some((attrs, qualifiers)) = current.take() {
                    finalize_f24_event(
                        attrs,
                        qualifiers,
                        &away_team_id,
                        pitch,
                        &mut raw,
                        &mut canonical,
                        &mut unmapped,
                    )?;
                }
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }

    Ok(ParsedProviderEvents {
        raw,
        canonical,
        unmapped_types: unmapped.into_iter().collect(),
    })
}

/// Opta counts `min` from kick-off of the match, so every period after the
/// first carries its predecessors' elapsed minutes. Only the second half used
/// to be normalized, which left extra-time events at 90+ minutes while the
/// tracking clock restarted at zero — no extra-time event could ever sync.
fn f24_period_start_minutes(period_id: i32) -> f64 {
    match period_id {
        2 => 45.0,
        3 => 90.0,
        4 => 105.0,
        5 => 120.0,
        _ => 0.0,
    }
}

fn finalize_f24_event(
    attrs: HashMap<String, String>,
    qualifiers: Vec<HashMap<String, String>>,
    away_team_id: &str,
    pitch: PitchDimensions,
    raw: &mut Vec<RawProviderEvent>,
    canonical: &mut Vec<CanonicalProviderEvent>,
    unmapped: &mut BTreeSet<String>,
) -> AppResult<()> {
    let ordinal = raw.len() as i64;
    let source_event_id = attrs
        .get("id")
        .or_else(|| attrs.get("event_id"))
        .cloned()
        .unwrap_or_else(|| ordinal.to_string());
    let period_id = attrs
        .get("period_id")
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let minutes = attrs
        .get("min")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(0.0);
    let seconds = attrs
        .get("sec")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(0.0);
    let period_start_minutes = f24_period_start_minutes(period_id);
    let period_minutes = if minutes >= period_start_minutes {
        minutes - period_start_minutes
    } else {
        minutes
    };
    let period_time_ms = ((period_minutes * 60.0 + seconds) * 1000.0).round() as i64;
    let type_id = attrs
        .get("type_id")
        .and_then(|value| value.parse::<i32>().ok())
        .unwrap_or(-1);
    let original_type = f24_type_name(type_id).to_string();
    let team_id = attrs.get("team_id").cloned();
    let player_id = attrs.get("player_id").cloned();
    let qualifier_value = |id: &str| {
        qualifiers
            .iter()
            .find(|qualifier| {
                qualifier
                    .get("qualifier_id")
                    .is_some_and(|value| value == id)
            })
            .and_then(|qualifier| qualifier.get("value"))
            .cloned()
    };
    let end_x_percent = qualifier_value("140").and_then(|value| value.parse::<f64>().ok());
    let end_y_percent = qualifier_value("141").and_then(|value| value.parse::<f64>().ok());
    let own_goal_qualifier = qualifiers.iter().any(is_f24_own_goal_qualifier);
    let raw_payload = json!({"attributes": attrs, "qualifiers": qualifiers}).to_string();
    raw.push(RawProviderEvent {
        source_event_id: source_event_id.clone(),
        ordinal,
        period_id,
        period_time_ms,
        original_type: original_type.clone(),
        team_id: team_id.clone(),
        player_id: player_id.clone(),
        raw_payload,
    });

    let mapping = match type_id {
        1 | 2 => Some((CanonicalEventType::Pass, None)),
        3 => Some((CanonicalEventType::Dribble, Some("take_on".to_string()))),
        7 => Some((CanonicalEventType::Tackle, None)),
        8 => Some((
            CanonicalEventType::Recovery,
            Some("interception".to_string()),
        )),
        12 => Some((CanonicalEventType::Clearance, None)),
        13..=16 => Some((CanonicalEventType::Shot, None)),
        49 => Some((
            CanonicalEventType::Recovery,
            Some("ball_recovery".to_string()),
        )),
        _ => None,
    };
    let Some((event_type, subtype)) = mapping else {
        unmapped.insert(original_type);
        return Ok(());
    };
    let own_goal = type_id == 16 && own_goal_qualifier;
    let event_type = if own_goal {
        CanonicalEventType::OwnGoal
    } else {
        event_type
    };
    let is_away = team_id.as_deref() == Some(away_team_id);
    let mut start_x =
        value_f64(&attrs, "x").map(|value| value / 100.0 * pitch.length_m - pitch.length_m / 2.0);
    let mut start_y =
        value_f64(&attrs, "y").map(|value| value / 100.0 * pitch.width_m - pitch.width_m / 2.0);
    if is_away {
        start_x = start_x.map(|value| -value);
        start_y = start_y.map(|value| -value);
    }
    let mut end_x =
        end_x_percent.map(|value| value / 100.0 * pitch.length_m - pitch.length_m / 2.0);
    let mut end_y = end_y_percent.map(|value| value / 100.0 * pitch.width_m - pitch.width_m / 2.0);
    if is_away {
        end_x = end_x.map(|value| -value);
        end_y = end_y.map(|value| -value);
    }
    // An own goal must sit at the goal of the side credited with it, which in
    // the normalized frame is negative x for the home team and positive x for
    // the away team. F24 records the shot location in the *scoring* direction,
    // so an own goal read through the rule above lands at the opposite end.
    // Mirroring it back is convention-agnostic: it is a no-op on a feed that
    // already reports own goals in the conceding team's frame, and idempotent
    // either way.
    let own_goal_mirrored = own_goal
        && start_x
            .is_some_and(|value| value.abs() >= OWN_GOAL_END_MARGIN_M && (value > 0.0) != is_away);
    if own_goal_mirrored {
        start_x = start_x.map(|value| -value);
        start_y = start_y.map(|value| -value);
        end_x = end_x.map(|value| -value);
        end_y = end_y.map(|value| -value);
    }
    let mut event = base_canonical(CanonicalSeed {
        ordinal,
        source_event_id,
        event_type,
        subtype,
        period_id,
        period_time_ms,
        team_id,
        player_id,
        start_x,
        start_y,
    });
    event.end_x = end_x;
    event.end_y = end_y;
    if event.end_x.is_some() && event.end_y.is_some() {
        event.provenance_json = json!({
            "type": "provided",
            "time": "provided",
            "start": "provided",
            "end": "provided"
        })
        .to_string();
    }
    if own_goal {
        // Which branch of the own-goal rule above ran, so a licensed sample can
        // be audited without re-deriving it from the coordinates.
        let mut provenance: Value =
            serde_json::from_str(&event.provenance_json).unwrap_or_else(|_| json!({}));
        provenance["own_goal_location"] = json!(if own_goal_mirrored {
            "mirrored_to_conceding_goal"
        } else {
            "as_provided"
        });
        event.provenance_json = provenance.to_string();
    }
    event.outcome = attrs
        .get("outcome")
        .and_then(|value| value.parse::<i32>().ok())
        .map(|value| value == 1);
    if type_id == 16 {
        event.outcome = Some(true);
    } else if matches!(type_id, 13..=15) {
        event.outcome = Some(false);
    }
    canonical.push(event);
    Ok(())
}

/// Whether an F24 qualifier marks its goal as an own goal.
///
/// Opta's own-goal marker is the flag qualifier `28`, which carries no value.
/// Only the `280`/`OWN_GOAL` spelling used to be recognized, so on a feed using
/// the flag every own goal fell through to a plain `Shot` with `outcome = true`
/// and was credited to the team that conceded it. Accept both spellings rather
/// than betting on one.
fn is_f24_own_goal_qualifier(qualifier: &EventAttributes) -> bool {
    match qualifier.get("qualifier_id").map(String::as_str) {
        Some("28") => true,
        Some("280") => qualifier
            .get("value")
            .is_some_and(|value| value.eq_ignore_ascii_case("own_goal")),
        _ => false,
    }
}

fn f24_type_name(type_id: i32) -> &'static str {
    match type_id {
        1 => "pass",
        2 => "offside pass",
        3 => "take on",
        4 => "foul",
        5 => "out",
        6 => "corner awarded",
        7 => "tackle",
        8 => "interception",
        10 => "save",
        12 => "clearance",
        13 => "miss",
        14 => "post",
        15 => "attempt saved",
        16 => "goal",
        17 => "card",
        18 => "player off",
        19 => "player on",
        30 => "end",
        32 => "start",
        49 => "ball recovery",
        50 => "dispossessed",
        61 => "ball touch",
        74 => "blocked pass",
        _ => "unknown event",
    }
}

fn parse_match_events(
    path: &Path,
    direction_flips: &HashMap<i32, bool>,
) -> AppResult<ParsedProviderEvents> {
    let xml = read_xml_text(path)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(true);
    let mut current_period = 0;
    let mut current_team: Option<(String, String)> = None;
    let mut actor_team = HashMap::new();
    let mut raw = Vec::new();
    let mut canonical = Vec::new();
    let mut unmapped = BTreeSet::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) if event.name().as_ref() == b"Team" => {
                let attrs = attr_map(&event);
                if let (Some(id), Some(kind)) = (attrs.get("IdTeam"), attrs.get("Type")) {
                    let side = match kind.as_str() {
                        "HomeTeam" => "Home",
                        "AwayTeam" => "Away",
                        _ => "",
                    };
                    if !side.is_empty() {
                        current_team = Some((id.clone(), side.to_string()));
                    }
                }
            }
            Ok(Event::End(event)) if event.name().as_ref() == b"Team" => {
                current_team = None;
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Actor" => {
                if let Some((team_id, side)) = current_team.as_ref() {
                    let attrs = attr_map(&event);
                    if attrs
                        .get("Occupation")
                        .is_some_and(|value| value == "Player")
                    {
                        if let Some(actor_id) = attrs.get("IdActor") {
                            actor_team.insert(actor_id.clone(), (team_id.clone(), side.clone()));
                        }
                    }
                }
            }
            Ok(Event::Start(event)) if event.name().as_ref() == b"EventsHalf" => {
                current_period = attr_map(&event)
                    .get("IdHalf")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
            }
            Ok(Event::Empty(event)) if event.name().as_ref() == b"Event" => {
                let attrs = attr_map(&event);
                let (flip, _) = period_direction_flip(direction_flips, current_period);
                finalize_match_event(
                    attrs,
                    current_period,
                    flip,
                    &actor_team,
                    &mut raw,
                    &mut canonical,
                    &mut unmapped,
                );
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(AppError::ParseError(error.to_string())),
            _ => {}
        }
    }

    enrich_passes_from_receptions(&mut canonical);
    Ok(ParsedProviderEvents {
        raw,
        canonical,
        unmapped_types: unmapped.into_iter().collect(),
    })
}

fn finalize_match_event(
    attrs: HashMap<String, String>,
    period_id: i32,
    flip_coordinates: bool,
    actor_team: &HashMap<String, (String, String)>,
    raw: &mut Vec<RawProviderEvent>,
    canonical: &mut Vec<CanonicalProviderEvent>,
    unmapped: &mut BTreeSet<String>,
) {
    let ordinal = raw.len() as i64;
    let source_event_id = format!("{period_id}-{ordinal}");
    let original_type = attrs.get("EventName").cloned().unwrap_or_default();
    let period_time_ms = attrs
        .get("Time")
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let player_id = attrs
        .get("IdActor1")
        .filter(|value| !value.is_empty())
        .cloned();
    let team_id = player_id
        .as_ref()
        .and_then(|id| actor_team.get(id))
        .map(|(id, _)| id.clone());
    raw.push(RawProviderEvent {
        source_event_id: source_event_id.clone(),
        ordinal,
        period_id,
        period_time_ms,
        original_type: original_type.clone(),
        team_id: team_id.clone(),
        player_id: player_id.clone(),
        raw_payload: serde_json::to_string(&attrs).unwrap_or_else(|_| "{}".to_string()),
    });

    let duel_type = attrs.get("DuelType").cloned().unwrap_or_default();
    let mapping = match original_type.as_str() {
        "Pass" => Some((CanonicalEventType::Pass, None)),
        "Cross" => Some((CanonicalEventType::Pass, Some("cross".to_string()))),
        "Pass assist" => Some((CanonicalEventType::Pass, Some("assist".to_string()))),
        "Shot on target" => Some((CanonicalEventType::Shot, Some("on_target".to_string()))),
        "Shot not on target" => Some((CanonicalEventType::Shot, Some("off_target".to_string()))),
        "Goal" => Some((CanonicalEventType::Shot, Some("goal".to_string()))),
        "Own goal" => Some((CanonicalEventType::OwnGoal, None)),
        "Running with ball" if duel_type.is_empty() => Some((CanonicalEventType::Carry, None)),
        "Running with ball" => Some((
            CanonicalEventType::Dribble,
            Some(duel_type.to_lowercase().replace(' ', "_")),
        )),
        "Reception" => Some((CanonicalEventType::Reception, None)),
        "Tackle" => Some((CanonicalEventType::Tackle, None)),
        "Interception" => Some((
            CanonicalEventType::Recovery,
            Some("interception".to_string()),
        )),
        "Ball recovery" => Some((
            CanonicalEventType::Recovery,
            Some("ball_recovery".to_string()),
        )),
        "Clearance" => Some((CanonicalEventType::Clearance, None)),
        "Clearance uncontrolled" => Some((
            CanonicalEventType::Clearance,
            Some("uncontrolled".to_string()),
        )),
        _ => None,
    };
    let Some((event_type, subtype)) = mapping else {
        unmapped.insert(original_type);
        return;
    };
    let mut start_x = value_f64(&attrs, "LocationX").map(|value| value / 100.0);
    let mut start_y = value_f64(&attrs, "LocationY").map(|value| value / 100.0);
    if flip_coordinates {
        start_x = start_x.map(|value| -value);
        start_y = start_y.map(|value| -value);
    }
    let mut event = base_canonical(CanonicalSeed {
        ordinal,
        source_event_id,
        event_type,
        subtype,
        period_id,
        period_time_ms,
        team_id,
        player_id,
        start_x,
        start_y,
    });
    event.opponent_id = attrs
        .get("IdActor2")
        .filter(|value| !value.is_empty())
        .cloned();
    event.outcome = match attrs.get("Blocked").map(String::as_str) {
        Some("True") => Some(false),
        Some("False") => Some(true),
        _ if original_type == "Goal" || original_type == "Pass assist" => Some(true),
        _ => None,
    };
    let mut facets = Map::new();
    for key in [
        "DuelType",
        "DuelInitiative",
        "DuelWinner",
        "BodyPart",
        "PhaseType",
        "StartOfPlay",
        "AssistType",
        "Blocked",
    ] {
        if let Some(value) = attrs.get(key).filter(|value| !value.is_empty()) {
            facets.insert(key.to_string(), Value::String(value.clone()));
        }
    }
    event.facets_json = Value::Object(facets).to_string();
    canonical.push(event);
}

fn enrich_passes_from_receptions(events: &mut [CanonicalProviderEvent]) {
    for index in 0..events.len() {
        if events[index].event_type != CanonicalEventType::Pass || events[index].end_x.is_some() {
            continue;
        }
        let period = events[index].period_id;
        let time = events[index].period_time_ms;
        let team = events[index].team_id.clone();
        let candidate = events
            .get(index + 1)
            .filter(|event| {
                event.period_id == period
                    && (0..=8_000).contains(&(event.period_time_ms - time))
                    && event.event_type == CanonicalEventType::Reception
                    && event.team_id == team
            })
            .map(|event| {
                (
                    event.player_id.clone(),
                    event.start_x,
                    event.start_y,
                    event.canonical_event_id.clone(),
                )
            });
        if let Some((receiver, x, y, reception_id)) = candidate {
            events[index].receiver_id = receiver;
            events[index].end_x = x;
            events[index].end_y = y;
            events[index].provenance_json = json!({
                "type": "provided",
                "time": "provided",
                "start": "provided",
                "end": "derived",
                "receiver": "derived",
                "derivation": "next_same_team_reception",
                "reception_event_id": reception_id
            })
            .to_string();
        }
    }
}

pub fn stream_provider_tracking<F>(
    bundle: &DetectedProviderBundle,
    mut append_batch: F,
) -> AppResult<TrackingStreamStats>
where
    F: FnMut(&[ProviderFrameSample]) -> AppResult<()>,
{
    match bundle.kind {
        ProviderBundleKind::CanonicalCsv => {
            let frames = crate::parsers::csv::parse_csv_tracking(
                bundle
                    .csv
                    .as_deref()
                    .ok_or_else(|| AppError::InvalidFormat("CSV file is missing".to_string()))?,
            )?;
            let epoch = frames
                .first()
                .map(|frame| frame.timestamp)
                .unwrap_or_default();
            let mut stats = TrackingStreamStats::default();
            for chunk in frames.chunks(FRAME_BATCH_SIZE) {
                let samples = chunk
                    .iter()
                    .enumerate()
                    .map(|(offset, frame)| ProviderFrameSample {
                        frame_id: stats.frame_count + offset as i64,
                        provider_frame_id: frame.frame_id.to_string(),
                        timestamp_ms: ((frame.timestamp - epoch) * 1000.0).round() as i64,
                        absolute_timestamp_ms: (frame.timestamp > 1_000_000_000.0)
                            .then_some((frame.timestamp * 1000.0).round() as i64),
                        period_id: 0,
                        period_time_ms: ((frame.timestamp - epoch) * 1000.0).round() as i64,
                        ball_status: frame.attributes.get("ball_status").cloned(),
                        ball_possession: frame.attributes.get("ball_possession").cloned(),
                        is_gap_fill: false,
                        players: frame
                            .players
                            .iter()
                            .map(|player| ProviderPlayerSample {
                                player_id: player.player_id.clone(),
                                team_id: player.team_id.clone(),
                                jersey: None,
                                is_goalkeeper: false,
                                x: player.x,
                                y: player.y,
                            })
                            .collect(),
                        ball: frame.ball.clone(),
                    })
                    .collect::<Vec<_>>();
                stats.player_rows += samples
                    .iter()
                    .map(|frame| frame.players.len() as i64)
                    .sum::<i64>();
                stats.ball_frames +=
                    samples.iter().filter(|frame| frame.ball.is_some()).count() as i64;
                stats.frame_count += samples.len() as i64;
                append_batch(&samples)?;
            }
            Ok(stats)
        }
        ProviderBundleKind::OptaF24Tracab25 => stream_tracab(bundle, append_batch),
        ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => {
            stream_tgv(bundle, append_batch)
        }
    }
}

fn stream_tracab<F>(
    bundle: &DetectedProviderBundle,
    mut append_batch: F,
) -> AppResult<TrackingStreamStats>
where
    F: FnMut(&[ProviderFrameSample]) -> AppResult<()>,
{
    let metadata = parse_tracab_metadata(
        bundle
            .tracab_metadata
            .as_deref()
            .ok_or_else(|| AppError::InvalidFormat("TRACAB metadata is missing".to_string()))?,
    )?;
    let tracking_path = bundle
        .tracab_tracking
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("TRACAB tracking is missing".to_string()))?;
    let direction_flips = tracab_period_direction_flips(tracking_path, &metadata)?;
    let file = File::open(tracking_path)?;
    let mut batch = Vec::with_capacity(FRAME_BATCH_SIZE);
    let mut stats = TrackingStreamStats::default();
    let mut first_frame = None;
    let mut previous_source_period = None;
    let local_midnight_ms = tracab_local_midnight_ms(bundle);
    for line in BufReader::new(file).lines() {
        let line = line?;
        let mut sections = line.split(':');
        let source_frame = sections
            .next()
            .and_then(|value| value.parse::<i64>().ok())
            .ok_or_else(|| AppError::ParseError("Invalid TRACAB frame ID".to_string()))?;
        let objects = sections.next().unwrap_or_default();
        let ball_text = sections.next().unwrap_or_default();
        let base_frame = *first_frame.get_or_insert(source_frame);
        let (period_id, period_start) = metadata
            .periods
            .iter()
            .find(|(_, start, end)| source_frame >= *start && source_frame <= *end)
            .map(|(id, start, _)| (*id, *start))
            .unwrap_or((0, base_frame));
        let (flip, _) = period_direction_flip(&direction_flips, period_id);
        if let Some((previous_source_frame, previous_period_id)) = previous_source_period {
            if previous_period_id == period_id && source_frame > previous_source_frame + 1 {
                let missing = source_frame - previous_source_frame - 1;
                if missing > MAX_GAP_FILL_FRAMES {
                    return Err(AppError::Validation(format!(
                        "TRACAB gap of {missing} frames exceeds the {MAX_GAP_FILL_FRAMES} \
                         frame limit; the source frame counter is unusable"
                    )));
                }
                for missing_source_frame in previous_source_frame + 1..source_frame {
                    let gap_fill = ProviderFrameSample {
                        frame_id: stats.frame_count + batch.len() as i64,
                        provider_frame_id: missing_source_frame.to_string(),
                        timestamp_ms: ((missing_source_frame - base_frame) as f64
                            / metadata.frame_rate
                            * 1000.0)
                            .round() as i64,
                        absolute_timestamp_ms: local_midnight_ms.map(|midnight| {
                            midnight
                                + (missing_source_frame as f64 / metadata.frame_rate * 1000.0)
                                    .round() as i64
                        }),
                        period_id,
                        period_time_ms: ((missing_source_frame - period_start) as f64
                            / metadata.frame_rate
                            * 1000.0)
                            .round() as i64,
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
        previous_source_period = Some((source_frame, period_id));
        let mut players = Vec::with_capacity(22);
        for object in objects.split(';').filter(|value| !value.is_empty()) {
            let fields = object.split(',').collect::<Vec<_>>();
            if fields.len() < 6 {
                continue;
            }
            let jersey = fields[2].parse::<i32>().ok();
            let Some(jersey) = jersey.filter(|number| *number >= 0) else {
                continue;
            };
            let (team_id, roster) = match fields[0] {
                "1" => (
                    metadata.home_team_id.as_deref().unwrap_or("Home"),
                    &metadata.home_by_jersey,
                ),
                "0" => (
                    metadata.away_team_id.as_deref().unwrap_or("Away"),
                    &metadata.away_by_jersey,
                ),
                _ => continue,
            };
            let player_id = roster
                .get(&jersey)
                .cloned()
                .unwrap_or_else(|| format!("{team_id}_{jersey}"));
            let (Some(mut x), Some(mut y)) = (
                fields[3].parse::<f64>().ok().map(|value| value / 100.0),
                fields[4].parse::<f64>().ok().map(|value| value / 100.0),
            ) else {
                continue;
            };
            if flip {
                x = -x;
                y = -y;
            }
            players.push(ProviderPlayerSample {
                player_id,
                team_id: team_id.to_string(),
                jersey: Some(jersey),
                is_goalkeeper: false,
                x,
                y,
            });
        }
        let ball_fields = ball_text
            .trim_end_matches(';')
            .split(',')
            .collect::<Vec<_>>();
        let ball = if ball_fields.len() >= 3 {
            ball_fields[0]
                .parse::<f64>()
                .ok()
                .zip(ball_fields[1].parse::<f64>().ok())
                .map(|(source_x, source_y)| {
                    let mut x = source_x / 100.0;
                    let mut y = source_y / 100.0;
                    if flip {
                        x = -x;
                        y = -y;
                    }
                    BallPosition {
                        x,
                        y,
                        z: ball_fields[2]
                            .parse::<f64>()
                            .ok()
                            .map(|value| value / 100.0),
                    }
                })
        } else {
            None
        };
        let frame = ProviderFrameSample {
            frame_id: stats.frame_count + batch.len() as i64,
            provider_frame_id: source_frame.to_string(),
            timestamp_ms: ((source_frame - base_frame) as f64 / metadata.frame_rate * 1000.0)
                .round() as i64,
            absolute_timestamp_ms: local_midnight_ms.map(|midnight| {
                midnight + (source_frame as f64 / metadata.frame_rate * 1000.0).round() as i64
            }),
            period_id,
            period_time_ms: ((source_frame - period_start) as f64 / metadata.frame_rate * 1000.0)
                .round() as i64,
            ball_status: ball_fields.get(5).map(|value| (*value).to_string()),
            ball_possession: ball_fields.get(4).map(|value| (*value).to_string()),
            is_gap_fill: false,
            players,
            ball,
        };
        push_tracking_frame(frame, &mut batch, &mut stats, &mut append_batch)?;
    }
    if !batch.is_empty() {
        update_stats(&mut stats, &batch);
        append_batch(&batch)?;
    }
    Ok(stats)
}

fn stream_tgv<F>(
    bundle: &DetectedProviderBundle,
    mut append_batch: F,
) -> AppResult<TrackingStreamStats>
where
    F: FnMut(&[ProviderFrameSample]) -> AppResult<()>,
{
    let expected_interval_ms = match bundle.kind {
        ProviderBundleKind::OptaMatchTgv10 => 100,
        ProviderBundleKind::OptaMatchTgv25 => 40,
        _ => {
            return Err(AppError::Validation(
                "TGV stream requires a Match/TGV adapter".to_string(),
            ));
        }
    };
    let measured_interval_ms = (1_000.0 / bundle.preflight.frame_rate).round() as i64;
    if measured_interval_ms != expected_interval_ms {
        return Err(AppError::Validation(format!(
            "TGV adapter expects {expected_interval_ms} ms but preflight records \
             {measured_interval_ms} ms"
        )));
    }
    let match_path = bundle
        .match_xml
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("Match XML is missing".to_string()))?;
    let (pitch_length_m, pitch_width_m, _) = parse_match_pitch_dimensions(match_path)?;
    let tracking_path = bundle
        .tgv_tracking
        .as_deref()
        .ok_or_else(|| AppError::InvalidFormat("TGV tracking is missing".to_string()))?;
    let direction_flips = tgv_period_direction_flips(tracking_path, pitch_length_m, None)?;
    let match_metadata = parse_match_roster(match_path)?;
    let home_team_id = match_metadata
        .teams
        .iter()
        .find(|team| team.side == "Home")
        .map(|team| team.team_id.clone())
        .unwrap_or_else(|| "Home".to_string());
    let away_team_id = match_metadata
        .teams
        .iter()
        .find(|team| team.side == "Away")
        .map(|team| team.team_id.clone())
        .unwrap_or_else(|| "Away".to_string());
    let file = File::open(
        bundle
            .tgv_tracking
            .as_deref()
            .ok_or_else(|| AppError::InvalidFormat("TGV tracking is missing".to_string()))?,
    )?;
    let mut batch = Vec::with_capacity(FRAME_BATCH_SIZE);
    let mut stats = TrackingStreamStats::default();
    let mut first_epoch: Option<i64> = None;
    let mut previous_epoch: Option<i64> = None;
    let mut previous_period_id = None;
    let mut previous_period_time_ms = None;
    let mut period_transition_count = 0;
    for line in BufReader::new(file).lines() {
        let line = line?;
        let mut sections = line.split(':');
        let _prefix = sections.next().unwrap_or_default();
        let actors = sections.next().unwrap_or_default();
        let ball_text = sections.next().unwrap_or_default();
        let (epoch, period_time_ms, period_id) = parse_tgv_clock(&line)?;
        // Periods 3-5 are extra time and penalties. Rejecting them made every
        // knockout-stage TGV file unimportable, so the stream now accepts any
        // regulation-or-later period and only insists that they arrive in order.
        if !matches!(period_id, 1..=MAX_TGV_PERIOD_ID) {
            return Err(AppError::Validation(format!(
                "Unexpected TGV period ID {period_id}"
            )));
        }
        if let (Some(previous_epoch), Some(previous_period), Some(previous_period_time)) =
            (previous_epoch, previous_period_id, previous_period_time_ms)
        {
            let epoch_delta = epoch - previous_epoch;
            if epoch_delta <= 0 {
                return Err(AppError::Validation(
                    "TGV epochs must be strictly increasing".to_string(),
                ));
            }
            if period_id == previous_period {
                let clock_delta = period_time_ms - previous_period_time;
                if epoch_delta != clock_delta || epoch_delta % expected_interval_ms != 0 {
                    return Err(AppError::Validation(format!(
                        "TGV cadence changed: epoch delta {epoch_delta} ms, \
                         period-clock delta {clock_delta} ms, \
                         expected a multiple of {expected_interval_ms} ms"
                    )));
                }
                // Dropped frames are a normal tracking-feed artefact: keep the
                // timeline continuous with empty gap-fill frames instead of
                // rejecting the whole match, exactly as the TRACAB stream does.
                let missing = epoch_delta / expected_interval_ms - 1;
                if missing > MAX_GAP_FILL_FRAMES {
                    return Err(AppError::Validation(format!(
                        "TGV gap of {missing} frames exceeds the {MAX_GAP_FILL_FRAMES} \
                         frame limit; the source clock is unusable"
                    )));
                }
                let base_epoch = *first_epoch.get_or_insert(previous_epoch);
                for step in 1..=missing {
                    let offset = step * expected_interval_ms;
                    let missing_epoch = previous_epoch + offset;
                    let gap_fill = ProviderFrameSample {
                        frame_id: stats.frame_count + batch.len() as i64,
                        provider_frame_id: missing_epoch.to_string(),
                        timestamp_ms: missing_epoch - base_epoch,
                        absolute_timestamp_ms: Some(missing_epoch),
                        period_id,
                        period_time_ms: previous_period_time + offset,
                        ball_status: None,
                        ball_possession: None,
                        is_gap_fill: true,
                        players: Vec::new(),
                        ball: None,
                    };
                    push_tracking_frame(gap_fill, &mut batch, &mut stats, &mut append_batch)?;
                }
            } else {
                period_transition_count += 1;
                if period_id != previous_period + 1
                    || !(0..=expected_interval_ms).contains(&period_time_ms)
                {
                    return Err(AppError::Validation(format!(
                        "Invalid TGV period transition {previous_period}->{period_id} \
                         at period clock {period_time_ms} ms"
                    )));
                }
            }
        }
        previous_epoch = Some(epoch);
        previous_period_id = Some(period_id);
        previous_period_time_ms = Some(period_time_ms);
        let (flip, _) = period_direction_flip(&direction_flips, period_id);
        let base_epoch = *first_epoch.get_or_insert(epoch);
        let mut players = Vec::with_capacity(22);
        for actor in actors.split(';').filter(|value| !value.is_empty()) {
            let fields = actor.split(',').collect::<Vec<_>>();
            if fields.len() < 5 {
                continue;
            }
            let (team_id, is_goalkeeper) = match fields[0] {
                "0" => (home_team_id.as_str(), false),
                "1" => (away_team_id.as_str(), false),
                "3" => (home_team_id.as_str(), true),
                "4" => (away_team_id.as_str(), true),
                _ => continue,
            };
            let Some(mut x) = fields[3]
                .parse::<f64>()
                .ok()
                .map(|value| value - pitch_length_m / 2.0)
            else {
                continue;
            };
            let Some(mut y) = fields[4]
                .parse::<f64>()
                .ok()
                .map(|value| value - pitch_width_m / 2.0)
            else {
                continue;
            };
            if flip {
                x = -x;
                y = -y;
            }
            players.push(ProviderPlayerSample {
                player_id: fields[1].to_string(),
                team_id: team_id.to_string(),
                jersey: fields[2].parse().ok(),
                is_goalkeeper,
                x,
                y,
            });
        }
        let ball_fields = ball_text
            .trim_end_matches(';')
            .split(',')
            .collect::<Vec<_>>();
        let ball = if ball_fields.len() >= 3 {
            ball_fields[0]
                .parse::<f64>()
                .ok()
                .zip(ball_fields[1].parse::<f64>().ok())
                .map(|(source_x, source_y)| {
                    let mut x = source_x - pitch_length_m / 2.0;
                    let mut y = source_y - pitch_width_m / 2.0;
                    if flip {
                        x = -x;
                        y = -y;
                    }
                    BallPosition {
                        x,
                        y,
                        z: ball_fields[2].parse().ok(),
                    }
                })
        } else {
            None
        };
        let frame = ProviderFrameSample {
            frame_id: stats.frame_count + batch.len() as i64,
            provider_frame_id: epoch.to_string(),
            timestamp_ms: epoch - base_epoch,
            absolute_timestamp_ms: Some(epoch),
            period_id,
            period_time_ms,
            ball_status: None,
            ball_possession: None,
            is_gap_fill: false,
            players,
            ball,
        };
        push_tracking_frame(frame, &mut batch, &mut stats, &mut append_batch)?;
    }
    if !batch.is_empty() {
        update_stats(&mut stats, &batch);
        append_batch(&batch)?;
    }
    // A full match always contains at least the first-to-second-half break.
    // Extra time and penalties add further transitions, so only the absence of
    // any transition still means the file is a fragment rather than a match.
    if stats.frame_count > 0 && period_transition_count == 0 {
        return Err(AppError::Validation(
            "Expected at least one TGV period transition, found none".to_string(),
        ));
    }
    Ok(stats)
}

fn update_stats(stats: &mut TrackingStreamStats, batch: &[ProviderFrameSample]) {
    stats.frame_count += batch.len() as i64;
    stats.player_rows += batch
        .iter()
        .map(|frame| frame.players.len() as i64)
        .sum::<i64>();
    stats.ball_frames += batch.iter().filter(|frame| frame.ball.is_some()).count() as i64;
    stats.gap_filled_frames += batch.iter().filter(|frame| frame.is_gap_fill).count() as i64;
}

fn push_tracking_frame<F>(
    frame: ProviderFrameSample,
    batch: &mut Vec<ProviderFrameSample>,
    stats: &mut TrackingStreamStats,
    append_batch: &mut F,
) -> AppResult<()>
where
    F: FnMut(&[ProviderFrameSample]) -> AppResult<()>,
{
    batch.push(frame);
    if batch.len() == FRAME_BATCH_SIZE {
        update_stats(stats, batch);
        append_batch(batch)?;
        batch.clear();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, BTreeSet};
    use std::env;
    use tempfile::tempdir;

    fn fixture_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/provider")
    }

    fn write_utf16le_fixture(source: &Path, destination: &Path) {
        let xml = fs::read_to_string(source).expect("read UTF-8 fixture template");
        let mut bytes = vec![0xff, 0xfe];
        bytes.extend(xml.encode_utf16().flat_map(u16::to_le_bytes));
        fs::write(destination, bytes).expect("write UTF-16LE fixture");
    }

    fn fixture_summary(
        bundle: &DetectedProviderBundle,
    ) -> (Value, ParsedProviderEvents, Vec<ProviderFrameSample>) {
        let metadata = parse_provider_metadata(bundle).expect("parse fixture metadata");
        let events = parse_provider_events(bundle).expect("parse fixture events");
        let mut frames = Vec::new();
        let stats = stream_provider_tracking(bundle, |batch| {
            frames.extend_from_slice(batch);
            Ok(())
        })
        .expect("parse fixture tracking");
        let mut canonical_counts = BTreeMap::<String, u64>::new();
        for event in &events.canonical {
            *canonical_counts
                .entry(event.event_type.as_str().to_string())
                .or_default() += 1;
        }
        let periods = frames
            .iter()
            .map(|frame| frame.period_id)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let source_frame_ids = frames
            .iter()
            .map(|frame| frame.provider_frame_id.clone())
            .collect::<Vec<_>>();
        (
            json!({
                "adapter": bundle.kind.as_str(),
                "match_id": bundle.preflight.match_id,
                "frame_rate": bundle.preflight.frame_rate,
                "teams": metadata.teams.len(),
                "roster_players": metadata.players.len(),
                "period_metadata": metadata.periods.len(),
                "roster_entries": metadata.roster.len(),
                "identity_links": metadata.identity_links.len(),
                "coordinate_transforms": metadata.transforms.len(),
                "raw_events": events.raw.len(),
                "canonical_events": canonical_counts,
                "unmapped_types": events.unmapped_types,
                "source_frames": stats.frame_count,
                "player_rows": stats.player_rows,
                "ball_frames": stats.ball_frames,
                "periods": periods,
                "source_frame_ids": source_frame_ids,
            }),
            events,
            frames,
        )
    }

    #[test]
    fn sanitized_f24_tracab_bundle_matches_golden_summary() {
        let fixture = fixture_root().join("f24_tracab");
        let bundle = detect_provider_bundle(&[fixture.clone()]).expect("detect F24 fixture");
        let (actual, events, frames) = fixture_summary(&bundle);
        let expected: Value = serde_json::from_reader(
            File::open(fixture.join("golden.json")).expect("open F24 golden"),
        )
        .expect("parse F24 golden");

        assert_eq!(actual, expected);
        assert_eq!(frames[0].ball_status.as_deref(), Some("Alive"));
        assert!(frames[1].is_gap_fill);
        assert!(frames[1].players.is_empty());
        assert!(frames[1].ball.is_none());
        assert_eq!(
            frames
                .iter()
                .map(|frame| frame.provider_frame_id.as_str())
                .collect::<Vec<_>>(),
            ["100", "101", "102", "200", "201"]
        );
        let pass = events
            .canonical
            .iter()
            .find(|event| event.event_type == CanonicalEventType::Pass)
            .expect("canonical pass");
        assert!((pass.end_x.expect("pass end x") - 10.6).abs() < 1e-9);
        assert!((pass.end_y.expect("pass end y") - 3.45).abs() < 1e-9);
        let raw_pass = events
            .raw
            .iter()
            .find(|event| event.source_event_id == "pass-1")
            .expect("raw pass");
        assert!(raw_pass.raw_payload.contains("\"qualifier_id\":\"15\""));
        let metadata = parse_provider_metadata(&bundle).expect("parse F7 and TRACAB metadata");
        let f7_starter = metadata
            .roster
            .iter()
            .find(|entry| entry.source_system == "opta_f7" && entry.source_player_id == "opta-h9")
            .expect("F7 starter");
        assert_eq!(f7_starter.is_starting, Some(true));
        assert_eq!(f7_starter.active_from_period_id, Some(1));
        assert_eq!(f7_starter.active_from_ms, Some(0));
        assert_eq!(f7_starter.display_name.as_deref(), Some("Home Nine"));
        assert_eq!(f7_starter.jersey, Some(9));
        assert!(metadata.transforms.iter().any(|transform| {
            transform.transform_id == "f24-events-home"
                && transform.pitch_length_m == 106.0
                && transform.pitch_width_m == 69.0
        }));
        assert_eq!(metadata.identity_links.len(), 2);
        assert!(metadata
            .identity_links
            .iter()
            .all(|link| link.method == "jersey" && link.status == "proposed"));
    }

    #[test]
    fn sanitized_match_tgv_bundle_matches_golden_summary() {
        let fixture = fixture_root().join("match_tgv");
        let directory = tempdir().expect("temporary Match fixture directory");
        write_utf16le_fixture(
            &fixture.join("Match_fixture.xml.template"),
            &directory.path().join("Match_fixture.xml"),
        );
        fs::copy(
            fixture.join("tracking_tgv_10fps_fixture.txt"),
            directory.path().join("tracking_tgv_10fps_fixture.txt"),
        )
        .expect("copy TGV fixture");
        let bundle = detect_provider_bundle(&[directory.path().to_path_buf()])
            .expect("detect Match/TGV fixture");
        let (actual, events, frames) = fixture_summary(&bundle);
        let expected: Value = serde_json::from_reader(
            File::open(fixture.join("golden.json")).expect("open Match/TGV golden"),
        )
        .expect("parse Match/TGV golden");

        assert_eq!(actual, expected);
        assert!(frames[2].ball.is_none());
        assert!(frames
            .iter()
            .flat_map(|frame| &frame.players)
            .any(|player| player.player_id == "away-1" && player.is_goalkeeper));
        let metadata = parse_provider_metadata(&bundle).expect("parse Match actor metadata");
        assert_eq!(
            metadata
                .players
                .iter()
                .find(|player| player.player_id == "home-9")
                .and_then(|player| player.jersey),
            Some(9)
        );
        let second_half_home = frames[2]
            .players
            .iter()
            .find(|player| player.player_id == "home-9")
            .expect("second-half home player");
        assert_eq!(second_half_home.jersey, Some(9));
        assert!((second_half_home.x + 0.2).abs() < 1e-9);
        let pass = events
            .canonical
            .iter()
            .find(|event| event.event_type == CanonicalEventType::Pass)
            .expect("canonical pass");
        assert_eq!(pass.receiver_id.as_deref(), Some("home-9"));
        assert!(pass.provenance_json.contains("next_same_team_reception"));
        assert!(events.raw.iter().any(|event| event.original_type == "Foul"));
    }

    #[test]
    fn sanitized_match_tgv_25hz_bundle_matches_golden_summary() {
        let fixture = fixture_root().join("match_tgv");
        let directory = tempdir().expect("temporary Match fixture directory");
        write_utf16le_fixture(
            &fixture.join("Match_fixture.xml.template"),
            &directory.path().join("Match_fixture.xml"),
        );
        fs::copy(
            fixture.join("tracking_tgv_25fps_fixture.txt"),
            directory.path().join("tracking_tgv_25fps_fixture.txt"),
        )
        .expect("copy 25 Hz TGV fixture");
        let bundle = detect_provider_bundle(&[directory.path().to_path_buf()])
            .expect("detect 25 Hz Match/TGV fixture");
        let (actual, _, frames) = fixture_summary(&bundle);
        let expected: Value = serde_json::from_reader(
            File::open(fixture.join("golden_25.json")).expect("open 25 Hz Match/TGV golden"),
        )
        .expect("parse 25 Hz Match/TGV golden");

        assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv25);
        assert_eq!(bundle.preflight.frame_rate, 25.0);
        assert_eq!(actual, expected);
        assert_eq!(frames[1].timestamp_ms - frames[0].timestamp_ms, 40);
        assert_eq!(frames[3].period_time_ms - frames[2].period_time_ms, 40);
    }

    fn match_event_start(period_id: i32, flip_coordinates: bool) -> (Option<f64>, Option<f64>) {
        let mut raw = Vec::new();
        let mut canonical = Vec::new();
        let mut unmapped = BTreeSet::new();
        finalize_match_event(
            HashMap::from([
                ("EventName".to_string(), "Pass".to_string()),
                ("Time".to_string(), "100".to_string()),
                ("IdActor1".to_string(), "home-9".to_string()),
                ("LocationX".to_string(), "1000".to_string()),
                ("LocationY".to_string(), "2000".to_string()),
            ]),
            period_id,
            flip_coordinates,
            &HashMap::from([(
                "home-9".to_string(),
                ("home".to_string(), "Home".to_string()),
            )]),
            &mut raw,
            &mut canonical,
            &mut unmapped,
        );
        (canonical[0].start_x, canonical[0].start_y)
    }

    #[test]
    fn match_second_half_event_coordinates_follow_tracking_orientation() {
        assert_eq!(match_event_start(2, true), (Some(-10.0), Some(-20.0)));
    }

    #[test]
    fn match_first_half_event_coordinates_are_the_mirror_of_the_second_half() {
        assert_eq!(match_event_start(1, false), (Some(10.0), Some(20.0)));
    }

    #[test]
    fn match_event_orientation_follows_the_inferred_flip_not_the_period_number() {
        // A period-2 frame whose tracking shows the home team still attacking
        // towards +x must not be mirrored, and a period-1 frame that shows the
        // opposite must be.
        assert_eq!(match_event_start(2, false), (Some(10.0), Some(20.0)));
        assert_eq!(match_event_start(1, true), (Some(-10.0), Some(-20.0)));
    }

    #[test]
    fn assumed_period_flip_mirrors_every_change_of_ends() {
        assert!(!assumed_period_direction_flip(1));
        assert!(assumed_period_direction_flip(2));
        assert!(!assumed_period_direction_flip(3));
        assert!(assumed_period_direction_flip(4));
    }

    #[test]
    fn period_zero_is_never_mirrored_by_the_change_of_ends_assumption() {
        // Frames outside every declared period land on period 0, which is not a
        // playing period; the "even period" branch must not claim it.
        assert!(!assumed_period_direction_flip(0));
        assert!(!period_direction_flip(&HashMap::new(), 0).0);
    }

    #[test]
    fn an_undecided_period_falls_back_to_the_change_of_ends_assumption() {
        let flips = HashMap::from([(1, true)]);
        // An inferred period keeps its inference and is reported as inferred.
        assert_eq!(period_direction_flip(&flips, 1), (true, true));
        // An undecided period falls back, and says so.
        assert_eq!(period_direction_flip(&flips, 2), (true, false));
        assert_eq!(period_direction_flip(&flips, 3), (false, false));
    }

    /// One TRACAB tracking line: `frame:objects:ball:`, where each object is
    /// `team,target,jersey,x,y,speed` with x/y in centimetres.
    fn tracab_line(frame: i64, home_x_cm: &[i64]) -> String {
        let objects = home_x_cm
            .iter()
            .enumerate()
            .map(|(index, x)| format!("1,0,{},{x},0,0", index + 1))
            .collect::<Vec<_>>()
            .join(";");
        format!("{frame}:{objects};:0,0,0;\n")
    }

    fn tracab_flips(lines: &str, periods: Vec<(i32, i64, i64)>) -> HashMap<i32, bool> {
        let directory = tempdir().expect("failed to create temp dir");
        let path = directory.path().join("tracking.dat");
        std::fs::write(&path, lines).expect("failed to write fixture");
        let metadata = TracabMetadata {
            periods,
            ..TracabMetadata::default()
        };
        tracab_period_direction_flips(&path, &metadata).expect("infer flips")
    }

    #[test]
    fn tracab_direction_flips_are_inferred_from_the_home_teams_own_half() {
        let flips = tracab_flips(
            &format!(
                "{}{}",
                tracab_line(1, &[-3_000, -2_000]),
                tracab_line(1_000, &[3_000, 2_000])
            ),
            vec![(1, 1, 999), (2, 1_000, 2_000)],
        );
        assert_eq!(flips.get(&1).copied(), Some(false));
        assert_eq!(flips.get(&2).copied(), Some(true));
    }

    #[test]
    fn tracab_direction_inference_stays_undecided_near_the_centre_line() {
        // Two metres from the centre line is noise, not a kick-off shape. This
        // used to decide the whole period from the sign alone, and the caller
        // then took `false` as if it had been inferred.
        let flips = tracab_flips(&tracab_line(1, &[100, 300]), vec![(1, 1, 999)]);
        assert!(flips.is_empty());
    }

    #[test]
    fn tracab_direction_inference_keeps_looking_past_an_undecided_frame() {
        // The first frame of a period is not always a kick-off shape; the
        // inference must fall through to a later frame that is one instead of
        // locking in whatever the first frame happened to show.
        let flips = tracab_flips(
            &format!(
                "{}{}",
                tracab_line(1, &[100, -200]),
                tracab_line(2, &[3_000, 2_000])
            ),
            vec![(1, 1, 999)],
        );
        assert_eq!(flips.get(&1).copied(), Some(true));
    }

    #[test]
    fn tracab_transforms_record_which_rule_decided_each_period() {
        let transforms = f24_tracab_transforms(
            105.0,
            68.0,
            &[(1, 1, 999), (2, 1_000, 2_000)],
            &HashMap::from([(1, false)]),
        );
        let tracking = |period: i32| {
            transforms
                .iter()
                .find(|transform| {
                    transform.transform_id == format!("tracab-tracking-period-{period}")
                })
                .expect("tracking transform")
        };
        assert!(tracking(1)
            .provenance_json
            .contains("home_mean_x_at_period_start"));
        // Period 2 was never settled by the frames, so it falls back to the
        // change-of-ends assumption — and the transform says so rather than
        // claiming an inference that never happened.
        assert!(tracking(2)
            .provenance_json
            .contains("even_period_change_of_ends_assumption"));
        assert!(tracking(2).source_to_canonical_json.contains("-0.01"));
    }

    #[test]
    fn tgv_direction_flips_are_inferred_from_the_home_teams_own_half() {
        let directory = tempdir().expect("failed to create temp dir");
        let path = directory.path().join("tracking_tgv_10fps.txt");
        // Period 1: home (actor codes 0/3) stands at x≈20 m, i.e. left of the
        // centre line on a 105 m pitch, so it attacks +x and needs no flip.
        // Period 2: the same team stands at x≈85 m and must be mirrored.
        std::fs::write(
            &path,
            "1700000000000;0,1:0,home-9,9,20,34;3,home-1,1,10,34;:52.5,34,0;\n\
             1700000000100;100,1:0,home-9,9,21,34;3,home-1,1,11,34;:52.5,34,0;\n\
             1700000060100;0,2:0,home-9,9,85,34;3,home-1,1,95,34;:52.5,34,0;\n",
        )
        .expect("failed to write fixture");

        let flips = tgv_period_direction_flips(&path, 105.0, None).expect("infer flips");
        assert_eq!(flips.get(&1).copied(), Some(false));
        assert_eq!(flips.get(&2).copied(), Some(true));
    }

    /// A declared period count lets the scan stop at the last kick-off instead
    /// of reading the rest of the match. The trailing line would decide period
    /// 3, so seeing period 3 absent proves the loop really stopped.
    #[test]
    fn a_declared_period_count_stops_the_tgv_scan_at_the_last_kickoff() {
        let directory = tempdir().expect("failed to create temp dir");
        let path = directory.path().join("tracking_tgv_10fps.txt");
        std::fs::write(
            &path,
            "1700000000000;0,1:0,home-9,9,20,34;3,home-1,1,10,34;:52.5,34,0;\n\
             1700000060100;0,2:0,home-9,9,85,34;3,home-1,1,95,34;:52.5,34,0;\n\
             1700000120100;0,3:0,home-9,9,20,34;3,home-1,1,10,34;:52.5,34,0;\n",
        )
        .expect("failed to write fixture");

        let stopped = tgv_period_direction_flips(&path, 105.0, Some(2)).expect("infer flips");
        assert_eq!(stopped.len(), 2, "the scan must stop once both are decided");
        assert_eq!(stopped.get(&3).copied(), None);

        let full = tgv_period_direction_flips(&path, 105.0, None).expect("infer flips");
        assert_eq!(full.get(&3).copied(), Some(false));
    }

    #[test]
    fn tgv_direction_flips_detect_a_first_half_attacking_towards_minus_x() {
        let directory = tempdir().expect("failed to create temp dir");
        let path = directory.path().join("tracking_tgv_10fps.txt");
        std::fs::write(
            &path,
            "1700000000000;0,1:0,home-9,9,85,34;3,home-1,1,95,34;:52.5,34,0;\n\
             1700000060100;0,2:0,home-9,9,20,34;3,home-1,1,10,34;:52.5,34,0;\n",
        )
        .expect("failed to write fixture");

        let flips = tgv_period_direction_flips(&path, 105.0, None).expect("infer flips");
        // The hard-coded "period 2 is mirrored" rule would have produced the
        // exact opposite and mirrored the whole match.
        assert_eq!(flips.get(&1).copied(), Some(true));
        assert_eq!(flips.get(&2).copied(), Some(false));
    }

    #[test]
    fn tgv_periods_leave_canonical_frame_ids_to_the_stream() {
        let directory = tempdir().expect("failed to create temp dir");
        let path = directory.path().join("tracking_tgv_10fps.txt");
        // The third line is the fourth *frame*: one frame was dropped, so the
        // stream inserts a gap fill and every later canonical id shifts by one.
        std::fs::write(
            &path,
            "1700000000000;0,1:0,home-9,9,20,34;:52.5,34,0;\n\
             1700000000200;200,1:0,home-9,9,21,34;:52.5,34,0;\n\
             1700000060200;0,2:0,home-9,9,85,34;:52.5,34,0;\n",
        )
        .expect("failed to write fixture");

        let periods = parse_tgv_periods(&path).expect("parse periods");
        assert_eq!(periods.len(), 2);
        for period in &periods {
            assert_eq!(period.start_frame_id, None);
            assert_eq!(period.end_frame_id, None);
        }
        // The source clock is still fully described.
        assert_eq!(periods[0].start_period_time_ms, 0);
        assert_eq!(periods[0].end_period_time_ms, Some(200));
        assert_eq!(
            periods[1].start_absolute_timestamp_ms,
            Some(1_700_000_060_200)
        );
    }

    #[test]
    fn tgv_direction_inference_stays_undecided_near_the_centre_line() {
        let directory = tempdir().expect("failed to create temp dir");
        let path = directory.path().join("tracking_tgv_10fps.txt");
        // Home players standing on the centre line say nothing about direction.
        std::fs::write(
            &path,
            "1700000000000;0,1:0,home-9,9,52.5,34;3,home-1,1,53.0,34;:52.5,34,0;\n",
        )
        .expect("failed to write fixture");

        let flips = tgv_period_direction_flips(&path, 105.0, None).expect("infer flips");
        assert!(flips.is_empty());
    }

    #[test]
    fn f24_period_start_minutes_cover_extra_time_and_penalties() {
        assert_eq!(f24_period_start_minutes(1), 0.0);
        assert_eq!(f24_period_start_minutes(2), 45.0);
        assert_eq!(f24_period_start_minutes(3), 90.0);
        assert_eq!(f24_period_start_minutes(4), 105.0);
        assert_eq!(f24_period_start_minutes(5), 120.0);
    }

    #[test]
    fn f24_extra_time_events_use_a_period_relative_clock() {
        let mut raw = Vec::new();
        let mut canonical = Vec::new();
        let mut unmapped = BTreeSet::new();
        finalize_f24_event(
            HashMap::from([
                ("id".to_string(), "9001".to_string()),
                ("type_id".to_string(), "1".to_string()),
                ("period_id".to_string(), "3".to_string()),
                ("min".to_string(), "92".to_string()),
                ("sec".to_string(), "30".to_string()),
                ("team_id".to_string(), "home".to_string()),
                ("x".to_string(), "50.0".to_string()),
                ("y".to_string(), "50.0".to_string()),
            ]),
            Vec::new(),
            "away",
            PitchDimensions {
                length_m: 105.0,
                width_m: 68.0,
            },
            &mut raw,
            &mut canonical,
            &mut unmapped,
        )
        .expect("finalize extra-time event");

        // 92:30 in the first extra-time half is 2:30 into period 3, not 92:30.
        assert_eq!(canonical[0].period_time_ms, 150_000);
        assert_eq!(raw[0].period_time_ms, 150_000);
    }

    #[test]
    fn confirmed_fixture_identity_matches_merge_event_and_tracking_id_spaces() {
        let fixture = fixture_root().join("f24_tracab");
        let bundle = detect_provider_bundle(&[fixture]).expect("detect F24 fixture");
        let mut metadata = parse_provider_metadata(&bundle).expect("parse fixture metadata");
        let candidates = provider_identity_candidates(&metadata);
        assert_eq!(candidates.len(), 2);
        assert!(apply_provider_identity_resolutions(&mut metadata, &[]).is_err());

        apply_provider_identity_resolutions(
            &mut metadata,
            &candidates
                .iter()
                .map(|candidate| ProviderIdentityResolution {
                    left_player_id: candidate.left_player_id.clone(),
                    right_player_id: Some(candidate.right_player_id.clone()),
                })
                .collect::<Vec<_>>(),
        )
        .expect("confirm fixture identity candidates");
        assert!(metadata
            .identity_links
            .iter()
            .all(|link| link.user_confirmed && link.status == "confirmed"));

        let mut events = parse_provider_events(&bundle).expect("parse fixture events");
        merge_provider_game_identities(&metadata, &mut events);
        let pass = events
            .canonical
            .iter()
            .find(|event| event.event_type == CanonicalEventType::Pass)
            .expect("canonical pass");
        assert_eq!(pass.player_id.as_deref(), Some("tracking-h9"));
        assert_eq!(pass.team_id.as_deref(), Some("tracking-home"));
    }

    #[test]
    fn sanitized_fixture_rejects_a_malformed_tgv_epoch() {
        let fixture = fixture_root().join("match_tgv");
        let directory = tempdir().expect("temporary malformed fixture directory");
        write_utf16le_fixture(
            &fixture.join("Match_fixture.xml.template"),
            &directory.path().join("Match_fixture.xml"),
        );
        fs::write(
            directory.path().join("tracking_tgv_10fps_fixture.txt"),
            "not-an-epoch;0,1:0,home-9,9,52.5,34::\n",
        )
        .expect("write malformed TGV fixture");
        let error = detect_provider_bundle(&[directory.path().to_path_buf()])
            .expect_err("reject malformed Match/TGV fixture during cadence probing");
        assert!(error.to_string().contains("Invalid TGV epoch"));
    }

    #[test]
    fn sanitized_fixture_rejects_a_filename_cadence_mismatch() {
        let fixture = fixture_root().join("match_tgv");
        let directory = tempdir().expect("temporary cadence-mismatch fixture directory");
        write_utf16le_fixture(
            &fixture.join("Match_fixture.xml.template"),
            &directory.path().join("Match_fixture.xml"),
        );
        fs::copy(
            fixture.join("tracking_tgv_10fps_fixture.txt"),
            directory.path().join("tracking_tgv_25fps_fixture.txt"),
        )
        .expect("copy mismatched TGV fixture");

        let error = detect_provider_bundle(&[directory.path().to_path_buf()])
            .expect_err("reject filename/content cadence mismatch");
        assert!(error.to_string().contains("filename cadence"));
        assert!(error.to_string().contains("measured clocks"));
    }

    #[test]
    fn sanitized_fixture_rejects_a_tgv_filename_match_id_mismatch() {
        let fixture = fixture_root().join("match_tgv");
        let directory = tempdir().expect("temporary match-ID fixture directory");
        write_utf16le_fixture(
            &fixture.join("Match_fixture.xml.template"),
            &directory.path().join("Match_fixture.xml"),
        );
        fs::copy(
            fixture.join("tracking_tgv_25fps_fixture.txt"),
            directory
                .path()
                .join("SOCCER_RAW_GAME_OPT_TGV_25FPS$999999.TXT"),
        )
        .expect("copy mismatched match-ID fixture");

        let error = detect_provider_bundle(&[directory.path().to_path_buf()])
            .expect_err("reject XML/TGV match-ID mismatch");
        assert!(error.to_string().contains("does not match TGV filename ID"));
    }

    #[test]
    fn sanitized_fixture_rejects_an_invalid_tgv_period_reset() {
        let fixture = fixture_root().join("match_tgv");
        let directory = tempdir().expect("temporary invalid-reset fixture directory");
        write_utf16le_fixture(
            &fixture.join("Match_fixture.xml.template"),
            &directory.path().join("Match_fixture.xml"),
        );
        fs::write(
            directory.path().join("tracking_tgv_10fps_fixture.txt"),
            "1700000000000;0,1:0,home-9,9,52.5,34::\n\
             1700000000100;100,1:0,home-9,9,52.6,34::\n\
             1700000060100;500,2:0,home-9,9,52.7,34::\n",
        )
        .expect("write invalid-reset TGV fixture");
        let bundle = detect_provider_bundle(&[directory.path().to_path_buf()])
            .expect("detect invalid-reset Match/TGV fixture");

        let error =
            stream_provider_tracking(&bundle, |_| Ok(())).expect_err("reject invalid period reset");
        assert!(error.to_string().contains("Invalid TGV period transition"));
    }

    /// Tracking feeds drop frames. The stream must keep the timeline continuous
    /// instead of rejecting the match, and must still reject a step that is not
    /// a multiple of the cadence.
    #[test]
    fn sanitized_fixture_gap_fills_dropped_tgv_frames() {
        let fixture = fixture_root().join("match_tgv");
        let directory = tempdir().expect("temporary dropped-frame fixture directory");
        write_utf16le_fixture(
            &fixture.join("Match_fixture.xml.template"),
            &directory.path().join("Match_fixture.xml"),
        );
        fs::write(
            directory.path().join("tracking_tgv_10fps_fixture.txt"),
            "1700000000000;0,1:0,home-9,9,52.5,34::\n\
             1700000000100;100,1:0,home-9,9,52.6,34::\n\
             1700000000400;400,1:0,home-9,9,52.9,34::\n\
             1700000060400;0,2:0,home-9,9,52.7,34::\n",
        )
        .expect("write dropped-frame TGV fixture");
        let bundle = detect_provider_bundle(&[directory.path().to_path_buf()])
            .expect("detect dropped-frame Match/TGV fixture");

        let mut frames = Vec::new();
        let stats = stream_provider_tracking(&bundle, |batch| {
            frames.extend_from_slice(batch);
            Ok(())
        })
        .expect("stream a TGV file with dropped frames");

        assert_eq!(stats.gap_filled_frames, 2);
        assert_eq!(stats.frame_count, 6);
        let filled = frames
            .iter()
            .filter(|frame| frame.is_gap_fill)
            .collect::<Vec<_>>();
        assert_eq!(
            filled
                .iter()
                .map(|frame| frame.period_time_ms)
                .collect::<Vec<_>>(),
            vec![200, 300]
        );
        assert!(filled.iter().all(|frame| frame.players.is_empty()));
        assert!(filled.iter().all(|frame| frame.ball.is_none()));
        assert!(frames
            .windows(2)
            .all(|pair| pair[1].frame_id == pair[0].frame_id + 1));
    }

    #[test]
    fn sanitized_fixture_rejects_a_tgv_step_off_the_cadence_grid() {
        let fixture = fixture_root().join("match_tgv");
        let directory = tempdir().expect("temporary off-grid fixture directory");
        write_utf16le_fixture(
            &fixture.join("Match_fixture.xml.template"),
            &directory.path().join("Match_fixture.xml"),
        );
        fs::write(
            directory.path().join("tracking_tgv_10fps_fixture.txt"),
            "1700000000000;0,1:0,home-9,9,52.5,34::\n\
             1700000000100;100,1:0,home-9,9,52.6,34::\n\
             1700000000250;250,1:0,home-9,9,52.9,34::\n\
             1700000060250;0,2:0,home-9,9,52.7,34::\n",
        )
        .expect("write off-grid TGV fixture");

        let error = detect_provider_bundle(&[directory.path().to_path_buf()])
            .expect_err("reject a step that is not a multiple of the cadence");
        assert!(error.to_string().contains("not a multiple"));
    }

    #[test]
    fn canonical_profiles_keep_the_requested_names() {
        assert_eq!(crate::models::DATABALLPRO_PROFILE, "databallpro");
        assert_eq!(crate::models::DATABALLPY_PROFILE, "databallpy-0.7.3");
    }

    #[test]
    fn extended_types_do_not_change_databallpy_membership() {
        assert!(CanonicalEventType::Pass.is_databallpy());
        assert!(!CanonicalEventType::Carry.is_databallpy());
        assert!(!CanonicalEventType::Reception.is_databallpy());
    }

    #[test]
    fn detects_utf16le_match_xml_without_a_bom() {
        let directory = tempdir().unwrap();
        let match_path = directory.path().join("Match.xml");
        let tracking_path = directory.path().join("tracking_tgv_10fps.txt");
        let xml = r#"<?xml version="1.0"?><Match IdMatch="42" DateAndTime="2026-01-01"><Team IdTeam="1" Type="HomeTeam" Name="Home"/><Team IdTeam="2" Type="AwayTeam" Name="Away"/><Events/></Match>"#;
        let bytes = xml
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>();
        fs::write(&match_path, bytes).unwrap();
        fs::write(
            &tracking_path,
            "0;0,1,0:0,1,9,0,0:0,0,0;\n100;100,1,0:0,1,9,0,0:0,0,0;\n",
        )
        .unwrap();

        let bundle = detect_provider_bundle(&[directory.path().to_path_buf()]).unwrap();
        assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv10);
        assert_eq!(bundle.preflight.match_id.as_deref(), Some("42"));
    }

    #[test]
    fn maps_f24_own_goal_and_pass_end_qualifiers() {
        let mut raw = Vec::new();
        let mut canonical = Vec::new();
        let mut unmapped = BTreeSet::new();
        finalize_f24_event(
            HashMap::from([
                ("id".to_string(), "goal".to_string()),
                ("type_id".to_string(), "16".to_string()),
                ("period_id".to_string(), "1".to_string()),
                ("min".to_string(), "1".to_string()),
                ("sec".to_string(), "2".to_string()),
                ("team_id".to_string(), "home".to_string()),
                ("x".to_string(), "50".to_string()),
                ("y".to_string(), "50".to_string()),
            ]),
            vec![HashMap::from([
                ("qualifier_id".to_string(), "280".to_string()),
                ("value".to_string(), "OWN_GOAL".to_string()),
            ])],
            "away",
            PitchDimensions {
                length_m: 105.0,
                width_m: 68.0,
            },
            &mut raw,
            &mut canonical,
            &mut unmapped,
        )
        .unwrap();
        assert_eq!(canonical[0].event_type, CanonicalEventType::OwnGoal);

        finalize_f24_event(
            HashMap::from([
                ("id".to_string(), "pass".to_string()),
                ("type_id".to_string(), "1".to_string()),
                ("period_id".to_string(), "1".to_string()),
                ("team_id".to_string(), "home".to_string()),
                ("x".to_string(), "10".to_string()),
                ("y".to_string(), "20".to_string()),
            ]),
            vec![
                HashMap::from([
                    ("qualifier_id".to_string(), "140".to_string()),
                    ("value".to_string(), "80".to_string()),
                ]),
                HashMap::from([
                    ("qualifier_id".to_string(), "141".to_string()),
                    ("value".to_string(), "60".to_string()),
                ]),
            ],
            "away",
            PitchDimensions {
                length_m: 105.0,
                width_m: 68.0,
            },
            &mut raw,
            &mut canonical,
            &mut unmapped,
        )
        .unwrap();
        assert!(canonical[1].end_x.is_some());
        assert!(canonical[1].end_y.is_some());
        assert!(canonical[1]
            .provenance_json
            .contains("\"end\":\"provided\""));
    }

    /// One F24 goal at `x`/`y` percent, credited to `team_id`, with the given
    /// qualifiers. The away team is always `"away"`.
    fn f24_goal(
        team_id: &str,
        x: &str,
        y: &str,
        qualifiers: Vec<EventAttributes>,
    ) -> CanonicalProviderEvent {
        let mut raw = Vec::new();
        let mut canonical = Vec::new();
        let mut unmapped = BTreeSet::new();
        finalize_f24_event(
            HashMap::from([
                ("id".to_string(), "goal".to_string()),
                ("type_id".to_string(), "16".to_string()),
                ("period_id".to_string(), "1".to_string()),
                ("team_id".to_string(), team_id.to_string()),
                ("x".to_string(), x.to_string()),
                ("y".to_string(), y.to_string()),
            ]),
            qualifiers,
            "away",
            PitchDimensions {
                length_m: 105.0,
                width_m: 68.0,
            },
            &mut raw,
            &mut canonical,
            &mut unmapped,
        )
        .unwrap();
        canonical.pop().expect("canonical goal")
    }

    fn own_goal_flag_qualifier() -> Vec<EventAttributes> {
        vec![HashMap::from([(
            "qualifier_id".to_string(),
            "28".to_string(),
        )])]
    }

    #[test]
    fn f24_recognizes_the_valueless_own_goal_flag_qualifier() {
        // Opta's own-goal marker is the flag qualifier 28, which carries no
        // value. Only `280`/`OWN_GOAL` used to be recognized, so on a feed using
        // the flag every own goal became a plain shot credited — as a goal — to
        // the team that conceded it.
        let event = f24_goal("home", "2", "50", own_goal_flag_qualifier());
        assert_eq!(event.event_type, CanonicalEventType::OwnGoal);
        let event = f24_goal(
            "home",
            "2",
            "50",
            vec![HashMap::from([
                ("qualifier_id".to_string(), "280".to_string()),
                ("value".to_string(), "OWN_GOAL".to_string()),
            ])],
        );
        assert_eq!(event.event_type, CanonicalEventType::OwnGoal);
    }

    #[test]
    fn a_goal_without_an_own_goal_qualifier_stays_a_shot() {
        let event = f24_goal("home", "98", "50", Vec::new());
        assert_eq!(event.event_type, CanonicalEventType::Shot);
        assert!(event.start_x.is_some_and(|x| x > 0.0));
        assert!(!event.provenance_json.contains("own_goal_location"));
    }

    #[test]
    fn an_own_goal_is_placed_at_the_conceding_teams_goal() {
        // F24 reports the shot location in the scoring direction, so a home own
        // goal arrives at x≈98% and normalizes to the *away* goal. It belongs at
        // the home goal, i.e. negative x.
        let home = f24_goal("home", "98", "50", own_goal_flag_qualifier());
        assert!(
            home.start_x.is_some_and(|x| x < 0.0),
            "home own goal must sit at negative x: {:?}",
            home.start_x
        );
        assert!(home
            .provenance_json
            .contains("\"own_goal_location\":\"mirrored_to_conceding_goal\""));

        // The away team defends positive x, so its own goal mirrors the other
        // way. Away events are already rotated 180°, which puts the raw 98%
        // at negative x.
        let away = f24_goal("away", "98", "50", own_goal_flag_qualifier());
        assert!(
            away.start_x.is_some_and(|x| x > 0.0),
            "away own goal must sit at positive x: {:?}",
            away.start_x
        );
    }

    #[test]
    fn an_own_goal_already_at_the_conceding_goal_is_left_alone() {
        // A feed that reports own goals in the conceding team's own frame needs
        // no correction, and the rule must be a no-op on it rather than
        // mirroring a correct location away.
        let event = f24_goal("home", "2", "50", own_goal_flag_qualifier());
        assert!(event.start_x.is_some_and(|x| x < 0.0));
        assert!(event
            .provenance_json
            .contains("\"own_goal_location\":\"as_provided\""));
    }

    #[test]
    fn an_own_goal_near_the_halfway_line_keeps_its_location() {
        // A deflection around the centre circle says nothing about which goal
        // it went into, so guessing from its sign would be worse than leaving it.
        let event = f24_goal("home", "51", "50", own_goal_flag_qualifier());
        assert!(event.start_x.is_some_and(|x| x > 0.0 && x < 5.0));
        assert!(event
            .provenance_json
            .contains("\"own_goal_location\":\"as_provided\""));
    }

    #[test]
    fn archives_and_verifies_original_provider_bytes() {
        let directory = tempdir().unwrap();
        let source = directory.path().join("tracking.csv");
        fs::write(&source, "frame_id,timestamp,player_id,x,y\n").unwrap();
        let bundle = detect_provider_bundle(std::slice::from_ref(&source)).unwrap();
        let archive = directory.path().join("sources.zip");
        let manifest = archive_provider_bundle(&bundle, &archive).unwrap();
        assert!(archive.is_file());
        assert!(manifest.contains("\"normalization_ruleset\":\"databallpro\""));
        assert!(manifest.contains("\"sha256\""));
    }

    #[test]
    #[ignore = "requires the licensed F24/F7 provider sample"]
    fn parses_full_f24_tracab_sample() {
        let sample = env::var("DATABALLPRO_F24_SAMPLE_DIR")
            .expect("DATABALLPRO_F24_SAMPLE_DIR must point to the sample directory");
        let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
        assert_eq!(bundle.kind, ProviderBundleKind::OptaF24Tracab25);
        assert_eq!(bundle.preflight.frame_rate, 25.0);

        let metadata = parse_provider_metadata(&bundle).unwrap();
        let mut events = parse_provider_events(&bundle).unwrap();
        merge_provider_game_identities(&metadata, &mut events);
        let stats = stream_provider_tracking(&bundle, |_| Ok(())).unwrap();

        assert_eq!(metadata.players.len(), 46);
        assert_eq!(metadata.periods.len(), 2);
        assert_eq!(metadata.transforms.len(), 4);
        assert_eq!(
            metadata
                .roster
                .iter()
                .filter(|entry| entry.source_system == "opta_f7")
                .count(),
            43
        );
        assert_eq!(
            metadata
                .identity_links
                .iter()
                .filter(|link| link.status == "automatic")
                .count(),
            43
        );
        let substituted_on = metadata
            .roster
            .iter()
            .find(|entry| entry.source_system == "opta_f7" && entry.source_player_id == "p549458")
            .expect("F7 substituted player");
        assert_eq!(substituted_on.team_id, "t215");
        assert_eq!(substituted_on.active_from_period_id, Some(2));
        assert_eq!(substituted_on.active_from_ms, Some(1_518_000));
        assert_eq!(events.raw.len(), 1_742);
        let databallpy_counts = events
            .canonical
            .iter()
            .filter(|event| event.event_type.is_databallpy())
            .fold(BTreeMap::<String, usize>::new(), |mut counts, event| {
                *counts
                    .entry(event.event_type.as_str().to_string())
                    .or_default() += 1;
                counts
            });
        assert_eq!(databallpy_counts.get("pass"), Some(&1_056));
        assert_eq!(databallpy_counts.get("shot"), Some(&21));
        assert_eq!(databallpy_counts.get("dribble"), Some(&31));
        assert_eq!(databallpy_counts.get("tackle"), Some(&31));
        assert_eq!(databallpy_counts.values().sum::<usize>(), 1_139);
        assert!(events
            .canonical
            .iter()
            .filter_map(|event| event.player_id.as_deref())
            .all(|player_id| !player_id.starts_with('p')));
        assert!(events.canonical.len() >= 1_100);
        assert_eq!(stats.frame_count, 168_829);
        assert!(stats.player_rows > 3_000_000);
        assert!(stats.ball_frames > 160_000);
    }

    #[test]
    #[ignore = "requires the licensed 16TGV provider sample"]
    fn parses_full_match_tgv_sample() {
        let sample = env::var("DATABALLPRO_TGV_SAMPLE_DIR")
            .expect("DATABALLPRO_TGV_SAMPLE_DIR must point to the sample directory");
        let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
        assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv10);
        assert_eq!(bundle.preflight.frame_rate, 10.0);

        let events = parse_provider_events(&bundle).unwrap();
        let stats = stream_provider_tracking(&bundle, |_| Ok(())).unwrap();

        assert_eq!(events.raw.len(), 2_528);
        assert!(events.canonical.len() >= 2_300);
        assert_eq!(stats.frame_count, 61_591);
        assert!(stats.player_rows > 1_000_000);
        assert!(stats.ball_frames > 60_000);
    }

    #[test]
    #[ignore = "requires the licensed 16TGV 25 Hz provider sample"]
    fn parses_full_match_tgv_25hz_sample() {
        let sample = env::var("DATABALLPRO_TGV_25_SAMPLE_DIR")
            .expect("DATABALLPRO_TGV_25_SAMPLE_DIR must point to the sample directory");
        let bundle = detect_provider_bundle(&[PathBuf::from(sample)]).unwrap();
        assert_eq!(bundle.kind, ProviderBundleKind::OptaMatchTgv25);
        assert_eq!(bundle.preflight.frame_rate, 25.0);

        let metadata = parse_provider_metadata(&bundle).unwrap();
        let events = parse_provider_events(&bundle).unwrap();
        let stats = stream_provider_tracking(&bundle, |_| Ok(())).unwrap();
        let canonical_counts =
            events
                .canonical
                .iter()
                .fold(BTreeMap::<String, usize>::new(), |mut counts, event| {
                    *counts
                        .entry(event.event_type.as_str().to_string())
                        .or_default() += 1;
                    counts
                });

        assert_eq!(metadata.teams.len(), 2);
        assert_eq!(metadata.periods.len(), 2);
        assert_eq!(events.raw.len(), 2_697);
        assert_eq!(events.canonical.len(), 2_541);
        assert_eq!(canonical_counts.get("pass"), Some(&982));
        assert_eq!(canonical_counts.get("shot"), Some(&39));
        assert_eq!(canonical_counts.get("carry"), Some(&689));
        assert_eq!(canonical_counts.get("dribble"), Some(&42));
        assert_eq!(canonical_counts.get("reception"), Some(&733));
        assert_eq!(canonical_counts.get("clearance"), Some(&56));
        assert_eq!(stats.frame_count, 147_002);
        assert_eq!(stats.player_rows, 3_234_029);
        assert_eq!(stats.ball_frames, 147_002);
    }
}
