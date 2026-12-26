//! Annotation model

use super::TeamSide;
use serde::{Deserialize, Serialize};
use specta::Type;

/// A descriptor attached to an annotation beside its tag, as a Sportscode
/// label is attached to an instance: a text with an optional group, such as
/// `Outcome: Won` or `Player: 10`. An annotation holds any number of them.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Qualifier {
    pub group: Option<String>,
    pub text: String,
}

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
    pub qualifiers: Vec<Qualifier>,
    /// The team the annotation belongs to; none for an annotation of no team.
    pub team: Option<TeamSide>,
    // The auto-clipped video segment. An absolute path wherever the window
    // sees it; stored relative to the project folder (see
    // `commands::annotation::clip_location`).
    pub clip_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateAnnotation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_start_ms: Option<i32>,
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
    pub qualifiers: Option<Vec<Qualifier>>,
    pub team: Option<TeamSide>,
}

/// Input for updating an existing annotation
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAnnotation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_end_ms: Option<i32>,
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
    /// The team the annotation has now; the retag fails when it has another.
    pub expected_team: Option<TeamSide>,
    /// The team the annotation takes: the new button's, or its own kept.
    pub team: Option<TeamSide>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RetagAnnotationResult {
    pub annotation: Annotation,
    pub previous_tag: AnnotationTag,
    pub previous_team: Option<TeamSide>,
    pub changed: bool,
}

/// Replace an annotation's qualifiers, provided they are still `expected`.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetAnnotationQualifiers {
    pub id: String,
    pub project_id: String,
    pub expected: Vec<Qualifier>,
    pub qualifiers: Vec<Qualifier>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetAnnotationQualifiersResult {
    pub annotation: Annotation,
    pub previous: Vec<Qualifier>,
    pub changed: bool,
}

/// Replace an annotation's team, provided it is still `expected`.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetAnnotationTeam {
    pub id: String,
    pub project_id: String,
    pub expected: Option<TeamSide>,
    pub team: Option<TeamSide>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetAnnotationTeamResult {
    pub annotation: Annotation,
    pub previous: Option<TeamSide>,
    pub changed: bool,
}
