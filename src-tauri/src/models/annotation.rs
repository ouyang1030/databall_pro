//! Annotation model

use serde::{Deserialize, Serialize};
use specta::Type;

/// A single annotation
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub project_id: String,
    pub category: String,
    pub subcategory: Option<String>,
    pub label: String,
    pub start_frame: i32,
    pub end_frame: Option<i32>,
    pub coder_id: String,
    pub scheme_version: String,
    pub notes: Option<String>,
    pub tags: Vec<String>,
    // The auto-clipped video segment. An absolute path wherever the window
    // sees it; stored relative to the project folder (see
    // `commands::annotation::clip_location`).
    pub clip_path: Option<String>,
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

/// The complete persisted identity of a tag (null clears the subcategory).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationTag {
    pub category: String,
    pub subcategory: Option<String>,
    pub label: String,
}

impl From<&Annotation> for AnnotationTag {
    fn from(annotation: &Annotation) -> Self {
        Self {
            category: annotation.category.clone(),
            subcategory: annotation.subcategory.clone(),
            label: annotation.label.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RetagAnnotation {
    pub id: String,
    pub project_id: String,
    pub expected_tag: AnnotationTag,
    pub tag: AnnotationTag,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RetagAnnotationResult {
    pub annotation: Annotation,
    pub previous_tag: AnnotationTag,
    pub changed: bool,
}
