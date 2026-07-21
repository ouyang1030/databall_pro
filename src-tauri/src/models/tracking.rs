//! Tracking data models

use serde::{Deserialize, Serialize};
use specta::Type;

/// A single player position at a frame
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerPosition {
    pub player_id: String,
    pub team_id: String,
    pub x: f64,
    pub y: f64,
}

/// Ball position at a frame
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

/// Physical metrics computed per player from tracking data
/// Speed zones (km/h): Walk 0-7, Jog 7-14, Run 14-20, HSR 20-25, Sprint >25
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlayerPhysicalMetrics {
    pub player_id: String,
    pub team_id: String,
    pub total_distance_km: f64,
    pub walk_distance_km: f64,
    pub jog_distance_km: f64,
    pub run_distance_km: f64,
    pub hsr_distance_km: f64,
    pub sprint_distance_km: f64,
    pub max_speed: f64,
    pub avg_speed: f64,
}

/// Team cumulative distance per minute for time-series visualization
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamDistanceTimeSeries {
    pub team_id: String,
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
