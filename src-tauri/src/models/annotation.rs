//! Annotation model

use serde::{Deserialize, Serialize};
use specta::Type;

/// A single annotation
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub project_id: String,
    pub category: String,            // Phase
    pub subcategory: Option<String>, // Subphase
    pub label: String,               // Formation/Action
    pub start_frame: i32,
    pub end_frame: Option<i32>,
    pub coder_id: String,
    pub scheme_version: String,
    pub notes: Option<String>,
    pub tags: Vec<String>,
    pub clip_path: Option<String>, // Path to auto-clipped video segment
    pub created_at: String,
    pub updated_at: String,
}

/// Input for creating a new annotation
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateAnnotation {
    pub id: Option<String>,
    pub project_id: String,
    pub start_frame: i32,
    pub end_frame: Option<i32>,
    pub category: String,
    pub subcategory: Option<String>,
    pub label: String,
    pub coder_id: String,
    pub scheme_version: String,
    pub notes: Option<String>,
    pub tags: Option<Vec<String>>,
}

/// Input for updating an existing annotation
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAnnotation {
    pub id: String,
    pub project_id: String,
    pub start_frame: Option<i32>,
    pub end_frame: Option<i32>,
    pub label: Option<String>,
    pub notes: Option<String>,
}
