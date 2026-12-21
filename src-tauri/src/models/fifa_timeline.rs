//! FIFA coded timelines: preflight summary and import options and result
//! (`parsers::fifa_timeline`).

use super::{Annotation, TeamSide};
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
    /// Label attributes in all; a lite export has fewer.
    pub attribute_count: u32,
    /// Team codes in the order their rows first appear.
    pub teams: Vec<FifaTimelineTeam>,
    pub counts: Vec<FifaTimelineCount>,
}

/// A team code of a timeline and the side the roster places it on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FifaTimelineTeam {
    pub code: String,
    /// `None` when the roster does not decide: the user chooses.
    pub side: Option<TeamSide>,
}

/// A chosen team code and the side its rows are imported for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FifaTeamSide {
    pub code: String,
    pub side: TeamSide,
}

/// What a timeline import is asked for.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FifaTimelineOptions {
    pub kinds: Vec<FifaRowKind>,
    /// The chosen team codes, each on its own side.
    pub teams: Vec<FifaTeamSide>,
    /// The player's frame rate, used without a cached frame index.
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
    /// Player label times within 0.2 s of an event of the same player.
    pub matched_labels: u32,
    pub player_labels: u32,
    pub matched_players: u32,
    pub player_rows: u32,
    /// Annotations left out because they fall outside the video.
    pub outside_video: u32,
    /// Qualifier texts whose `;` or `|` became `/`.
    pub replaced_separators: u32,
    /// Whether frames come from the frame index rather than the frame rate.
    pub frame_index: bool,
}
