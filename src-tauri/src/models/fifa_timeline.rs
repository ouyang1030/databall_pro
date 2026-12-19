//! FIFA coded timelines: what a bundle preflight lists, what an import is
//! asked for and what it returns. The format and the placement are described
//! in `parsers::fifa_timeline`.

use super::Annotation;
use serde::{Deserialize, Serialize};
use specta::Type;

/// The three kinds of timeline row.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "snake_case")]
pub enum FifaRowKind {
    /// A team's phase of play: `AAA_BUILD UP`.
    Phase,
    /// A player's actions: `AAA_10 Name`.
    Player,
    /// Everything else: `AAA_THROW IN`, or `KICK OFF` without a team code.
    Event,
}

/// The rows of one kind and team code, and the annotations they would become.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FifaTimelineCount {
    pub kind: FifaRowKind,
    /// `None` for rows without a team code, which follow the event rows.
    pub team: Option<String>,
    pub rows: u32,
    pub clips: u32,
    pub annotations: u32,
}

/// A coded timeline found among a FIFA bundle's files.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FifaTimelineSummary {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub row_count: u32,
    pub clip_count: u32,
    /// Label attributes over all clips: a lite export keeps fewer.
    pub attribute_count: u32,
    /// Team codes in the order their rows first appear.
    pub teams: Vec<String>,
    pub counts: Vec<FifaTimelineCount>,
}

/// What a timeline import is asked for.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FifaTimelineOptions {
    pub kinds: Vec<FifaRowKind>,
    pub teams: Vec<String>,
    /// The rate the player numbers frames at when no frame index is cached.
    pub video_fps: f64,
    /// The video's length; 0 when unknown.
    pub video_duration_s: f64,
}

/// What a timeline import did.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FifaTimelineImport {
    pub created: Vec<Annotation>,
    /// The earlier `FIFA` annotations this import replaced, as they were.
    pub replaced: Vec<Annotation>,
    /// Player label times that lie within 0.2 s of an event of the same
    /// player at the estimated clock difference.
    pub matched_labels: u32,
    pub player_labels: u32,
    pub matched_players: u32,
    pub player_rows: u32,
    /// Annotations left out because they fall outside the video.
    pub outside_video: u32,
    /// Qualifier texts whose `;` or `|` became `/`.
    pub replaced_separators: u32,
    /// Whether frames come from the player's frame index; otherwise from the
    /// frame rate.
    pub frame_index: bool,
}
