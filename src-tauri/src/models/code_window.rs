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
    /// A `qualifier` button that removes the other qualifiers of its group
    /// when it adds its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replaces_group: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize, Type, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CodeWindowLayout {
    pub version: String,
    pub buttons: Vec<CodeButton>,
}
