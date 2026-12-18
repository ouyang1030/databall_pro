//! Provider bundle adapters: from a set of dropped files to canonical tables.
//!
//! Every format goes through the same four phases, which are the four public
//! functions here — detect the bundle, parse its metadata, parse its events,
//! stream its tracking. Each is a thin dispatcher on `bundle.kind`; the work
//! lives in one module per format:
//!
//! - [`canonical_csv`] — databallpy-shaped wide CSV (tracking and events in one file)
//! - [`tracab`] — Opta F24/F7 events + TRACAB tracking
//! - [`tgv`] — Opta Match XML + TGV tracking
//! - [`fifa`] — FIFA EFI event JSON Lines, metadata JSON and zipped tracking
//!
//! and in three shared ones: [`detect`] (what did the user actually give us),
//! [`identity`] (matching players across two feeds), [`geometry`] (which way
//! each period is played, and how coordinates map onto the canonical pitch),
//! plus [`archive`] (the byte-preserving snapshot of the sources).
//!
//! What stays in this file is what all of them share: the bundle and result
//! types, the canonical-event constructor, the XML reader helpers, and the
//! batching invariants of the tracking stream.

mod archive;
mod canonical_csv;
mod detect;
mod fifa;
mod geometry;
mod identity;
mod tgv;
mod tracab;

// The sub-modules are an implementation detail: the module root keeps the flat
// namespace the rest of the crate imports from.
use detect::*;
use geometry::*;
use identity::*;
use tgv::*;
use tracab::*;

pub use archive::{
    archive_provider_bundle, hash_provider_bundle, is_valid_zip_archive,
    provider_bundle_fingerprint, provider_bundle_shape, zip_entry_count, ProviderSourceFingerprint,
};
pub use detect::detect_provider_bundle;
pub use identity::{
    apply_provider_identity_resolutions, merge_provider_game_identities,
    provider_identity_candidates,
};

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

/// Frames staged per `append_provider_frames` call.
///
/// Each batch is one DuckDB transaction over three appenders, so this is the
/// commit granularity of the whole tracking load. At 1,000 a 25 Hz match paid
/// for 135 transactions; 10,000 makes it 14, measured ~1.5x faster end to end
/// on a 135k-frame match. One batch for the whole match gained nothing further,
/// so this is the knee rather than a number picked for being round.
///
/// It cannot affect what is stored: frame ids come from a running counter
/// (`stats.frame_count + batch.len()`), never from a position within a batch.
///
/// What it buys with is bounded: peak memory is one batch of samples (measured
/// 2.4 MB -> 23.6 MB for 10,000 frames x 22 players), and import progress and
/// cancellation are both checked once per batch, so the response to Cancel
/// goes from ~30 ms to ~200 ms.
const FRAME_BATCH_SIZE: usize = 10_000;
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
    pub fifa: Option<fifa::FifaFiles>,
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
    /// What the adapter found suspect but imported anyway. They join the
    /// preflight's warnings, which the import dialog does not show, and the
    /// import's diagnostics, which the data quality dialog lists.
    pub warnings: Vec<String>,
}

#[derive(Debug, Default)]
pub struct TrackingStreamStats {
    pub frame_count: i64,
    pub player_rows: i64,
    pub ball_frames: i64,
    pub gap_filled_frames: i64,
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

pub fn parse_provider_metadata(
    bundle: &DetectedProviderBundle,
) -> AppResult<ParsedProviderMetadata> {
    match bundle.kind {
        ProviderBundleKind::CanonicalCsv => canonical_csv::parse_metadata(bundle),
        ProviderBundleKind::OptaF24Tracab25 => tracab::parse_metadata(bundle),
        ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => {
            tgv::parse_metadata(bundle)
        }
        ProviderBundleKind::Fifa => fifa::parse_metadata(bundle),
    }
}

pub fn parse_provider_events(bundle: &DetectedProviderBundle) -> AppResult<ParsedProviderEvents> {
    match bundle.kind {
        ProviderBundleKind::CanonicalCsv => canonical_csv::parse_events(bundle),
        ProviderBundleKind::OptaF24Tracab25 => tracab::parse_events(bundle),
        ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => {
            tgv::parse_events(bundle)
        }
        ProviderBundleKind::Fifa => fifa::parse_events(bundle),
    }
}

fn value_f64(attrs: &HashMap<String, String>, key: &str) -> Option<f64> {
    attrs.get(key).and_then(|value| value.parse().ok())
}

fn base_canonical(seed: CanonicalSeed) -> CanonicalProviderEvent {
    let start_known = seed.start_x.is_some() && seed.start_y.is_some();
    CanonicalProviderEvent {
        event_id: seed.ordinal,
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

pub fn stream_provider_tracking<F>(
    bundle: &DetectedProviderBundle,
    append_batch: F,
) -> AppResult<TrackingStreamStats>
where
    F: FnMut(&[ProviderFrameSample]) -> AppResult<()>,
{
    match bundle.kind {
        ProviderBundleKind::CanonicalCsv => canonical_csv::stream_tracking(bundle, append_batch),
        ProviderBundleKind::OptaF24Tracab25 => stream_tracab(bundle, append_batch),
        ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => {
            stream_tgv(bundle, append_batch)
        }
        ProviderBundleKind::Fifa => fifa::stream_tracking(bundle, append_batch),
    }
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
mod tests;
