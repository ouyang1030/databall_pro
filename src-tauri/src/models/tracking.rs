//! Tracking data models

use serde::{Deserialize, Serialize};
use specta::Type;

/// Which side of the match a team is playing.
///
/// Resolved once, at the database boundary, from the provider roster's
/// `provider_teams.side` column — the only place that answer is authoritative.
/// It exists so nothing downstream has to guess a side from a team id string.
/// Two heuristics used to do exactly that (`teamSide.ts` in the webview and an
/// `is_home` closure in `db/frames.rs`), and they classified by substring, so
/// a club whose id contains "Home" while playing away was drawn, grouped and
/// measured as the home team.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum TeamSide {
    Home,
    Away,
}

impl TeamSide {
    /// Read the roster's `side` column. `None` for a row that names neither
    /// side, which callers must treat as "unattributed" rather than as away.
    pub fn from_roster(side: &str) -> Option<TeamSide> {
        match side.trim().to_ascii_lowercase().as_str() {
            "home" => Some(TeamSide::Home),
            "away" => Some(TeamSide::Away),
            _ => None,
        }
    }

    pub fn is_home(self) -> bool {
        matches!(self, TeamSide::Home)
    }

    /// The side as stored: `home` or `away`.
    pub fn as_str(self) -> &'static str {
        match self {
            TeamSide::Home => "home",
            TeamSide::Away => "away",
        }
    }
}

/// A single player position at a frame
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerPosition {
    pub player_id: String,
    pub team_id: String,
    /// The roster's answer, or `None` when this dataset never attributed the
    /// player to a side.
    pub side: Option<TeamSide>,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct BallPosition {
    pub x: f64,
    pub y: f64,
    pub z: Option<f64>,
}

/// A single tracking frame with all positions
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackingFrame {
    pub frame_id: i32,
    pub timestamp: f64,
    pub players: Vec<PlayerPosition>,
    pub ball: Option<BallPosition>,
    #[serde(flatten)]
    pub attributes: std::collections::HashMap<String, String>,
}

/// Time span and size of the active tracking dataset.
///
/// Consumers that only need "how long is this match" (sync controls, frame
/// counters) read this instead of holding every frame in the webview.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackingExtent {
    pub start_timestamp: f64,
    pub end_timestamp: f64,
    pub frame_count: i64,
}

/// A bounded slice of tracking frames plus the extent it was cut from.
///
/// `frames` covers the requested range and, when they exist, the frames
/// immediately outside it, so interpolation at a window edge never needs a
/// second round trip.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackingWindow {
    pub frames: Vec<TrackingFrame>,
    pub requested_start: f64,
    pub requested_end: f64,
    pub extent: Option<TrackingExtent>,
}

/// A player that appears in the active tracking dataset.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackedPlayer {
    pub player_id: String,
    pub team_id: String,
    pub side: Option<TeamSide>,
}

/// One sampled position of a single player, used by heatmaps.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackedPlayerPoint {
    pub timestamp: f64,
    pub x: f64,
    pub y: f64,
}

/// Goalkeeper identities derived from the whole dataset.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackedGoalkeepers {
    pub home_player_id: Option<String>,
    pub away_player_id: Option<String>,
}

/// Physical metrics computed per player from tracking data
/// Speed zones (km/h): Walk 0-7, Jog 7-14, Run 14-20, HSR 20-25, Sprint >25
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerPhysicalMetrics {
    pub player_id: String,
    pub team_id: String,
    /// Resolved from the provider roster, like every other side in the app.
    pub side: Option<TeamSide>,
    pub total_distance_km: f64,
    pub walk_distance_km: f64,
    pub jog_distance_km: f64,
    pub run_distance_km: f64,
    pub hsr_distance_km: f64,
    pub sprint_distance_km: f64,
    pub max_speed: f64,
    pub avg_speed: f64,
}

/// A player's most demanding passages, one row for every length.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerPassages {
    pub player_id: String,
    pub team_id: String,
    pub side: Option<TeamSide>,
    pub lengths: Vec<PassageLength>,
}

/// The hardest passages of one length; none where the player was tracked for less.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PassageLength {
    pub minutes: i32,
    /// With the most distance.
    pub distance: Option<Passage>,
    /// With the most distance above 20 km/h.
    pub fast: Option<Passage>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub start_ms: f64,
    pub metres: f64,
    pub fast_metres: f64,
}

/// A player's distance in the speed zones over one period, or over the part of
/// it that was asked for.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ZoneStretch {
    pub period: i32,
    /// From the period's first frame.
    pub start_ms: f64,
    pub length_ms: f64,
    /// Ten seconds each. The last one may be shorter.
    pub parts: Vec<ZonePart>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ZonePart {
    /// In each zone, slowest first.
    pub metres: [f64; 5],
    /// The time in which the player's movement is known.
    pub tracked_ms: f64,
}

/// A team's distance in one minute of one period.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamDistanceTimeSeries {
    pub team_id: String,
    pub side: Option<TeamSide>,
    pub period: i32,
    /// From the period's first frame.
    pub minute: i32,
    pub distance_km: f64,
}

/// Per-player data-quality row for the import QC summary.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerQcRow {
    pub player_id: String,
    pub team_id: String,
    /// Number of frames the player has a position in.
    pub frames_present: i64,
    /// frames_present / dataset total frames × 100 (presence over the match).
    pub coverage_pct: f64,
    /// Effective sampling rate over the player's own active span (Hz).
    pub effective_hz: f64,
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
}

/// Dataset-level data-quality report produced right after import so the analyst
/// can sanity-check tracking data before trusting derived metrics.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackingQcReport {
    /// Distinct frame ids in the dataset.
    pub total_frames: i64,
    /// Total player-position rows (frames × players present).
    pub total_player_rows: i64,
    pub num_players: i64,
    pub duration_sec: f64,
    /// Nominal sampling rate = 1000 / median inter-frame interval.
    pub nominal_hz: f64,
    pub median_dt_ms: f64,
    /// Frames whose timestamp goes backwards relative to the previous frame id.
    pub out_of_order_frames: i64,
    /// Timestamps shared by more than one frame id (duplicate sampling instants).
    pub duplicate_timestamps: i64,
    /// Inter-frame intervals longer than 1.5× the median (dropped samples / gaps).
    pub gap_count: i64,
    pub largest_gap_sec: f64,
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
    pub players: Vec<PlayerQcRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GapType {
    Minor, // 150ms - 500ms
    Macro, // > 500ms
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct GapInterval {
    pub start: f64,
    pub end: f64,
    #[specta(type = String)] // Export as string union type in TS
    pub gap_type: GapType,
}
