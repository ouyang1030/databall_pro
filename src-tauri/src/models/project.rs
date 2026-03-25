//! Project model
//!
//! Represents a research project containing video, coding scheme, and annotations.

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
    /// Sync offset in milliseconds (i32 supports up to ~24 days)
    pub sync_offset_ms: i32,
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
