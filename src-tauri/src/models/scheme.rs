use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Serialize, Deserialize, Type, Clone)]
pub struct Formation {
    pub name: String,
    pub shortcut: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Type, Clone)]
pub struct Subphase {
    pub name: String,
    #[serde(alias = "actions")]
    pub formations: Vec<Formation>,
}

#[derive(Debug, Serialize, Deserialize, Type, Clone)]
pub struct Phase {
    pub name: String,
    pub subphases: Vec<Subphase>,
}

#[derive(Debug, Serialize, Deserialize, Type, Clone)]
pub struct CodingScheme {
    pub name: String,
    pub version: String,
    pub phases: Vec<Phase>,
}
