use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;

use super::tracking::BallPosition;

pub const DATABALLPRO_PROFILE: &str = "databallpro";
pub const DATABALLPY_PROFILE: &str = "databallpy-0.7.3";
/// Names the rules that turn provider rows into canonical ones, and is stored
/// on every row they produce. A change that can alter a stored value needs a
/// new name, so a dataset says which rules it was imported under.
///
/// `databallpro-2`: a Match XML shot succeeds only by scoring and a pass by
/// reaching a team-mate — `Blocked="False"` no longer counts as success, and
/// other types carry no outcome; TRACAB match officials are left off the
/// roster. `databallpro-1` is everything imported before that.
pub const PROVIDER_NORMALIZATION_VERSION: &str = "databallpro-2";
/// Stays at `-1` while the application is in closed testing: column changes
/// made before the public release do not rename the format.
pub const PROVIDER_EXPORT_SCHEMA_VERSION: &str = "databallpro-export-1";

/// Match-clock minute at which a period starts: 45 for the second half, 90
/// and 105 for extra time, 120 for a shoot-out. Anything else — the first
/// half, and the pre- and post-match periods some feeds carry — starts at 0.
pub fn period_start_minutes(period_id: i32) -> i64 {
    match period_id {
        2 => 45,
        3 => 90,
        4 => 105,
        5 => 120,
        _ => 0,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ProviderBundleKind {
    CanonicalCsv,
    OptaF24Tracab25,
    OptaMatchTgv10,
    OptaMatchTgv25,
    // FIFA event JSON Lines, match metadata JSON and a zip of 50 Hz
    // `.enriched` tracking documents.
    Fifa,
}

impl ProviderBundleKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::CanonicalCsv => "canonical_csv",
            Self::OptaF24Tracab25 => "opta_f24_tracab_25",
            Self::OptaMatchTgv10 => "opta_match_tgv_10",
            Self::OptaMatchTgv25 => "opta_match_tgv_25",
            Self::Fifa => "fifa",
        }
    }

    pub fn parse_kind(s: &str) -> Option<Self> {
        match s {
            "canonical_csv" => Some(Self::CanonicalCsv),
            "opta_f24_tracab_25" => Some(Self::OptaF24Tracab25),
            "opta_match_tgv_10" => Some(Self::OptaMatchTgv10),
            "opta_match_tgv_25" => Some(Self::OptaMatchTgv25),
            "fifa" => Some(Self::Fifa),
            _ => None,
        }
    }

    /// Source of the tracking rows represented by this bundle. The hybrid
    /// F24/TRACAB bundle has Opta events but TRACAB tracking, so this must not
    /// be reused as an event-source label.
    pub fn tracking_source_name(self) -> &'static str {
        match self {
            Self::CanonicalCsv => "csv",
            Self::OptaF24Tracab25 => "tracab",
            Self::OptaMatchTgv10 | Self::OptaMatchTgv25 => "opta",
            Self::Fifa => "fifa",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CanonicalEventType {
    Pass,
    Shot,
    OwnGoal,
    Dribble,
    Tackle,
    Carry,
    Reception,
    Recovery,
    Clearance,
    // Extended types first delivered by FIFA data. None of them overlaps an
    // older type, so adding them changed no stored value.
    Block,
    Duel,
    Foul,
    Offside,
    FreeKick,
    Corner,
    GoalKick,
    KickOff,
    Save,
    Pressure,
    Offer,
}

impl CanonicalEventType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Pass => "pass",
            Self::Shot => "shot",
            Self::OwnGoal => "own_goal",
            Self::Dribble => "dribble",
            Self::Tackle => "tackle",
            Self::Carry => "carry",
            Self::Reception => "reception",
            Self::Recovery => "recovery",
            Self::Clearance => "clearance",
            Self::Block => "block",
            Self::Duel => "duel",
            Self::Foul => "foul",
            Self::Offside => "offside",
            Self::FreeKick => "free_kick",
            Self::Corner => "corner",
            Self::GoalKick => "goal_kick",
            Self::KickOff => "kick_off",
            Self::Save => "save",
            Self::Pressure => "pressure",
            Self::Offer => "offer",
        }
    }

    #[cfg(test)]
    pub fn is_databallpy(&self) -> bool {
        matches!(
            self,
            Self::Pass | Self::Shot | Self::OwnGoal | Self::Dribble | Self::Tackle
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderPlayerSample {
    pub player_id: String,
    pub team_id: String,
    pub jersey: Option<i32>,
    pub is_goalkeeper: bool,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderTeamMetadata {
    pub team_id: String,
    pub side: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderPlayerMetadata {
    pub player_id: String,
    pub team_id: String,
    pub side: String,
    pub name: Option<String>,
    pub jersey: Option<i32>,
    pub is_goalkeeper: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProviderPeriodMetadata {
    pub period_id: i32,
    pub source_period_id: String,
    pub start_frame_id: Option<i64>,
    pub end_frame_id: Option<i64>,
    pub start_provider_frame_id: Option<String>,
    pub end_provider_frame_id: Option<String>,
    pub start_period_time_ms: i64,
    pub end_period_time_ms: Option<i64>,
    pub start_absolute_timestamp_ms: Option<i64>,
    pub end_absolute_timestamp_ms: Option<i64>,
    pub is_playing_period: bool,
    pub provenance_json: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProviderRosterEntry {
    pub roster_entry_id: String,
    pub source_system: String,
    pub source_player_id: String,
    pub canonical_player_id: Option<String>,
    pub team_id: String,
    pub side: String,
    pub display_name: Option<String>,
    pub jersey: Option<i32>,
    pub position: Option<String>,
    pub is_starting: Option<bool>,
    pub is_goalkeeper: bool,
    pub active_from_period_id: Option<i32>,
    pub active_from_ms: Option<i64>,
    pub active_to_period_id: Option<i32>,
    pub active_to_ms: Option<i64>,
    pub provenance_json: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProviderIdentityLink {
    pub identity_link_id: String,
    pub left_source_system: String,
    pub left_player_id: String,
    pub right_source_system: String,
    pub right_player_id: String,
    pub canonical_player_id: Option<String>,
    pub team_id: Option<String>,
    pub method: String,
    pub confidence: Option<f64>,
    pub status: String,
    pub user_confirmed: bool,
    pub evidence_json: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProviderCoordinateTransform {
    pub transform_id: String,
    pub domain: String,
    pub period_id: Option<i32>,
    pub source_system: String,
    pub source_units: String,
    pub source_origin: String,
    pub target_origin: String,
    pub pitch_length_m: f64,
    pub pitch_width_m: f64,
    pub source_to_canonical_json: String,
    pub canonical_to_source_json: String,
    pub orientation_policy: String,
    pub normalization_version: String,
    pub provenance_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderFrameSample {
    pub frame_id: i64,
    pub provider_frame_id: String,
    pub timestamp_ms: i64,
    pub absolute_timestamp_ms: Option<i64>,
    pub period_id: i32,
    pub period_time_ms: i64,
    pub ball_status: Option<String>,
    pub ball_possession: Option<String>,
    pub is_gap_fill: bool,
    pub players: Vec<ProviderPlayerSample>,
    pub ball: Option<BallPosition>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawProviderEvent {
    pub source_event_id: String,
    pub ordinal: i64,
    pub period_id: i32,
    pub period_time_ms: i64,
    pub original_type: String,
    pub team_id: Option<String>,
    pub player_id: Option<String>,
    pub raw_payload: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanonicalProviderEvent {
    /// The event's identity within its dataset, in the database and in every
    /// exported file: the raw event's ordinal for a native bundle, the file's
    /// own event number for a CSV.
    pub event_id: i64,
    pub source_event_id: String,
    pub event_type: CanonicalEventType,
    pub subtype: Option<String>,
    pub period_id: i32,
    pub period_time_ms: i64,
    pub team_id: Option<String>,
    pub player_id: Option<String>,
    pub opponent_id: Option<String>,
    pub receiver_id: Option<String>,
    pub start_x: Option<f64>,
    pub start_y: Option<f64>,
    pub end_x: Option<f64>,
    pub end_y: Option<f64>,
    pub outcome: Option<bool>,
    pub facets_json: String,
    pub provenance_json: String,
    pub frame_id: Option<i64>,
    pub sync_offset_ms: Option<i64>,
    pub sync_method: Option<String>,
    pub sync_confidence: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAnalysisTeam {
    pub team_id: String,
    pub side: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAnalysisPlayer {
    pub player_id: String,
    pub team_id: String,
    pub side: String,
    pub name: Option<String>,
    pub jersey: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAnalysisEvent {
    /// `provider_events.event_id`, as text because the dialogs use it as a key.
    pub event_id: String,
    pub event_type: String,
    pub frame_id: Option<i64>,
    pub timestamp: f64,
    pub period_id: i32,
    pub subtype: Option<String>,
    pub receiver_id: Option<String>,
    pub outcome: Option<bool>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    /// Where the event ends, projected like `x` and `y`.
    pub end: Option<(f64, f64)>,
    /// Start to end in real metres, in the same directions as `x` and `y`.
    pub displacement: Option<(f64, f64)>,
    /// An F24 offside pass, which the feed records as successful.
    pub offside: bool,
    pub team_id: Option<String>,
    pub team_side: Option<String>,
    pub player_id: Option<String>,
}

/// Where the outcomes of a dataset's passes come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PassOutcomes {
    /// The feed states each pass's outcome and end.
    Recorded,
    /// Read from the reception that follows: a pass without one, lost or not,
    /// has neither an outcome nor an end, unless the feed marks it blocked.
    Received,
    /// The file has none.
    Missing,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAnalysisData {
    pub teams: Vec<ProviderAnalysisTeam>,
    pub players: Vec<ProviderAnalysisPlayer>,
    pub events: Vec<ProviderAnalysisEvent>,
    // Playing period number and first observed data time in seconds.
    pub period_starts: Vec<(i32, f64)>,
    /// The last observed data time of each of those periods, in their order.
    pub period_ends: Vec<f64>,
    pub pass_outcomes: PassOutcomes,
    /// Whether the home team is known to attack towards positive x throughout.
    pub home_attacks_right: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderFileSummary {
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderIdentityCandidate {
    pub identity_link_id: String,
    pub left_player_id: String,
    pub left_name: Option<String>,
    pub left_jersey: Option<i32>,
    pub left_team_id: String,
    pub right_player_id: String,
    pub right_name: Option<String>,
    pub right_jersey: Option<i32>,
    pub right_team_id: String,
    pub method: String,
    pub confidence: Option<f64>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderIdentityResolution {
    pub left_player_id: String,
    pub right_player_id: Option<String>,
}

/// What the user typed in the import dialog, overriding the bundle's own
/// metadata.
///
/// Only the canonical-CSV adapter consumes these: that format carries no team
/// names at all, so the dialog is their only source. Bundles that ship a roster
/// of their own (F24/F7, TGV) take their names from it and ignore this.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderImportOverrides {
    pub home_team: Option<String>,
    pub away_team: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderBundlePreflight {
    pub kind: ProviderBundleKind,
    pub match_id: Option<String>,
    pub home_team: Option<String>,
    pub away_team: Option<String>,
    pub match_date: Option<String>,
    pub frame_rate: f64,
    pub files: Vec<ProviderFileSummary>,
    pub warnings: Vec<String>,
    pub automatic_identity_matches: u64,
    pub identity_candidates: Vec<ProviderIdentityCandidate>,
    /// When `kind` is `CanonicalCsv`, an optional hint describing the CSV's
    /// origin (e.g. `"databallpy"`) so the UI can display a more specific label
    /// without changing the import pipeline.
    pub csv_source_hint: Option<String>,
    /// Coded timelines found among a FIFA bundle's files. They are not part of
    /// the dataset: chosen rows become annotations after its import.
    pub timelines: Vec<super::FifaTimelineSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderImportDiagnostics {
    pub dataset_id: String,
    pub kind: ProviderBundleKind,
    pub raw_event_count: i64,
    pub canonical_event_count: i64,
    pub databallpy_event_count: i64,
    pub canonical_event_counts: HashMap<String, i64>,
    pub synchronized_event_count: i64,
    pub average_sync_confidence: Option<f64>,
    pub frame_count: i64,
    pub player_row_count: i64,
    pub ball_frame_count: i64,
    pub quality: Option<ProviderQualityReport>,
    pub unmapped_event_types: Vec<String>,
    pub warnings: Vec<String>,
}

/// A quality warning translated by the UI using its code and parameters.
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderQualityWarning {
    pub code: String,
    pub params: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderQualityReport {
    pub thresholds_version: String,
    pub evaluated_frame_count: i64,
    pub evaluated_alive_frame_count: i64,
    pub ball_missing_pct_alive: f64,
    pub longest_ball_missing_sec_alive: f64,
    pub ball_speed_invalid_pct_alive: f64,
    pub longest_ball_speed_invalid_sec_alive: f64,
    pub players_over_speed_threshold: i64,
    pub players_with_long_tracking_gap: i64,
    pub longest_player_tracking_gap_sec: f64,
    pub alive_home_under_seven_sec: f64,
    pub alive_away_under_seven_sec: f64,
    pub alive_ball_missing_sec: f64,
    pub kickoff_periods_checked: i64,
    pub kickoff_periods_near_center: i64,
    pub synchronization_allowed: bool,
    pub warnings: Vec<ProviderQualityWarning>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ProviderExportKind {
    Tracking,
    Events,
}

impl ProviderExportKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tracking => "tracking",
            Self::Events => "events",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderExportFile {
    pub kind: ProviderExportKind,
    pub path: String,
    pub format: String,
    pub row_count: u64,
    pub size_bytes: u64,
    pub schema_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderImportResult {
    pub imported: bool,
    pub diagnostics: ProviderImportDiagnostics,
    pub exports: Vec<ProviderExportFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderImportProgress {
    pub dataset_id: String,
    pub stage: String,
    pub completed: u64,
    pub total: Option<u64>,
    pub message: String,
}

#[cfg(test)]
mod tests {
    use super::ProviderBundleKind;

    #[test]
    fn tracking_source_names_distinguish_native_and_external_inputs() {
        assert_eq!(
            ProviderBundleKind::CanonicalCsv.tracking_source_name(),
            "csv"
        );
        assert_eq!(
            ProviderBundleKind::OptaF24Tracab25.tracking_source_name(),
            "tracab"
        );
        assert_eq!(
            ProviderBundleKind::OptaMatchTgv10.tracking_source_name(),
            "opta"
        );
        assert_eq!(
            ProviderBundleKind::OptaMatchTgv25.tracking_source_name(),
            "opta"
        );
        assert_eq!(ProviderBundleKind::Fifa.tracking_source_name(), "fifa");
    }

    #[test]
    fn the_fifa_kind_round_trips_through_its_stored_name() {
        assert_eq!(ProviderBundleKind::Fifa.as_str(), "fifa");
        assert_eq!(
            ProviderBundleKind::parse_kind("fifa"),
            Some(ProviderBundleKind::Fifa)
        );
    }
}
