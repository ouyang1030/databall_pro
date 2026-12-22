//! FIFA coded timelines (Sportscode-style rows of labelled clips) as
//! annotations.
//!
//! Rows are phases (`AAA_BUILD UP`), players (`AAA_10 Name`) or events
//! (`AAA_THROW IN`, `KICK OFF`). Each becomes annotations tagged as the FIFA
//! template button of it records them, with its team code's side as team
//! ([`Filing`]). Labels become qualifiers; each player or event label time
//! becomes a point and a phase loses its 2 s padding at each end. Times are on
//! the coded video's clock, so they are placed through the data
//! ([`Placement`]).

use crate::error::{AppError, AppResult};
use crate::models::{
    AnnotationTag, FifaRowKind, FifaTeamSide, FifaTimelineCount, FifaTimelineSummary,
    FifaTimelineTeam, Qualifier, TeamSide,
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// Each player's events as (period, event data time in ms), in time order.
pub type PlayerEvents = HashMap<String, Vec<(i32, i64)>>;

/// The coder of every imported annotation.
pub const CODER_ID: &str = "FIFA";

/// The scheme of an imported annotation, which says its kind: the three FIFA
/// templates are three coding schemes.
pub fn scheme_version(kind: FifaRowKind) -> &'static str {
    match kind {
        FifaRowKind::Phase => "FIFA-phase-v2",
        FifaRowKind::Event => "FIFA-event-v2",
        FifaRowKind::Player => "FIFA-player-v2",
    }
}

/// Phases with the ball (category `In Possession`) and without it
/// (`Out of Possession`).
const IN_POSSESSION: [&str; 5] = [
    "BUILD UP",
    "PROGRESSION",
    "FINAL THIRD",
    "COUNTER ATTACK",
    "ATTACKING TRANSITION",
];
const OUT_OF_POSSESSION: [&str; 5] = [
    "PRESS",
    "BLOCK",
    "COUNTER PRESS",
    "DEFENSIVE TRANSITION",
    "RECOVERY",
];
/// The padding a phase clip carries at each end.
const PHASE_PADDING_MS: i64 = 2_000;
/// Width of the bins the clock difference is counted in.
const BIN_MS: i64 = 100;
/// Largest label-to-event distance that counts as a match.
const MATCH_TOLERANCE_MS: i64 = 200;
const MIN_MATCHED_SHARE: f64 = 0.9;
/// Fewest player labels the clock difference is estimated from.
const MIN_PLAYER_LABELS: usize = 20;
/// How far the clock differences of two periods may lie apart.
const MAX_PERIOD_DISAGREEMENT_MS: i64 = 500;
/// Pairs a period's own estimate needs to count.
const MIN_PERIOD_BIN_PAIRS: u32 = 20;

#[derive(Debug, Deserialize)]
pub struct Timeline {
    rows: Vec<Row>,
}

#[derive(Debug, Deserialize)]
struct Row {
    #[serde(default)]
    row_name: String,
    clips: Vec<Clip>,
}

#[derive(Debug, Deserialize)]
struct Clip {
    time_start: f64,
    time_end: f64,
    #[serde(default)]
    qualifiers: Option<ClipLabels>,
}

#[derive(Debug, Deserialize)]
struct ClipLabels {
    #[serde(default)]
    qualifiers_array: Vec<Label>,
}

#[derive(Debug, Deserialize)]
struct Label {
    #[serde(default)]
    category: Value,
    #[serde(default)]
    name: Value,
    /// Seconds; anything else marks no moment.
    #[serde(default)]
    time: Value,
    #[serde(default)]
    qualifier_attributes: Vec<Attribute>,
}

#[derive(Debug, Deserialize)]
struct Attribute {
    #[serde(default)]
    category: Value,
    #[serde(default)]
    name: Value,
}

impl Label {
    /// The moment the label marks, in ms.
    fn time_ms(&self) -> Option<i64> {
        self.time
            .as_f64()
            .filter(|time| time.is_finite())
            .map(seconds_to_ms)
    }
}

impl Clip {
    fn labels(&self) -> &[Label] {
        self.qualifiers
            .as_ref()
            .map_or(&[], |labels| labels.qualifiers_array.as_slice())
    }
}

/// The timeline in `bytes`; `None` when they hold some other JSON.
pub fn parse_timeline(bytes: &[u8]) -> Option<Timeline> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    serde_json::from_slice::<Timeline>(bytes)
        .ok()
        .filter(|timeline| !timeline.rows.is_empty())
}

/// What a row's name says about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RowClass {
    pub kind: FifaRowKind,
    pub team: Option<String>,
    /// The name without its team code, spaces collapsed: `THROW IN`.
    pub name: String,
    /// A player row's shirt number and name.
    pub player: Option<(i32, String)>,
    /// A phase row's phase, and whether it is played with the ball.
    pub phase: Option<(&'static str, bool)>,
}

/// Classifies a row by name: `<team>_<phase>`, `<team>_<number> <name>`, or
/// an event row; a name without `_` has no team.
pub fn classify_row(name: &str) -> RowClass {
    let name = name.trim();
    let Some((code, rest)) = name.split_once('_') else {
        return RowClass {
            kind: FifaRowKind::Event,
            team: None,
            name: name.to_string(),
            player: None,
            phase: None,
        };
    };
    let code = code.trim();
    let team = (!code.is_empty()).then(|| code.to_string());
    let rest = rest.split_whitespace().collect::<Vec<_>>().join(" ");
    let phase = IN_POSSESSION
        .iter()
        .map(|phase| (*phase, true))
        .chain(OUT_OF_POSSESSION.iter().map(|phase| (*phase, false)))
        .find(|(phase, _)| phase.eq_ignore_ascii_case(&rest));
    if phase.is_some() {
        return RowClass {
            kind: FifaRowKind::Phase,
            team,
            name: rest,
            player: None,
            phase,
        };
    }
    let player = rest.split_once(' ').and_then(|(number, player_name)| {
        let number = number.parse::<i32>().ok()?;
        Some((number, player_name.to_string()))
    });
    RowClass {
        kind: if player.is_some() {
            FifaRowKind::Player
        } else {
            FifaRowKind::Event
        },
        team,
        name: rest,
        player,
        phase: None,
    }
}

/// How chosen rows are filed: each chosen team code's side and team, and each
/// player row the roster matches as the roster writes the player.
#[derive(Debug, Default)]
pub struct Filing {
    pub teams: HashMap<String, FiledTeam>,
    /// Row name → `10 Ana da Silva`.
    pub players: HashMap<String, String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FiledTeam {
    pub side: TeamSide,
    /// The dataset's name of the side's team, else the code.
    pub name: String,
}

/// The tag the FIFA template button of the row records, and the row's team:
/// a phase under its possession with an empty label, a player under the
/// team's name with an empty label, any other row under its name without its
/// team code. A label equal to the subcategory is empty, as `codeButtonTag`
/// records it.
fn row_tag(row_name: &str, class: &RowClass, filing: &Filing) -> (AnnotationTag, Option<TeamSide>) {
    let team = class.team.as_ref().and_then(|code| filing.teams.get(code));
    let tag = match (class.phase, &class.player, team) {
        (Some((phase, with_ball)), _, _) => AnnotationTag {
            category: if with_ball {
                "In Possession"
            } else {
                "Out of Possession"
            }
            .to_string(),
            subcategory: Some(phase.to_string()),
            label: String::new(),
        },
        (None, Some((number, name)), Some(team)) => AnnotationTag {
            category: team.name.clone(),
            subcategory: Some(
                filing
                    .players
                    .get(row_name)
                    .cloned()
                    .unwrap_or_else(|| format!("{number} {name}")),
            ),
            label: String::new(),
        },
        _ => AnnotationTag {
            category: class.name.clone(),
            subcategory: None,
            label: class.name.clone(),
        },
    };
    (tag, team.map(|team| team.side))
}

fn seconds_to_ms(seconds: f64) -> i64 {
    (seconds * 1000.0).round() as i64
}

/// The distinct label times of a clip, in ms.
fn label_times(clip: &Clip) -> Vec<i64> {
    let mut times = clip
        .labels()
        .iter()
        .filter_map(Label::time_ms)
        .collect::<Vec<_>>();
    times.sort_unstable();
    times.dedup();
    times
}

/// Annotations a row becomes: one per phase clip, else one per distinct label
/// time and per clip without times.
fn row_annotations(kind: FifaRowKind, row: &Row) -> usize {
    if kind == FifaRowKind::Phase {
        return row.clips.len();
    }
    let mut times = BTreeSet::new();
    let mut whole = 0;
    for clip in &row.clips {
        let clip_times = label_times(clip);
        if clip_times.is_empty() {
            whole += 1;
        }
        times.extend(clip_times);
    }
    times.len() + whole
}

/// What the preflight lists for a timeline.
pub fn summarize_timeline(
    path: String,
    name: String,
    size_bytes: u64,
    timeline: &Timeline,
) -> FifaTimelineSummary {
    let mut teams = Vec::<FifaTimelineTeam>::new();
    let mut counts = BTreeMap::<(FifaRowKind, Option<String>), FifaTimelineCount>::new();
    let mut attribute_count = 0;
    for row in &timeline.rows {
        let class = classify_row(&row.row_name);
        if let Some(code) = class
            .team
            .as_ref()
            .filter(|code| !teams.iter().any(|team| &team.code == *code))
        {
            teams.push(FifaTimelineTeam {
                code: code.clone(),
                side: None,
            });
        }
        let count = counts
            .entry((class.kind, class.team.clone()))
            .or_insert_with(|| FifaTimelineCount {
                kind: class.kind,
                team: class.team.clone(),
                rows: 0,
                clips: 0,
                annotations: 0,
            });
        count.rows += 1;
        count.annotations += row_annotations(class.kind, row) as u32;
        for clip in &row.clips {
            count.clips += 1;
            attribute_count += clip
                .labels()
                .iter()
                .map(|label| label.qualifier_attributes.len() as u32)
                .sum::<u32>();
        }
    }
    FifaTimelineSummary {
        path,
        name,
        size_bytes,
        row_count: timeline.rows.len() as u32,
        clip_count: timeline.rows.iter().map(|row| row.clips.len() as u32).sum(),
        attribute_count,
        teams,
        counts: counts.into_values().collect(),
    }
}

/// An annotation to be, on the timeline's clock.
#[derive(Debug, Clone, PartialEq)]
pub struct PlannedAnnotation {
    pub tag: AnnotationTag,
    pub kind: FifaRowKind,
    pub team: Option<TeamSide>,
    pub start_ms: i64,
    /// `None` for a point.
    pub end_ms: Option<i64>,
    /// A trimmed phase's whole clip, for when trimming leaves no frame.
    pub untrimmed: Option<(i64, i64)>,
    pub qualifiers: Vec<Qualifier>,
}

#[derive(Debug, Default)]
pub struct Plan {
    pub annotations: Vec<PlannedAnnotation>,
    /// Qualifier texts whose `;` or `|` became `/`.
    pub replaced_separators: u32,
}

/// A value as text; numbers lose trailing zeros (`2.0` is `2`).
fn value_text(value: &Value) -> Option<String> {
    let text = match value {
        Value::String(text) => text.trim().to_string(),
        Value::Number(number) => match number.as_i64() {
            Some(whole) => whole.to_string(),
            None => format!("{}", number.as_f64()?),
        },
        Value::Bool(flag) => flag.to_string(),
        _ => return None,
    };
    (!text.is_empty()).then_some(text)
}

struct QualifierBuilder<'a> {
    qualifiers: Vec<Qualifier>,
    replaced: &'a mut u32,
}

impl QualifierBuilder<'_> {
    /// `;` and `|` would split exported qualifiers, so they become `/`.
    fn clean(&mut self, text: String) -> String {
        if text.contains([';', '|']) {
            *self.replaced += 1;
            text.replace([';', '|'], "/")
        } else {
            text
        }
    }

    /// A value without a name is an ungrouped qualifier of its category.
    fn push(&mut self, category: &Value, name: &Value) {
        let (group, text) = match (value_text(category), value_text(name)) {
            (group, Some(text)) => (group, text),
            (Some(group), None) => (None, group),
            (None, None) => return,
        };
        let qualifier = Qualifier {
            group: group.map(|group| self.clean(group)),
            text: self.clean(text),
        };
        if !self.qualifiers.contains(&qualifier) {
            self.qualifiers.push(qualifier);
        }
    }

    fn push_label(&mut self, label: &Label) {
        self.push(&label.category, &label.name);
        for attribute in &label.qualifier_attributes {
            self.push(&attribute.category, &attribute.name);
        }
    }
}

fn qualifiers_of<'a>(
    labels: impl IntoIterator<Item = &'a Label>,
    replaced: &mut u32,
) -> Vec<Qualifier> {
    let mut builder = QualifierBuilder {
        qualifiers: Vec::new(),
        replaced,
    };
    for label in labels {
        builder.push_label(label);
    }
    builder.qualifiers
}

/// Chosen by kind and team code; a row without a team code follows the event
/// rows.
fn is_chosen(class: &RowClass, kinds: &[FifaRowKind], filing: &Filing) -> bool {
    match &class.team {
        Some(code) => kinds.contains(&class.kind) && filing.teams.contains_key(code),
        None => kinds.contains(&FifaRowKind::Event),
    }
}

/// The chosen rows' annotations, on the timeline's clock. A point carries its
/// moment's labels and its clip's untimed ones; a row name with `;` refuses
/// the import, as does a team or player name with it.
pub fn plan_annotations(
    timeline: &Timeline,
    kinds: &[FifaRowKind],
    filing: &Filing,
) -> AppResult<Plan> {
    use crate::commands::annotation::validate_tag_text;
    let mut plan = Plan::default();
    for row in &timeline.rows {
        let class = classify_row(&row.row_name);
        if !is_chosen(&class, kinds, filing) {
            continue;
        }
        let row_name = row.row_name.trim().to_string();
        validate_tag_text("Row name", &row_name)?;
        if row_name.is_empty() {
            return Err(AppError::InvalidFormat(
                "The timeline has a row without a name".into(),
            ));
        }
        let (tag, team) = row_tag(&row_name, &class, filing);
        validate_tag_text("Category", &tag.category)?;
        validate_tag_text(
            "Subcategory",
            tag.subcategory.as_deref().unwrap_or_default(),
        )?;
        let annotation = |start_ms, end_ms, untrimmed, qualifiers| PlannedAnnotation {
            tag: tag.clone(),
            kind: class.kind,
            team,
            start_ms,
            end_ms,
            untrimmed,
            qualifiers,
        };
        // Overlapping clips can share a moment: one point.
        let mut moments = BTreeMap::<i64, Vec<&Label>>::new();
        for clip in &row.clips {
            let start = seconds_to_ms(clip.time_start);
            let end = seconds_to_ms(clip.time_end);
            if class.kind == FifaRowKind::Phase {
                let qualifiers = qualifiers_of(clip.labels(), &mut plan.replaced_separators);
                plan.annotations.push(annotation(
                    start + PHASE_PADDING_MS,
                    Some(end - PHASE_PADDING_MS),
                    Some((start, end)),
                    qualifiers,
                ));
                continue;
            }
            let times = label_times(clip);
            if times.is_empty() {
                let qualifiers = qualifiers_of(clip.labels(), &mut plan.replaced_separators);
                plan.annotations.push(annotation(
                    start,
                    (end > start).then_some(end),
                    None,
                    qualifiers,
                ));
                continue;
            }
            let untimed = clip
                .labels()
                .iter()
                .filter(|label| label.time_ms().is_none())
                .collect::<Vec<_>>();
            for time in times {
                let labels = moments.entry(time).or_default();
                labels.extend(
                    clip.labels()
                        .iter()
                        .filter(|label| label.time_ms() == Some(time)),
                );
                labels.extend(untimed.iter().copied());
            }
        }
        for (time, labels) in moments {
            let qualifiers = qualifiers_of(labels, &mut plan.replaced_separators);
            plan.annotations
                .push(annotation(time, None, None, qualifiers));
        }
    }
    Ok(plan)
}

/// A player row's distinct label times.
#[derive(Debug, Clone, PartialEq)]
pub struct PlayerRow {
    /// The row's name, trimmed.
    pub row: String,
    pub team: String,
    pub number: i32,
    pub name: String,
    pub times_ms: Vec<i64>,
}

/// Every player row: the clock is estimated from all of them.
pub fn player_rows(timeline: &Timeline) -> Vec<PlayerRow> {
    timeline
        .rows
        .iter()
        .filter_map(|row| {
            let class = classify_row(&row.row_name);
            let (number, name) = class.player?;
            let mut times_ms = row.clips.iter().flat_map(label_times).collect::<Vec<_>>();
            times_ms.sort_unstable();
            times_ms.dedup();
            Some(PlayerRow {
                row: row.row_name.trim().to_string(),
                team: class.team?,
                number,
                name,
                times_ms,
            })
        })
        .collect()
}

/// What the bundle's imported data gives the placement.
#[derive(Debug, Default)]
pub struct BundleData {
    pub roster: Vec<RosterPlayer>,
    pub teams: Vec<RosterTeam>,
    pub events: PlayerEvents,
    /// Periods with a measured event latency, in order.
    pub periods: Vec<PeriodSpan>,
}

/// A player of the bundle's roster.
#[derive(Debug, Clone, PartialEq)]
pub struct RosterPlayer {
    pub player_id: String,
    pub team_id: String,
    pub jersey: Option<i32>,
    pub name: Option<String>,
}

/// A team of the bundle's roster and its side.
#[derive(Debug, Clone, PartialEq)]
pub struct RosterTeam {
    pub team_id: String,
    pub side: TeamSide,
    pub name: Option<String>,
}

fn name_words(name: &str) -> HashSet<String> {
    name.split(|character: char| !character.is_alphabetic())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// The team each code's player rows mostly match by shirt number and a name
/// word: code → team id.
fn code_teams<'a>(rows: &'a [PlayerRow], roster: &'a [RosterPlayer]) -> HashMap<&'a str, &'a str> {
    let mut votes = HashMap::<(&str, &str), u32>::new();
    for row in rows {
        let words = name_words(&row.name);
        for player in roster
            .iter()
            .filter(|player| player.jersey == Some(row.number))
        {
            let shares_a_word = player
                .name
                .as_deref()
                .is_some_and(|name| !name_words(name).is_disjoint(&words));
            if shares_a_word {
                *votes
                    .entry((row.team.as_str(), player.team_id.as_str()))
                    .or_default() += 1;
            }
        }
    }
    let mut team_of = HashMap::<&str, (&str, u32)>::new();
    for ((code, team_id), count) in votes {
        let best = team_of.entry(code).or_insert((team_id, count));
        if count > best.1 || (count == best.1 && team_id < best.0) {
            *best = (team_id, count);
        }
    }
    team_of
        .into_iter()
        .map(|(code, (team_id, _))| (code, team_id))
        .collect()
}

/// Each player row's player id. A team code takes the team most of its rows
/// match by number and a name word; rows then match within it by number.
pub fn match_players(rows: &[PlayerRow], roster: &[RosterPlayer]) -> Vec<Option<String>> {
    let team_of = code_teams(rows, roster);
    rows.iter()
        .map(|row| {
            let team_id = team_of.get(row.team.as_str())?;
            roster
                .iter()
                .find(|player| player.team_id == *team_id && player.jersey == Some(row.number))
                .map(|player| player.player_id.clone())
        })
        .collect()
}

/// Each code's side: that of the team most of its player rows match by shirt
/// number and a name word, else that of a team whose id or name is the code.
/// `None` when neither decides, or when another code takes the same side.
pub fn code_sides(
    codes: &[String],
    rows: &[PlayerRow],
    roster: &[RosterPlayer],
    teams: &[RosterTeam],
) -> Vec<Option<TeamSide>> {
    let voted = code_teams(rows, roster);
    let same = |text: &str, code: &str| text.trim().eq_ignore_ascii_case(code.trim());
    let sides = codes
        .iter()
        .map(|code| {
            voted
                .get(code.as_str())
                .and_then(|team_id| teams.iter().find(|team| team.team_id == *team_id))
                .or_else(|| {
                    teams.iter().find(|team| {
                        same(&team.team_id, code)
                            || team.name.as_deref().is_some_and(|name| same(name, code))
                    })
                })
                .map(|team| team.side)
        })
        .collect::<Vec<_>>();
    sides
        .iter()
        .map(|side| {
            side.filter(|side| sides.iter().filter(|other| **other == Some(*side)).count() == 1)
        })
        .collect()
}

/// How the chosen codes' rows are filed: each code on its side under the
/// dataset's name of that side's team, else the code, and each player row
/// matched to `players` (`match_players`) as the roster writes the player:
/// shirt number and name, as the FIFA players template labels them. Two codes
/// cannot share a side.
pub fn filing(
    choices: &[FifaTeamSide],
    teams: &[RosterTeam],
    rows: &[PlayerRow],
    players: &[Option<String>],
    roster: &[RosterPlayer],
) -> AppResult<Filing> {
    let mut filing = Filing::default();
    for choice in choices {
        let shared = choices
            .iter()
            .filter(|other| other.side == choice.side || other.code == choice.code)
            .count();
        if shared > 1 {
            return Err(AppError::Validation(
                "Two team codes cannot be imported for the same side".into(),
            ));
        }
        let name = teams
            .iter()
            .find(|team| team.side == choice.side)
            .and_then(|team| team.name.as_deref())
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(&choice.code)
            .to_string();
        filing.teams.insert(
            choice.code.clone(),
            FiledTeam {
                side: choice.side,
                name,
            },
        );
    }
    for (row, player_id) in rows.iter().zip(players) {
        let Some(player) = player_id
            .as_deref()
            .and_then(|id| roster.iter().find(|player| player.player_id == id))
        else {
            continue;
        };
        let name = player
            .name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or(&player.player_id);
        let spelled = match player.jersey {
            Some(jersey) => format!("{jersey} {name}"),
            None => name.to_string(),
        };
        filing.players.insert(row.row.clone(), spelled);
    }
    Ok(filing)
}

/// The difference between the timeline's clock and the event clock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClockEstimate {
    /// A label's time minus the data time of the event it marks, in ms.
    pub offset_ms: i64,
    pub matched: u32,
    pub labels: u32,
}

/// The lower median of `values`, which must not be empty.
fn median(values: &mut [i64]) -> i64 {
    values.sort_unstable();
    values[(values.len() - 1) / 2]
}

/// The bin with the most pairs counting its neighbours (a peak can straddle a
/// bin edge); ties go to the one nearest zero.
fn mode_bin(histogram: &HashMap<i64, u32>) -> Option<(i64, u32)> {
    let count = |bin: i64| histogram.get(&bin).copied().unwrap_or(0);
    histogram
        .keys()
        .map(|bin| (*bin, count(bin - 1) + count(*bin) + count(bin + 1)))
        .max_by_key(|(bin, count)| {
            (
                *count,
                std::cmp::Reverse(bin.abs()),
                std::cmp::Reverse(*bin),
            )
        })
}

/// The 0.1 s bin of a difference.
fn bin_of(difference: i64) -> i64 {
    difference.div_euclid(BIN_MS) + i64::from(difference.rem_euclid(BIN_MS) * 2 >= BIN_MS)
}

/// The timeline-to-event clock difference: the most common difference between
/// a player's labels and events (0.1 s bins), refined to the median of the
/// labels within 0.2 s. Refused with too few labels, under 90 % matched, or
/// periods more than 0.5 s apart.
pub fn estimate_clock(labels: &[(String, i64)], events: &PlayerEvents) -> AppResult<ClockEstimate> {
    if labels.len() < MIN_PLAYER_LABELS {
        return Err(AppError::Validation(format!(
            "Only {} of the timeline's player labels name a player in the provider files' roster; \
             at least {MIN_PLAYER_LABELS} are needed to place the timeline",
            labels.len()
        )));
    }
    let player_events = |player_id: &String| events.get(player_id).map_or(&[][..], Vec::as_slice);
    let mut histogram = HashMap::<i64, u32>::new();
    for (player_id, time) in labels {
        for (_, event_time) in player_events(player_id) {
            *histogram.entry(bin_of(time - event_time)).or_default() += 1;
        }
    }
    let Some((bin, _)) = mode_bin(&histogram) else {
        return Err(AppError::Validation(
            "No event in the provider files belongs to a player of the timeline".into(),
        ));
    };
    let coarse = bin * BIN_MS;

    let mut differences = Vec::new();
    let mut by_period = HashMap::<i32, HashMap<i64, u32>>::new();
    for (player_id, time) in labels {
        let player_events = player_events(player_id);
        let target = time - coarse;
        let after = player_events.partition_point(|(_, event_time)| *event_time < target);
        let Some((period, difference)) = [after.checked_sub(1), Some(after)]
            .into_iter()
            .flatten()
            .filter_map(|index| player_events.get(index))
            .map(|(period, event_time)| (*period, time - event_time))
            .min_by_key(|(_, difference)| (difference - coarse).abs())
        else {
            continue;
        };
        if (difference - coarse).abs() <= MATCH_TOLERANCE_MS {
            differences.push(difference);
        }
        let period_bins = by_period.entry(period).or_default();
        for (_, event_time) in player_events.iter().filter(|(other, _)| *other == period) {
            *period_bins.entry(bin_of(time - event_time)).or_default() += 1;
        }
    }
    let matched = differences.len();
    let share = matched as f64 / labels.len() as f64;
    if share < MIN_MATCHED_SHARE {
        return Err(AppError::Validation(format!(
            "Only {:.0} % of the timeline's player labels lie within 0.2 s of an event of the \
             same player; at least 90 % must for the timeline to be placed by the provider files' events",
            share * 100.0
        )));
    }
    let period_bins = by_period
        .values()
        .filter_map(mode_bin)
        .filter(|(_, count)| *count >= MIN_PERIOD_BIN_PAIRS)
        .map(|(bin, _)| bin * BIN_MS)
        .collect::<Vec<_>>();
    if let (Some(low), Some(high)) = (period_bins.iter().min(), period_bins.iter().max()) {
        if high - low > MAX_PERIOD_DISAGREEMENT_MS {
            return Err(AppError::Validation(format!(
                "The timeline's clock differs from the events' by {:.1} s more in one period \
                 than in another: its video is not continuous",
                (high - low) as f64 / 1000.0
            )));
        }
    }
    Ok(ClockEstimate {
        offset_ms: median(&mut differences),
        matched: matched as u32,
        labels: labels.len() as u32,
    })
}

/// A tracking period: its frames' data times and its event latency.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PeriodSpan {
    pub period_id: i32,
    pub first_ms: i64,
    pub last_ms: i64,
    /// Added to an event time to reach its frame (negative).
    pub latency_ms: i64,
}

/// How a timeline time becomes a time of the project's video.
#[derive(Debug, Clone, PartialEq)]
pub struct Placement {
    /// From [`ClockEstimate::offset_ms`].
    pub clock_offset_ms: i64,
    pub periods: Vec<PeriodSpan>,
    /// The project's synchronization: data time = video time × drift + offset.
    pub sync_offset_s: f64,
    pub drift_rate: f64,
}

impl Placement {
    /// The period an event data time falls in, else the nearest.
    fn period_at(&self, event_ms: i64) -> Option<&PeriodSpan> {
        self.periods.iter().min_by_key(|period| {
            if event_ms < period.first_ms {
                period.first_ms - event_ms
            } else {
                (event_ms - period.last_ms).max(0)
            }
        })
    }

    /// Tracking data time (s) of a timeline moment.
    pub fn data_seconds(&self, timeline_ms: i64) -> f64 {
        let event_ms = timeline_ms - self.clock_offset_ms;
        let latency_ms = self
            .period_at(event_ms)
            .map_or(0, |period| period.latency_ms);
        (event_ms + latency_ms) as f64 / 1000.0
    }

    /// Project video time (s) of a timeline moment.
    pub fn video_seconds(&self, timeline_ms: i64) -> f64 {
        (self.data_seconds(timeline_ms) - self.sync_offset_s) / self.drift_rate
    }
}

/// An annotation placed on the project's video.
#[derive(Debug, Clone, PartialEq)]
pub struct PlacedAnnotation {
    pub tag: AnnotationTag,
    pub kind: FifaRowKind,
    pub team: Option<TeamSide>,
    pub start_frame: i32,
    pub end_frame: Option<i32>,
    pub qualifiers: Vec<Qualifier>,
}

/// Places the annotations on the video and counts those outside it; ranges
/// past either end are cut.
pub fn place_annotations(
    planned: &[PlannedAnnotation],
    placement: &Placement,
    duration_s: f64,
    frame_at: impl Fn(f64) -> i64,
) -> (Vec<PlacedAnnotation>, u32) {
    let inside = |seconds: f64| seconds >= 0.0 && (duration_s <= 0.0 || seconds < duration_s);
    let last_moment = if duration_s > 0.0 {
        duration_s - 1e-6
    } else {
        f64::INFINITY
    };
    let frame = |seconds: f64| frame_at(seconds.clamp(0.0, last_moment)) as i32;
    let range = |start_ms: i64, end_ms: i64| -> Option<(i32, i32)> {
        let (start, end) = (
            placement.video_seconds(start_ms),
            placement.video_seconds(end_ms),
        );
        if end <= 0.0 || (duration_s > 0.0 && start >= duration_s) {
            return None;
        }
        Some((frame(start), frame(end)))
    };
    let mut placed = Vec::with_capacity(planned.len());
    let mut outside = 0;
    for annotation in planned {
        let frames = match annotation.end_ms {
            None => {
                let at = placement.video_seconds(annotation.start_ms);
                inside(at).then(|| (frame(at), None))
            }
            Some(end_ms) => {
                let trimmed = range(annotation.start_ms, end_ms).filter(|(start, end)| end > start);
                let whole = || {
                    annotation
                        .untrimmed
                        .and_then(|(start, end)| range(start, end))
                        .or_else(|| range(annotation.start_ms, end_ms))
                };
                trimmed
                    .or_else(whole)
                    .map(|(start, end)| (start, (end > start).then_some(end)))
            }
        };
        match frames {
            Some((start_frame, end_frame)) => placed.push(PlacedAnnotation {
                tag: annotation.tag.clone(),
                kind: annotation.kind,
                team: annotation.team,
                start_frame,
                end_frame,
                qualifiers: annotation.qualifiers.clone(),
            }),
            None => outside += 1,
        }
    }
    (placed, outside)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn label(category: &str, name: Value, time: Option<f64>, attributes: Value) -> Value {
        json!({
            "category": category,
            "name": name,
            "time": time,
            "color": "1",
            "qualifier_attributes": attributes,
        })
    }

    fn clip(start: f64, end: f64, labels: Vec<Value>) -> Value {
        json!({
            "time_start": start,
            "time_end": end,
            "uuid": "u",
            "color": "1",
            "qualifiers": { "qualifiers_array": labels },
        })
    }

    fn timeline(rows: Vec<(&str, Vec<Value>)>) -> Timeline {
        let rows = rows
            .into_iter()
            .enumerate()
            .map(|(number, (name, clips))| {
                json!({ "row_name": name, "row_number": number, "color": "1", "clips": clips })
            })
            .collect::<Vec<_>>();
        parse_timeline(
            json!({ "row_count": rows.len(), "rows": rows })
                .to_string()
                .as_bytes(),
        )
        .unwrap()
    }

    fn qualifier(group: Option<&str>, text: &str) -> Qualifier {
        Qualifier {
            group: group.map(str::to_string),
            text: text.to_string(),
        }
    }

    fn all_kinds() -> Vec<FifaRowKind> {
        vec![FifaRowKind::Phase, FifaRowKind::Player, FifaRowKind::Event]
    }

    /// The first code at home and the second away, each under `Team <code>`.
    fn filed(codes: &[&str]) -> Filing {
        Filing {
            teams: codes
                .iter()
                .zip([TeamSide::Home, TeamSide::Away])
                .map(|(code, side)| {
                    (
                        code.to_string(),
                        FiledTeam {
                            side,
                            name: format!("Team {code}"),
                        },
                    )
                })
                .collect(),
            players: HashMap::new(),
        }
    }

    #[test]
    fn only_a_document_of_rows_with_clips_is_a_timeline() {
        assert!(parse_timeline(br#"{"rows":[{"row_name":"A_PRESS","clips":[]}]}"#).is_some());
        assert!(parse_timeline(b"\xef\xbb\xbf{\"rows\":[{\"clips\":[]}]}").is_some());
        assert!(parse_timeline(br#"{"rows":[]}"#).is_none());
        assert!(parse_timeline(br#"{"rows":[{"row_name":"A_PRESS"}]}"#).is_none());
        assert!(parse_timeline(br#"{"home_team_players":[]}"#).is_none());
        assert!(parse_timeline(b"not json").is_none());
    }

    #[test]
    fn rows_are_classified_by_their_names() {
        let class = classify_row(" AAA_ build  up ");
        assert_eq!(
            (class.kind, class.team.as_deref()),
            (FifaRowKind::Phase, Some("AAA"))
        );
        let class = classify_row("AAA_10 Some Player");
        assert_eq!(class.kind, FifaRowKind::Player);
        assert_eq!(class.player, Some((10, "Some Player".to_string())));
        let class = classify_row("AAA_THROW  IN");
        assert_eq!(
            (class.kind, class.team.as_deref(), class.name.as_str()),
            (FifaRowKind::Event, Some("AAA"), "THROW IN")
        );
        assert_eq!(classify_row("AAA_10").kind, FifaRowKind::Event);
        let class = classify_row(" KICK OFF ");
        assert_eq!(
            (class.kind, class.team, class.name.as_str()),
            (FifaRowKind::Event, None, "KICK OFF")
        );
    }

    #[test]
    fn rows_take_the_shape_of_the_fifa_template_buttons() {
        let timeline = timeline(vec![
            ("A_ build  up", vec![clip(10.0, 30.0, vec![])]),
            ("B_COUNTER PRESS", vec![clip(10.0, 30.0, vec![])]),
            ("A_THROW IN", vec![clip(0.0, 6.0, vec![])]),
            (
                "A_10 Player",
                vec![clip(
                    0.0,
                    9.0,
                    vec![label("PASS", json!("Done"), Some(3.0), json!([]))],
                )],
            ),
            (
                "B_7 Eve Park",
                vec![clip(
                    0.0,
                    9.0,
                    vec![label("PASS", json!("Done"), Some(4.0), json!([]))],
                )],
            ),
            ("KICK OFF", vec![clip(0.0, 6.0, vec![])]),
        ]);
        let mut filing = filed(&["A", "B"]);
        filing
            .players
            .insert("B_7 Eve Park".into(), "7 Eve Park-Lee".into());
        let tags = plan_annotations(&timeline, &all_kinds(), &filing)
            .unwrap()
            .annotations
            .into_iter()
            .map(|annotation| (annotation.tag, annotation.team))
            .collect::<Vec<_>>();
        let tag = |category: &str, subcategory: Option<&str>, label: &str| AnnotationTag {
            category: category.into(),
            subcategory: subcategory.map(str::to_string),
            label: label.into(),
        };
        let (home, away) = (Some(TeamSide::Home), Some(TeamSide::Away));
        assert_eq!(
            tags,
            vec![
                (tag("In Possession", Some("BUILD UP"), ""), home),
                (tag("Out of Possession", Some("COUNTER PRESS"), ""), away),
                (tag("THROW IN", None, "THROW IN"), home),
                // Unmatched: as the row writes the player.
                (tag("Team A", Some("10 Player"), ""), home),
                // Matched: as the roster writes the player.
                (tag("Team B", Some("7 Eve Park-Lee"), ""), away),
                (tag("KICK OFF", None, "KICK OFF"), None),
            ]
        );
    }

    #[test]
    fn the_kind_is_the_scheme_version() {
        assert_eq!(scheme_version(FifaRowKind::Phase), "FIFA-phase-v2");
        assert_eq!(scheme_version(FifaRowKind::Event), "FIFA-event-v2");
        assert_eq!(scheme_version(FifaRowKind::Player), "FIFA-player-v2");
    }

    #[test]
    fn the_summary_counts_annotations_by_kind_and_team() {
        let attributes = json!([{ "category": "STYLE", "name": "Push" }]);
        let timeline = timeline(vec![
            (
                "A_BUILD UP",
                vec![clip(10.0, 30.0, vec![]), clip(40.0, 50.0, vec![])],
            ),
            (
                "A_10 Player",
                vec![clip(
                    0.0,
                    9.0,
                    vec![
                        label("PASS", json!("Done"), Some(3.0), attributes.clone()),
                        label("RECEPTION", json!("Yes"), Some(3.0), json!([])),
                        label("PASS", json!("Done"), Some(6.0), attributes),
                    ],
                )],
            ),
            ("B_THROW IN", vec![clip(0.0, 6.0, vec![])]),
            ("KICK OFF", vec![clip(0.0, 6.0, vec![])]),
        ]);
        let summary = summarize_timeline("/p/t.json".into(), "t.json".into(), 9, &timeline);
        assert_eq!(summary.row_count, 4);
        assert_eq!(summary.clip_count, 5);
        assert_eq!(summary.attribute_count, 2);
        let codes = summary
            .teams
            .iter()
            .map(|team| (team.code.as_str(), team.side))
            .collect::<Vec<_>>();
        assert_eq!(codes, vec![("A", None), ("B", None)]);
        let count = |kind, team: Option<&str>| {
            summary
                .counts
                .iter()
                .find(|count| count.kind == kind && count.team.as_deref() == team)
                .map(|count| (count.rows, count.clips, count.annotations))
        };
        assert_eq!(count(FifaRowKind::Phase, Some("A")), Some((1, 2, 2)));
        // Two distinct label times: two point annotations.
        assert_eq!(count(FifaRowKind::Player, Some("A")), Some((1, 1, 2)));
        assert_eq!(count(FifaRowKind::Event, Some("B")), Some((1, 1, 1)));
        assert_eq!(count(FifaRowKind::Event, None), Some((1, 1, 1)));
    }

    #[test]
    fn rows_import_by_kind_and_team_and_rows_without_a_team_follow_events() {
        let timeline = timeline(vec![
            ("A_BUILD UP", vec![clip(10.0, 30.0, vec![])]),
            (
                "A_10 Player",
                vec![clip(
                    0.0,
                    9.0,
                    vec![label("PASS", json!("Done"), Some(3.0), json!([]))],
                )],
            ),
            ("A_THROW IN", vec![clip(0.0, 6.0, vec![])]),
            ("B_BLOCK", vec![clip(10.0, 30.0, vec![])]),
            ("KICK OFF", vec![clip(0.0, 6.0, vec![])]),
        ]);
        // The subcategory, else the category.
        let names = |kinds: &[FifaRowKind], codes: &[&str]| {
            plan_annotations(&timeline, kinds, &filed(codes))
                .unwrap()
                .annotations
                .into_iter()
                .map(|annotation| {
                    annotation
                        .tag
                        .subcategory
                        .unwrap_or(annotation.tag.category)
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(names(&[FifaRowKind::Phase], &["A"]), vec!["BUILD UP"]);
        assert_eq!(names(&[FifaRowKind::Event], &["B"]), vec!["KICK OFF"]);
        assert_eq!(
            names(&all_kinds(), &["A", "B"]),
            vec!["BUILD UP", "10 Player", "THROW IN", "BLOCK", "KICK OFF"]
        );
        assert!(names(&[], &["A", "B"]).is_empty());
    }

    #[test]
    fn a_row_name_with_the_export_separator_refuses_the_import() {
        let timeline = timeline(vec![("A_SET; PLAY", vec![clip(0.0, 6.0, vec![])])]);
        assert!(matches!(
            plan_annotations(&timeline, &all_kinds(), &filed(&["A"])),
            Err(AppError::Validation(_))
        ));
        // Not chosen, not refused.
        assert!(plan_annotations(&timeline, &[FifaRowKind::Phase], &filed(&["A"])).is_ok());
    }

    #[test]
    fn labels_and_attributes_become_qualifiers() {
        let timeline = timeline(vec![(
            "A_10 Player",
            vec![clip(
                0.0,
                9.0,
                vec![label(
                    " PASS ",
                    json!("Done"),
                    Some(3.0),
                    json!([
                        { "category": "STYLE", "name": " Push " },
                        { "category": "UNITS", "name": 2.0 },
                        { "category": "SHARE", "name": 0.25 },
                        { "category": "WHO", "name": "A; B|C" },
                        { "category": "FIRST TIME", "name": null },
                        { "category": "STYLE", "name": "Push" },
                    ]),
                )],
            )],
        )]);
        let plan = plan_annotations(&timeline, &all_kinds(), &filed(&["A"])).unwrap();
        assert_eq!(
            plan.annotations[0].qualifiers,
            vec![
                qualifier(Some("PASS"), "Done"),
                qualifier(Some("STYLE"), "Push"),
                qualifier(Some("UNITS"), "2"),
                qualifier(Some("SHARE"), "0.25"),
                qualifier(Some("WHO"), "A/ B/C"),
                qualifier(None, "FIRST TIME"),
            ]
        );
        assert_eq!(plan.replaced_separators, 1);
    }

    #[test]
    fn a_moment_two_clips_of_a_row_hold_is_one_point() {
        let timeline = timeline(vec![(
            "A_10 Player",
            vec![
                clip(
                    100.0,
                    106.0,
                    vec![label("PASS", json!("Done"), Some(103.0), json!([]))],
                ),
                clip(
                    100.0,
                    110.0,
                    vec![
                        label("RECEPTION", json!("Yes"), Some(103.0), json!([])),
                        label("PASS", json!("Done"), Some(107.0), json!([])),
                    ],
                ),
            ],
        )]);
        let plan = plan_annotations(&timeline, &all_kinds(), &filed(&["A"])).unwrap();
        let points = plan
            .annotations
            .iter()
            .map(|annotation| (annotation.start_ms, annotation.qualifiers.len()))
            .collect::<Vec<_>>();
        assert_eq!(points, vec![(103_000, 2), (107_000, 1)]);
        let summary = summarize_timeline(String::new(), String::new(), 0, &timeline);
        assert_eq!(summary.counts[0].annotations, 2);
    }

    #[test]
    fn player_labels_become_points_and_phases_lose_their_padding() {
        let timeline = timeline(vec![
            (
                "A_10 Player",
                vec![clip(
                    100.0,
                    108.4,
                    vec![
                        label("PASS", json!("Done"), Some(103.0), json!([])),
                        label("RECEPTION", json!("Yes"), Some(105.4), json!([])),
                        label("NOTE", json!("Clip"), None, json!([])),
                    ],
                )],
            ),
            (
                "A_PRESS",
                vec![clip(
                    200.0,
                    220.0,
                    vec![label(
                        "PRESS LOCATION",
                        json!("High"),
                        Some(202.0),
                        json!([]),
                    )],
                )],
            ),
            ("A_THROW IN", vec![clip(300.0, 306.0, vec![])]),
        ]);
        let plan = plan_annotations(&timeline, &all_kinds(), &filed(&["A"])).unwrap();
        let spans = plan
            .annotations
            .iter()
            .map(|annotation| (annotation.start_ms, annotation.end_ms))
            .collect::<Vec<_>>();
        assert_eq!(
            spans,
            vec![
                (103_000, None),
                (105_400, None),
                (202_000, Some(218_000)),
                (300_000, Some(306_000)),
            ]
        );
        // Each point has its own moment's labels, and the clip's untimed ones.
        assert_eq!(
            plan.annotations[0].qualifiers,
            vec![
                qualifier(Some("PASS"), "Done"),
                qualifier(Some("NOTE"), "Clip")
            ]
        );
        assert_eq!(
            plan.annotations[1].qualifiers,
            vec![
                qualifier(Some("RECEPTION"), "Yes"),
                qualifier(Some("NOTE"), "Clip")
            ]
        );
        assert_eq!(plan.annotations[2].untrimmed, Some((200_000, 220_000)));
        assert_eq!(
            plan.annotations[2].qualifiers,
            vec![qualifier(Some("PRESS LOCATION"), "High")]
        );
    }

    fn roster_player(id: &str, team: &str, jersey: i32, name: &str) -> RosterPlayer {
        RosterPlayer {
            player_id: id.into(),
            team_id: team.into(),
            jersey: Some(jersey),
            name: Some(name.into()),
        }
    }

    fn player_row(team: &str, number: i32, name: &str) -> PlayerRow {
        PlayerRow {
            row: format!("{team}_{number} {name}"),
            team: team.into(),
            number,
            name: name.into(),
            times_ms: Vec::new(),
        }
    }

    #[test]
    fn players_match_by_team_vote_then_shirt_number() {
        let roster = vec![
            roster_player("h10", "home", 10, "Ana Lopez"),
            roster_player("h7", "home", 7, "Bea Ruiz"),
            roster_player("h4", "home", 4, "Cleo Díaz"),
            roster_player("a10", "away", 10, "Dana Kim"),
            roster_player("a7", "away", 7, "Eve Park"),
        ];
        let rows = vec![
            player_row("XA", 10, "Ana Lopez"),
            player_row("XA", 7, "Bea Ruiz"),
            // No word in common: matched by its team's vote and its number.
            player_row("XA", 4, "Cléo Diaz"),
            player_row("XB", 10, "Dana Kim"),
            player_row("XB", 7, "E. Park"),
            player_row("XB", 99, "Nobody"),
        ];
        assert_eq!(
            match_players(&rows, &roster),
            vec![
                Some("h10".into()),
                Some("h7".into()),
                Some("h4".into()),
                Some("a10".into()),
                Some("a7".into()),
                None,
            ]
        );
        assert_eq!(
            match_players(&[player_row("XC", 10, "Zed")], &roster),
            vec![None]
        );
    }

    fn roster_team(team_id: &str, side: TeamSide, name: Option<&str>) -> RosterTeam {
        RosterTeam {
            team_id: team_id.into(),
            side,
            name: name.map(str::to_string),
        }
    }

    #[test]
    fn a_code_takes_the_side_its_players_match_else_a_team_it_names() {
        let roster = vec![
            roster_player("h10", "home", 10, "Ana Lopez"),
            roster_player("a7", "away", 7, "Eve Park"),
        ];
        let teams = [
            roster_team("home", TeamSide::Home, Some("Ajax")),
            roster_team("away", TeamSide::Away, Some("PSV")),
        ];
        let codes = |codes: &[&str]| {
            codes
                .iter()
                .map(|code| code.to_string())
                .collect::<Vec<_>>()
        };
        let rows = vec![
            player_row("XA", 10, "Ana Lopez"),
            player_row("XB", 7, "Eve Park"),
        ];
        assert_eq!(
            code_sides(&codes(&["XA", "XB"]), &rows, &roster, &teams),
            vec![Some(TeamSide::Home), Some(TeamSide::Away)]
        );
        // No player rows: a code equal to a team's id or name, case aside.
        assert_eq!(
            code_sides(&codes(&["psv", "HOME", "XC"]), &[], &roster, &teams),
            vec![Some(TeamSide::Away), Some(TeamSide::Home), None]
        );
        // Two codes on one side: the user decides both.
        let both_home = vec![
            player_row("XA", 10, "Ana Lopez"),
            player_row("XB", 10, "Ana Lopez"),
        ];
        assert_eq!(
            code_sides(&codes(&["XA", "XB"]), &both_home, &roster, &teams),
            vec![None, None]
        );
    }

    #[test]
    fn the_filing_names_teams_and_spells_players_as_the_roster_does() {
        let roster = vec![
            roster_player("h10", "home", 10, " Ana da Silva "),
            RosterPlayer {
                player_id: "a7".into(),
                team_id: "away".into(),
                jersey: None,
                name: None,
            },
        ];
        let teams = [
            roster_team("home", TeamSide::Home, Some(" Ajax ")),
            roster_team("away", TeamSide::Away, None),
        ];
        let choices = [
            FifaTeamSide {
                code: "XA".into(),
                side: TeamSide::Home,
            },
            FifaTeamSide {
                code: "XB".into(),
                side: TeamSide::Away,
            },
        ];
        let rows = vec![
            player_row("XA", 10, "Ana Silva"),
            player_row("XB", 7, "Eve Park"),
            player_row("XB", 9, "Nobody"),
        ];
        let players = vec![Some("h10".to_string()), Some("a7".to_string()), None];
        let filing = filing(&choices, &teams, &rows, &players, &roster).unwrap();
        assert_eq!(
            filing.teams.get("XA"),
            Some(&FiledTeam {
                side: TeamSide::Home,
                name: "Ajax".into()
            })
        );
        // No team name: the code.
        assert_eq!(
            filing.teams.get("XB").map(|team| team.name.as_str()),
            Some("XB")
        );
        assert_eq!(
            filing.players.get("XA_10 Ana Silva").map(String::as_str),
            Some("10 Ana da Silva")
        );
        // Neither number nor name in the roster: its id, as the template has it.
        assert_eq!(
            filing.players.get("XB_7 Eve Park").map(String::as_str),
            Some("a7")
        );
        assert!(!filing.players.contains_key("XB_9 Nobody"));

        let same_side = [
            choices[0].clone(),
            FifaTeamSide {
                code: "XB".into(),
                side: TeamSide::Home,
            },
        ];
        assert!(matches!(
            filing_of(&same_side, &teams),
            Err(AppError::Validation(_))
        ));
    }

    fn filing_of(choices: &[FifaTeamSide], teams: &[RosterTeam]) -> AppResult<Filing> {
        filing(choices, teams, &[], &[], &[])
    }

    /// Labels of two players `offset` after their events, plus `strays`.
    fn clock_fixture(
        count: usize,
        offset: i64,
        strays: usize,
        second_period: usize,
    ) -> (Vec<(String, i64)>, PlayerEvents) {
        let mut labels = Vec::new();
        let mut events = PlayerEvents::new();
        for index in 0..count {
            let player = if index % 2 == 0 { "p1" } else { "p2" };
            // Irregular: evenly spaced events make false peaks.
            let event_time = 10_000 + index as i64 * 7_919 + (index as i64 * 7_331) % 4_001;
            let period = if index < second_period { 1 } else { 2 };
            events
                .entry(player.into())
                .or_default()
                .push((period, event_time));
            labels.push((
                player.to_string(),
                event_time + offset + (index as i64 % 3) * 10,
            ));
        }
        for index in 0..strays {
            labels.push(("p1".into(), 3_000 + index as i64 * 13_001 + 3_500));
        }
        for list in events.values_mut() {
            list.sort_unstable_by_key(|(_, time)| *time);
        }
        (labels, events)
    }

    #[test]
    fn the_clock_difference_is_the_common_label_to_event_difference() {
        let (labels, events) = clock_fixture(200, 288_640, 5, 100);
        let estimate = estimate_clock(&labels, &events).unwrap();
        assert_eq!(estimate.labels, 205);
        assert!(estimate.matched >= 200);
        assert!((estimate.offset_ms - 288_650).abs() <= 10, "{estimate:?}");
    }

    #[test]
    fn a_timeline_that_does_not_match_its_events_is_refused() {
        let (labels, events) = clock_fixture(60, 5_000, 40, 30);
        assert!(matches!(
            estimate_clock(&labels, &events),
            Err(AppError::Validation(message)) if message.contains("90 %")
        ));
        assert!(matches!(
            estimate_clock(&labels[..10], &events),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn periods_whose_clocks_disagree_are_refused() {
        // A short second period 1 s off: under 10 % of labels, but its own peak.
        let (mut labels, events) = clock_fixture(400, 5_000, 0, 370);
        for (_, time) in labels.iter_mut().skip(370) {
            *time -= 1_000;
        }
        assert!(matches!(
            estimate_clock(&labels, &events),
            Err(AppError::Validation(message)) if message.contains("period")
        ));
    }

    fn placement() -> Placement {
        Placement {
            clock_offset_ms: 290_000,
            periods: vec![
                PeriodSpan {
                    period_id: 1,
                    first_ms: 0,
                    last_ms: 2_700_000,
                    latency_ms: -1_040,
                },
                PeriodSpan {
                    period_id: 2,
                    first_ms: 3_600_000,
                    last_ms: 6_300_000,
                    latency_ms: -1_000,
                },
            ],
            sync_offset_s: -20.0,
            drift_rate: 1.0,
        }
    }

    #[test]
    fn a_time_goes_to_the_event_clock_the_tracking_and_the_video() {
        let placement = placement();
        // Event data time 10 s, action 1.04 s earlier, video 20 s behind the data.
        assert!((placement.data_seconds(300_000) - 8.96).abs() < 1e-9);
        assert!((placement.video_seconds(300_000) - 28.96).abs() < 1e-9);
        // In the second period its own latency applies.
        assert!((placement.data_seconds(290_000 + 3_700_000) - 3_699.0).abs() < 1e-9);
        let drifting = Placement {
            drift_rate: 1.0001,
            ..placement
        };
        assert!((drifting.video_seconds(300_000) - 28.96 / 1.0001).abs() < 1e-9);
    }

    #[test]
    fn placed_annotations_take_frames_and_fall_back_when_trimming_leaves_none() {
        let placement = Placement {
            clock_offset_ms: 0,
            periods: Vec::new(),
            sync_offset_s: 0.0,
            drift_rate: 1.0,
        };
        let planned = |start_ms, end_ms, untrimmed| PlannedAnnotation {
            tag: AnnotationTag {
                category: "Out of Possession".into(),
                subcategory: Some("PRESS".into()),
                label: String::new(),
            },
            kind: FifaRowKind::Phase,
            team: Some(TeamSide::Home),
            start_ms,
            end_ms,
            untrimmed,
            qualifiers: Vec::new(),
        };
        let frames = |seconds: f64| (seconds * 25.0).floor() as i64;
        let (placed, outside) = place_annotations(
            &[
                planned(202_000, Some(218_000), Some((200_000, 220_000))),
                // Trimmed to nothing: the whole clip.
                planned(12_000, Some(11_000), Some((10_000, 13_000))),
                planned(5_000, None, None),
                planned(-1_000, None, None),
                planned(999_000, None, None),
                // Reaching past the end: cut at it.
                planned(590_000, Some(700_000), None),
            ],
            &placement,
            600.0,
            frames,
        );
        assert_eq!(outside, 2);
        let spans = placed
            .iter()
            .map(|annotation| (annotation.start_frame, annotation.end_frame))
            .collect::<Vec<_>>();
        assert_eq!(
            spans,
            vec![
                (5_050, Some(5_450)),
                (250, Some(325)),
                (125, None),
                (14_750, Some(14_999))
            ]
        );
    }
}
