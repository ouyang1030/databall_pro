//! FIFA coded timelines, as annotations.
//!
//! A FIFA delivery's events folder can hold, beside the event file, the
//! Sportscode-style timelines FIFA coded the match video with: `rows`, each
//! with `clips`, each with labels (`qualifiers.qualifiers_array`) that carry a
//! category, a name, the moment they mark (`time`) and attributes. A full and a
//! lite export differ only in how many attributes they keep. There are three
//! kinds of row: a team's phases (`AAA_BUILD UP`), a player's actions
//! (`AAA_10 Name`) and events (`AAA_THROW IN`, or `KICK OFF` with no team).
//!
//! A row becomes annotations under its own name, and its labels and their
//! attributes become qualifiers. Clips are cut with padding around what they
//! mark: a player clip runs from 3 s before its first label to 3 s after its
//! last, a phase clip from 2 s before the phase to 2 s after it. So each label
//! time of a player or event row becomes a point, and a phase is trimmed by
//! 2 s at each end.
//!
//! The times are on the clock of the video FIFA coded, which need not be the
//! project's video: in the sample delivery it started 4 min 49 s later. They
//! are placed through the data instead. The most common difference between a
//! player's label times and that player's event times puts the timeline on
//! the event clock; the bundle's event latency moves it to the tracking; the
//! project's synchronization takes it to the video ([`Placement`]).

use crate::error::{AppError, AppResult};
use crate::models::{
    AnnotationTag, FifaRowKind, FifaTimelineCount, FifaTimelineSummary, Qualifier,
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// Each player's events as (period, event data time in ms), in time order.
pub type PlayerEvents = HashMap<String, Vec<(i32, i64)>>;

/// The coder and scheme of every imported annotation.
pub const CODER_ID: &str = "FIFA";
pub const SCHEME_VERSION: &str = "FIFA-timeline-v1";

/// The phases a phase row names after its team code: with the ball, the
/// category `IP`, and without it, `OP`.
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
/// How close a label must lie to an event, at the clock difference, to match.
const MATCH_TOLERANCE_MS: i64 = 200;
const MIN_MATCHED_SHARE: f64 = 0.9;
/// Fewest player labels the clock difference is estimated from.
const MIN_PLAYER_LABELS: usize = 20;
/// How far the clock differences of two periods may lie apart.
const MAX_PERIOD_DISAGREEMENT_MS: i64 = 500;
/// A period's own estimate counts only with this many pairs in its bin;
/// below it the bin is noise.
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
    /// Seconds; anything but a number marks no moment.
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
    /// A player row's shirt number and name.
    pub player: Option<(i32, String)>,
    /// A phase row's phase as FIFA writes it, and whether it is played with
    /// the ball.
    pub phase: Option<(&'static str, bool)>,
}

/// A row's kind and team code, from its name: `<team>_<phase>` is a phase
/// row, `<team>_<number> <name>` a player row, anything else an event row; a
/// name without `_` has no team code.
pub fn classify_row(name: &str) -> RowClass {
    let name = name.trim();
    let Some((code, rest)) = name.split_once('_') else {
        return RowClass {
            kind: FifaRowKind::Event,
            team: None,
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
        player,
        phase: None,
    }
}

/// The tag a row's annotations take: a phase row's category is `IP` or `OP`
/// and its subcategory the phase, with the row's name as label; any other row
/// is its name as category and label.
fn row_tag(row_name: &str, class: &RowClass) -> AnnotationTag {
    match class.phase {
        Some((phase, with_ball)) => AnnotationTag {
            category: if with_ball { "IP" } else { "OP" }.to_string(),
            subcategory: Some(phase.to_string()),
            label: row_name.to_string(),
        },
        None => AnnotationTag {
            category: row_name.to_string(),
            subcategory: None,
            label: row_name.to_string(),
        },
    }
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

/// How many annotations a row of `kind` becomes: a phase one per clip, a
/// player or event row one per distinct label time and one per clip without
/// label times.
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
    let mut teams = Vec::<String>::new();
    let mut counts = BTreeMap::<(FifaRowKind, Option<String>), FifaTimelineCount>::new();
    let mut attribute_count = 0;
    for row in &timeline.rows {
        let class = classify_row(&row.row_name);
        if let Some(team) = class.team.as_ref().filter(|team| !teams.contains(team)) {
            teams.push(team.clone());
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

/// A label or attribute value as text: a string trimmed, a number without
/// trailing zeros (`2.0` is `2`).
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
    /// The export separators would split a qualifier, so they become `/`.
    fn clean(&mut self, text: String) -> String {
        if text.contains([';', '|']) {
            *self.replaced += 1;
            text.replace([';', '|'], "/")
        } else {
            text
        }
    }

    /// A qualifier of `category` and `name`; a value without a name is an
    /// ungrouped qualifier of its category.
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

/// Whether a row of `class` is chosen: its kind and team code are, or, for a
/// row without a team code, event rows are.
fn is_chosen(class: &RowClass, kinds: &[FifaRowKind], teams: &[String]) -> bool {
    match &class.team {
        Some(team) => kinds.contains(&class.kind) && teams.contains(team),
        None => kinds.contains(&FifaRowKind::Event),
    }
}

/// The annotations the chosen rows become, on the timeline's clock.
///
/// A phase clip loses its 2 s of padding at each end. Each distinct label time
/// of a player or event row becomes a point with the labels of that moment
/// and the labels without a time of the clips that hold it; a clip without
/// label times stays whole. A row name containing `;` refuses the import.
pub fn plan_annotations(
    timeline: &Timeline,
    kinds: &[FifaRowKind],
    teams: &[String],
) -> AppResult<Plan> {
    let mut plan = Plan::default();
    for row in &timeline.rows {
        let class = classify_row(&row.row_name);
        if !is_chosen(&class, kinds, teams) {
            continue;
        }
        let row_name = row.row_name.trim().to_string();
        crate::commands::annotation::validate_tag_text("Row name", &row_name)?;
        if row_name.is_empty() {
            return Err(AppError::InvalidFormat(
                "The timeline has a row without a name".into(),
            ));
        }
        let annotation = |start_ms, end_ms, untrimmed, qualifiers| PlannedAnnotation {
            tag: row_tag(&row_name, &class),
            kind: class.kind,
            start_ms,
            end_ms,
            untrimmed,
            qualifiers,
        };
        // A moment that two clips of the row both hold is one point.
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
    pub team: String,
    pub number: i32,
    pub name: String,
    pub times_ms: Vec<i64>,
}

/// Every player row, whatever the import chose: the clock is estimated from
/// all of them.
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

fn name_words(name: &str) -> HashSet<String> {
    name.split(|character: char| !character.is_alphabetic())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// Each player row's player id, `None` when it has no match.
///
/// Rows name a team by a code the roster does not hold, so each code is first
/// given the team whose players share a shirt number and a name word with most
/// of its rows; a row then takes the player of that team with its number. A
/// name spelt differently in the two files still matches by number, as long as
/// most of its team's names agree.
pub fn match_players(rows: &[PlayerRow], roster: &[RosterPlayer]) -> Vec<Option<String>> {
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
    rows.iter()
        .map(|row| {
            let (team_id, _) = team_of.get(row.team.as_str())?;
            roster
                .iter()
                .find(|player| player.team_id == *team_id && player.jersey == Some(row.number))
                .map(|player| player.player_id.clone())
        })
        .collect()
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

/// The bin whose pairs, with its two neighbours', are the most, and that
/// count: a difference near a bin edge splits its pairs over two bins. Of equal
/// bins, the one nearest zero.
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

/// The clock difference: the most common difference, in 0.1 s bins, between
/// each player label and the events of the same player, refined to the median
/// difference of the labels that match an event within 0.2 s.
///
/// `labels` holds (player id, label time); `events` each player's
/// (period, event data time) in time order. Refused when fewer than
/// `MIN_PLAYER_LABELS` labels have a player, when fewer than 90 % of them
/// match, or when two periods' own estimates lie more than 0.5 s apart. A
/// period's own estimate pairs the labels whose nearest event is in it with
/// that period's events only.
pub fn estimate_clock(labels: &[(String, i64)], events: &PlayerEvents) -> AppResult<ClockEstimate> {
    if labels.len() < MIN_PLAYER_LABELS {
        return Err(AppError::Validation(format!(
            "Only {} of the timeline's player labels name a player of this bundle's roster; \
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
            "No event of this bundle belongs to a player of the timeline".into(),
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
             same player; at least 90 % must for the timeline to be placed by this bundle's events",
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

/// A period of the tracking: the data times of its frames and its event
/// latency.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PeriodSpan {
    pub period_id: i32,
    pub first_ms: i64,
    pub last_ms: i64,
    /// What moves an event's time to the frame of its action: negative, as
    /// events trail the tracking.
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

    /// The data time, in s, of the tracking that shows what a timeline time
    /// marks.
    pub fn data_seconds(&self, timeline_ms: i64) -> f64 {
        let event_ms = timeline_ms - self.clock_offset_ms;
        let latency_ms = self
            .period_at(event_ms)
            .map_or(0, |period| period.latency_ms);
        (event_ms + latency_ms) as f64 / 1000.0
    }

    /// The time, in s, of the project's video that shows it.
    pub fn video_seconds(&self, timeline_ms: i64) -> f64 {
        (self.data_seconds(timeline_ms) - self.sync_offset_s) / self.drift_rate
    }
}

/// An annotation placed on the project's video.
#[derive(Debug, Clone, PartialEq)]
pub struct PlacedAnnotation {
    pub tag: AnnotationTag,
    pub start_frame: i32,
    pub end_frame: Option<i32>,
    pub qualifiers: Vec<Qualifier>,
}

/// The planned annotations on the project's video, and how many fall outside
/// it. `frame_at` gives the frame the player shows at a video time; a range
/// reaching past either end of the video is cut at it.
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

    fn teams(codes: &[&str]) -> Vec<String> {
        codes.iter().map(|code| code.to_string()).collect()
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
        let class = classify_row("AAA_THROW IN");
        assert_eq!(
            (class.kind, class.team.as_deref()),
            (FifaRowKind::Event, Some("AAA"))
        );
        assert_eq!(classify_row("AAA_10").kind, FifaRowKind::Event);
        let class = classify_row("KICK OFF");
        assert_eq!((class.kind, class.team), (FifaRowKind::Event, None));
    }

    #[test]
    fn phases_are_ip_or_op_and_other_rows_keep_their_names() {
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
        ]);
        let tags = plan_annotations(&timeline, &all_kinds(), &teams(&["A", "B"]))
            .unwrap()
            .annotations
            .into_iter()
            .map(|annotation| annotation.tag)
            .collect::<Vec<_>>();
        let tag = |category: &str, subcategory: Option<&str>, label: &str| AnnotationTag {
            category: category.into(),
            subcategory: subcategory.map(str::to_string),
            label: label.into(),
        };
        assert_eq!(
            tags,
            vec![
                tag("IP", Some("BUILD UP"), "A_ build  up"),
                tag("OP", Some("COUNTER PRESS"), "B_COUNTER PRESS"),
                tag("A_THROW IN", None, "A_THROW IN"),
                tag("A_10 Player", None, "A_10 Player"),
            ]
        );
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
        assert_eq!(summary.teams, teams(&["A", "B"]));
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
        let names = |kinds: &[FifaRowKind], codes: &[&str]| {
            plan_annotations(&timeline, kinds, &teams(codes))
                .unwrap()
                .annotations
                .into_iter()
                .map(|annotation| annotation.tag.label)
                .collect::<Vec<_>>()
        };
        assert_eq!(names(&[FifaRowKind::Phase], &["A"]), vec!["A_BUILD UP"]);
        assert_eq!(names(&[FifaRowKind::Event], &["B"]), vec!["KICK OFF"]);
        assert_eq!(
            names(&all_kinds(), &["A", "B"]),
            vec![
                "A_BUILD UP",
                "A_10 Player",
                "A_THROW IN",
                "B_BLOCK",
                "KICK OFF"
            ]
        );
        assert!(names(&[], &["A", "B"]).is_empty());
    }

    #[test]
    fn a_row_name_with_the_export_separator_refuses_the_import() {
        let timeline = timeline(vec![("A_SET; PLAY", vec![clip(0.0, 6.0, vec![])])]);
        assert!(matches!(
            plan_annotations(&timeline, &all_kinds(), &teams(&["A"])),
            Err(AppError::Validation(_))
        ));
        // Not chosen, not refused.
        assert!(plan_annotations(&timeline, &[FifaRowKind::Phase], &teams(&["A"])).is_ok());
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
        let plan = plan_annotations(&timeline, &all_kinds(), &teams(&["A"])).unwrap();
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
        let plan = plan_annotations(&timeline, &all_kinds(), &teams(&["A"])).unwrap();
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
        let plan = plan_annotations(&timeline, &all_kinds(), &teams(&["A"])).unwrap();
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

    /// `count` labels of two players `offset` after their events, the second
    /// period from label `second_period`, and `strays` labels that mark nothing.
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
            // Irregular, as play is: evenly spaced events would make every
            // pairing of a label with a neighbouring event a peak of its own.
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
        // A short second period whose video lost a second: its labels come
        // 1 s early. Few enough to pass the 90 %, enough for its own estimate.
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
                category: "OP".into(),
                subcategory: Some("PRESS".into()),
                label: "A_PRESS".into(),
            },
            kind: FifaRowKind::Phase,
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
