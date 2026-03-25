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
