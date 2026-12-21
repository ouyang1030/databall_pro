use super::TeamSide;
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Serialize, Deserialize, Type, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CodeButton {
    pub id: String,
    pub label: String,
    pub color: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub category: String,
    pub subcategory: Option<String>,
    pub parent_id: Option<String>,
    pub shortcut: Option<String>,
    pub z_index: i32,
    #[serde(default)]
    pub button_type: Option<String>,
    /// The group of the qualifier a `qualifier` button attaches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub qualifier_group: Option<String>,
    /// The codes a `qualifier` button or `text` header shows for: the target
    /// annotation's category, subcategory or label must be one of them. None
    /// shows it always.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_codes: Option<Vec<String>>,
    /// The team a tag button records, or the team a `team` button sets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team: Option<TeamSide>,
}

/// A qualifier group set to single choice: an annotation keeps one qualifier
/// of it, so adding another replaces it. Groups not listed are multiple
/// choice.
#[derive(Debug, Serialize, Deserialize, Type, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QualifierGroup {
    pub name: String,
    pub single: bool,
}

#[derive(Debug, Serialize, Deserialize, Type, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CodeWindowLayout {
    pub version: String,
    pub buttons: Vec<CodeButton>,
    /// Single-choice qualifier groups; absent from layouts that set none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub qualifier_groups: Option<Vec<QualifierGroup>>,
}
