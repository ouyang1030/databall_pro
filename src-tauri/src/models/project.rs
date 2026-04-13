//! Project model
//!
//! Represents a research project containing video, code window layout, and annotations.

use serde::{Deserialize, Serialize};
use specta::Type;

/// A research project
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub video_path: String,
    pub project_dir: String,
    pub scheme_path: Option<String>,
    /// Sync offset in milliseconds (f64 to support Unix epoch-based tracking timestamps)
    pub sync_offset_ms: f64,
    /// Drift rate for sync correction (1.0 = no drift)
    pub drift_rate: f64,
    pub created_at: String,
    pub updated_at: String,
    /// Last playback position in seconds
    pub last_video_time: f64,
    /// Last zoom level (pixels per second)
    /// Last zoom level (pixels per second)
    pub last_zoom: f64,
    /// Author of the project
    pub author: Option<String>,
    /// Description of the project
    pub description: Option<String>,
    /// Keywords/Tags for the project
    pub keywords: Option<String>,
    /// Base epoch (seconds) subtracted from tracking timestamps during import.
    /// Add this back to get original absolute timestamps (e.g., for export).
    pub tracking_epoch: f64,
}

/// Input for creating a new project
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectInput {
    pub name: String,
    pub video_path: String,
    pub scheme_path: Option<String>,
    pub project_dir: String,
}
